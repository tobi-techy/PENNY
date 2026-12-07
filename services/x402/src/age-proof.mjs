// The verifying half of the age gate.
//
// The holder proves one thing about their Concordium ID credential: their date of
// birth falls inside a range this build computes from its own clock. The proof is
// a zero-knowledge Web3ID range proof, so nothing else is revealed — not the birth
// date, not a name, not any attribute value. This module is what decides whether
// that proof holds. It verifies; it never proves, never derives randomness and
// never touches a seed.
//
// Everything here fails closed. A presentation that is not exactly the shape this
// build asked for, a proof that does not verify, a challenge that is not the one
// the engine minted: each one is a refusal, and each one says only that the proof
// did not verify. The wasm's own reasons ("The credential was not valid.") are
// generic on purpose and are never turned into a cause: the prover does not refuse
// an under-18 holder, so a failed verification is not evidence of anything except
// that no proof was accepted.

/** The one age this build asks about, the same as AGE_MIN in packages/shared. */
export const MIN_AGE = 18;

/**
 * The floor of the range. A range proof must be bounded on both sides, and no
 * identity issued to a living person carries a birth date before 1800.
 * The same constant as AGE_FLOOR in packages/shared/src/schemas.ts.
 */
export const LOWER_BOUND = '18000101';

/**
 * One sentence for every failure. Never "you are under 18": a prover that is handed
 * a minor's credential still produces bytes, and a verifier that rejected them has
 * learned only that no acceptable proof arrived.
 */
export const NOT_VERIFIED = 'the proof did not verify';

/**
 * The bound this build computes for `now`: the first day of the year `minAge` years
 * back, so anyone born before it is `minAge` on 1 January of this year and so
 * certainly `minAge` today. The same rule as ageUpperBound in packages/shared.
 */
export function ageUpperBound(now, minAge = MIN_AGE) {
  return `${String(now.getUTCFullYear() - minAge).padStart(4, '0')}0101`;
}

const DID_RE = /^did:ccd:(testnet|mainnet):cred:([0-9a-f]{96})$/;

const no = (reason) => ({ ok: false, reason });

function sameRange(statement, expected) {
  if (!Array.isArray(statement) || statement.length !== expected.length) return false;
  return statement.every((s, i) => {
    if (!s || typeof s !== 'object') return false;
    const e = expected[i];
    return (
      s.type === e.type &&
      s.attributeTag === e.attributeTag &&
      s.lower === e.lower &&
      s.upper === e.upper
    );
  });
}

/**
 * Decide one presentation. `commitment` is the credential's on-chain commitment map
 * (`cmmAttributes`), read from the account the presentation names — the verifier
 * learns nothing by trusting it, because the proof is what binds the commitment to
 * the hidden attribute.
 *
 * Returns `{ ok: true, did, credId, account, range, minAge }` or
 * `{ ok: false, reason }`.
 */
export async function verifyAgeProof(input) {
  const {
    sdk,
    presentation,
    globalContext,
    commitment,
    challenge,
    network,
    minAge = MIN_AGE,
    now = new Date(),
  } = input;

  if (!sdk) return no('nothing here can verify a Concordium proof');
  if (typeof challenge !== 'string' || !/^[0-9a-f]{64}$/.test(challenge))
    return no('the challenge is not one this build asks for');
  if (network !== 'testnet' && network !== 'mainnet') return no('unknown Concordium network');
  if (!Number.isInteger(minAge) || minAge < 1 || minAge > 150) return no('unknown age bound');
  if (!globalContext)
    return no('nothing here can read the chain parameters the proof is made against');
  if (!commitment || typeof commitment !== 'object') return no(NOT_VERIFIED);

  if (!presentation || typeof presentation !== 'object') return no(NOT_VERIFIED);
  if (presentation.type !== 'VerifiablePresentation') return no(NOT_VERIFIED);
  if (presentation.presentationContext !== challenge)
    return no('the presentation answered a different challenge');

  const credentials = presentation.verifiableCredential;
  if (!Array.isArray(credentials) || credentials.length !== 1) return no(NOT_VERIFIED);
  const claimed = credentials[0]?.credentialSubject?.id;
  const m = typeof claimed === 'string' ? DID_RE.exec(claimed) : null;
  if (!m) return no('the presentation names no Concordium account DID');
  const [, didNetwork, credId] = m;
  if (didNetwork !== network) return no(NOT_VERIFIED);

  const upper = ageUpperBound(now, minAge);
  const statement = [{ type: 'AttributeInRange', attributeTag: 'dob', lower: LOWER_BOUND, upper }];

  let echoed;
  try {
    // The wasm checks the proof against the request it was made for and echoes the
    // request back, so the challenge and the statement are read from the verifier's
    // answer rather than from what the caller says it asked.
    echoed = await sdk.verifyPresentation(presentation, globalContext, [
      { type: 'account', commitments: commitment },
    ]);
  } catch {
    return no(NOT_VERIFIED);
  }

  if (!echoed || typeof echoed !== 'object') return no(NOT_VERIFIED);
  if (echoed.challenge !== challenge) return no('the proof is not for this challenge');
  const statements = echoed.credentialStatements;
  if (!Array.isArray(statements) || statements.length !== 1) return no(NOT_VERIFIED);
  const cs = statements[0];
  if (!cs || cs.id !== claimed) return no(NOT_VERIFIED);
  if (!sameRange(cs.statement, statement)) return no(NOT_VERIFIED);

  let account;
  try {
    account = sdk.AccountAddress.toBase58(sdk.getAccountAddress(credId));
  } catch {
    return no(NOT_VERIFIED);
  }

  return {
    ok: true,
    did: claimed,
    credId,
    account,
    range: { lower: LOWER_BOUND, upper },
    minAge,
    network,
  };
}
