// The verifier, against proofs captured from the testnet.
//
//   node --test test/age-proof.mjs
//
// Four presentations were captured from real testnet credentials and frozen in
// test/fixtures (see docs/CONCORDIUM.md for how). They pin the two things a
// verifier can get wrong without noticing: accepting a holder it should refuse, and
// reading the commitment from whoever asks rather than from the chain.
//
// The fixtures carry commitments and presentations only — no seed, no credential
// secret, no attribute value.
//
// Like the rest of this tree the file is not named *.test.mjs: it runs on Node with
// this service's own install, and the repo-root `bun test` must not collect it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as sdk from '@concordium/web-sdk';
import {
  ageUpperBound,
  LOWER_BOUND,
  MIN_AGE,
  NOT_VERIFIED,
  verifyAgeProof,
} from '../src/age-proof.mjs';
import { ageVerifyMain } from '../src/age-verify.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(join(HERE, 'fixtures', name), 'utf8'));

const adult = fixture('presentation-adult.json');
const minor = fixture('presentation-minor.json');
const captured = fixture('commitments.json');
const globalContext = fixture('global-context.json');

const { adult: adultAccount, minor: minorAccount } = captured.accounts;
const CHALLENGE = adult.presentationContext;

/** A clock in the year the bound was computed for: the bound's birth year plus the age. */
const BOUND_YEAR = Number(captured.upper.slice(0, 4));
const NOW = new Date(`${BOUND_YEAR + MIN_AGE}-06-01T00:00:00Z`);

const verify = (overrides = {}) =>
  verifyAgeProof({
    sdk,
    presentation: adult,
    globalContext,
    commitment: adultAccount.commitment,
    challenge: CHALLENGE,
    network: 'testnet',
    minAge: MIN_AGE,
    now: NOW,
    ...overrides,
  });

test('the bound is the first day of the year the holder turns eighteen', () => {
  assert.equal(ageUpperBound(NOW, 18), captured.upper);
  assert.equal(ageUpperBound(new Date('2030-01-01T00:00:00Z'), 18), '20120101');
  assert.equal(ageUpperBound(new Date('2026-12-31T23:59:59Z'), 21), '20050101');
});

test('an adult presentation verifies and names the account it proved for', async () => {
  const result = await verify();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.did, adultAccount.did);
  assert.equal(result.credId, adultAccount.did.slice('did:ccd:testnet:cred:'.length));
  assert.equal(result.account, adultAccount.account);
  assert.deepEqual(result.range, { lower: LOWER_BOUND, upper: captured.upper });
  assert.equal(result.minAge, MIN_AGE);
});

test('the minor presentation over the same challenge is refused', async () => {
  const result = await verify({ presentation: minor, commitment: minorAccount.commitment });
  assert.equal(result.ok, false);
  assert.equal(result.reason, NOT_VERIFIED);
});

test("an adult presentation read against another credential's commitments is refused", async () => {
  const result = await verify({ commitment: minorAccount.commitment });
  assert.equal(result.ok, false);
  assert.equal(result.reason, NOT_VERIFIED);
});

test('a challenge this engine did not mint is refused before the proof is read', async () => {
  const other = 'f'.repeat(64);
  const result = await verify({ challenge: other });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'the presentation answered a different challenge');
});

test('a malformed challenge is refused', async () => {
  const result = await verify({ challenge: 'nope' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'the challenge is not one this build asks for');
});

test('a presentation that names no account DID is refused', async () => {
  const nameless = structuredClone(adult);
  delete nameless.verifiableCredential[0].credentialSubject.id;
  const result = await verify({ presentation: nameless });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'the presentation names no Concordium account DID');
});

test('a presentation for another network is refused', async () => {
  const result = await verify({ network: 'mainnet' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, NOT_VERIFIED);
});

test('a presentation with no commitment reachable is refused, not passed', async () => {
  const result = await verify({ commitment: null });
  assert.equal(result.ok, false);
  assert.equal(result.reason, NOT_VERIFIED);
});

test('a proof that verifies under another year bound is refused', async () => {
  const later = new Date(`${BOUND_YEAR + MIN_AGE + 1}-06-01T00:00:00Z`);
  const result = await verify({ now: later });
  assert.equal(result.ok, false);
  assert.equal(result.reason, NOT_VERIFIED);
});

/** A chain that answers the two reads the verifier makes, and nothing else. */
function stubChain({ commitments, present = true }) {
  const asked = [];
  return {
    asked,
    getCryptographicParameters: async () => globalContext,
    getAccountInfo: async (address) => {
      asked.push({ call: 'getAccountInfo', address: sdk.AccountAddress.toBase58(address) });
      if (!present) throw new Error('account not found');
      const [didAccount, credId] = commitments;
      return {
        accountCredentials: [
          {
            value: {
              contents: { credentialId: credId, commitments: { cmmAttributes: didAccount } },
            },
          },
        ],
      };
    },
  };
}

const CRED_ID = adultAccount.did.slice('did:ccd:testnet:cred:'.length);

test('the commitment comes from the chain, so a caller cannot swap it', async () => {
  const honest = await ageVerifyMain({
    input: { network: 'testnet', minAge: MIN_AGE, challenge: CHALLENGE, presentation: adult },
    client: stubChain({ commitments: [adultAccount.commitment, CRED_ID] }),
    now: NOW,
  });
  assert.equal(honest.ok, true, honest.reason);
  assert.equal(honest.account, adultAccount.account);

  const foreign = await ageVerifyMain({
    input: { network: 'testnet', minAge: MIN_AGE, challenge: CHALLENGE, presentation: adult },
    client: stubChain({ commitments: [minorAccount.commitment, CRED_ID] }),
    now: NOW,
  });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.reason, NOT_VERIFIED);
});

test('an account the chain does not know is refused', async () => {
  const result = await ageVerifyMain({
    input: { network: 'testnet', minAge: MIN_AGE, challenge: CHALLENGE, presentation: adult },
    client: stubChain({ commitments: [adultAccount.commitment, CRED_ID], present: false }),
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, NOT_VERIFIED);
});

test('a chain read failure is reported as an unreachable chain, not a bad holder', async () => {
  const client = {
    getCryptographicParameters: async () => {
      throw new Error('offline');
    },
    getAccountInfo: async () => {
      throw new Error('offline');
    },
  };
  const result = await ageVerifyMain({
    input: { network: 'testnet', minAge: MIN_AGE, challenge: CHALLENGE, presentation: adult },
    client,
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'the chain could not be read, so nothing was verified');
});

test('a refusal logs a reason and never an attribute value', async () => {
  const lines = [];
  await ageVerifyMain({
    input: { network: 'testnet', minAge: MIN_AGE, challenge: CHALLENGE, presentation: minor },
    client: stubChain({ commitments: [minorAccount.commitment, CRED_ID] }),
    now: NOW,
    log: (line) => lines.push(line),
  });
  assert.equal(lines.length, 1);
  const text = JSON.stringify(lines);
  assert.match(text, /age\.verify\.refused/);
  assert.doesNotMatch(text, /19\d{5}|20\d{5}/);
});
