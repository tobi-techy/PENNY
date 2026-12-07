import { z } from 'zod';
import { PasskeyRegistration } from './cards.ts';
import { DECIMAL_RE } from './decimal.ts';

// ---------- primitives ----------

export const Decimal = z.string().regex(DECIMAL_RE, 'must be a decimal like "12.50" (max 6 dp)');
export type Decimal = z.infer<typeof Decimal>;

/** NEAR account id rules (nomicon): 2..64 chars, lowercase, separators . _ - */
const NEAR_ACCOUNT_RE = /^(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/;
export const NearAccountId = z
  .string()
  .min(2)
  .max(64)
  .regex(NEAR_ACCOUNT_RE, 'not a valid NEAR account id');
export type NearAccountId = z.infer<typeof NearAccountId>;

/**
 * Concordium account addresses: base58, 48 to 56 characters. Mirrors ACCOUNT_RE and
 * isAccountAddress() in apps/engine/src/concordium/intents.ts, and Validate.isConcordiumAccount
 * in ios/PennyKit/Sources/PennyCore/Approval.swift; apps/engine/test/pay-agent-drift.test.ts
 * pins all three.
 */
const CONCORDIUM_ACCOUNT_RE = /^[1-9A-HJ-NP-Za-km-z]{48,56}$/;
export const ConcordiumAccountId = z
  .string()
  .min(48)
  .max(56)
  .regex(CONCORDIUM_ACCOUNT_RE, 'not a Concordium account address');
export type ConcordiumAccountId = z.infer<typeof ConcordiumAccountId>;
export function isConcordiumAccountId(s: string): boolean {
  return CONCORDIUM_ACCOUNT_RE.test(s);
}

/** u64 / u128 as decimal strings, no leading zeros (except "0"). */
export const U64String = z
  .string()
  .regex(/^(0|[1-9]\d{0,19})$/)
  .refine((s) => BigInt(s) <= 18446744073709551615n, 'exceeds u64');
export const U128String = z
  .string()
  .regex(/^(0|[1-9]\d{0,38})$/)
  .refine((s) => BigInt(s) <= 340282366920938463463374607431768211455n, 'exceeds u128');

export const Ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
export const ApprovalId = z.string().regex(/^apr_[0-9A-HJKMNP-TV-Z]{26}$/);
export const UserId = z.string().regex(/^usr_[0-9A-HJKMNP-TV-Z]{26}$/);

export const Base64Url = z.string().regex(/^[A-Za-z0-9_-]+$/);
export const Base64 = z
  .string()
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
  .min(4);

// ---------- Intent plans (LLM fills these; deterministic code validates) ----------

export const InvestPlan = z
  .object({
    kind: z.literal('invest'),
    fromAsset: z.literal('USDC'),
    amountUsd: Decimal,
    portfolioId: z.string().min(1).max(128),
    quoteId: z.string().min(1).max(256),
  })
  .strict();

export const SendPlan = z
  .object({
    kind: z.literal('send'),
    asset: z.enum(['USDC', 'NEAR']),
    amount: Decimal,
    to: NearAccountId,
    note: z.string().max(280).optional(),
  })
  .strict();

export const PayBillPlan = z
  .object({
    kind: z.literal('pay_bill'),
    billId: z.string().min(1).max(128),
    payee: z.string().min(1).max(128),
    amount: Decimal,
    /**
     * USDC (tUSD on testnet). Never native NEAR: in a meta-transaction the relayer,
     * not the user, pays any attached NEAR, so a NEAR bill would be paid by Penny.
     */
    asset: z.literal('USDC'),
  })
  .strict();

export const ErrandPlan = z
  .object({
    kind: z.literal('errand'),
    taskId: z.string().min(1).max(128),
    bidId: z.string().min(1).max(128),
    amount: Decimal,
    asset: z.literal('USDC'),
  })
  .strict();

export const SplitPlan = z
  .object({
    kind: z.literal('split'),
    total: Decimal,
    participants: z
      .array(z.object({ handle: z.string().min(1).max(64), share: Decimal }).strict())
      .min(2)
      .max(20),
  })
  .strict();

// ---------- Bots (user-created crew members are data, not code) ----------

export const ToolRisk = z.enum(['read', 'write', 'money']);
export type ToolRisk = z.infer<typeof ToolRisk>;

export const BotSlug = z
  .string()
  .min(2)
  .max(32)
  .regex(/^[a-z][a-z0-9-]*[a-z0-9]$/, 'lowercase letters, digits and dashes');
export const ToolId = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/);

