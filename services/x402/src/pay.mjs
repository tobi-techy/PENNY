#!/usr/bin/env node

// Penny pays Guard. This is the buyer half of the flow.
//
// Penny is a client, not a checkout page: it receives a 402 with requirements,
// signs a sponsored CCD transfer naming the facilitator as sponsor, retries, and
// gets the resource. It never broadcasts the transaction and never holds CCD for
// gas — the facilitator does both.
//
//   node src/pay.mjs [url] [--json]
//
//   --json (or PENNY_X402_JSON=1) prints exactly one JSON object on stdout and
//   moves every human-facing line to stderr, so a parent process can parse it.
//   That is how the engine drives a payment: it runs on Bun, which cannot import
//   web-sdk 12, so the payment has to happen in a Node subprocess.
//
// The payer's credential is explicit (PENNY_X402_PAYER_CREDENTIAL), and the run
// refuses if the paying account is also the payee: x402's exact scheme requires
// sponsor, payer and payee to be three different accounts, and a demo where the
// payer is the payee proves nothing.

import { AccountAddress } from '@concordium/web-sdk';
import { getExplorerTxUrl } from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { wrapFetchWithPaymentFromConfig } from '@x402/fetch';
import { gatedFetch, PayeeRefused } from './payee-gate.mjs';
import { atomicAmount, exceedsCap } from './quote.mjs';
import { receiptOf } from './receipt.mjs';
import { readBadge } from './registry.mjs';
import {
  accountForCredential,
  CAIP2,
  loadSigner,
  NETWORK,
  PayerAccountMismatch,
  trackSigner,
} from './shared.mjs';

const JSON_MODE = process.argv.includes('--json') || process.env.PENNY_X402_JSON === '1';
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const url = args[0] ?? 'http://localhost:4020/guard/review?topic=acme-ltd';
const network = NETWORK === 'mainnet' ? CAIP2.mainnet : CAIP2.testnet;

