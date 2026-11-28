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
// The payer's credential is explicit (PENNY_CONCORDIUM_CREDENTIAL), and the run
// refuses if the paying account is also the payee: x402's exact scheme requires
// sponsor, payer and payee to be three different accounts, and a demo where the
// payer is the payee proves nothing.

import { AccountAddress } from '@concordium/web-sdk';
import { getExplorerTxUrl } from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { decodePaymentResponseHeader } from '@x402/core/http';
import { wrapFetchWithPaymentFromConfig } from '@x402/fetch';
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

function emit(result, code) {
  if (JSON_MODE) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    note(`result: ${result.settled ? 'settled' : 'not settled'}${result.transaction ? ` tx ${result.transaction}` : ''}`);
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
};

note(`payer ${payer.address} (credential ${credential}, from ${payer.source})`);
note(`per-payment cap ${MAX_PER_PAYMENT} atomic CCD`);
note(`requesting ${url}`);

// First leg: the 402 quote is free, and it is how a buyer learns the price and
// the payee. Reading it before signing is also what lets us refuse a run where
// the paying account is the account being paid.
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
  quote = await quoted.json().catch(() => null);
} catch (e) {
  result.error = `quote failed: ${e.message}`;
  emit(result, 1);
  process.exit(1);
}

const requirement = quote?.accepts?.[0] ?? quote?.paymentRequirements;
result.payee = requirement?.payTo ?? null;
result.amountAtomic = String(
  requirement?.price?.amount ?? requirement?.maxAmountRequired ?? requirement?.price ?? '',
) || null;
note(`quote: ${result.amountAtomic ?? '?'} atomic ${result.asset} to ${result.payee}`);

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
  if (result.transaction) result.explorerUrl = getExplorerTxUrl(network, result.transaction) ?? null;
  if (settlement.errorReason) result.error = settlement.errorReason;
  note(`settled: ${result.settled ? 'yes' : 'no'}${result.transaction ? ` tx ${result.transaction}` : ''}`);
} else {
  note('no settlement header');
  if (!response.ok) result.error = result.error ?? body.slice(0, 300);
}

try {
  result.response = JSON.parse(body);
} catch {
  result.response = body.slice(0, 800);
}
if (!JSON_MODE) console.log(JSON.stringify(result.response, null, 2));

emit(result, result.ok && result.settled ? 0 : 1);