export const BotPermissions = z
  .object({
    canMoveMoney: z.boolean().default(false),
    perTxCap: Decimal.optional(),
    dailyCap: Decimal.optional(),
  })
  .strict();
export type BotPermissions = z.infer<typeof BotPermissions>;

export const CreateBotPlan = z
  .object({
    kind: z.literal('create_bot'),
    slug: BotSlug,
    name: z.string().min(1).max(40),
    soulMd: z.string().min(20).max(6000),
    toolIds: z.array(ToolId).max(24),
    permissions: BotPermissions,
  })
  .strict();
export type CreateBotPlan = z.infer<typeof CreateBotPlan>;

/**
 * A write action in an outside app (send an email, post a comment, book a
 * thing) proposed by a bot. Executed by the engine only after Face ID
 * approval, through the connector layer. Never money.
 */
export const WritePlan = z
  .object({
    kind: z.literal('write'),
    toolkit: z
      .string()
      .min(2)
      .max(32)
      .regex(/^[a-z][a-z0-9-]*$/),
    toolSlug: z
      .string()
      .min(3)
      .max(80)
      .regex(/^[A-Z][A-Z0-9_]+$/),
    title: z.string().min(1).max(80),
    summary: z.string().min(1).max(300),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
export type WritePlan = z.infer<typeof WritePlan>;

/**
 * A bot asking for one more tool it needs to finish a task: a Face ID card
 * grants it, and the grant is appended to the bot's tool list. Read tools grant
 * the ability to read that app; write tools still propose each write, so the
 * card here widens what the bot may attempt, never what runs unattended.
 */
export const GrantBotPlan = z
  .object({
    kind: z.literal('grant_bot'),
    slug: BotSlug,
    toolId: ToolId,
    /** The bot's own words for why it needs this, shown on the card. */
    why: z.string().min(1).max(200),
  })
  .strict();
export type GrantBotPlan = z.infer<typeof GrantBotPlan>;

export const IntentPlan = z.discriminatedUnion('kind', [
  InvestPlan,
  SendPlan,
  PayBillPlan,
  ErrandPlan,
  SplitPlan,
  CreateBotPlan,
  WritePlan,
  GrantBotPlan,
]);
export type IntentPlan = z.infer<typeof IntentPlan>;
export type IntentKind = IntentPlan['kind'];

/** Plans that move money. `split`, `create_bot`, `write` and `grant_bot` never move money. */
export type MoneyPlan = Exclude<
  IntentPlan,
  { kind: 'split' } | { kind: 'create_bot' } | { kind: 'write' } | { kind: 'grant_bot' }
>;
export function isMoneyPlan(p: IntentPlan): p is MoneyPlan {
  return (
    p.kind !== 'split' && p.kind !== 'create_bot' && p.kind !== 'write' && p.kind !== 'grant_bot'
  );
}

/** USD-equivalent amount a plan moves, as a Decimal string. NEAR needs a price. */
export function planAmount(p: MoneyPlan): { asset: 'USDC' | 'NEAR'; amount: string } {
  switch (p.kind) {
    case 'invest':
      return { asset: 'USDC', amount: p.amountUsd };
    case 'send':
      return { asset: p.asset, amount: p.amount };
    case 'pay_bill':
      return { asset: p.asset, amount: p.amount };
    case 'errand':
      return { asset: 'USDC', amount: p.amount };
  }
}

export function planRecipient(p: MoneyPlan): string | null {
  switch (p.kind) {
    case 'send':
      return p.to;
    case 'pay_bill':
      return `bill:${p.payee}`;
    case 'errand':
      return `errand:${p.taskId}`;
    case 'invest':
      return null;
  }
}

// ---------- NEAR actions ----------

const JsonValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(JsonValue),
    z.record(z.string(), JsonValue),
  ]),
);

