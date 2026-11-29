// The signer the scheme receives has to stay an AccountSigner.
//
//   node --test test/signer.test.mjs
//
// A press once died with `signer.sign is not a function` because pen pay wrapped
// web-sdk's signer in a plain async function: web-sdk signs a transaction by calling
// `signer.sign(signDigest(transaction))`, so the wrapper has to remain an object with
// a `sign` method. The same shape carries the flag that decides whether a failed
// request is a refusal or an unknown outcome, so a wrapper that never fires it turns
// "we signed something" into "we paid nothing".

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { buildBasicAccountSigner } from '@concordium/web-sdk';

import { trackSigner } from '../src/shared.mjs';

test('a tracked signer is still an AccountSigner', async () => {
  const signer = buildBasicAccountSigner(randomBytes(32).toString('hex'));
  let signed = 0;
  const tracked = trackSigner(signer, () => {
    signed += 1;
  });

  assert.equal(typeof tracked.sign, 'function', 'web-sdk calls signer.sign(digest)');
  assert.equal(typeof tracked.getSignatureCount, 'function');

  const digest = randomBytes(32);
  const signature = await tracked.sign(digest);
  assert.equal(signed, 1, 'the wrapper reports the signature it produced');
  assert.deepEqual(signature, await signer.sign(digest));
  assert.equal(await tracked.getSignatureCount(), 1n);
  assert.equal(signed, 1, 'reading the signature count is not a signature');
});

test('the signer passed to the scheme is not callable', () => {
  const signer = buildBasicAccountSigner(randomBytes(32).toString('hex'));
  const tracked = trackSigner(signer, () => {});

  assert.equal(typeof tracked, 'object');
  assert.throws(() => tracked(randomBytes(32)), TypeError);
});
