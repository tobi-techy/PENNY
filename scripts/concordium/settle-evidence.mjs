#!/usr/bin/env node
// Capture the evidence for one real x402 settlement on Concordium testnet.
//
// A transaction hash alone does not show that CCD moved, and a 200 alone does
// not show who was paid. So this runs both halves in order and reads gRPC
// account state around them:
//
//   payer (credential 1) pays Guard            -> settled, balances move
//   control (credential 2) tries the same URL  -> refused, balances unchanged
//
// The payer and the control are two accounts from the same verified identity,
// and the difference between them is the whole point: the control holds CCD for
// the price but carries no agent token, so the seller's badge check refuses it
// before any payment is processed. Neither account is Guard's, and neither is
// the sponsor, so the transfer moves CCD from one person's account to another's.
//
// Runs on Node: it imports the payment client, which needs web-sdk 12.
//
//   node scripts/concordium/settle-evidence.mjs [--url http://localhost:4020/guard/review]
//   node scripts/concordium/settle-evidence.mjs --record-press <key> <capture.json>
//
// Writes docs/x402-settlement-evidence.json (public facts only) and prints a
// markdown block to paste into the docs.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { balance } from './register.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const PAY_CLI = join(REPO, 'services/x402/src/pay.mjs');
const ACCOUNTS = join(REPO, 'config/concordium-testnet-accounts.json');
const OUT = join(REPO, 'docs/x402-settlement-evidence.json');

// The press records in this file are not produced here: they come from runs of the
// engine's press route, `guardPress` on the trust-surface tree and `mergedPress` on the
// merged downstream tree. Read them before anything pays, so a file this run cannot
// parse — conflict markers from a merge included — stops it with nothing spent, and
// attach every one below so a capture never drops a record it did not write.
const carriedPresses = (() => {
  try {
    const existing = JSON.parse(readFileSync(OUT, 'utf8'));
    return Object.fromEntries(Object.entries(existing).filter(([key]) => key.endsWith('Press')));
  } catch (e) {
    // A missing file is a first run, which has nothing to carry.
    if (e.code === 'ENOENT') return {};
    throw e;
  }
})();

const args = process.argv.slice(2);
const urlFlag = args.indexOf('--url');
const recordFlag = args.indexOf('--record-press');
// The first press written by this script took its name from the flag, and one doc
// cites that exact command; keep it as the alias for the `mainPress` key.
const legacyRecordFlag = args.indexOf('--record-main-press');
const url = urlFlag >= 0 ? args[urlFlag + 1] : 'http://localhost:4020/guard/review?topic=acme-ltd';
const origin = new URL(url).origin;

if (!existsSync(ACCOUNTS)) throw new Error(`missing ${ACCOUNTS}; run provision-testnet.mjs first`);
const accounts = JSON.parse(readFileSync(ACCOUNTS, 'utf8'));
const sponsor = accounts.accounts.sponsor.address;
const payer = accounts.accounts.payer.address;
const control = accounts.accounts.control.address;

const explorerTx = (h) => `https://ccdexplorer.io/testnet/transaction/${h}`;
const explorerAccount = (a) => `https://ccdexplorer.io/testnet/account/${a}`;

