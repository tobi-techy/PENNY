import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '../src/lib/logger.ts';
import {
  type PayerDeps,
  parsePayerJson,
  type SpawnFn,
  settlementOf,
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
    credential: '4',
    maxAtomic: '500000',
    network: 'testnet',
    env: { PATH: '/usr/bin', HOME: '/home/user', SPECTRUM_WEBHOOK_SECRET: 'never-passed' },
    log: createLogger('silent'),
    ...over,
  } satisfies PayerDeps;
}

const URL = 'https://guard.test/guard/review?topic=acme-ltd';
const SETTLED = {
  settled: true,
  transaction: 'd'.repeat(64),
  explorerUrl: `https://ccdexplorer.io/testnet/transaction/${'d'.repeat(64)}`,
  price: '0.25',
  payee: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
};

describe('x402 payer: it spends nothing unless a settled payment comes back', () => {
  test('a settled payment reports the receipt the payer handed back', async () => {
    const f = fakeSpawn({ stdout: `paying…\n${JSON.stringify(SETTLED)}\n`, code: 0 });
    const payer = new X402Payer(deps({ spawn: f.spawnFn }));
    const r = await payer.pay({ url: URL, amountAtomic: '250000' });

    expect(r).toEqual({
      ok: true,
      price: '0.25',
      payee: SETTLED.payee,
      txHash: SETTLED.transaction,
      explorerUrl: SETTLED.explorerUrl,
    });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.command).toBe('node');
    expect(f.calls[0]?.args.slice(1)).toEqual([URL, '--json']);
  });

  test('the child gets the seed path and a ceiling, and no other secret', async () => {
    const f = fakeSpawn({ stdout: `${JSON.stringify(SETTLED)}\n` });
    const d = deps({ spawn: f.spawnFn });
    await new X402Payer(d).pay({ url: URL, amountAtomic: '250000' });

    const env = f.calls[0]?.env ?? {};
    expect(env.PENNY_CONCORDIUM_SEED).toBe(d.seedPath ?? '');
    expect(env.PENNY_X402_NETWORK).toBe('testnet');
    expect(env.PENNY_X402_MAX_PER_PAYMENT).toBe('500000');
    expect(env.PENNY_X402_PAYER_CREDENTIAL).toBe('4');
    expect(env.PATH).toBe('/usr/bin');
    // Nothing else leaks through, whatever the engine's env holds.
    expect(env.SPECTRUM_WEBHOOK_SECRET).toBeUndefined();
    expect(Object.keys(env).sort()).toEqual([
      'HOME',
      'PATH',
      'PENNY_CONCORDIUM_SEED',
      'PENNY_X402_MAX_PER_PAYMENT',
      'PENNY_X402_NETWORK',
      'PENNY_X402_PAYER_CREDENTIAL',
    ]);
  });

  test('an unconfigured payer names the setting and never spawns', async () => {
    const f = fakeSpawn({ stdout: `${JSON.stringify(SETTLED)}\n` });
    const d = deps({ spawn: f.spawnFn });
    delete (d as { seedPath?: string }).seedPath;
    const r = await new X402Payer(d).pay({ url: URL, amountAtomic: '250000' });

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toContain('X402_PAYER_SEED_PATH');
    expect(f.calls).toHaveLength(0);
  });

  test('a seed file that is not there is reported, not guessed around', async () => {
    const f = fakeSpawn({ stdout: `${JSON.stringify(SETTLED)}\n` });
    const r = await new X402Payer(
      deps({ spawn: f.spawnFn, seedPath: '/nonexistent/payer.seed' }),
    ).pay({ url: URL, amountAtomic: '250000' });

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toContain('seed file');
    expect(f.calls).toHaveLength(0);
  });

  test('a price over the ceiling is refused before the payer runs', async () => {
    const f = fakeSpawn({ stdout: `${JSON.stringify(SETTLED)}\n` });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '900000',
    });

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toContain('0.5 CCD ceiling');
    expect(r.reason).toContain('0.9 CCD');
    expect(f.calls).toHaveLength(0);
  });

  test('a URL that is not a web address is refused before the payer runs', async () => {
    const f = fakeSpawn({ stdout: `${JSON.stringify(SETTLED)}\n` });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: 'file:///etc/passwd',
      amountAtomic: '250000',
    });

    expect(r.ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  test('a settlement with no receipt is not reported as paid', async () => {
    const f = fakeSpawn({ stdout: `${JSON.stringify({ settled: true, price: '0.25' })}\n` });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toContain('no receipt');
  });

  test("a refused payment surfaces the facilitator's own reason", async () => {
    const f = fakeSpawn({
      stdout: `${JSON.stringify({ settled: false, errorReason: 'insufficient funds in payer account' })}\n`,
      code: 1,
    });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toBe('insufficient funds in payer account');
  });

  test('a payer that dies with no report gives its last line, not a made-up one', async () => {
    const f = fakeSpawn({ stderr: 'Error: unknown credential index\n', code: 2 });
    const r = await new X402Payer(deps({ spawn: f.spawnFn })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toBe('Error: unknown credential index');
  });

  test('a payer that never finishes is killed and reported as such', async () => {
    const f = fakeSpawn({ hang: true });
    const r = await new X402Payer(deps({ spawn: f.spawnFn, timeoutMs: 20 })).pay({
      url: URL,
      amountAtomic: '250000',
    });

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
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

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toBe("the payer wouldn't start");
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
      settled: true,
      txHash: 'ff',
      explorerUrl: 'https://explorer/tx/ff',
      price: '1.5',
      payee: 'acc',
      reason: null,
    });
  });

  test('a word that only looks like success is not success', () => {
    expect(settlementOf({ message: 'settled: false' }).settled).toBe(false);
    expect(settlementOf({ status: 'ok' }).settled).toBe(false);
  });
});
