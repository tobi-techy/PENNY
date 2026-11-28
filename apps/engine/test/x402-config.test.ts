import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type PayBootDeps, type PayBootEnv, payBootProblems } from '../src/x402/config.ts';

/** A build that is set up to spend, so each test can break exactly one thing. */
function build(over: Partial<PayBootEnv> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'x402-boot-'));
  const script = join(dir, 'pay.mjs');
  const seed = join(dir, 'payer.seed');
  writeFileSync(script, '// stand-in for services/x402/src/pay.mjs\n');
  writeFileSync(seed, 'a phrase the engine never reads\n');
  const env: PayBootEnv = {
    DRY_RUN: '0',
    CONCORDIUM_NETWORK: 'testnet',
    X402_SERVICE_URL: 'https://guard.test/guard/review?topic=acme-ltd',
    X402_PAYER_SEED_PATH: seed,
    X402_PAYER_CREDENTIAL: '0',
    X402_MAX_CCD: '1',
    X402_PAY_SCRIPT: script,
    ...over,
  };
  const present = new Set(['X402_PAYER_SEED_PATH', 'X402_MAX_CCD']);
  const deps: PayBootDeps = {
    resolve: (p) => p,
    present: (key) => present.has(key),
  };
  return { env, deps, present, script, seed };
}

/** The seller's 402 the way x402 v2 answers: requirements in a base64 header. */
function quote(amount: string): PayBootDeps['quote'] {
  return async () => ({
    status: 402,
    paymentRequired: Buffer.from(
      JSON.stringify({
        x402Version: 2,
        accepts: [
          {
            scheme: 'exact',
            network: 'concordium:testnet',
            payTo: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
            price: { amount, asset: 'CCD' },
          },
        ],
      }),
    ).toString('base64'),
    body: JSON.stringify({ error: 'payment required' }),
  });
}

describe('x402 pay: a boot that can spend is checked before it serves anything', () => {
  test('a build that is set up correctly has nothing to report', async () => {
    const { env, deps } = build({ X402_MAX_CCD: '1' });
    expect(await payBootProblems(env, { ...deps, quote: quote('500000') })).toEqual([]);
  });

  test('a ceiling below the price the seller publishes names the line to add', async () => {
    const { env, deps } = build({ X402_MAX_CCD: '0.05' });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_MAX_CCD');
    expect(problems[0]).toContain('0.5 CCD');
    expect(problems[0]).toContain('X402_MAX_CCD=1');
  });

  test('the ceiling is read out of the body when there is no header', async () => {
    const { env, deps } = build({ X402_MAX_CCD: '0.05' });
    const problems = await payBootProblems(env, {
      ...deps,
      quote: async () => ({
        status: 402,
        paymentRequired: null,
        body: JSON.stringify({ accepts: [{ price: { amount: '500000', asset: 'CCD' } }] }),
      }),
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_MAX_CCD=1');
  });

  test('a free service that answers 200 is not read as a price', async () => {
    // The seller's own /health says `{ ok, payTo, network, price }`. A 200 carries
    // no requirements, so its `price` is not a charge and must not refuse the boot.
    const { env, deps } = build({ X402_MAX_CCD: '0.05' });
    const problems = await payBootProblems(env, {
      ...deps,
      quote: async () => ({
        status: 200,
        paymentRequired: null,
        body: JSON.stringify({
          ok: true,
          payTo: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
          network: 'concordium:testnet',
          price: '500000',
        }),
      }),
    });
    expect(problems).toEqual([]);
  });

  test('a seller that is down does not stop the boot', async () => {
    const { env, deps } = build({ X402_MAX_CCD: '0.05' });
    const problems = await payBootProblems(env, {
      ...deps,
      quote: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(problems).toEqual([]);
  });

  test('a dry-run build cannot be switched on to spend', async () => {
    const { env, deps } = build({ DRY_RUN: '1' });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('DRY_RUN=0');
  });

  test('paying off the testnet is refused', async () => {
    const { env, deps } = build({ CONCORDIUM_NETWORK: 'mainnet' });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('CONCORDIUM_NETWORK=testnet');
  });

  test('a seed path with no file behind it is refused', async () => {
    const { env, deps } = build({ X402_PAYER_SEED_PATH: '/nonexistent/payer.seed' });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_PAYER_SEED_PATH');
  });

  test('an unset seed path is refused with the setting named', async () => {
    const { env, deps } = build({ X402_PAYER_SEED_PATH: undefined });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_PAYER_SEED_PATH');
  });

  test('a payer script that is not there is refused', async () => {
    const { env, deps } = build({ X402_PAY_SCRIPT: '/nonexistent/pay.mjs' });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_PAY_SCRIPT');
  });

  test('a credential without the account it belongs to is refused', async () => {
    const { env, deps } = build({ X402_PAYER_CREDENTIAL: '1' });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_PAYER_ACCOUNT');
  });

  test('an account without a credential is refused', async () => {
    const { env, deps } = build({ X402_PAYER_ACCOUNT: '3ewJpdm' });
    const problems = await payBootProblems(env, {
      resolve: deps.resolve,
      present: (key) => key === 'X402_PAYER_ACCOUNT',
      quote: quote('500000'),
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_PAYER_CREDENTIAL');
  });

  test('a funded payer on another credential boots without complaint', async () => {
    // The payer script derives its key from the credential index, so a payer
    // funded on credential 1 with its account named is a working setting.
    const { env, deps, present } = build({
      X402_PAYER_CREDENTIAL: '1',
      X402_PAYER_ACCOUNT: '3ewJpdm',
    });
    present.add('X402_PAYER_ACCOUNT');
    present.add('X402_PAYER_CREDENTIAL');
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems).toEqual([]);
  });

  test('a ceiling that is not an amount of CCD is refused', async () => {
    const { env, deps } = build({ X402_MAX_CCD: '5 CCD' });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('X402_MAX_CCD');
  });

  test('every reason is listed at once, so one boot fixes them all', async () => {
    const { env, deps } = build({
      DRY_RUN: '1',
      CONCORDIUM_NETWORK: 'mainnet',
      X402_PAYER_SEED_PATH: undefined,
      X402_MAX_CCD: '0.05',
    });
    const problems = await payBootProblems(env, { ...deps, quote: quote('500000') });
    expect(problems.length).toBeGreaterThanOrEqual(4);
  });
});
