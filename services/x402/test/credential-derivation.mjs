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
    const loaded = await mod.loadSigner({
      // The account key the seed's credential derives, so the account check passes
      // offline: this test is about which variable the signer reads, not the chain.
      readAccountKeys: async () => [
        { credential, verifyKeys: [wallet.getAccountPublicKey(0, 0, credential).toString('hex')] },
      ],
    });
    return loaded.credential;
  };

  assert.equal(await loadedBy(0), 0);
  assert.equal(await loadedBy(1), 1);
  rmSync(dir, { recursive: true, force: true });
});

// PENNY_X402_PAYER is how a run points at a payer we did not provision. It is also
// the payer's own claim about which account it signs with, so it cannot answer the
// facilitator's sponsor-control check: that check asks what this process's
// credential controls, and a variable anyone can set is not evidence of it.
test('the sponsor check derives its address from the credential, not the payer override', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'penny-x402-sponsor-'));
  const seedFile = join(dir, 'seed.txt');
  writeFileSync(seedFile, `${SEED}\n`);
  const override = '4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe';
  const before = {
    seed: process.env.PENNY_CONCORDIUM_SEED,
    payer: process.env.PENNY_X402_PAYER,
    credential: process.env.PENNY_X402_PAYER_CREDENTIAL,
  };
  process.env.PENNY_CONCORDIUM_SEED = seedFile;
  process.env.PENNY_X402_PAYER = override;
  // Credential 0, so the override branch is the one this test is about.
  process.env.PENNY_X402_PAYER_CREDENTIAL = '0';
  try {
    const mod = await import('../src/shared.mjs?sponsor');
    assert.equal(mod.accountForCredential(0).source, 'PENNY_X402_PAYER');

    const checked = mod.accountForCredential(0, { allowOverride: false });
    assert.notEqual(checked.source, 'PENNY_X402_PAYER');
    assert.notEqual(checked.address, override);
  } finally {
    for (const [key, value] of [
      ['PENNY_CONCORDIUM_SEED', before.seed],
      ['PENNY_X402_PAYER', before.payer],
      ['PENNY_X402_PAYER_CREDENTIAL', before.credential],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
