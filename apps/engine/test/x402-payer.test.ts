import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnvSchema } from '../src/env.ts';
import { createLogger } from '../src/lib/logger.ts';
import {
  childEnvFor,
  INHERITED_ENV,
  PAYER_ENV,
  type PayerDeps,
  PRESS_ENV,
  parsePayerJson,
  type SpawnFn,
  settlementOf,
  settlementOfText,
  X402Payer,
} from '../src/x402/payer.ts';

type Run = {
  stdout?: string;
  stderr?: string;
  code?: number | null;
  /** Never closes on its own, so only the timeout can end it. */
  hang?: boolean;
};

type Call = { command: string; args: string[]; env: Record<string, string> };

/**
 * A stand-in for node: it reports what it was asked to run, then either closes
 * with a scripted result or waits to be killed. Nothing here talks to a network
 * or holds a key.
 */
function fakeSpawn(run: Run) {
  const calls: Call[] = [];
  let kills = 0;
  const spawnFn = ((command: string, args: string[], options: { env: Record<string, string> }) => {
    calls.push({ command, args, env: options.env });
    const close: ((code: number | null) => void)[] = [];
    const fail: ((e: Error) => void)[] = [];
    const child = {
      stdout: {
        on: (_event: 'data', cb: (chunk: unknown) => void) => {
          if (run.stdout) queueMicrotask(() => cb(run.stdout));
        },
      },
      stderr: {
        on: (_event: 'data', cb: (chunk: unknown) => void) => {
          if (run.stderr) queueMicrotask(() => cb(run.stderr));
        },
      },
      on: (event: string, cb: unknown) => {
        if (event === 'close') close.push(cb as (code: number | null) => void);
        if (event === 'error') fail.push(cb as (e: Error) => void);
      },
      kill: () => {
        kills += 1;
        setTimeout(() => close.forEach((cb) => void cb(null)), 0);
      },
    };
    // A macrotask, so the output the child wrote reaches its listeners first.
    if (!run.hang) setTimeout(() => close.forEach((cb) => void cb(run.code ?? 0)), 0);
    return child;
  }) as unknown as SpawnFn;
  return { spawnFn, calls, kills: () => kills };
}

/** A payer with a seed file and a script on disk, so only the spawn is fake. */
function deps(over: Partial<PayerDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'payer-'));
  const scriptPath = join(dir, 'pay.mjs');
  const seedPath = join(dir, 'payer.seed');
  writeFileSync(scriptPath, '// stand-in for services/x402/src/pay.mjs\n');
  writeFileSync(seedPath, 'a phrase the engine never reads\n');
  return {
    scriptPath,
    seedPath,
    credential: '0',
    maxAtomic: '500000',
    network: 'testnet',
    dryRun: '0',
    live: '1',
    env: { PATH: '/usr/bin', HOME: '/home/user', SPECTRUM_WEBHOOK_SECRET: 'never-passed' },
    log: createLogger('silent'),
    ...over,
  } satisfies PayerDeps;
}

const URL = 'https://guard.test/guard/review?topic=acme-ltd';
const TX = 'd'.repeat(64);
const SETTLED = {
  settled: true,
  transaction: TX,
  explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
  price: '0.25',
  payee: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
};
/**
 * What `services/x402/src/pay.mjs` prints on a settled payment once it stamps the
 * account and amount it signed for. These two lines are what makes a settlement
 * checkable, so every settled case below uses them.
 */
const SETTLED_STAMPED = [
  '[12:00:01] paying as 4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe',
  '[12:00:01] per-payment cap 250000 atomic CCD',
  `[12:00:02] settled: yes tx ${TX}`,
  '[12:00:02] payee: 3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
  '[12:00:02] amount: 250000',
  `[12:00:02] explorer: https://ccdexplorer.io/testnet/transaction/${TX}`,
  '{"verdict":"pass"}',
].join('\n');

/**
 * The same settlement as `pay.mjs` actually prints it at `services/x402/src/pay.mjs:283`,
 * `payee=` and `amount=` with an `=` and with a receipt line between them and the
 * decision. A separator the engine does not accept reads as "the payer never said
 * which account it paid", which turns every settled press into "Couldn't confirm
 * that payment" on camera.
 */
