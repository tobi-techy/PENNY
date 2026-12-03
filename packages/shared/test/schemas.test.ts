import { describe, expect, test } from 'bun:test';
import {
  AccountDid,
  AGE_FLOOR,
  AgeChallenge,
  AgeChallengeResponse,
  AgeProofRequest,
  AgeVerifyBody,
  AgeVerifyResponse,
  Approval,
  ageChallengeMessage,
  ageStatement,
  ageUpperBound,
  ageVerifyMessage,
  EnrollBody,
  IntentPlan,
  NearAccountId,
  SubmitBody,
} from '../src/index.ts';

describe('IntentPlan', () => {
  test('accepts each kind', () => {
    const plans = [
      { kind: 'invest', fromAsset: 'USDC', amountUsd: '50', portfolioId: 'p', quoteId: 'q' },
      { kind: 'send', asset: 'NEAR', amount: '1.5', to: 'ada.penny.near' },
      { kind: 'pay_bill', billId: 'b1', payee: 'IKEDC', amount: '20', asset: 'USDC' },
      { kind: 'errand', taskId: 't', bidId: 'b', amount: '5', asset: 'USDC' },
      {
        kind: 'split',
        total: '30',
        participants: [
          { handle: '+1555', share: '15' },
          { handle: '+1556', share: '15' },
        ],
      },
    ];
    for (const p of plans) expect(IntentPlan.safeParse(p).success).toBe(true);
  });
  test('rejects unknown keys on money paths (prompt-injected extras)', () => {
    const r = IntentPlan.safeParse({
      kind: 'send',
      asset: 'USDC',
      amount: '1',
      to: 'ada.near',
      receiverOverride: 'evil.near',
    });
    expect(r.success).toBe(false);
  });
  test('rejects float amounts, negative, too many dp, unknown asset', () => {
    const base = { kind: 'send', asset: 'USDC', to: 'ada.near' };
    for (const amount of [1, '-1', '1.1234567', '1e2']) {
      expect(IntentPlan.safeParse({ ...base, amount }).success).toBe(false);
    }
    expect(IntentPlan.safeParse({ ...base, amount: '1', asset: 'DOGE' }).success).toBe(false);
  });
});

describe('NearAccountId', () => {
  test('valid and invalid', () => {
    for (const ok of ['ada.penny.near', 'a1', 'my_acct-1.near', 'a'.repeat(64)]) {
      expect(NearAccountId.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      'A.near',
      'a',
      '.near',
      'ada..near',
      'ada.near.',
      'a'.repeat(65),
      'ad@.near',
    ]) {
      expect(NearAccountId.safeParse(bad).success).toBe(false);
    }
  });
});

describe('API bodies', () => {
  test('EnrollBody', () => {
    const pk = Buffer.alloc(32, 7).toString('base64url');
    expect(EnrollBody.safeParse({ enrollCode: 'ABCD2345', publicKeyEd25519: pk }).success).toBe(
      true,
    );
    expect(EnrollBody.safeParse({ enrollCode: 'abcd2345', publicKeyEd25519: pk }).success).toBe(
      false,
    );
    expect(EnrollBody.safeParse({ enrollCode: 'ABCD0345', publicKeyEd25519: pk }).success).toBe(
      false,
    );
    expect(
      EnrollBody.safeParse({ enrollCode: 'ABCD2345', publicKeyEd25519: 'short' }).success,
    ).toBe(false);
  });
  test('SubmitBody requires padded base64', () => {
    expect(SubmitBody.safeParse({ signedDelegateAction: 'AAAA' }).success).toBe(true);
    expect(SubmitBody.safeParse({ signedDelegateAction: 'AAA' }).success).toBe(false);
    expect(SubmitBody.safeParse({ signedDelegateAction: 'AAAA', extra: 1 }).success).toBe(false);
  });
});

describe('Approval', () => {
  test('parses the contract example shape', () => {
    const a = {
      id: 'apr_01JC0000000000000000000000',
      userId: 'usr_01JC0000000000000000000000',
      kind: 'invest',
      plan: {
        kind: 'invest',
        fromAsset: 'USDC',
        amountUsd: '50',
        portfolioId: 'eth-momentum',
        quoteId: 'q_1',
      },
      title: 'Swap · USDC → ETH Momentum',
      amountDisplay: '$50.00',
      facts: [{ label: 'Fee', value: '$0.12' }],
      signerId: 'tobi.penny.near',
      receiverId: 'usdc-contract.near',
      actions: [
        {
          type: 'FunctionCall',
          methodName: 'ft_transfer_call',
          args: { amount: '50000000' },
          gas: '30000000000000',
          deposit: '1',
        },
      ],
      nonce: '1234',
      maxBlockHeight: '123456789',
      expiresAt: '2026-11-05T19:00:00Z',
      status: 'pending',
      planHash: 'A'.repeat(43),
    };
    expect(Approval.safeParse(a).success).toBe(true);
    expect(Approval.safeParse({ ...a, nonce: '-1' }).success).toBe(false);
    expect(Approval.safeParse({ ...a, status: 'done' }).success).toBe(false);
  });
});