export const FunctionCallAction = z
  .object({
    type: z.literal('FunctionCall'),
    methodName: z.string().min(1).max(256),
    args: z.record(z.string(), JsonValue),
    gas: U64String,
    deposit: U128String,
  })
  .strict();

export const TransferAction = z
  .object({
    type: z.literal('Transfer'),
    deposit: U128String,
  })
  .strict();

export const NearAction = z.discriminatedUnion('type', [FunctionCallAction, TransferAction]);
export type NearAction = z.infer<typeof NearAction>;

// ---------- Approval ----------

export const ApprovalStatus = z.enum([
  'pending',
  'signed',
  'relayed',
  'settled',
  'failed',
  'expired',
  'cancelled',
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const Fact = z.object({ label: z.string().max(40), value: z.string().max(80) }).strict();

export const ApprovalKind = z.enum([
  'invest',
  'send',
  'pay_bill',
  'errand',
  'create_bot',
  'write',
  'grant_bot',
  'pay_agent',
]);
export type ApprovalKind = z.infer<typeof ApprovalKind>;

/**
 * Kinds whose approval the enrolled device signs over the plan message
 * (penny-approval:v1:<id>:<planHash>) instead of a NEP-366 delegate action: they carry no NEAR
 * actions, because the plan is the whole instruction. Swift mirrors this list in
 * ApprovalKind.isPlanSigned, and apps/engine/test/pay-agent-drift.test.ts pins the two.
 */
export const PLAN_SIGNED_KINDS = ['create_bot', 'write', 'grant_bot', 'pay_agent'] as const;
export type PlanSignedKind = (typeof PLAN_SIGNED_KINDS)[number];
export function isPlanSignedKind(kind: string): kind is PlanSignedKind {
  return (PLAN_SIGNED_KINDS as readonly string[]).includes(kind);
}

/**
 * Message the device signs (ed25519, enrolled key) for approvals that carry no
 * NEAR actions, e.g. create_bot. PROPOSED contract addition (v0.1 doc has none).
 */
export function planApprovalMessage(approvalId: string, planHashValue: string): string {
  return `penny-approval:v1:${approvalId}:${planHashValue}`;
}

/** Messages the enrolled device signs (ed25519) for account-level operations. */
export function deviceRevokeMessage(
  accountId: string,
  deviceId: string,
  timestampSec: number,
): string {
  return `penny-device:revoke:v1:${accountId}:${deviceId}:${timestampSec}`;
}
export function policyUpdateMessage(
  accountId: string,
  perTxUsd: string,
  dailyUsd: string,
  blockNewRecipientsOverUsd: string,
  timestampSec: number,
): string {
  return `penny-policy:v1:${accountId}:${perTxUsd}:${dailyUsd}:${blockNewRecipientsOverUsd}:${timestampSec}`;
}
export function historyRequestMessage(accountId: string, timestampSec: number): string {
  return `penny-history:v1:${accountId}:${timestampSec}`;
}

/** https with a host: the phone refuses to pay anything else, so the engine must not draw it. */
function isHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname !== '';
  } catch {
    return false;
  }
}

/**
 * The pay_agent plan as it crosses the wire: a press pays a Concordium account in atomic CCD, so
 * the plan is not a NEAR IntentPlan and carries no actions. Mirrors PayAgentPlan in
 * apps/engine/src/x402/plan.ts (the engine re-reads the payee's badge at press time, before the
 * payer starts). Strict at every level, and as strict as the phone: an https url, a Concordium
 * payee and a positive amount within u64, so createPayApproval never draws a card the phone
 * would refuse to sign. apps/engine/test/pay-agent-drift.test.ts pins the two.
 */
export const PayAgentWirePlan = z
  .object({
    kind: z.literal('pay_agent'),
    url: z.string().url().max(1000).refine(isHttpsUrl, 'must be an https url'),
    payee: ConcordiumAccountId,
    amountAtomic: U64String.refine(
      (s) => s !== '0',
      'must be a positive whole amount of atomic CCD',
    ),
    asset: z.literal('CCD'),
    network: z.string().min(2).max(40),
    badge: z
      .object({
        agent: z.string().min(1).max(80),
        badge: z.string().min(1).max(80),
        checkedAt: z.iso.datetime(),
      })
      .strict(),
    expiresAt: z.iso.datetime(),
  })
  .strict();