const SETTLED_EQUALS = [
  '[12:00:01] paying as 4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe',
  '[12:00:01] per-payment cap 250000 atomic CCD',
  '[12:00:02] HTTP 200',
  `[12:00:02] settled: yes tx ${TX}`,
  '[12:00:02] receipt: payer cost 0, fee 5380604 paid by 3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9',
  '[12:00:02] payee=3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
  '[12:00:02] amount=250000',
  '[12:00:02] payee badge: Verified by Concordium',
  '{"verdict":"pass"}',
].join('\n');

/** What `services/x402/src/pay.mjs` printed before those stamps existed. */
const SETTLED_LINES = [
  '[12:00:01] paying as 3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
  '[12:00:01] per-payment cap 250000 atomic CCD',
  `[12:00:02] settled: yes tx ${TX}`,
  `[12:00:02] explorer: https://ccdexplorer.io/testnet/transaction/${TX}`,
  '{"verdict":"pass"}',
].join('\n');

describe('x402 payer: it spends nothing unless a settled payment comes back', () => {
  test('a settled payment reports the receipt the payer handed back', async () => {
    const f = fakeSpawn({ stdout: `paying…\n${JSON.stringify(SETTLED)}\n`, code: 0 });
    const payer = new X402Payer(deps({ spawn: f.spawnFn }));
    const r = await payer.pay({ url: URL, amountAtomic: '250000' });

    expect(r).toEqual({
      status: 'settled',
      price: '0.25',
      payee: SETTLED.payee,
      txHash: SETTLED.transaction,
      explorerUrl: SETTLED.explorerUrl,
    });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.command).toBe('node');
    expect(f.calls[0]?.args.slice(1)).toEqual([URL, '--json']);
  });

  test('the human lines the payer prints today are read as a settlement', async () => {
    const f = fakeSpawn({ stdout: SETTLED_LINES, code: 0 });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('settled');
    if (r.status !== 'settled') throw new Error('unreachable');
    expect(r.txHash).toBe(TX);
    expect(r.explorerUrl).toBe(`https://ccdexplorer.io/testnet/transaction/${TX}`);
    expect(r.price).toBe('0.25');
  });

  test('the child is capped at the amount the person approved, not the global ceiling', async () => {
    const f = fakeSpawn({ stdout: SETTLED_LINES, code: 0 });
    const d = deps({ spawn: f.spawnFn });
    await new X402Payer(d).pay({ url: URL, amountAtomic: '250000' });

    const env = f.calls[0]?.env ?? {};
    expect(env.PENNY_CONCORDIUM_SEED).toBe(d.seedPath ?? '');
    expect(env.PENNY_X402_NETWORK).toBe('testnet');
    expect(env.PENNY_X402_MAX_PER_PAYMENT).toBe('250000');
    expect(env.PENNY_X402_PAYER_CREDENTIAL).toBe('0');
    expect(env.PATH).toBe('/usr/bin');
    // Nothing else leaks through, whatever the engine's env holds.
    expect(env.SPECTRUM_WEBHOOK_SECRET).toBeUndefined();
  });

  test('a quote above the ceiling is refused before the payer runs', async () => {
    const f = fakeSpawn({ stdout: SETTLED_LINES });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '5000000',
    });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toContain('over the');
    expect(f.calls).toHaveLength(0);
  });

  test('a card with no amount, or a zero, pays nothing and never falls back to the ceiling', async () => {
    for (const amountAtomic of ['', '0', '00', '2.5', 'abc']) {
      const f = fakeSpawn({ stdout: SETTLED_LINES });
      const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({ url: URL, amountAtomic });
      expect(r.status).toBe('refused');
      expect(f.calls).toHaveLength(0);
    }
  });

  test('a settlement is only called settled when the receipt names the account the card named', async () => {
    const cardPayee = '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT';

    // The account the card named, stamped by the payer: this is the receipt.
    const ok = fakeSpawn({ stdout: SETTLED_STAMPED, code: 0 });
    const settled = await new X402Payer(deps({ spawn: ok.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: cardPayee,
    });
    expect(settled.status).toBe('settled');
    if (settled.status !== 'settled') throw new Error('unreachable');
    expect(settled.payee).toBe(cardPayee);
    expect(settled.price).toBe('0.25');
    // The child is told which payee this press may settle to, so it can refuse
    // before signing rather than let the engine discover it after the fact.
    expect(ok.calls[0]?.env.PENNY_X402_EXPECT_PAYEE).toBe(cardPayee);

    // A payer that settles to another account is not this payment.
    const moved = fakeSpawn({
      stdout: SETTLED_STAMPED.replace(
        `payee: ${cardPayee}`,
        'payee: 4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM',
      ),
      code: 0,
    });
    const other = await new X402Payer(deps({ spawn: moved.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: cardPayee,
    });
    expect(other.status).toBe('unknown');
    if (other.status !== 'unknown') throw new Error('unreachable');
    expect(other.reason).toContain('different account');

    // A payer that reports no payee at all cannot be checked, so it is not a
    // receipt either: an unverifiable settlement is `unknown`, never `settled`.
    const silent = fakeSpawn({ stdout: SETTLED_LINES, code: 0 });
    const unchecked = await new X402Payer(deps({ spawn: silent.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: cardPayee,
    });
    expect(unchecked.status).toBe('unknown');
    if (unchecked.status !== 'unknown') throw new Error('unreachable');
    expect(unchecked.reason).toContain('without saying which account');

    // A payee in the JSON report counts too, for a child that grows one.
    const json = fakeSpawn({
      stdout: `[12:00:02] settled: yes tx ${TX}\n${JSON.stringify({ ...SETTLED, payee: '3someoneelse' })}\n`,
      code: 0,
    });
    const m = await new X402Payer(deps({ spawn: json.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: cardPayee,
    });
    expect(m.status).toBe('unknown');
    if (m.status !== 'unknown') throw new Error('unreachable');
    expect(m.reason).toContain('different account');
  });

  test('the stamps the child really prints, with an `=`, are read as the receipt', async () => {
    const cardPayee = '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT';
    const f = fakeSpawn({ stdout: SETTLED_EQUALS, code: 0 });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: cardPayee,
    });
    expect(r.status).toBe('settled');
    if (r.status !== 'settled') throw new Error('unreachable');
    expect(r.payee).toBe(cardPayee);
    expect(r.price).toBe('0.25');
    expect(r.txHash).toBe(TX);

    // The same lines with `:` still read, so a hand-run of the child is not a
    // different outcome from the engine's own press.
    const colon = fakeSpawn({
      stdout: SETTLED_EQUALS.replace('payee=', 'payee: ').replace('amount=', 'amount: '),
      code: 0,
    });
    const c = await new X402Payer(deps({ spawn: colon.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: cardPayee,
    });
    expect(c.status).toBe('settled');
    if (c.status !== 'settled') throw new Error('unreachable');
    expect(c.payee).toBe(cardPayee);
  });

  test('a settlement for more than the card named is unknown, not a receipt', async () => {
    const f = fakeSpawn({
      stdout: SETTLED_STAMPED.replace('amount: 250000', 'amount: 400000'),
      code: 0,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
    });
    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('more than the');
  });

  test('a child that refuses a moved payee before signing is a refusal, not an unknown', async () => {
    const f = fakeSpawn({
      stdout: '[12:00:02] settled: no\n[12:00:02] reason: payee_changed\n',
      code: 3,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
    });
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toBe('payee_changed');

    // The same exit code with a transaction in it is not a refusal: money moved.
    const bad = fakeSpawn({ stdout: `[12:00:02] settled: no tx ${TX}\n`, code: 3 });
    const u = await new X402Payer(deps({ spawn: bad.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });
    expect(u.status).toBe('unknown');
  });

  test('a refusal that carries a transaction is unknown, not refused', async () => {
    const f = fakeSpawn({
      stdout: `[12:00:02] settled: no tx ${TX}\n[12:00:02] reason: facilitator said no\n`,
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('check the chain');
  });

  test('a URL that is not a web address is refused before the payer runs', async () => {
    const f = fakeSpawn({ stdout: SETTLED_LINES });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: 'file:///etc/passwd',
      amountAtomic: '250000',
    });

    expect(r.status).toBe('refused');
    expect(f.calls).toHaveLength(0);
  });

  test('a settlement with no receipt is not reported as paid', async () => {
    const f = fakeSpawn({ stdout: '[12:00:02] settled: yes\n', code: 0 });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('no receipt');
  });

  test("a refused payment surfaces the facilitator's own reason", async () => {
    const f = fakeSpawn({
      stdout: '[12:00:02] settled: no\n[12:00:02] reason: insufficient funds in payer account\n',
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toBe('insufficient funds in payer account');
  });

  test('a JSON refusal is still a refusal', async () => {
    const f = fakeSpawn({
      stdout: `${JSON.stringify({ settled: false, errorReason: 'insufficient funds in payer account' })}\n`,
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toBe('insufficient funds in payer account');
  });

  test('a payment signed before the request failed is unknown, not a refusal', async () => {
    // What pay.mjs prints when the request throws after the scheme signed: the
    // seller may have taken the payment, so calling it a refusal would invite a
    // second one.
    const f = fakeSpawn({
      stdout: `${JSON.stringify({
        ok: false,
        settled: null,
        unknown: true,
        error:
          'payment outcome unknown: the request failed after the payment was signed (socket hang up)',
      })}\n`,
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: SETTLED.payee,
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('the request failed after the payment was signed');
  });

  test('a payee refusal stamped after the signature is unknown, not a refusal to retry', async () => {
    // The gate that refuses a moved payee wraps the fetch the scheme signs with, so
    // it also sees the answer to the signed request. A refusal there came after the
    // payment went out, and calling it a refusal would invite a second one; only a
    // refusal before the first signature (exit 3) is a refusal.
    const f = fakeSpawn({
      stdout: `${JSON.stringify({
        ok: false,
        settled: null,
        unknown: true,
        payeeBadge: null,
        error:
          'payment outcome unknown: the request failed after the payment was signed (the seller asks for a different account than the card named)',
      })}\n`,
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: SETTLED.payee,
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('after the payment was signed');
  });

  test('the same payee refusal before the signature stays a refusal', async () => {
    const f = fakeSpawn({
      stdout: `${JSON.stringify({
        ok: false,
        error: 'the seller asks for a different account than the card named',
      })}\n`,
      code: 3,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: SETTLED.payee,
    });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toContain('different account than the card named');
  });

  test('a receipt with no transfer never reports the quoted price as paid', async () => {
    // What pay.mjs prints when the chain read comes back without a transfer: the
    // quote it read before paying stays in the report, because the card the person
    // pressed shows that price. It is never read as a payment: the card named a
    // payee, so a settlement that cannot name the account it paid is unconfirmed.
    const f = fakeSpawn({
      stdout: `${JSON.stringify({
        ok: true,
        settled: true,
        transaction: TX,
        explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
        amountAtomic: '250000',
        payee: SETTLED.payee,
        quoted: { amountAtomic: '250000', payee: SETTLED.payee },
        receipt: { error: 'unavailable' },
      })}\n`,
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: SETTLED.payee,
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('without saying which account it paid');
  });

  test('the receipt decides what was paid, not the quote beside it', async () => {
    const other = '3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9';
    const f = fakeSpawn({
      stdout: `${JSON.stringify({
        ok: true,
        settled: true,
        transaction: TX,
        explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
        amountAtomic: '250000',
        payee: SETTLED.payee,
        quoted: { amountAtomic: '250000', payee: SETTLED.payee },
        receipt: { transfer: { amount: '250000', to: other } },
      })}\n`,
      code: 0,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
      payTo: SETTLED.payee,
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('different account than the card named');
  });

  test('no settlement header is unknown, never "paid nothing"', async () => {
    // The engine always spawns the child with `--json`, where the notes go to stderr:
    // this is the whole of what a signed request answered without a receipt emits.
    const f = fakeSpawn({
      stdout: `${JSON.stringify({
        ok: true,
        httpStatus: 200,
        settled: null,
        unknown: true,
        transaction: null,
        error:
          'payment outcome unknown: the seller answered HTTP 200 with no settlement header after the payment was signed',
      })}\n`,
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('no settlement header after the payment was signed');
  });

  test('a payer that named its account and then died is unknown, with its last line', async () => {
    // The engine always spawns the child with `--json`, and in that mode the
    // scheme sends its stamped notes to stderr, so the marker is there and not on
    // stdout.
    const f = fakeSpawn({
      stderr:
        '[12:00:01] payer 4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe (credential 1, from config/concordium-testnet-accounts.json)\n[12:00:02] requesting http://localhost:4020/guard/review\nError: socket hang up\n',
      code: 2,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    // It named an account, so it may have signed before it died; the card must not
    // claim nothing moved.
    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toBe('Error: socket hang up');
  });

  test('a seed that cannot sign for the credential is refused naming it, not unknown', async () => {
    // The child resolves the account behind the credential before it prints the
    // account it signs as, so it died without reaching a signature.
    // Node's uncaught-throw form: a source pointer and the offending line above
    // the error itself, all of which the card must not show as the reason.
    const f = fakeSpawn({
      stderr:
        'file:///workspace/penny/services/x402/src/pay.mjs:112\n  const { signer, credential } = await loadSigner();\n                                        ^\n\nError: credential 1 has no known account; set PENNY_X402_PAYER or run the provisioning script\n    at accountForCredential (file:///shared.mjs:101:9)\n',
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn, credential: '1' })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toBe(
      'credential 1 has no known account; set PENNY_X402_PAYER or run the provisioning script',
    );
  });

  test('a coded error keeps its sentence when the code sits between the name and the colon', async () => {
    // Node prints `Error [ERR_MODULE_NOT_FOUND]: …` for a missing package, and the
    // sentence after the code is the only part worth putting on a card.
    const f = fakeSpawn({
      stderr:
        "node:internal/modules/esm/resolve:265\n    throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);\n    ^\n\nError [ERR_MODULE_NOT_FOUND]: Cannot find package '@concordium/common-sdk' imported from /srv/pay.mjs\n    at packageResolve (node:internal/modules/esm/resolve:265:9)\n",
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn, credential: '1' })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toBe(
      "Cannot find package '@concordium/common-sdk' imported from /srv/pay.mjs",
    );
  });

  test('a payer that never finishes is killed and reported as unknown', async () => {
    const f = fakeSpawn({ hang: true });
    const r = await new X402Payer(deps({ spawn: f.spawnFn, timeoutMs: 20 })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('unknown');
    if (r.status !== 'unknown') throw new Error('unreachable');
    expect(r.reason).toContain('took too long');
    expect(f.kills()).toBe(1);
  });

  test('a payer that cannot start reports it instead of throwing', async () => {
    const spawnFn = (() => {
      throw new Error('ENOENT');
    }) as unknown as SpawnFn;
    const r = await new X402Payer(deps({ spawn: spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toBe("the payer wouldn't start");
  });
});

describe('x402 payer: a build that may not spend never signs', () => {
  const cases: { name: string; over: Partial<PayerDeps>; names: string }[] = [
    { name: 'paying not enabled', over: { live: '0' }, names: 'X402_PAY=1' },
    { name: 'dry run left on', over: { dryRun: '1' }, names: 'DRY_RUN=0' },
    { name: 'mainnet build', over: { network: 'mainnet' }, names: 'testnet only' },
  ];

  for (const c of cases) {
    test(`${c.name}: refused, and the payer never runs`, async () => {
      const f = fakeSpawn({ stdout: SETTLED_LINES });
      const r = await new X402Payer(deps({ spawn: f.spawnFn, ...c.over })).pay({
        url: URL,
        amountAtomic: '250000',
      });

      expect(r.status).toBe('refused');
      if (r.status !== 'refused') throw new Error('unreachable');
      expect(r.reason).toContain(c.names);
      expect(f.calls).toHaveLength(0);
    });
  }

  test("the operator's credential reaches the child instead of a fixed 0", async () => {
    // `services/x402/src/shared.mjs` `loadSigner` derives its key at
    // `PENNY_X402_PAYER_CREDENTIAL`, so the index has to cross the boundary or the
    // child names one account and signs for another.
    const f = fakeSpawn({ stdout: SETTLED_LINES });
    await new X402Payer(deps({ spawn: f.spawnFn, credential: '1' })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.env.PENNY_X402_PAYER_CREDENTIAL).toBe('1');
  });

  test('a credential that is not a number is refused before the child runs', async () => {
    const f = fakeSpawn({ stdout: SETTLED_LINES });
    const d = deps({ spawn: f.spawnFn, credential: 'one' });
    const r = await new X402Payer(d).pay({ url: URL, amountAtomic: '250000' });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toContain('X402_PAYER_CREDENTIAL');
    expect(f.calls).toHaveLength(0);
  });

  test('an unset seed still names the setting, before the script is looked for', async () => {
    const f = fakeSpawn({ stdout: SETTLED_LINES });
    const d = deps({ spawn: f.spawnFn });
    const r = await new X402Payer({
      ...d,
      seedPath: join(d.scriptPath, '..', 'missing.seed'),
    }).pay({ url: URL, amountAtomic: '250000' });

    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toContain('X402_PAYER_SEED_PATH');
    expect(f.calls).toHaveLength(0);
  });
});

describe('reading the payer report', () => {
  test('the last JSON object on stdout wins, noise is skipped', () => {
    const out = [
      '{"note":"starting"}',
      'warning: retrying',
      '{"settled":true,"transaction":"abc"}',
    ].join('\n');
    expect(parsePayerJson(out)).toEqual({ settled: true, transaction: 'abc' });
    expect(parsePayerJson('nothing here')).toBeNull();
    expect(parsePayerJson('[1,2]')).toBeNull();
  });

  test('field names are tolerated, and amounts become CCD', () => {
    const s = settlementOf({
      success: true,
      txHash: 'ff',
      receiptUrl: 'https://explorer/tx/ff',
      payTo: 'acc',
      amountAtomic: '1500000',
    });
    expect(s).toEqual({
      settled: 'yes',
      txHash: 'ff',
      explorerUrl: 'https://explorer/tx/ff',
      price: '1.5',
      payee: 'acc',
      amountAtomic: '1500000',
      reason: null,
    });
  });

  test("the child's payee gate is a refusal with its reason, not an unknown", () => {
    const stdout = [
      '[20:11:02] payee_unbadged: 4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM is not a badged Concordium agent on testnet (state: invalid, reason: not in the registry)',
      '[20:11:02] settled: no tx (none)',
    ].join('\n');
    const r = settlementOfText(stdout);
    expect(r?.settled).toBe('no');
    expect(r?.txHash).toBeNull();
    expect(r?.reason).toContain('not a badged Concordium agent');
  });

  test('prose about a settlement is not a settlement', () => {
    expect(settlementOf({ message: 'settled: false' }).settled).toBe('unknown');
    expect(settlementOf({ status: 'ok' }).settled).toBe('unknown');
    expect(settlementOf({ errorReason: 'insufficient funds' }).settled).toBe('no');
    // A settlement with no tx is never treated as paid, whichever field says so.
    expect(settlementOf({ settled: true, price: '0.25' }).settled).toBe('yes');
  });

  test('only the lines the payer stamped count, and the body after them never does', () => {
    expect(
      settlementOfText(`[12:00:02] settled: yes tx ${TX}\n[12:00:02] explorer: https://x/${TX}`),
    ).toEqual({
      settled: 'yes',
      txHash: TX,
      explorerUrl: `https://x/${TX}`,
      price: null,
      payee: null,
      amountAtomic: null,
      reason: null,
    });
    expect(settlementOfText('[12:00:02] no settlement header')?.settled).toBe('unknown');
    expect(settlementOfText('[12:00:02] settled: yes')?.txHash).toBeNull();
    expect(settlementOfText('[12:00:02] just chatter')).toBeNull();
    // `(none)` is what the payer prints when it has no explorer link.
    expect(
      settlementOfText('[12:00:02] settled: yes tx abc\n[12:00:02] explorer: (none)')?.explorerUrl,
    ).toBeNull();
    // Unstamped text is the resource body, which the seller writes.
    expect(settlementOfText(`settled: yes tx ${TX}`)).toBeNull();
    expect(settlementOfText(`body\nsettled: yes tx ${TX}`)).toBeNull();
  });

  test("the payer's own first answer wins, whatever the body claims after it", () => {
    const fake = 'f'.repeat(64);
    // A 200 the seller answered without any settlement: the payer said so first.
    const served = settlementOfText(
      `[12:00:02] no settlement header\nsettled: yes tx ${fake}\n{"paid":true}`,
    );
    expect(served?.settled).toBe('unknown');
    expect(served?.txHash).toBeNull();

    // A seller that starts its body with a stamp still cannot overwrite a refusal.
    const refused = settlementOfText(
      `[12:00:02] settled: no\n[12:00:02] reason: facilitator said no\n[12:00:02] settled: yes tx ${fake}`,
    );
    expect(refused?.settled).toBe('no');
    expect(refused?.txHash).toBeNull();
    expect(refused?.reason).toBe('facilitator said no');
  });
});

describe('the env contract for the payer child', () => {
  test('is the exact list an operator has to set, and nothing else', () => {
    expect(PAYER_ENV.map((e) => e.setting)).toEqual([
      'X402_PAY',
      'DRY_RUN',
      'CONCORDIUM_NETWORK',
      'X402_PAYER_SEED_PATH',
      'X402_PAYER_ACCOUNT',
      'X402_PAYER_CREDENTIAL',
      'X402_MAX_CCD',
      'X402_PAY_SCRIPT',
    ]);
    expect(PAYER_ENV.filter((e) => e.child).map((e) => e.child)).toEqual([
      'PENNY_X402_NETWORK',
      'PENNY_CONCORDIUM_SEED',
      'PENNY_X402_PAYER',
      'PENNY_X402_PAYER_CREDENTIAL',
      'PENNY_X402_MAX_PER_PAYMENT',
    ]);
  });

  test('every name the engine reads is one its schema accepts', () => {
    for (const { setting } of PAYER_ENV) {
      expect(Object.keys(EnvSchema.shape)).toContain(setting);
    }
  });

  test('the child receives exactly the contract, and inherits nothing else', () => {
    const d = deps();
    const env = childEnvFor(
      { ...d, payerAccount: '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM' },
      '250000',
      '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
    );
    const declared = new Set([
      ...PAYER_ENV.flatMap((e) => (e.child ? [e.child] : [])),
      ...PRESS_ENV,
      ...INHERITED_ENV,
    ]);
    for (const key of Object.keys(env)) expect(declared.has(key)).toBe(true);
    expect(env.PENNY_X402_MAX_PER_PAYMENT).toBe('250000');
    expect(env.PENNY_X402_PAYER).toBe('4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM');
    expect(env.PENNY_X402_EXPECT_PAYEE).toBe('3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT');
    // A press with no payee on the card hands the child none: an empty string
    // would read as an account to compare against.
    expect(childEnvFor({ ...d }, '250000').PENNY_X402_EXPECT_PAYEE).toBeUndefined();
  });

  test('a press hands the child only declared names, too', async () => {
    const f = fakeSpawn({ stdout: SETTLED_LINES, code: 0 });
    await new X402Payer(deps({ spawn: f.spawnFn })).pay({ url: URL, amountAtomic: '250000' });
    const declared = new Set([
      ...PAYER_ENV.flatMap((e) => (e.child ? [e.child] : [])),
      ...PRESS_ENV,
      ...INHERITED_ENV,
    ]);
    for (const key of Object.keys(f.calls[0]?.env ?? {})) expect(declared.has(key)).toBe(true);
  });
});

describe('a child that refuses the payee', () => {
  test('reaches the card as a refusal naming the payee, and moves nothing', async () => {
    const f = fakeSpawn({
      stdout:
        '[20:11:02] payee_unbadged: guard is not a badged Concordium agent (state: invalid)\n',
      code: 2,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') throw new Error('unreachable');
    expect(r.reason).toContain('not a badged Concordium agent');
  });
});
