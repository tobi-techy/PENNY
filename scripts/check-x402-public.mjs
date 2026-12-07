#!/usr/bin/env node
// Checks a deployed x402 pair from outside it: the public 402 quote, the refusal
// of an unbadged payer, and the facilitator's published kinds and fee bound.
//
// Plain Node with no dependencies, so it runs on any machine that can reach the
// host — including a judge's, without this repository's node_modules.
//
//   node scripts/check-x402-public.mjs https://x402.example.dev
//   node scripts/check-x402-public.mjs --base https://x402.example.dev --payer <address>
//
// Seller and facilitator are assumed on one host, the seller at the root and the
// facilitator under /facilitator (deploy/Caddyfile). `--seller-url` and
// `--facilitator-url` override that for a split deployment or a local run.
//
// Exit code is 0 only when every check passes; a failure prints what it read.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 15_000;

function parseArgs(argv) {
  const args = { base: null, sellerUrl: null, facilitatorUrl: null, resource: null, payer: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (arg === '--base') args.base = value();
    else if (arg === '--resource') args.resource = value();
    else if (arg === '--seller-url') args.sellerUrl = value();
    else if (arg === '--facilitator-url') args.facilitatorUrl = value();
    else if (arg === '--payer') args.payer = value();
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: check-x402-public.mjs <origin> [--payer <address>]');
      process.exit(0);
    } else if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
    else if (args.base) throw new Error(`unexpected argument ${arg}`);
    else args.base = arg;
  }
  if (!args.base)
    throw new Error('no base URL: pass the public origin, e.g. https://x402.example.dev');
  const base = args.base.replace(/\/+$/, '');
  const sellerUrl = args.sellerUrl?.replace(/\/+$/, '') ?? base;
  return {
    sellerUrl,
    facilitatorUrl: args.facilitatorUrl?.replace(/\/+$/, '') ?? `${base}/facilitator`,
    // The address the 402 must name: the public resource, which is the seller
    // origin's /guard/review unless a deployment publishes another one.
    resource: (args.resource ?? `${sellerUrl}/guard/review`).replace(/\/+$/, ''),
    payer: args.payer,
  };
}