export type PayAgentWirePlan = z.infer<typeof PayAgentWirePlan>;

export const Approval = z
  .object({
    id: ApprovalId,
    userId: UserId,
    kind: ApprovalKind,
    /** The exact plan that was hashed. Devices recompute planHash from this. */
    plan: z.union([IntentPlan, PayAgentWirePlan]),
    title: z.string().min(1).max(80),
    amountDisplay: z.string().min(1).max(40),
    facts: z.array(Fact).max(8),
    signerId: NearAccountId,
    /** The credit side: a NEAR account for money plans, the plan's payee for pay_agent. */
    receiverId: z.union([NearAccountId, ConcordiumAccountId]),
    actions: z.array(NearAction).max(8),
    nonce: U64String,
    maxBlockHeight: U64String,
    expiresAt: z.iso.datetime(),
    status: ApprovalStatus,
    planHash: Base64Url.length(43),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.kind === 'pay_agent') {
      // One rule the whole pay path rests on: the account the sheet and the signature name is
      // the account the plan pays, and nothing else moves in the same press.
      if (a.plan.kind !== 'pay_agent') {
        ctx.addIssue({
          code: 'custom',
          path: ['plan'],
          message: 'a pay_agent approval carries a pay_agent plan',
        });
        return;
      }
      if (a.receiverId !== a.plan.payee) {
        ctx.addIssue({
          code: 'custom',
          path: ['receiverId'],
          message: 'a pay_agent approval pays its plan payee',
        });
      }
      if (a.actions.length !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['actions'],
          message: 'a pay_agent approval carries no NEAR actions',
        });
      }
      return;
    }
    if (a.plan.kind === 'pay_agent') {
      ctx.addIssue({
        code: 'custom',
        path: ['plan'],
        message: 'only a pay_agent approval carries a pay_agent plan',
      });
    }
    const wantEmpty = isPlanSignedKind(a.kind);
    if (wantEmpty ? a.actions.length !== 0 : a.actions.length < 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['actions'],
        message: `money approvals need at least one action; ${PLAN_SIGNED_KINDS.join(', ')} approvals carry none`,
      });
    }
  });
export type Approval = z.infer<typeof Approval>;

// ---------- Engine HTTP API bodies ----------

export const ENROLL_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const EnrollCode = z
  .string()
  .length(8)
  .regex(/^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{8}$/);

export const EnrollBody = z
  .object({
    enrollCode: EnrollCode,
    /** base64url, exactly 32 raw bytes (43 chars, unpadded) */
    publicKeyEd25519: Base64Url.length(43),
    appAttest: z.string().max(16_384).optional(),
    appAttestChallengeId: z.string().min(3).max(64).optional(),
    /** ios_app (default, has the iMessage extension) or web_passkey (no install). */
    platform: z.enum(['ios_app', 'web_passkey']).optional(),
    /** web_passkey: the passkey made on this phone, checked on the server. */
    passkey: PasskeyRegistration.optional(),
    passkeyChallengeId: z.string().min(3).max(64).optional(),
  })
  .strict()
  .refine((b) => b.platform !== 'web_passkey' || (b.passkey && b.passkeyChallengeId), {
    message: 'web_passkey enrollment needs a passkey',
    path: ['passkey'],
  });
export type EnrollBody = z.infer<typeof EnrollBody>;

export const EnrollResponse = z
  .object({
    userId: UserId,
    accountId: NearAccountId,
    deviceId: z.string().min(3).max(64),
    status: z.enum(['created', 'dry_run']),
  })
  .strict();

export const SubmitBody = z.union([
  z
    .object({
      /** base64 (standard, padded) borsh-encoded NEP-366 SignedDelegateAction */
      signedDelegateAction: Base64.max(16_384),
    })
    .strict(),
  z
    .object({
      /** base64url ed25519 signature (64 bytes) over planApprovalMessage(). create_bot only. */
      planSignature: Base64Url.length(86),
    })
    .strict(),
]);
export type SubmitBody = z.infer<typeof SubmitBody>;

export const DeclineBody = z.object({ reason: z.string().max(140).optional() }).strict();

