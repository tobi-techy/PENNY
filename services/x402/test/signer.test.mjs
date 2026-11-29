// The signer the scheme receives has to stay an AccountSigner.
//
//   node --test test/signer.test.mjs
//
// A press once died with `signer.sign is not a function` because pay.mjs wrapped
// web-sdk's signer in a plain async function: web-sdk signs a transaction by calling
// `signer.sign(signDigest(transaction))`, so the wrapper has to remain an object with
// that method. The same wrapper decides whether a failed request is a refusal or an
// unknown outcome, so a wrapper that never fires its flag turns "we signed something"
// into "we paid nothing".
//
// The signer here is a stub rather than web-sdk's own: this tree's node_modules holds
// web-sdk 12, which Bun cannot import, and `bun test` at the repo root loads every
// `*.test.mjs` including this one. What broke was the shape of the wrapper, which a
// stub pins exactly.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { trackSigner } from '../src/shared.mjs';

const anAccountSigner = () => ({
  signature: { 0: { 0: 'deadbeef' } },
  sign: null,
});

test('a tracked signer keeps the AccountSigner shape', async () => {
  const signer = anAccountSigner();
  const digests = [];
  signer.sign = async (digest) => {
    digests.push(digest);
    return signer.signature;
  };
  signer.getSignatureCount = () => 1n;

  let signed = 0;
  const tracked = trackSigner(signer, () => {
    signed += 1;
  });

  assert.equal(typeof tracked, 'object', 'web-sdk calls signer.sign(digest), never a function');
  assert.equal(typeof tracked.sign, 'function');
  assert.equal(typeof tracked.getSignatureCount, 'function');
  assert.equal(signed, 0, 'wrapping signs nothing');

  const digest = new Uint8Array(32).fill(7);
  assert.deepEqual(await tracked.sign(digest), signer.signature);
  assert.deepEqual(digests, [digest], 'the wrapped signer signs the digest it was given');
  assert.equal(signed, 1, 'the wrapper reports the signature it asked for');
  assert.equal(await tracked.getSignatureCount(), 1n);
  assert.equal(signed, 1, 'reading the signature count is not a signature');
});

test('a signer that throws still reports that a signature was asked for', async () => {
  const signer = anAccountSigner();
  signer.sign = async () => {
    throw new Error('no key for that credential');
  };
  signer.getSignatureCount = () => 1n;

  let signed = 0;
  const tracked = trackSigner(signer, () => {
    signed += 1;
  });

  await assert.rejects(() => tracked.sign(new Uint8Array(32)), /no key for that credential/);
  assert.equal(signed, 1, 'a signature asked for and refused is still not a refusal of payment');
});