/** The unbadged account the repo provisions as its control: credential 2. */
function controlAccount() {
  const path = join(REPO, 'config/concordium-testnet-accounts.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const account = config.accounts?.control;
  if (!account?.address) throw new Error(`${path} records no control account`);
  return account.address;
}

async function request(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

function need(condition, message) {
  if (!condition) throw new Error(message);
}

/** The 402's terms, read out of the header and the body, whichever carries them. */
function paymentRequired(res) {
  const header = res.headers.get('payment-required');
  if (header) {
    const decoded = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    return decoded;
  }
  need(res.json, `no payment-required header and no JSON body (status ${res.status})`);
  return res.json;
}

function acceptsOf(quote) {
  const accepts = Array.isArray(quote.accepts) ? quote.accepts : [quote.accepts];
  need(accepts.length > 0 && accepts[0], 'the quote publishes no accepts entry');
  return accepts[0];
}

const results = [];
async function check(name, run) {
  try {
    const detail = await run();
    results.push({ name, ok: true, detail: detail ?? '' });
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
  }
}

const args = parseArgs(process.argv.slice(2));
const payer = args.payer ?? controlAccount();
const health = `${args.sellerUrl}/health`;

console.log(`seller      ${args.sellerUrl}`);
console.log(`resource    ${args.resource}`);
console.log(`facilitator ${args.facilitatorUrl}`);
console.log(`unbadged payer ${payer}\n`);

let sellerHealth;
let quote;
let facilitatorHealth;

await check('seller /health answers 200 and publishes a payTo', async () => {
  const res = await request(health);
  need(res.status === 200, `status ${res.status}: ${res.text.slice(0, 200)}`);
  need(res.json?.ok === true, `health says not ok: ${res.text.slice(0, 200)}`);
  need(
    /^[0-9A-Za-z]{40,}$/.test(res.json.payTo ?? ''),
    `payTo is not an address: ${res.json?.payTo}`,
  );
  need(/^\d+$/.test(String(res.json.price)), `price is not an atomic amount: ${res.json?.price}`);
  sellerHealth = res.json;
  return `payTo ${res.json.payTo}, price ${res.json.price}, network ${res.json.network}`;
});

await check('health names the public resource, not a proxy upstream', async () => {
  need(sellerHealth, 'no health to compare against');
  need(
    sellerHealth.publicUrl === args.resource,
    `health names ${sellerHealth.publicUrl ?? 'nothing'}; set PENNY_X402_PUBLIC_URL to ${args.resource}`,
  );
  return sellerHealth.publicUrl;
});

await check('an unpaid request is refused with a 402 quote', async () => {
  const res = await request(`${args.sellerUrl}/guard/review?topic=public-check`);
  need(res.status === 402, `status ${res.status}, expected 402`);
  quote = paymentRequired(res);
  const accepts = acceptsOf(quote);
  need(quote.x402Version === 2, `x402Version ${quote.x402Version}, expected 2`);
  need(accepts.scheme === 'exact', `scheme ${accepts.scheme}, expected exact`);
  need(accepts.asset === 'CCD', `asset ${accepts.asset}, expected CCD`);
  need(/^\d+$/.test(String(accepts.amount)), `amount is not an atomic amount: ${accepts.amount}`);
  need(
    accepts.amount === sellerHealth.price,
    `quoted ${accepts.amount} but health says ${sellerHealth.price}`,
  );
  need(
    accepts.payTo === sellerHealth.payTo,
    `quoted payTo ${accepts.payTo} but health says ${sellerHealth.payTo}`,
  );
  need(
    accepts.network === sellerHealth.network,
    `quoted ${accepts.network}, health says ${sellerHealth.network}`,
  );
  const url = quote.resource?.url ?? accepts.resource;
  need(url === args.resource, `the quote names ${url}, expected ${args.resource}`);
  return `${accepts.amount} atomic CCD to ${accepts.payTo} on ${accepts.network}`;
});

await check('Guard itself carries a valid badge', async () => {
  const res = await request(`${args.sellerUrl}/badge`);
  need(res.status === 200, `status ${res.status}: ${res.text.slice(0, 200)}`);
  need(res.json?.valid === true, `badge read says not valid: ${res.text.slice(0, 300)}`);
  return `token ${res.json.subject?.tokenId ?? 'unknown'}, badge ${res.json.badge ?? 'unknown'}, wallet ${res.json.payTo ?? 'unknown'}`;
});

await check('an unbadged payer is refused with 403 and no settlement', async () => {
  const payload = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      scheme: 'exact',
      network: sellerHealth?.network,
      payload: { sender: payer },
    }),
  ).toString('base64');
  const res = await request(`${args.sellerUrl}/guard/review?topic=public-check`, {
    headers: { 'PAYMENT-SIGNATURE': payload },
  });
  need(res.status === 403, `status ${res.status}, expected 403: ${res.text.slice(0, 200)}`);
  need(
    res.json?.error === 'verified_badge_required',
    `error ${res.json?.error}, expected verified_badge_required`,
  );
  need(
    res.json.payer === payer,
    `refusal names ${res.json.payer}, expected the payer it was shown`,
  );
  need(
    !res.headers.get('payment-response'),
    'a refusal carried a PAYMENT-RESPONSE header, so something settled',
  );
  return `verified_badge_required for ${payer}`;
});

await check('the facilitator publishes the kind it settles', async () => {
  const res = await request(`${args.facilitatorUrl}/supported`);
  need(res.status === 200, `status ${res.status}: ${res.text.slice(0, 200)}`);
  const kinds = res.json?.kinds ?? [];
  need(Array.isArray(kinds) && kinds.length > 0, 'no kinds published');
  const kind = kinds.find((k) => k.scheme === 'exact' && k.network === sellerHealth?.network);
  need(kind, `no exact kind for ${sellerHealth?.network}: ${JSON.stringify(kinds).slice(0, 300)}`);
  return `exact on ${kind.network}`;
});

await check('the facilitator reports its fee bound', async () => {
  const res = await request(`${args.facilitatorUrl}/health`);
  need(res.status === 200, `status ${res.status}: ${res.text.slice(0, 200)}`);
  facilitatorHealth = res.json;
  const fees = facilitatorHealth?.fees;
  need(fees, `health publishes no fees: ${res.text.slice(0, 300)}`);
  need(
    /^\d+$/.test(String(fees.maxEnergyPerSettlement)),
    `maxEnergyPerSettlement ${fees.maxEnergyPerSettlement}`,
  );
  need(BigInt(fees.maxEnergyPerSettlement) > 0n, 'the per-settlement ceiling is zero');
  need(/^\d+$/.test(String(fees.budgetEnergy)), `budgetEnergy ${fees.budgetEnergy}`);
  need(
    BigInt(fees.budgetEnergy) >= BigInt(fees.maxEnergyPerSettlement),
    'the window budget is smaller than one settlement',
  );
  return `${fees.maxEnergyPerSettlement} NRG per settlement, ${fees.budgetEnergy} NRG per ${Math.round(fees.windowMs / 60000)}min, ${fees.spentEnergy} spent`;
});

const failed = results.filter((r) => !r.ok);
for (const r of results)
  console.log(`${r.ok ? 'ok  ' : 'FAIL'}  ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) process.exit(1);
