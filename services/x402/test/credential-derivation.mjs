// What a credential is worth, proved without a network.
//
//   node --test services/x402/test/
//
// The settlement bug was an argument order: reading the credential counter into
// the identity-index slot derives a key that does not own the deployed
// credential, and the node answers `The credential deployment contained invalid
// signatures` only after the transaction is built. These assertions pin the
// derivation the provisioning script relies on, on a seed that is a literal test
// fixture rather than anyone's key material.
//
// Node, not Bun: @concordium/web-sdk is not importable under Bun, which is why
// this file is picked up by `node --test` and not by the root `bun test` run.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConcordiumHdWallet } from '@concordium/web-sdk';

// 128 hex characters: web-sdk 12 rejects anything shorter as a seed.
const SEED = '00'.repeat(64);
const wallet = ConcordiumHdWallet.fromHex(SEED, 'Testnet');
const key = (identityProvider, identity, credential) =>
  wallet.getAccountSigningKey(identityProvider, identity, credential).toString('hex');

test('each credential of one identity signs with its own key', () => {
  assert.notEqual(key(0, 0, 0), key(0, 0, 1));
  assert.notEqual(key(0, 0, 1), key(0, 0, 2));
});

test('the credential counter is not an identity index', () => {
  // The bug in one line: putting the credential number in the identity slot.
  assert.notEqual(key(0, 1, 0), key(0, 0, 1));
});

test('the derivation is stable for the same inputs', () => {
  assert.equal(key(0, 0, 1), key(0, 0, 1));
});

// The signer the services actually build, not a re-derivation of it. The printed
// recipe and the running payer disagreeing about the variable name is the same
// bug wearing a different hat: the engine passes PENNY_X402_PAYER_CREDENTIAL to
// the payer it spawns, so this is the name the signer has to read.
test('the service signer takes its credential from PENNY_X402_PAYER_CREDENTIAL', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'penny-x402-cred-'));
  const seedFile = join(dir, 'seed.txt');
  writeFileSync(seedFile, `${SEED}\n`);
  process.env.PENNY_CONCORDIUM_SEED = seedFile;

  const loadedBy = async (credential) => {
    process.env.PENNY_X402_PAYER_CREDENTIAL = String(credential);
    const mod = await import(`../src/shared.mjs?credential=${credential}`);
    const loaded = await mod.loadSigner();
    return loaded.credential;
  };

  assert.equal(await loadedBy(0), 0);
  assert.equal(await loadedBy(1), 1);
  rmSync(dir, { recursive: true, force: true });
});