describe('age proof wire shape', () => {
  const DID = `did:ccd:testnet:cred:${'ab'.repeat(48)}`;
  const CHALLENGE = 'c'.repeat(64);
  /** One presentation as the SDK writes it: its bytes are the SDK's, not ours. */
  const presentation = {
    presentationContext: CHALLENGE,
    type: 'VerifiablePresentation',
    proof: { threshold: 1, proofs: [] },
    verifiableCredential: [{ type: ['VerifiableCredential'] }],
  };

  test('the device signs a message that names the account and the DID', () => {
    expect(ageChallengeMessage('tobi.penny.near', DID, 1_760_000_000)).toBe(
      `penny-age:challenge:v1:tobi.penny.near:${DID}:1760000000`,
    );
    expect(ageVerifyMessage('tobi.penny.near', CHALLENGE, 1_760_000_000)).toBe(
      `penny-age:verify:v1:tobi.penny.near:${CHALLENGE}:1760000000`,
    );
  });

  test('a challenge is 32 bytes as hex, and a DID is a Concordium account DID', () => {
    expect(AgeChallenge.safeParse(CHALLENGE).success).toBe(true);
    expect(AgeChallenge.safeParse('c'.repeat(62)).success).toBe(false);
    expect(AgeChallenge.safeParse('C'.repeat(64)).success).toBe(false);
    expect(AccountDid.safeParse(DID).success).toBe(true);
    expect(AccountDid.safeParse('did:ccd:testnet:cred:ab').success).toBe(false);
    expect(AccountDid.safeParse('did:ccd:devnet:cred:' + 'ab'.repeat(48)).success).toBe(false);
  });

  test('the request asks one range over dob, with the upper the engine computed', () => {
    const now = new Date('2026-11-05T19:00:00Z');
    expect(ageUpperBound(now)).toBe('20080101');
    expect(ageStatement(now)).toEqual([
      { type: 'AttributeInRange', attributeTag: 'dob', lower: AGE_FLOOR, upper: '20080101' },
    ]);
    const request = {
      challenge: CHALLENGE,
      credentialStatements: [{ id: DID, statement: ageStatement(now) }],
    };
    expect(AgeProofRequest.safeParse(request).success).toBe(true);
    expect(
      AgeProofRequest.safeParse({
        ...request,
        credentialStatements: [{ id: DID, statement: [] }],
      }).success,
    ).toBe(false);
  });

  test('a challenge response echoes the challenge it was minted under', () => {
    const now = new Date('2026-11-05T19:00:00Z');
    const res = {
      challenge: CHALLENGE,
      minAge: 18,
      network: 'testnet',
      upper: ageUpperBound(now),
      request: {
        challenge: CHALLENGE,
        credentialStatements: [{ id: DID, statement: ageStatement(now) }],
      },
      expiresAt: '2026-11-05T19:10:00Z',
    };
    const parsed = AgeChallengeResponse.parse(res);
    expect(parsed.request.challenge).toBe(parsed.challenge);
    expect(parsed.request.credentialStatements[0]?.id).toBe(DID);
    expect(AgeChallengeResponse.safeParse({ ...res, minAge: 21 }).success).toBe(false);
    expect(AgeChallengeResponse.safeParse({ ...res, network: 'devnet' }).success).toBe(false);
  });

  test('a presentation answers one challenge with exactly one credential', () => {
    const body = {
      accountId: 'tobi.penny.near',
      timestamp: 1_760_000_000,
      signature: 'A'.repeat(86),
      challenge: CHALLENGE,
      presentation,
    };
    expect(AgeVerifyBody.safeParse(body).success).toBe(true);
    expect(
      AgeVerifyBody.safeParse({
        ...body,
        presentation: { ...presentation, verifiableCredential: [] },
      }).success,
    ).toBe(false);
    expect(
      AgeVerifyBody.safeParse({
        ...body,
        presentation: {
          ...presentation,
          verifiableCredential: [{ type: ['VerifiableCredential'] }, { type: ['Other'] }],
        },
      }).success,
    ).toBe(false);
    expect(
      AgeVerifyBody.safeParse({
        ...body,
        presentation: { ...presentation, presentationContext: 'c'.repeat(62) },
      }).success,
    ).toBe(false);
    expect(
      AgeVerifyBody.safeParse({ ...body, presentation: { ...presentation, type: 'Credential' } })
        .success,
    ).toBe(false);
  });

  test('a verified answer names the range it covered and when it stops standing', () => {
    const res = {
      ok: true,
      minAge: 18,
      range: { lower: AGE_FLOOR, upper: '20080101' },
      validUntil: '2027-01-01T00:00:00Z',
    };
    expect(AgeVerifyResponse.safeParse(res).success).toBe(true);
    expect(AgeVerifyResponse.safeParse({ ...res, ok: false }).success).toBe(false);
    expect(
      AgeVerifyResponse.safeParse({ ...res, range: { lower: AGE_FLOOR, upper: '2008' } }).success,
    ).toBe(false);
  });
});
