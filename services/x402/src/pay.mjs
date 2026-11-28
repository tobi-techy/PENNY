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

import { AccountAddress, ConcordiumGRPCWebClient, TransactionHash } from '@concordium/web-sdk';
import { getExplorerTxUrl } from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { wrapFetchWithPaymentFromConfig } from '@x402/fetch';
import { atomicAmount, exceedsCap } from './quote.mjs';
import { accountForCredential, CAIP2, loadSigner, NETWORK } from './shared.mjs';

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

/**
 * What the settlement cost, and who it cost. Concordium records the sponsor's
 * charge beside the sender's, so the finalized summary is what turns "settled" into
 * "the payer's cost was zero and this account paid the fee". Read it here because
 * this process already has a web-sdk that understands sponsored summaries.
 */
async function receiptOf(transaction) {
  const client = new ConcordiumGRPCWebClient(
    process.env.PENNY_X402_GRPC ?? 'https://grpc.testnet.concordium.com',
    20000,
  );
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const status = await client.getBlockItemStatus(TransactionHash.fromHexString(transaction));
      const parsed = JSON.parse(
        JSON.stringify(status, (_k, v) => (typeof v === 'bigint' ? String(v) : v)),
      );
      const summary = parsed.outcome?.summary;
      if (parsed.status === 'finalized' && summary?.sponsor?.cost != null) {
        return {
          sender: summary.sender ?? null,
          senderCost: String(summary.cost),
          sponsor: summary.sponsor.sponsor ?? null,
          sponsorCost: String(summary.sponsor.cost),
          energyCost: summary.energyCost?.value != null ? String(summary.energyCost.value) : null,
          transactionType: summary.transactionType ?? null,
          transfer: summary.transfer
            ? { amount: String(summary.transfer.amount), to: summary.transfer.to }
            : null,
        };
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    return { error: 'no finalized summary with a sponsor charge' };
  } catch (e) {
    return { error: e.message };
  } finally {
    if (client.shutdown) await client.shutdown().catch(() => {});
  }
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

const { signer, credential } = await loadSigner();
const payer = accountForCredential(credential);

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
  payerCredential: credential,
  error: null,
  response: null,
  receipt: null,
};

note(`payer ${payer.address} (credential ${credential}, from ${payer.source})`);
note(`per-payment cap ${MAX_PER_PAYMENT} atomic CCD`);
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

if (result.payee && result.payee === payer.address) {
  result.error =
    'payer_is_payee: the account signing the payment is the account being paid, so this run would move no CCD';
  note(result.error);
  emit(result, 2);
  process.exit(2);
}

const payFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [
    {
      network,
      client: new ExactConcordiumScheme({
        accountAddress: AccountAddress.fromBase58(payer.address),
        signer,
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
  if (transfer) {
    result.quoted = { amountAtomic: result.amountAtomic, payee: result.payee };
    if (transfer.amount !== result.amountAtomic || transfer.to !== result.payee) {
      note(
        `paid ${transfer.amount} to ${transfer.to}, quoted ${result.amountAtomic} to ${result.payee}`,
      );
    }
    result.amountAtomic = transfer.amount;
    result.payee = transfer.to;
  }
  if (result.receipt.sponsorCost) {
    note(
      `receipt: payer cost ${result.receipt.senderCost}, fee ${result.receipt.sponsorCost} paid by ${result.receipt.sponsor}`,
    );
  } else {
    note(`receipt: ${result.receipt.error ?? 'unavailable'}`);
  }
}
if (!JSON_MODE) console.log(JSON.stringify(result.response, null, 2));

emit(result, result.ok && result.settled ? 0 : 1);