export const StatusStep = z
  .object({
    label: z.string(),
    state: z.enum(['todo', 'active', 'done', 'failed']),
  })
  .strict();

export const ApprovalStatusResponse = z
  .object({
    id: ApprovalId,
    status: ApprovalStatus,
    txHash: z.string().nullable(),
    steps: z.array(StatusStep),
  })
  .strict();
export type ApprovalStatusResponse = z.infer<typeof ApprovalStatusResponse>;

// ---------- Photon / Spectrum webhook (Stable) ----------
// Forward-compatible: unknown fields tolerated, unknown content types allowed.

const SpectrumSpace = z.looseObject({
  id: z.string().min(1),
  platform: z.string().min(1),
  type: z.string().optional(),
  phone: z.string().optional(),
});

const SpectrumContent = z.looseObject({ type: z.string(), text: z.string().optional() });

export const SpectrumMessagesEvent = z.looseObject({
  event: z.literal('messages'),
  space: SpectrumSpace,
  message: z.looseObject({
    id: z.string().min(1).max(512),
    platform: z.string(),
    direction: z.string(),
    timestamp: z.string(),
    sender: z.looseObject({ id: z.string().min(1), platform: z.string() }),
    space: SpectrumSpace.optional(),
    content: SpectrumContent,
  }),
});
export type SpectrumMessagesEvent = z.infer<typeof SpectrumMessagesEvent>;

// ---------- Concordium ID age proofs (zero knowledge, over `dob`) ----------
//
// One question is asked of the person's Concordium ID credential: is your date of
// birth before the bound this build computes? The answer is a zero-knowledge range
// proof, so the verifier learns "yes" or "no" and nothing else — no birth date, no
// name, no attribute value at all. The proof is produced holder-side, with the
// credential secret the holder alone has; the engine only ever checks one.
//
// The shapes below are the wire between the iOS prover and this side, and they are
// pinned by test/schemas.test.ts so the two cannot drift.

/** The one age this build asks about. */
export const AGE_MIN = 18;

/**
 * The floor of the range. A range proof has to be bounded on both sides, and no
 * living identity was issued with a birth date before 1800: the proof says "born
 * between 1800 and the bound", never "born on" any day.
 */
export const AGE_FLOOR = '18000101';

/** How long one verified proof stands before the person proves again. */
export const AGE_PROOF_TTL_MS = 30 * 24 * 60 * 60_000;

/** A challenge, and the presentation context that answers it: 32 raw bytes, hex. */
export const AgeChallenge = z.string().regex(/^[0-9a-f]{64}$/, 'must be 32 bytes as hex');
export type AgeChallenge = z.infer<typeof AgeChallenge>;

/** A credential id as the SDK writes it: the subject the proof is made for. */
export const AccountDid = z
  .string()
  .regex(/^did:ccd:(testnet|mainnet):cred:[0-9a-f]{96}$/, 'not a Concordium account DID');
export type AccountDid = z.infer<typeof AccountDid>;

/**
 * The bound this build computes for `now`: the first day of the year `minAge`
 * years back. Someone born before it is `minAge` on 1 January of this year and so
 * certainly `minAge` today, which is the only thing the proof claims.
 */
export function ageUpperBound(now: Date, minAge = AGE_MIN): string {
  const year = String(now.getUTCFullYear() - minAge).padStart(4, '0');
  return `${year}0101`;
}

export const AgeRangeStatement = z
  .object({
    type: z.literal('AttributeInRange'),
    attributeTag: z.literal('dob'),
    /** YYYYMMDD, inclusive low end. */
    lower: z.string().regex(/^\d{8}$/),
    /** YYYYMMDD, the exclusive high end: born before this. */
    upper: z.string().regex(/^\d{8}$/),
  })
  .strict();
export type AgeRangeStatement = z.infer<typeof AgeRangeStatement>;

/** The one statement this build asks for, as the SDK takes it: an array of ranges. */
export function ageStatement(now: Date, minAge = AGE_MIN): AgeRangeStatement[] {
  return [
    {
      type: 'AttributeInRange',
      attributeTag: 'dob',
      lower: AGE_FLOOR,
      upper: ageUpperBound(now, minAge),
    },
  ];
}

