// A credential and an account that disagree, refused before anything is signed.
//
//   node --test test/payer-credential.mjs
//
// Deriving a key says nothing about the account it opens. So the payer used to
// sign with whatever PENNY_X402_PAYER_CREDENTIAL named and discover the mistake at
// verify, as `invalid signature`, after the transfer was built — mid-press, as a
// failure that reads like a chain problem. The fix derives the account the key
// belongs to and refuses when it is not the one the run named, and the prose above
// `loadSigner` that promised this is now true instead of aspirational.
//
// The chain read is injected, so both directions are proved without a network and
// without any real key material: the seed is a literal fixture and the account
// keys are its public half.
//
// Not named *.test.mjs on purpose: this tree is its own Node install, and the
// repo-root `bun test` must not collect it.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ConcordiumHdWallet } from '@concordium/web-sdk';
import { PAYER_ACCOUNT_MISMATCH_EXIT } from '../src/shared.mjs';

const SEED = '00'.repeat(64);
const wallet = ConcordiumHdWallet.fromHex(SEED, 'Testnet');
const publicKey = (credential) => wallet.getAccountPublicKey(0, 0, credential).toString('hex');

// The addresses the provisioning run deployed, which is what a refusal names.
const SPONSOR = '3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9';
const PAYER = '4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe';
const STRANGER = '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT';

const dir = mkdtempSync(join(tmpdir(), 'penny-x402-payer-'));
const seedFile = join(dir, 'seed.txt');
writeFileSync(seedFile, `${SEED}\n`);

/**
 * Load the service the way a process does, with one seed and one environment, and
 * keep the module: each load is its own instance, so its error class is too.
 */
async function load({ credential, payer, readAccountKeys }) {
  process.env.PENNY_CONCORDIUM_SEED = seedFile;
  process.env.PENNY_X402_PAYER_CREDENTIAL = String(credential);
  if (payer) process.env.PENNY_X402_PAYER = payer;
  else delete process.env.PENNY_X402_PAYER;
  const mod = await import(`../src/shared.mjs?payer=${payer ?? 'none'}&credential=${credential}`);
  try {
    return { mod, signer: await mod.loadSigner({ readAccountKeys }) };
  } catch (error) {
    return { mod, error };
  }
}

/** An account that accepts exactly the keys of the given seed credentials. */
const keysOf =
  (...credentials) =>
  async () =>
    credentials.map((credential) => ({ credential, verifyKeys: [publicKey(credential)] }));

after(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.PENNY_CONCORDIUM_SEED;
  delete process.env.PENNY_X402_PAYER_CREDENTIAL;
  delete process.env.PENNY_X402_PAYER;
});

test('a credential that owns the named account signs', async () => {
  const { error, signer } = await load({ credential: 1, payer: PAYER, readAccountKeys: keysOf(1) });
  assert.equal(error, undefined);
  assert.equal(signer.credential, 1);
  assert.equal(typeof signer.signer.sign, 'function');
});

test('a credential that does not own the named account refuses, naming both accounts', async () => {
  // Credential 0 is the sponsor. PENNY_X402_PAYER names the payer, whose account
  // accepts credential 1's key alone — the exact shape of the mistake that made
  // the guard's advice self-defeating.
  const { mod, error, signer } = await load({
    credential: 0,
    payer: PAYER,
    readAccountKeys: keysOf(1),
  });
  assert.equal(signer, undefined, 'no signer may be built for a credential that does not fit');
  assert.ok(error instanceof mod.PayerAccountMismatch, `expected a refusal, got ${error}`);
  assert.equal(error.exitCode, PAYER_ACCOUNT_MISMATCH_EXIT);
  assert.equal(PAYER_ACCOUNT_MISMATCH_EXIT, 4);
  assert.deepEqual(error.detail.owners, [1]);
  assert.equal(error.detail.signsAs, SPONSOR);
  // Both addresses and the index that would have worked are in the message.
  assert.match(error.message, new RegExp(PAYER));
  assert.match(error.message, new RegExp(SPONSOR));
  assert.match(error.message, /credential 1 of this seed does/);
  assert.match(error.message, /PENNY_X402_PAYER_CREDENTIAL=1/);
  assert.match(error.message, /Nothing was signed/);
});

test('an account no credential of the seed controls says so', async () => {
  const { mod, error } = await load({
    credential: 0,
    payer: STRANGER,
    readAccountKeys: async () => [{ credential: 0, verifyKeys: ['ab'.repeat(32)] }],
  });
  assert.ok(error instanceof mod.PayerAccountMismatch);
  assert.match(error.message, /no credential of this seed does/);
});

test('an unreadable account fails as a read, not as a signature', async () => {
  const { error } = await load({
    credential: 1,
    payer: PAYER,
    readAccountKeys: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });
  assert.ok(error);
  assert.match(error.message, /cannot check credential 1 against/);
  assert.match(error.message, /ECONNREFUSED/);
});
