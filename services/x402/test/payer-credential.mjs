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
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ConcordiumHdWallet } from '@concordium/web-sdk';
import { PAYER_ACCOUNT_MISMATCH_EXIT, readTestnetAccounts } from '../src/shared.mjs';

const SEED = '00'.repeat(64);
const wallet = ConcordiumHdWallet.fromHex(SEED, 'Testnet');
const publicKey = (credential) => wallet.getAccountPublicKey(0, 0, credential).toString('hex');

// The addresses the provisioning run deployed, which is what a refusal names: the
// sponsor is read rather than pinned, so re-provisioning the identity does not
// leave this file asserting an account the config no longer names.
const SPONSOR = readTestnetAccounts().accounts.sponsor.address;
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
  // The engine stores 120 characters of this reason on the approval card, so the
  // setting that fixes it has to be inside that window rather than after the
  // addresses.
  const onCard = error.message.slice(0, 120);
  assert.match(onCard, /credential 0 does not control/);
  assert.match(onCard, new RegExp(PAYER), 'the card keeps the address it refused');
  assert.match(onCard, /set X402_PAYER_CREDENTIAL=1/);
});

test('the sponsor path ignores the payer override', async () => {
  // The facilitator runs credential 0 and sponsors as the owner account. An
  // inherited PENNY_X402_PAYER names the payer, and used to make that process throw
  // at startup because the credential was checked against the buyer instead.
  process.env.PENNY_CONCORDIUM_SEED = seedFile;
  process.env.PENNY_X402_PAYER_CREDENTIAL = '0';
  process.env.PENNY_X402_PAYER = PAYER;
  const mod = await import('../src/shared.mjs?payer=sponsor-path');
  const signer = await mod.loadSigner({ readAccountKeys: keysOf(0), allowOverride: false });
  assert.equal(signer.credential, 0);
  assert.equal(signer.account, SPONSOR);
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

// The ownership read is a chain call, so it has to reach the node this run was
// configured with. A facilitator pointed at its own node used to fail at startup
// because this check alone still read the public default.
test('the ownership read follows the configured endpoint', async () => {
  const { mod } = await load({ credential: 0, readAccountKeys: keysOf(0) });
  const before = process.env.PENNY_X402_GRPC;
  try {
    delete process.env.PENNY_X402_GRPC;
    assert.equal(mod.grpcEndpoint(), 'grpc.testnet.concordium.com:20000');
    process.env.PENNY_X402_GRPC = 'https://node.example:8443';
    assert.equal(mod.grpcEndpoint(), 'node.example:8443');
    for (const blank of ['', '   ']) {
      process.env.PENNY_X402_GRPC = blank;
      assert.equal(mod.grpcEndpoint(), 'grpc.testnet.concordium.com:20000', 'blank is unset');
    }
  } finally {
    if (before === undefined) delete process.env.PENNY_X402_GRPC;
    else process.env.PENNY_X402_GRPC = before;
  }
});

// The facilitator as a process, started the way the demo starts it: credential 0,
// the owner account as sponsor, and the buyer's address sitting in PENNY_X402_PAYER
// from the shared env. That combination used to throw before it served anything,
// because the sponsor key was checked against the buyer's account. The read is
// pointed at a closed port so the run is offline and the failure is the read: the
// address in that failure says which account the credential was checked against.
test('the facilitator starts on the sponsor account with the buyer in the env', () => {
  const run = spawnSync(process.execPath, ['src/facilitator.mjs'], {
    cwd: join(import.meta.dirname, '..'),
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PENNY_CONCORDIUM_SEED: seedFile,
      PENNY_X402_PAYER_CREDENTIAL: '0',
      PENNY_X402_PAYER: PAYER,
      PENNY_X402_SPONSOR: SPONSOR,
      PENNY_X402_GRPC: '127.0.0.1:9',
    },
  });
  assert.notEqual(run.status, 0, 'the run has to stop at the unreachable read');
  assert.match(run.stderr, new RegExp(`cannot check credential 0 against ${SPONSOR}`));
  assert.doesNotMatch(run.stderr, new RegExp(PAYER), 'the payer override decided the sponsor');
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