/** stdout is reserved for the JSON contract; everything else goes to stderr. */
function note(...parts) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${parts.join(' ')}`;
  if (JSON_MODE) console.error(line);
  else console.log(line);
}

function emit(result, code) {
  if (JSON_MODE) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    note(
      `result: ${result.settled ? 'settled' : 'not settled'}${result.transaction ? ` tx ${result.transaction}` : ''}`,
    );
    if (result.error) note('error:', result.error);
  }
  process.exitCode = code;
}

/**
 * Penny's own ceiling, in atomic CCD. CCD is not one of x402's default assets,
 * so it has to be opted into explicitly — and opting in with a cap rather than
 * disabling spend controls keeps the non-custodial promise intact: an agent
 * cannot be talked into an unbounded payment.
 */
const MAX_PER_PAYMENT = process.env.PENNY_X402_MAX_PER_PAYMENT ?? '2000000';

/**
 * The address the card was drawn for, passed by whoever drew it. When it is present a
 * 402 that names any other payee on this network is refused before anything is
 * signed, which is the half of the promise a badge check cannot keep: a badged seller
 * can still change its address between the card and the press.
 */
const EXPECT_PAYEE = process.env.PENNY_X402_EXPECT_PAYEE?.trim() || null;

const { signer, credential } = await loadSigner().catch((e) => {
  if (!(e instanceof PayerAccountMismatch)) throw e;
  note(e.message);
  if (JSON_MODE) {
    process.stdout.write(
      `${JSON.stringify({ ok: false, settled: false, error: e.message, detail: e.detail })}\n`,
    );
  }
  process.exit(e.exitCode);
});
const payer = accountForCredential(credential);

// Whether the scheme ever asked for a signature. After that point the payment may
// have reached the seller, so a failed request is an unknown outcome and not a
// refusal: telling someone nothing was paid invites a second payment.
let signed = false;
const trackedSigner = trackSigner(signer, () => {
  signed = true;
});

const result = {
  ok: false,
  url,
  httpStatus: null,
  settled: false,
  transaction: null,
  explorerUrl: null,
  amountAtomic: null,
  asset: 'CCD',
  network,
  payer: payer.address,
  payee: null,
  expectedPayee: EXPECT_PAYEE,
  payeeBadge: null,
  payerCredential: credential,
  error: null,
  response: null,
  receipt: null,
};

note(`payer ${payer.address} (credential ${credential}, from ${payer.source})`);
note(`per-payment cap ${MAX_PER_PAYMENT} atomic CCD`);
if (EXPECT_PAYEE) note(`expected payee ${EXPECT_PAYEE} (from PENNY_X402_EXPECT_PAYEE)`);
note(`requesting ${url}`);

// First leg: the 402 quote is free, and it is how a buyer learns the price and
// the payee. x402 v2 carries the requirements in the PAYMENT-REQUIRED header and
// leaves the body as a bare error, so the header is what we read.
function decodeRequired(response) {
  const header = response.headers.get('PAYMENT-REQUIRED');
  if (!header) return null;
  try {
    return decodePaymentRequiredHeader(header);
  } catch (e) {
    note(`quote header did not decode: ${e.message}`);
    return null;
  }
}

let quote;
try {
  const quoted = await fetch(url, { signal: AbortSignal.timeout(30000) });
  result.httpStatus = quoted.status;
  if (quoted.status !== 402) {
    const text = await quoted.text();
    result.error = `expected a 402 quote, got HTTP ${quoted.status}`;
    note(result.error, text.slice(0, 300));
    emit(result, 1);
    process.exit(1);
  }
  quote = decodeRequired(quoted);
} catch (e) {
  result.error = `quote failed: ${e.message}`;
  emit(result, 1);
  process.exit(1);
}

const requirement = quote?.accepts?.[0] ?? quote?.paymentRequirements;
result.payee = requirement?.payTo ?? null;
const quotedAmount =
  requirement?.amount ??
  requirement?.price?.amount ??
  requirement?.maxAmountRequired ??
  requirement?.price;
result.amountAtomic = quotedAmount == null || quotedAmount === '' ? null : String(quotedAmount);
result.asset = requirement?.asset ?? result.asset;
note(`quote: ${result.amountAtomic ?? '?'} atomic ${result.asset} to ${result.payee}`);

if (atomicAmount(MAX_PER_PAYMENT) === null) {
  result.error = `cap_invalid: PENNY_X402_MAX_PER_PAYMENT is "${MAX_PER_PAYMENT}", which is not an integer amount of atomic CCD`;
  note(result.error);
  emit(result, 2);
  process.exit(2);
}

if (result.amountAtomic != null && atomicAmount(result.amountAtomic) === null) {
  result.error = `quote_amount_invalid: the seller quoted ${JSON.stringify(result.amountAtomic)}, which is not an integer amount of atomic CCD`;
  note(result.error);
  emit(result, 2);
  process.exit(2);
}

if (result.amountAtomic != null && exceedsCap(result.amountAtomic, MAX_PER_PAYMENT)) {
  result.error = `quote_above_cap: ${result.amountAtomic} atomic CCD is over the ${MAX_PER_PAYMENT} cap`;
  note(result.error);
  emit(result, 2);
  process.exit(2);
}

// The quote's first requirement only: `accepts` can offer several, and the scheme
// signs the first it can pay after filtering to its scheme and network, which need
// not be `[0]`. The gate below re-checks every candidate before anything signs.
if (result.payee && result.payee === payer.address) {
  result.error =
    'payer_is_payee: the account signing the payment is the account being paid, so this run would move no CCD';
  note(result.error);
  emit(result, 2);
  process.exit(2);
}

// The payee-side gate. It wraps the fetch the scheme uses rather than checking the
// quote above, because the payment is a second request: a seller can answer the first
// with one payTo and the second with another, and the signature follows the second.
// Verifying inside the fetch makes the checked payee and the signed payee one quote.
const publicBadge = (badge) => ({
  state: badge.state,
  why: badge.why,
  badge: badge.badge,
  agent: badge.agent,
  checkedAt: badge.checkedAt,
});
const badgeByPayee = new Map();
const verifiedFetch = gatedFetch(
  fetch,
  async (target) => {
    const badge = await readBadge(target);
    badgeByPayee.set(target.account, badge);
    return badge;
  },
  { network, expectPayee: EXPECT_PAYEE, payerAddress: payer.address },
);

const payFetch = wrapFetchWithPaymentFromConfig(verifiedFetch, {
  schemes: [
    {
      network,
      client: new ExactConcordiumScheme({
        accountAddress: AccountAddress.fromBase58(payer.address),
        signer: trackedSigner,
      }),
    },
  ],
  spendControls: {
    allowedAssets: [{ network, asset: 'CCD', maxAmountPerPayment: MAX_PER_PAYMENT }],
  },
});

let response;
try {
  response = await payFetch(url);
} catch (e) {
  // The signed case comes first because the gate wraps the fetch the scheme uses,
  // so it also sees the answer to the request that carries the signature: a payee
  // refused there was refused after the payment went out, and a refusal would claim
  // nothing was sent. Only a refusal before the first signature is a refusal.
  if (signed) {
    if (e instanceof PayeeRefused) result.payeeBadge = e.badge ? publicBadge(e.badge) : null;
    result.settled = null;
    result.unknown = true;
    result.error = `payment outcome unknown: the request failed after the payment was signed (${e.message})`;
    note('settled: unknown', `the payment was signed and the request failed (${e.message})`);
    emit(result, 1);
    process.exit(1);
  }
  if (e instanceof PayeeRefused) {
    result.payeeBadge = e.badge ? publicBadge(e.badge) : null;
    result.error = e.message;
    note(result.error);
    const code = e.reason === 'payee_changed' ? 3 : 2;
    emit(result, code);
    process.exit(code);
  }
  result.error = `payment failed: ${e.message}`;
  emit(result, 1);
  process.exit(1);
}

const body = await response.text();
result.httpStatus = response.status;
result.ok = response.ok;
note(`HTTP ${response.status}`);

const settlementHeader = response.headers.get('PAYMENT-RESPONSE');
if (settlementHeader) {
  const settlement = decodePaymentResponseHeader(settlementHeader);
  result.settled = settlement.success === true;
  result.transaction = settlement.transaction ?? null;
  if (result.transaction)
    result.explorerUrl = getExplorerTxUrl(network, result.transaction) ?? null;
  if (settlement.errorReason) result.error = settlement.errorReason;
  note(
    `settled: ${result.settled ? 'yes' : 'no'}${result.transaction ? ` tx ${result.transaction}` : ''}`,
  );
} else if (signed) {
  // The signed request was answered without saying what happened to it. A 200 with
  // no receipt is not a payment that failed: reporting `settled: false` here is what
  // makes a parent draw "paid nothing, try again" over a payment that may be out.
  result.settled = null;
  result.unknown = true;
  result.error = `payment outcome unknown: the seller answered HTTP ${response.status} with no settlement header after the payment was signed`;
  note(result.error);
} else {
  note('no settlement header');
  if (!response.ok) result.error = result.error ?? body.slice(0, 300);
}

try {
  result.response = JSON.parse(body);
} catch {
  result.response = body.slice(0, 800);
}
if (result.transaction) {
  result.receipt = await receiptOf(result.transaction);
  // The preflight quote and the paid transfer are two different reads of the
  // seller: report what the chain moved, and keep the quote beside it so a price
  // that changed between the two is visible rather than papered over.
  const transfer = result.receipt.transfer;
  result.quoted = { amountAtomic: result.amountAtomic, payee: result.payee };
  if (transfer) {
    if (transfer.amount !== result.quoted.amountAtomic || transfer.to !== result.quoted.payee) {
      note(
        `paid ${transfer.amount} to ${transfer.to}, quoted ${result.quoted.amountAtomic} to ${result.quoted.payee}`,
      );
    }
    result.amountAtomic = transfer.amount;
    result.payee = transfer.to;
  } else {
    // No transfer in the receipt, so these fields still hold the quote and nothing
    // paid: a parent reads paid facts only out of `receipt.transfer`, and the card
    // keeps showing the price the person was asked to pay.
    note('receipt names no transfer; the price above is the quote, not a payment');
  }
  if (result.receipt.sponsorCost) {
    note(
      `receipt: payer cost ${result.receipt.senderCost}, fee ${result.receipt.sponsorCost} paid by ${result.receipt.sponsor}`,
    );
  } else {
    note(`receipt: ${result.receipt.error ?? 'unavailable'}`);
  }
}

// What the chain moved, stamped for the engine to check against the card it drew.
// Stamped only when the receipt carried the transfer: without one, `payee` and
// `amountAtomic` are still the seller's quote, and a parent reading these lines as
// chain state would be checking the quote as if it were the payment.
if (result.settled && result.receipt?.transfer) {
  note(`payee=${result.payee}`);
  note(`amount=${result.amountAtomic}`);
}

// Record the badge of the address the money actually went to. The gate may have read
// several payees from one 402, and a settled transaction whose receipt never arrived
// leaves the paid address unread, so a lookup that misses is reported as a miss rather
// than answered with whichever badge happened to be read last.
const paidAddress = result.transaction ? (result.receipt?.transfer?.to ?? null) : result.payee;
const paidBadge = paidAddress ? badgeByPayee.get(paidAddress) : undefined;
if (paidBadge) {
  result.payeeBadge = publicBadge(paidBadge);
  note(
    `payee badge: ${paidBadge.badge} valid for ${paidBadge.agent?.slug ?? paidAddress} (read ${paidBadge.checkedAt})`,
  );
} else if (badgeByPayee.size) {
  result.payeesRead = [...badgeByPayee.keys()];
  note(
    `payee badge: ${paidAddress ? `no read matches ${paidAddress}` : 'the paid address is unread'}; badges were read for ${result.payeesRead.join(', ')}`,
  );
}

if (!JSON_MODE) console.log(JSON.stringify(result.response, null, 2));

emit(result, result.ok && result.settled ? 0 : 1);