export const AgeCredentialStatement = z
  .object({
    /** The DID the credential is claimed for; the verifier checks it against the proof. */
    id: AccountDid,
    statement: z.array(AgeRangeStatement).length(1),
  })
  .strict();
export type AgeCredentialStatement = z.infer<typeof AgeCredentialStatement>;

/**
 * What the engine mints, and what `sdk.verifyPresentation` echoes back once the
 * presentation checks out. `challenge` is the hex of the 32 bytes the engine drew.
 */
export const AgeProofRequest = z
  .object({
    challenge: AgeChallenge,
    credentialStatements: z.array(AgeCredentialStatement).length(1),
  })
  .strict();
export type AgeProofRequest = z.infer<typeof AgeProofRequest>;

/**
 * A presentation as the prover writes it. Loose on purpose: the bytes inside
 * `proof` and each credential's `proof` are the SDK's, not ours, and the engine
 * hands the whole thing to `sdk.verifyPresentation` rather than re-encoding it.
 * What is pinned is what this side reads: the challenge it answers, the type, and
 * that there is exactly one credential.
 */
export const AgePresentation = z.looseObject({
  presentationContext: AgeChallenge,
  type: z.literal('VerifiablePresentation'),
  proof: z.unknown(),
  verifiableCredential: z.array(z.unknown()).length(1),
});
export type AgePresentation = z.infer<typeof AgePresentation>;

/** The device-signed body that asks for a fresh challenge. */
export const AgeChallengeBody = z
  .object({
    accountId: NearAccountId,
    timestamp: z.number().int().nonnegative(),
    /**
     * The Concordium ID credential's DID the person will prove with. The challenge is
     * minted for it and the proof has to come back for the same one, so a request
     * drawn for one credential cannot be answered with another.
     */
    did: AccountDid,
    /** base64url ed25519 (64 bytes) over ageChallengeMessage(). */
    signature: Base64Url.length(86),
    appAssertion: z.string().max(16_384).optional(),
  })
  .strict();
export type AgeChallengeBody = z.infer<typeof AgeChallengeBody>;

export const AgeChallengeResponse = z
  .object({
    challenge: AgeChallenge,
    minAge: z.literal(AGE_MIN),
    network: z.enum(['testnet', 'mainnet']),
    upper: z.string().regex(/^\d{8}$/),
    /** The request the prover answers. It carries the same challenge it is minted under. */
    request: AgeProofRequest,
    expiresAt: z.iso.datetime(),
  })
  .strict();
export type AgeChallengeResponse = z.infer<typeof AgeChallengeResponse>;

/** The body that hands back a presentation for a challenge this build minted. */
export const AgeVerifyBody = z
  .object({
    accountId: NearAccountId,
    timestamp: z.number().int().nonnegative(),
    /** base64url ed25519 (64 bytes) over ageVerifyMessage(). */
    signature: Base64Url.length(86),
    challenge: AgeChallenge,
    presentation: AgePresentation,
    appAssertion: z.string().max(16_384).optional(),
  })
  .strict();
export type AgeVerifyBody = z.infer<typeof AgeVerifyBody>;

export const AgeVerifyResponse = z
  .object({
    ok: z.literal(true),
    minAge: z.literal(AGE_MIN),
    /** The range the accepted proof covered, verbatim: lower..upper, YYYYMMDD. */
    range: z
      .object({ lower: z.string().regex(/^\d{8}$/), upper: z.string().regex(/^\d{8}$/) })
      .strict(),
    /** When this verification stops standing. Past it the payment gate refuses again. */
    validUntil: z.iso.datetime(),
  })
  .strict();
export type AgeVerifyResponse = z.infer<typeof AgeVerifyResponse>;

/** The message the enrolled device signs to ask for a challenge. */
export function ageChallengeMessage(accountId: string, did: string, timestampSec: number): string {
  return `penny-age:challenge:v1:${accountId}:${did}:${timestampSec}`;
}

/** The message the enrolled device signs to hand back a presentation. */
export function ageVerifyMessage(
  accountId: string,
  challenge: string,
  timestampSec: number,
): string {
  return `penny-age:verify:v1:${accountId}:${challenge}:${timestampSec}`;
}
