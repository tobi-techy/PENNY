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