async function runPayment(credential) {
  const child = spawn(process.execPath, [PAY_CLI, url, '--json'], {
    env: {
      ...process.env,
      PENNY_X402_PAYER_CREDENTIAL: String(credential),
      PENNY_X402_PAYER: credential === 1 ? payer : credential === 2 ? control : sponsor,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const code = await new Promise((r) => child.on('close', r));
  let parsed = null;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error(`payment output was not JSON (exit ${code}): ${stdout.slice(0, 400)}`);
  }
  parsed.exitCode = code;
  parsed.stderr = stderr.trim().split('\n').slice(-6);
  return parsed;
}

const health = await (await fetch(`${origin}/health`)).json();
const payee = health.payTo;

console.log(`seller ${origin}`);
console.log(`payTo ${payee} price ${health.price} atomic CCD`);
console.log(`sponsor ${sponsor}  payer ${payer}  control ${control}`);

const addresses = { sponsor, payer, payee, control };

/**
 * A balance that could not be read must never be recorded as zero: `balance()`
 * answers 0n for an account it cannot fetch, which a refusal check would read as
 * "nothing moved". Three attempts, then fail the run.
 */
async function strictBalance(address) {
  for (let attempt = 1; ; attempt++) {
    const value = await balance(address);
    if (value > 0n) return String(value);
    if (attempt === 3) throw new Error(`could not read a balance for ${address}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

const readAll = async () =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(addresses).map(async ([role, address]) => [
        role,
        await strictBalance(address),
      ]),
    ),
  );

const PROXY = process.env.PENNY_WALLET_PROXY ?? 'https://wallet-proxy.testnet.concordium.com';

/**
 * One account transaction from the wallet proxy: the only reader here that reports a
 * block height, and it reports the sponsor's charge from the same summary the
 * finalized receipt carries.
 */
async function chainEntry(address, hash) {
  const res = await fetch(`${PROXY}/v0/accTransactions/${address}?limit=20&order=descending`);
  if (!res.ok) throw new Error(`chain read for ${address} answered HTTP ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.transactions)) {
    throw new Error(`chain read for ${address} carried no transaction list`);
  }
  const entry = body.transactions.find(
    (t) => typeof t?.transactionHash === 'string' && t.transactionHash === hash,
  );
  if (!entry) throw new Error(`${hash} is not among ${address}'s newest transactions`);
  if (typeof entry.blockHash !== 'string' || entry.details?.transferAmount == null) {
    throw new Error(`${hash} is present for ${address} but not as a finalized transfer`);
  }
  return entry;
}

/**
 * The capture is operator input, so every field the record is built from is checked
 * here: a capture missing its checkout or its badge would otherwise write a provenance
 * hole into the evidence file.
 */
function assertCapture(capture) {
  const fail = (what) => {
    throw new Error(`capture is not a press capture: ${what} is missing or malformed`);
  };
  const isString = (v) => typeof v === 'string' && v.trim() !== '';
  if (typeof capture !== 'object' || capture === null) fail('the object');
  for (const key of ['ranAt', 'checkout', 'base', 'whyFix']) if (!isString(capture[key])) fail(key);
  for (const key of ['checkout', 'base']) {
    if (!/^[0-9a-f]{40}$/.test(capture[key])) fail(`${key} (not a commit sha)`);
  }
  if (Number.isNaN(Date.parse(capture.ranAt))) fail('ranAt (not a timestamp)');
  if (!Number.isInteger(capture.exitCode)) fail('exitCode');
  if (!isString(capture.badge?.token) || !isString(capture.badge?.state)) {
    fail('badge.token or badge.state');
  }
  if (!isString(capture.badge?.wallet)) fail('badge.wallet');
  if (!Array.isArray(capture.lines) || !capture.lines.every((l) => typeof l === 'string')) {
    fail('lines');
  }
  for (const key of ['what', 'stoodInFor']) {
    if (capture[key] !== undefined && !isString(capture[key])) fail(`${key} (present but blank)`);
  }
}

/** The keys a press record may sit under: every one ends in `Press`, as carriedPresses expects. */
function assertPressKey(key) {
  if (!/^[a-z][A-Za-z]*Press$/.test(key)) {
    throw new Error(
      `press key "${key}" must look like rehearsalPress or mainPress, not arbitrary text`,
    );
  }
}

/** "0.5 CCD" -> 500000n, and null for anything else, so a paid line cannot be skipped. */
function ccdToAtomic(line) {
  const match = /^([0-9]+(?:\.[0-9]{1,6})?) CCD$/.exec(line.trim());
  if (!match) return null;
  const [whole, fraction = ''] = match[1].split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
}

/**
 * Record a press that already ran, from the lines it printed and the chain.
 *
 * This is the only way a press record is written: the run happens through the engine's
 * press route, and the capture it leaves is what the record is built from, so nothing
 * here pays and no other record is touched. The file keeps every key it already has,
 * which matters because a re-capture of the settlement would restate a press that was
 * reported at a different block.
 *
 * Write, then format: `bunx biome format --write docs/x402-settlement-evidence.json`.
 * JSON.stringify expands short arrays that the repo's formatter inlines, and the CI
 * check job runs that formatter.
 */
async function recordPress(key, capturePath) {
  assertPressKey(key);
  const capture = JSON.parse(readFileSync(capturePath, 'utf8'));
  assertCapture(capture);
  const printed = (prefix) =>
    capture.lines
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length)
      .trim() ?? '';
  const settlement = printed('card settlement:');
  if (!/^[0-9a-f]{64}$/.test(settlement)) {
    throw new Error(`capture carries no settlement hash: "${settlement}"`);
  }
  const pressOutcome = JSON.parse(printed('payer outcome:') || 'null');
  if (pressOutcome?.txHash !== settlement) {
    throw new Error(`the press reported ${pressOutcome?.txHash}, the card printed ${settlement}`);
  }

  const fromPayer = await chainEntry(payer, settlement);
  const fromPayee = await chainEntry(payee, settlement).catch(() => null);
  const status = {
    amount: fromPayer.details?.transferAmount ?? null,
    cost: fromPayer.cost ?? null,
    outcome: fromPayer.details?.outcome ?? null,
    sender: fromPayer.details?.transferSource ?? null,
    status: fromPayer.blockHash ? 'finalized' : null,
    to: fromPayer.details?.transferDestination ?? null,
    blockHash: fromPayer.blockHash ?? null,
    sponsor: fromPayer.sponsor?.sponsor ?? null,
    sponsorCost: fromPayer.sponsor?.cost ?? null,
    energyCost: fromPayer.energy != null ? String(fromPayer.energy) : null,
  };

  const paidLine = printed('card paid line:');
  const paidAtomic = ccdToAtomic(paidLine);
  const chainAmount = /^[0-9]+$/.test(status.amount ?? '') ? BigInt(status.amount) : null;

  const balancesAfter = await readAll();
  const record = {
    what:
      capture.what ??
      `The approve press on the shipped tree: ${capture.checkout} (main ${capture.base} plus the signer-shape fix that press depends on). apps/engine/scripts/x402-live-press.ts drew the card, the press ran the shipping handler, the quote came over HTTP from a seller started from that tree, the engine spawned services/x402/src/pay.mjs, which read the payee's badge, signed a sponsored transfer and settled.`,
    stoodInFor:
      capture.stoodInFor ??
      `Everything off the payment path, as in guardPress and mergedPress: the message transport was an in-memory port instead of the deployed transport, the database was in-process PGlite instead of Postgres, and FakeChain, FakeInvest, FakeMarket and FakeEmbedder stood in for the chain, market and embedding ports. The quote, the registry badge read, the payer child and the settlement were real.`,
    ranAt: capture.ranAt,
    checkout: capture.checkout,
    baseCheckout: capture.base,
    whyNotJustBase: capture.whyFix,
    transaction: settlement,
    explorer: explorerTx(settlement),
    blockHeight: fromPayer.blockHeight ?? null,
    blockTime:
      fromPayer.blockTime != null ? new Date(fromPayer.blockTime * 1000).toISOString() : null,
    submissionStatus: status,
    sellerAtPress: {
      origin,
      payTo: health.payTo,
      priceAtomic: health.price,
      readAt: new Date().toISOString(),
      note: 'read from the running seller while the press record was assembled; the transfer below names the same payee',
    },
    payeeBadge: capture.badge,
    card: {
      result: printed('card result:'),
      paid: paidLine,
      paidAtomic: paidAtomic === null ? null : String(paidAtomic),
      settlement,
      states: ['ready', 'approving', 'done'],
      statesSource:
        'ready, approving, done come from the press handler and the card repository (apps/engine/src/cards/actions.ts); this run proves the last of them, because the harness asserts row.state === "done" and the printed result line is the done title. The mid-press state is not printed by any surface.',
    },
    balancesAfter,
    pressLines: capture.lines,
    pressExitCode: capture.exitCode,
    payeeSawSettlement: Boolean(fromPayee),
  };
  record.checks = {
    finalized: status.status === 'finalized' && status.outcome === 'success',
    payerChargedThePrice: status.amount === health.price && status.cost === '0',
    payerIsNotPayee: status.sender === payer && status.to !== payer,
    paidTheSellerItQuoted: status.to === health.payTo,
    sponsorPaidTheFee:
      status.sponsor === sponsor && BigInt(status.sponsorCost ?? 0) > 0n && status.cost === '0',
    cardMatchesChain:
      paidAtomic !== null &&
      chainAmount !== null &&
      paidAtomic === chainAmount &&
      pressOutcome?.payee === status.to,
    payeeHasTheTransaction: fromPayee !== null,
    pressSucceeded: capture.exitCode === 0 && pressOutcome?.status === 'settled',
  };
  const failed = Object.entries(record.checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);
  if (failed.length) throw new Error(`refusing to record a press that fails: ${failed.join(', ')}`);

  const doc = JSON.parse(readFileSync(OUT, 'utf8'));
  if (typeof doc[key] === 'object' && doc[key] !== null) {
    throw new Error(
      `${key} already records ${doc[key].transaction}; a second press goes under a new key, never over an old record`,
    );
  }
  doc[key] = record;
  writeFileSync(OUT, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`recorded ${key} ${settlement} at block ${record.blockHeight}`);
  console.log('checks', record.checks);
  return record;
}

if (recordFlag >= 0 || legacyRecordFlag >= 0) {
  const key = recordFlag >= 0 ? args[recordFlag + 1] : 'mainPress';
  const capturePath = recordFlag >= 0 ? args[recordFlag + 2] : args[legacyRecordFlag + 1];
  if (!key)
    throw new Error('--record-press needs a key, as in --record-press rehearsalPress <capture>');
  if (!capturePath) throw new Error('--record-press needs the capture file the press left');
  await recordPress(key, capturePath);
  process.exit(0);
}

const before = await readAll();
console.log('balances before', before);

console.log('\n--- payer pays (credential 1) ---');
const paid = await runPayment(1);
console.log(JSON.stringify(paid, null, 2));

const afterPaid = await readAll();

console.log('\n--- unbadged control tries the same URL (credential 2) ---');
const refused = await runPayment(2);
console.log(JSON.stringify(refused, null, 2));

const afterRefused = await readAll();

const delta = (a, b) => String(BigInt(b) - BigInt(a));
const evidence = {
  capturedAt: new Date().toISOString(),
  network: 'testnet',
  chainId: accounts.chainId,
  networkId: paid.network,
  seller: {
    origin,
    payTo: payee,
    priceAtomic: health.price,
    payToSource: 'seller /health, resolved from the CIS-8004 agentWallet of Guard\u2019s token',
  },
  accounts: {
    sponsor: {
      address: sponsor,
      explorer: explorerAccount(sponsor),
      role: 'facilitator fee sponsor; never the payer or the payee',
    },
    payer: {
      address: payer,
      explorer: explorerAccount(payer),
      role: 'pays; owns the buyer agent token',
    },
    payee: {
      address: payee,
      explorer: explorerAccount(payee),
      role: 'Guard\u2019s registry wallet',
    },
    control: {
      address: control,
      explorer: explorerAccount(control),
      role: 'funded, no agent token: the badge gate must refuse it',
    },
  },
  settlement: {
    httpStatus: paid.httpStatus,
    settled: paid.settled,
    transaction: paid.transaction,
    explorer: paid.explorerUrl ?? (paid.transaction ? explorerTx(paid.transaction) : null),
    amountAtomic: paid.amountAtomic,
    asset: paid.asset,
    payer: paid.payer,
    payee: paid.payee,
    payerCredential: paid.payerCredential,
    response: paid.response,
    exitCode: paid.exitCode,
    receipt: paid.receipt,
  },
  balances: {
    before,
    afterSettlement: afterPaid,
    afterRefusal: afterRefused,
    settlementDelta: Object.fromEntries(
      Object.keys(addresses).map((role) => [role, delta(before[role], afterPaid[role])]),
    ),
    refusalDelta: Object.fromEntries(
      Object.keys(addresses).map((role) => [role, delta(afterPaid[role], afterRefused[role])]),
    ),
  },
  refusal: {
    payer: refused.payer,
    httpStatus: refused.httpStatus,
    settled: refused.settled,
    transaction: refused.transaction ?? null,
    error: refused.error,
    response: refused.response,
    exitCode: refused.exitCode,
  },
  checks: {},
};

const d = evidence.balances.settlementDelta;
evidence.checks.payerDebited = d.payer === `-${evidence.settlement.amountAtomic}`;
evidence.checks.payeeCredited = d.payee === evidence.settlement.amountAtomic;
evidence.checks.sponsorPaidFee = BigInt(d.sponsor) < 0n;
evidence.checks.payerIsNotPayee = evidence.settlement.payer !== evidence.settlement.payee;
evidence.checks.payerIsNotSponsor = evidence.settlement.payer !== sponsor;
evidence.checks.settled = evidence.settlement.settled === true;
const fee = evidence.settlement.receipt;
evidence.checks.payerPaidNoFee =
  fee?.senderCost === '0' && fee?.sender === evidence.settlement.payer;
evidence.checks.sponsorChargedOnChain =
  fee?.sponsor === sponsor && Boolean(fee?.sponsorCost) && `-${fee.sponsorCost}` === d.sponsor;
// The child reports `settled: null` for any request it signed that came back without a
// settlement header, because it cannot tell a rejected payload from a silent settlement.
// A refusal is therefore the seller's own 403 plus no transaction hash; the balances
// below are what show the control account was charged nothing.
evidence.checks.refusalRefused =
  evidence.refusal.httpStatus === 403 &&
  evidence.refusal.settled !== true &&
  evidence.refusal.transaction === null;
const r = evidence.balances.refusalDelta;
evidence.checks.refusalMovedNothing = Object.values(r).every((v) => v === '0');

Object.assign(evidence, carriedPresses);

writeFileSync(OUT, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`\nwrote ${OUT}`);
console.log('checks', evidence.checks);

// Atomic CCD has six decimals; formatting it by dividing by 1e6 would round a
// balance at the seventh digit and misreport the sponsor's exact charge.
function formatCcd(atomic) {
  const digits = String(atomic ?? '');
  if (!/^\d+$/.test(digits)) return digits;
  const whole = digits.slice(0, -6).replace(/^0+(?=\d)/, '') || '0';
  const fraction = digits.slice(-6).padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

const markdown = `
### Settlement, read from chain state

- request: \`GET ${new URL(url).pathname}${new URL(url).search}\` -> HTTP ${evidence.settlement.httpStatus}, settled ${evidence.settlement.settled}
- transaction: ${evidence.settlement.explorer}
- price: ${evidence.settlement.amountAtomic} atomic CCD (${formatCcd(evidence.settlement.amountAtomic)} CCD)
- payer (credential ${evidence.settlement.payerCredential}): ${explorerAccount(evidence.settlement.payer)}
- payee (Guard's registry wallet): ${explorerAccount(evidence.settlement.payee)}

| account | before | after payment | after refusal | change |
| --- | --- | --- | --- | --- |
| payer | ${before.payer} | ${afterPaid.payer} | ${afterRefused.payer} | ${d.payer} |
| payee | ${before.payee} | ${afterPaid.payee} | ${afterRefused.payee} | ${d.payee} |
| sponsor (fee) | ${before.sponsor} | ${afterPaid.sponsor} | ${afterRefused.sponsor} | ${d.sponsor} |
| unbadged control | ${before.control} | ${afterPaid.control} | ${afterRefused.control} | ${r.control} |

The transaction itself isolates the fee: its finalized summary records the sender's cost as ${fee?.senderCost} and a sponsor charge of ${fee?.sponsorCost} atomic CCD paid by ${fee?.sponsor}, which matches the sponsor's balance change to the atomic unit. That is what makes the payer's "no CCD for gas" claim checkable rather than asserted: its balance fell by exactly the price, and the sponsor's fall is a network fee, not a payment.

The unbadged control account, funded and holding the same credential family, was refused with HTTP ${evidence.refusal.httpStatus} \`${evidence.refusal.response?.error ?? ''}\` and none of the four balances moved, so the refusal cost it nothing.
`;
console.log(markdown);
process.exitCode = Object.values(evidence.checks).every(Boolean) ? 0 : 1;
