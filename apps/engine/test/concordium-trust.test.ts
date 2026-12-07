import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { ConcordiumClient } from '@penny/concordium';
import {
  AGE_FLOOR,
  AGE_MIN,
  ageChallengeMessage,
  ageVerifyMessage,
  planApprovalMessage,
} from '@penny/shared';
import { sql } from 'drizzle-orm';
import type { ServiceQuote } from '../src/brain/x402.ts';
import { isAccountAddress, trustAsk } from '../src/concordium/intents.ts';
import { TrustSurface } from '../src/concordium/trust.ts';
import { handleInbound } from '../src/inbound.ts';
import { sha256Hex } from '../src/lib/crypto.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { PassportDeps } from '../src/passport/routes.ts';
import { AgeVerifier } from '../src/x402/age.ts';
import type { PayAgent, PayOutcome, SpawnFn } from '../src/x402/payer.ts';
import { evaluatePayAgent, PAY_PLAN_TTL_MS, PayAgentPlan } from '../src/x402/plan.ts';
import {
  deviceKeys,
  enrolledUser,
  idemKey,
  makeEngine,
  scriptedModel,
  type TestEngine,
  tokenFromUrl,
} from './helpers.ts';

const ROOT = join(import.meta.dir, '..', '..', '..');
const OWNER = '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT';
const PENNY_BADGE = 'JyP9Wd81dn3JwiAs6agks';
const SERVICE = 'https://guard.test/guard/review?topic=acme-ltd';
const TX = 'd'.repeat(64);

/** A standing age proof that has not run out at the moment the plan tests press. */
const AGE_OK = new Date('2027-01-01T00:00:00Z');
/** A challenge's bound, the first of January `minAge` years back. */
const AGE_UPPER = '20080101';
/** The credential the fake age child verifies for. */
const AGE_DID = `did:ccd:testnet:cred:${'ab'.repeat(48)}`;
/** The account the fake age child says the credential belongs to. */
const AGE_ACCOUNT = '4jyiF5HCKtADp9AgUdbEb4rNtqFTp3UvkJ4asxTkgzvSSVcsCr';

/** Words that must never reach a person. Card copy and replies are read, not parsed. */
const PLAIN = /\b(transactions?|signature|nonce|gas|relayer|ed25519)\b/i;

const passport: PassportDeps = {
  configPath: join(ROOT, 'config', 'concordium-agents.json'),
  agentsDir: join(ROOT, 'agents'),
  log: { warn: () => {} },
};

const QUOTE: ServiceQuote = {
  ok: true,
  status: 402,
  needsPayment: true,
  network: 'concordium-testnet',
  scheme: 'exact',
  payTo: OWNER,
  amountAtomic: '250000',
  amountCcd: '0.25',
  asset: 'CCD',
  description: 'one guarded review',
};

type BadgeVerdict = 'verified' | 'invalid' | 'revoked' | 'unknown' | 'unavailable';

function record(badge: string) {
  return {
    tokenId: 1169,
    tokenAddress: badge,
    agentUri: 'https://penny-passport.vercel.app/agents/penny/agent-card.json',
    ownerAccount: OWNER,
    status: 'Active',
    badgeValid: true,
    checks: {},
    issues: [],
    network: 'testnet',
    raw: {},
  } as never;
}

/** The registry client, answering without a network. */
function fakeClient(opts: { verdict?: BadgeVerdict; throws?: boolean } = {}) {
  const checked: string[] = [];
  const client = {
    async verifyBadge(id: string) {
      checked.push(id);
      if (opts.throws) throw new Error('registry unreachable');
      return {
        verdict: opts.verdict ?? 'verified',
        badge: id,
        network: 'testnet',
        checkedAt: '2026-11-28T00:00:00.000Z',
        check: record(id),
      };
    },
    async verifyOwner(account: string) {
      if (opts.throws) throw new Error('registry unreachable');
      const verdict = opts.verdict ?? 'verified';
      const ok = verdict === 'verified';
      const mine = { ...(record(PENNY_BADGE) as object), badgeValid: ok };
      return {
        verdict,
        badge: '',
        network: 'testnet',
        checkedAt: '2026-11-28T00:00:00.000Z',
        check: record(PENNY_BADGE),
        account,
        agents: ok ? [mine, record('JyP9WeDVZoYEmqQfdWWtd')] : [mine],
        validCount: ok ? 2 : 0,
        invalidCount: ok ? 0 : 1,
      };
    },
  } as unknown as ConcordiumClient;
  return { client, checked };
}

/** What the payee's account looks like in the registry, at any moment. */
let liveVerdict: BadgeVerdict = 'verified';

/**
 * The engine's own registry client. The press asks this one, separately from
 * whatever client drew the card, which is what lets a test take a badge away
 * between the two.
 */
const engineClient = {
  async verifyOwner(account: string) {
    const valid = liveVerdict === 'verified';
    return {
      verdict: liveVerdict,
      badge: '',
      network: 'testnet',
      checkedAt: new Date().toISOString(),
      check: record(PENNY_BADGE),
      account,
      agents: [{ ...(record(PENNY_BADGE) as object), badgeValid: valid }],
      validCount: valid ? 1 : 0,
      invalidCount: valid ? 0 : 1,
    };
  },
} as unknown as ConcordiumClient;

let t: TestEngine;
let u: Awaited<ReturnType<typeof enrolledUser>>;
let chatCalls: () => number;
/** What the payer would answer on the next press; a promise holds one in flight. */
let payResult: PayOutcome | Promise<PayOutcome> = {
  status: 'settled',
  price: '0.25',
  payee: OWNER,
  txHash: TX,
  explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
};
let paid: { userId: string; url: string; amountAtomic: string; payTo?: string }[] = [];
/**
 * What the seller says now, asked again by the press itself. The card is drawn
 * from a `surface()` quote; this is the engine-level read the press makes just
 * before the payer starts, so a test can move the payee between the two, or hold
 * the press at that read with a promise it never resolves until the test does.
 */
let liveQuote: ServiceQuote | Promise<ServiceQuote> = QUOTE;

const payAgent: PayAgent = async (input) => {
  paid.push(input);
  return payResult;
};

function surface(
  over: {
    client?: ConcordiumClient | undefined;
    quote?: ServiceQuote | (() => Promise<ServiceQuote>);
    serviceUrl?: string | null;
    ceilingAtomic?: string;
  } = {},
): TrustSurface {
  const q = over.quote;
  return new TrustSurface({
    sender: t.engine.services.cards,
    publicBaseUrl: 'https://penny.test',
    passport,
    ...(over.client === undefined && 'client' in over
      ? {}
      : { concordium: over.client ?? fakeClient().client }),
    ...(over.serviceUrl === null
      ? {}
      : {
          x402: {
            serviceUrl: over.serviceUrl ?? SERVICE,
            quote: async () => (typeof q === 'function' ? q() : (q ?? QUOTE)),
            ...(over.ceilingAtomic ? { ceilingAtomic: over.ceilingAtomic } : {}),
          },
        }),
    log: createLogger('silent'),
    now: () => new Date('2026-11-05T19:00:00Z'),
  });
}

beforeAll(async () => {
  const chat = scriptedModel([{ text: 'the model should not be here' }]);
  chatCalls = chat.calls;
  t = await makeEngine({
    chat,
    extra: {
      sleep: async () => {},
      x402Pay: payAgent,
      concordium: engineClient,
      x402PayCeilingAtomic: '1000000',
      x402: { serviceUrl: SERVICE, quote: async () => await liveQuote },
    },
  });
  u = await enrolledUser(t);
  // Paying another agent is what a proof of age unlocks, and these cards pay:
  // without a standing proof every press below would refuse at the gate.
  await proveAge(u.userId);
}, 120_000);

afterAll(async () => {
  await t?.db.close();
});

const press = (token: string, buttonId: string) =>
  t.engine.app.request(`/v1/cards/by-token/${token}/press`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idemKey() },
    body: JSON.stringify({ buttonId }),
  });

/**
 * Give this user a standing proof of age the way the routes do: a challenge this
 * build minted, claimed once, and verified. Nothing here fabricates a badge: the
 * row is what a real verification leaves behind, and the gate reads it.
 */
async function proveAge(
  userId: string,
  validUntil = new Date('2027-01-01T00:00:00Z'),
): Promise<void> {
  const ageProofs = t.engine.repos.ageProofs;
  const challenge = 'c'.repeat(64);
  const now = new Date('2026-11-05T18:59:00Z');
  await ageProofs.issue({
    userId,
    did: AGE_DID,
    challenge,
    upper: AGE_UPPER,
    minAge: AGE_MIN,
    expiresAt: new Date('2026-11-05T19:09:00Z'),
  });
  if (!(await ageProofs.claim({ userId, challenge, now }))) {
    throw new Error('the challenge could not be claimed');
  }
  await ageProofs.markVerified({
    challenge,
    account: AGE_ACCOUNT,
    range: { lower: AGE_FLOOR, upper: AGE_UPPER },
    validUntil,
    now,
  });
}

/** The newest card's token, from a live card bubble or a link card text. */
function lastToken(): string {
  const live = tokenFromUrl(t.messaging.cards.at(-1)?.card.url);
  return live || tokenFromUrl(t.messaging.texts.at(-1)?.text);
}

async function cardOf(token: string) {
  const row = await t.engine.repos.cards.byTokenHash(sha256Hex(token));
  if (!row) throw new Error('no card stored for that token');
  return row;
}

/** What the person is actually asked to look at. */
function copyOf(row: Awaited<ReturnType<typeof cardOf>>): string {
  return [
    row.title,
    row.amount ?? '',
    ...row.lines.map((l) => `${l.label}: ${l.value}`),
    row.statusLine ?? '',
  ].join(' | ');
}

/** A pay plan as the quote card carries one, with any field overridden. */
function plan(over: Record<string, unknown> = {}) {
  return {
    kind: 'pay_agent',
    url: SERVICE,
    payee: OWNER,
    amountAtomic: '250000',
    asset: 'CCD',
    network: 'concordium-testnet',
    badge: { agent: 'Penny', badge: PENNY_BADGE, checkedAt: '2026-11-05T19:00:00.000Z' },
    expiresAt: new Date(new Date('2026-11-05T19:00:00Z').getTime() + PAY_PLAN_TTL_MS).toISOString(),
    ...over,
  };
}

function inboundDeps(trust: TrustSurface) {
  const e = t.engine;
  return {
    users: e.repos.users,
    messages: e.repos.messages,
    crew: e.services.crew,
    onboarding: e.services.onboarding,
    messaging: t.messaging,
    userLimiter: { take: () => 0 } as never,
    log: createLogger('silent'),
    approvals: e.services.approvals,
    trust,
  };
}

let seq = 0;
function inbound(text: string) {
  seq += 1;
  return {
    event: 'messages',
    space: { id: `any;-;${u.space.userHandle}`, platform: 'imessage', type: 'dm' },
    message: {
      id: `msg-trust-${seq}`,
      platform: 'imessage',
      direction: 'inbound',
      timestamp: new Date().toISOString(),
      sender: { id: u.space.userHandle, platform: 'imessage' },
      content: { type: 'text', text },
    },
  } as never;
}

describe('reading the question before the model sees it', () => {
  test('a crew name with a question about trust is a badge check', () => {
    expect(trustAsk('who is behind guard?')).toEqual({ kind: 'badge', subject: 'guard' });
    expect(trustAsk('is penny legit?')).toEqual({ kind: 'badge', subject: 'penny' });
    expect(trustAsk('show me invest’s badge')).toEqual({ kind: 'badge', subject: 'invest' });
  });

  test('a typed badge id or account is a lookup, read case-sensitively', () => {
    expect(trustAsk(PENNY_BADGE)).toEqual({ kind: 'badge', subject: PENNY_BADGE });
    expect(trustAsk(`check ${OWNER} for me`)).toEqual({ kind: 'badge', subject: OWNER });
    expect(isAccountAddress(OWNER)).toBe(true);
  });

  test('a crew name after "penny," is the subject of the price question', () => {
    // Addressing Penny first is the usual form in a group thread; the question is
    // still about guard's price, and the card it draws must be guard's.
    expect(trustAsk('penny, what does guard charge?')).toEqual({ kind: 'quote', subject: 'guard' });
    expect(trustAsk('penny, is guard legit?')).toEqual({ kind: 'badge', subject: 'guard' });
  });

  test('a crew member named as the addressee is not the subject of the question', () => {
    // "guard, what does penny charge?" is a question about Penny's price asked of
    // Guard; answering it with Guard's price would name the wrong account on the
    // card. The name that opens the message is who it is spoken to, and the other
    // name in it is the subject.
    expect(trustAsk('guard, what does penny charge?')).toEqual({
      kind: 'quote',
      subject: 'penny',
    });
    expect(trustAsk('guard: is penny legit?')).toEqual({ kind: 'badge', subject: 'penny' });
    // Addressed to one of them and naming nobody else, the question is about the
    // one it is addressed to.
    expect(trustAsk('guard, how much do you charge?')).toEqual({ kind: 'quote', subject: 'guard' });
    expect(trustAsk('penny, how much do you charge?')).toEqual({
      kind: 'quote',
      subject: 'penny',
    });
  });

  test('a price for another agent is a quote, the market is not', () => {
    // The crew member the question named travels with the ask: one build reads one
    // service's price, and naming a different agent must not price the wrong one.
    expect(trustAsk('what does guard charge?')).toEqual({ kind: 'quote', subject: 'guard' });
    expect(trustAsk('how much does the review agent cost?')).toEqual({ kind: 'quote' });
    expect(trustAsk('what is the price of near?')).toBeNull();
    expect(trustAsk('what does eth cost today')).toBeNull();
  });

  test('a question that only mentions concordium or the registry is not a badge lookup', () => {
    // These were badge cards: the word concordium routed a general question to a
    // registry read and answered something nobody asked.
    expect(trustAsk('what is concordium?')).toBeNull();
    expect(trustAsk('is concordium down?')).toBeNull();
    expect(trustAsk('what does concordium charge?')).toBeNull();
    expect(trustAsk('is the registry up')).toBeNull();
    expect(trustAsk('how much do i owe guard?')).toBeNull();
    // With a crew name and trust vocabulary it is a badge check again.
    expect(trustAsk("is guard's registry entry valid?")).toEqual({
      kind: 'badge',
      subject: 'guard',
    });
    expect(trustAsk('is penny on chain?')).toEqual({ kind: 'badge', subject: 'penny' });
  });

  test('money and mail questions are not badge questions', () => {
    expect(trustAsk('send $25 to amara.testnet for the tap fix')).toBeNull();
    expect(trustAsk('what is my balance?')).toBeNull();
    expect(trustAsk('how much rent do i owe?')).toBeNull();
    expect(trustAsk('is my inbox real')).toBeNull();
    // Naming Penny or the Mail agent is not itself a trust question: these are
    // ordinary asks about the person's own things and belong to the model.
    expect(trustAsk('penny, show my balance')).toBeNull();
    expect(trustAsk('check my mail')).toBeNull();
    expect(trustAsk('hey penny, check my mail')).toBeNull();
    expect(trustAsk('penny can you check my mail please')).toBeNull();
    expect(trustAsk('penny, what did i spend this week?')).toBeNull();
    // With trust vocabulary it is a badge check again.
    expect(trustAsk('is mail legit?')).toEqual({ kind: 'badge', subject: 'mail' });
    expect(trustAsk('verify penny')).toEqual({ kind: 'badge', subject: 'penny' });
  });
});

describe('a badge check answers with what the registry says', () => {
  test('the crew badge card shows the badge, owner, pin and passport link', async () => {
    const { client, checked } = fakeClient();
    const reply = await surface({ client }).answer(u.userId, u.space, {
      kind: 'badge',
      subject: 'penny',
    });

    expect(checked).toEqual([PENNY_BADGE]);
    const row = await cardOf(lastToken());
    expect(row.type).toBe('done');
    expect(row.state).toBe('done');
    expect(copyOf(row)).toContain("Penny's badge");
    expect(row.lines).toContainEqual({ label: 'Badge', value: PENNY_BADGE });
    expect(row.lines).toContainEqual({ label: 'Status', value: 'verified on chain' });
    expect(row.lines).toContainEqual({ label: 'Owner', value: OWNER });
    expect(row.lines).toContainEqual({ label: 'Card pin', value: '3484d6ce155f…' });
    expect(row.lines).toContainEqual({ label: 'Network', value: 'concordium testnet' });
    expect(row.buttons).toContainEqual({
      id: 'passport',
      label: 'Open passport',
      action: 'open',
      value: 'https://penny.test/agents/penny',
    });
    expect(reply).toContain('checks out on chain');
    expect(reply).toContain(PENNY_BADGE);
    expect(PLAIN.test(reply)).toBe(false);
  });

  test('a registry that is down says so and never prints "verified"', async () => {
    const reply = await surface({ client: fakeClient({ throws: true }).client }).answer(
      u.userId,
      u.space,
      { kind: 'badge', subject: 'guard' },
    );

    const row = await cardOf(lastToken());
    expect(row.lines).toContainEqual({ label: 'Status', value: "registry didn't answer" });
    expect(row.type).toBe('plan');
    expect(row.statusLine).toBe("not verified: registry didn't answer");
    expect(reply).toContain("couldn't reach the registry");
    expect(reply).not.toContain('checks out');
    expect(copyOf(row)).not.toContain('checks out');
  });

  test('a badge the registry rejects is a plan card with the reason, not a pass', async () => {
    const reply = await surface({ client: fakeClient({ verdict: 'revoked' }).client }).answer(
      u.userId,
      u.space,
      { kind: 'badge', subject: 'mail' },
    );
    const row = await cardOf(lastToken());
    expect(row.lines).toContainEqual({ label: 'Status', value: 'revoked' });
    expect(row.type).toBe('plan');
    expect(reply).toContain("doesn't check out");
    expect(reply).not.toContain('checks out on chain');
  });

  test('a typed badge id is checked as typed', async () => {
    const { client, checked } = fakeClient();
    await surface({ client }).answer(u.userId, u.space, {
      kind: 'badge',
      subject: PENNY_BADGE,
    });
    expect(checked).toEqual([PENNY_BADGE]);
    const row = await cardOf(lastToken());
    expect(copyOf(row)).toContain('Badge check');
    expect(row.lines).toContainEqual({ label: 'Badge', value: PENNY_BADGE });
  });

  test('an account answers with how many of its badges hold up', async () => {
    const { client } = fakeClient();
    const reply = await surface({ client }).answer(u.userId, u.space, {
      kind: 'badge',
      subject: OWNER,
    });
    const row = await cardOf(lastToken());
    expect(row.lines).toContainEqual({ label: 'Badges', value: '2 of 2 valid' });
    expect(reply).toBe('2 of 2 badges under that account are valid on chain.');
  });

  test('badge checking switched off is named, not faked', async () => {
    const reply = await surface({ client: undefined, serviceUrl: null }).answer(u.userId, u.space, {
      kind: 'badge',
      subject: 'penny',
    });
    expect(reply).toContain('not set up');
    const row = await cardOf(lastToken());
    expect(row.lines).toContainEqual({ label: 'Status', value: 'not checked here' });
    expect(copyOf(row)).not.toContain('checks out');
  });

  test('every badge string a person reads is plain', async () => {
    const seen: string[] = [];
    const reply = await surface({ client: fakeClient().client }).answer(u.userId, u.space, {
      kind: 'badge',
      subject: 'penny',
    });
    seen.push(reply, copyOf(await cardOf(lastToken())));
    expect(seen.filter((s) => PLAIN.test(s))).toEqual([]);
  });
});

/** The approval a press minted on this card, in place of paying it. */
async function approvalOf(token: string) {
  const row = await cardOf(token);
  if (!row.approvalId) throw new Error('that card carries no approval');
  const approval = await t.engine.repos.approvals.get(row.approvalId);
  if (!approval) throw new Error('approval missing');
  return approval;
}

/** The enrolled device's signature over this approval's plan hash, as the phone sends it. */
async function approve(token: string) {
  const a = await approvalOf(token);
  return t.engine.services.approvals.submit(a.id, token, {
    planSignature: u.keys.sign(planApprovalMessage(a.id, a.planHash)),
  });
}

describe('the quote card: the press asks for Face ID, the signature pays', () => {
  beforeEach(() => {
    liveVerdict = 'verified';
  });

  test('reading a price spends nothing', async () => {
    paid = [];
    const reply = await surface().answer(u.userId, u.space, { kind: 'quote' });

    expect(paid).toEqual([]);
    const row = await cardOf(lastToken());
    expect(row.state).toBe('ready');
    // The card carries a plan, not a URL: what it pays, to whom, under which
    // badge, and until when.
    expect(row.payload).toEqual({
      x402Plan: {
        kind: 'pay_agent',
        url: SERVICE,
        payee: OWNER,
        amountAtomic: '250000',
        asset: 'CCD',
        network: 'concordium-testnet',
        badge: { agent: 'Penny', badge: PENNY_BADGE, checkedAt: '2026-11-05T19:00:00.000Z' },
        expiresAt: new Date(
          new Date('2026-11-05T19:00:00Z').getTime() + PAY_PLAN_TTL_MS,
        ).toISOString(),
      },
    });
    expect(row.buttons).toContainEqual({
      id: 'pay_agent',
      label: 'Approve and pay 0.25 CCD',
      action: 'pay',
    });
    expect(reply).toContain('0.25 CCD');
    expect(reply).toContain('approve');
  });
  test('a valid badge on an agent this build does not pay is refused as that, not as a bad badge', async () => {
    // The interesting judge path: someone else's agent with a live badge, whose
    // token is not one of the four this build is set up to pay. The refusal has to
    // name the allowlist, or it says "its badge is valid on chain" and refuses for
    // that reason.
    const stranger = {
      async verifyOwner(account: string) {
        // tokenId 4242 and a token address outside `config/concordium-agents.json`:
        // a live badge on an agent this build was never set up to pay.
        const mine = {
          ...(record('JyzXwQd81dn3JwiAs6agkz') as object),
          badgeValid: true,
          tokenId: 4242,
        };
        return {
          verdict: 'verified',
          badge: '',
          network: 'testnet',
          checkedAt: new Date().toISOString(),
          check: record('JyzXwQd81dn3JwiAs6agkz'),
          account,
          agents: [mine],
          validCount: 1,
          invalidCount: 0,
        };
      },
    } as unknown as ConcordiumClient;

    const reply = await surface({ client: stranger }).answer(u.userId, u.space, { kind: 'quote' });
    const row = await cardOf(lastToken());
    expect(row.buttons.map((b) => b.id)).not.toContain('pay_agent');
    expect(reply).toContain("isn't one of the agents this build is set up to pay");
    expect(copyOf(row)).toContain("isn't one of the agents this build is set up to pay");
  });
  test('the card says the most one payment can be before the press', async () => {
    await surface({ ceilingAtomic: '1000000' }).answer(u.userId, u.space, { kind: 'quote' });
    const row = await cardOf(lastToken());
    expect(row.lines).toContainEqual({ label: 'Most I can send', value: '1 CCD per payment' });
  });
  test('a press turns the quote into a Face ID approval and spends nothing', async () => {
    paid = [];
    payResult = {
      status: 'settled',
      price: '0.25',
      payee: OWNER,
      txHash: TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
    };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();

    const res = await press(token, 'pay_agent');
    expect(res.status).toBe(200);

    // The press asks for the signature instead of paying: no payer ran, and the
    // card the person was reading is now the card they approve, same row and URL.
    expect(paid).toEqual([]);
    const asking = await cardOf(token);
    expect(asking.kind).toBe('approval');
    expect(asking.type).toBe('pay_agent');
    expect(asking.state).toBe('ready');
    expect(asking.buttons).toEqual([
      { id: 'approve', label: 'Approve with Face ID', action: 'approve' },
      { id: 'decline', label: 'Not now', action: 'decline' },
    ]);

    const a = await approvalOf(token);
    expect(a.kind).toBe('pay_agent');
    expect(a.status).toBe('pending');
    expect(a.plan).toMatchObject({ payee: OWNER, amountAtomic: '250000' });
    expect(paid).toEqual([]);
  });

  test('a signature from another key never starts the payer', async () => {
    paid = [];
    payResult = {
      status: 'settled',
      price: '0.25',
      payee: OWNER,
      txHash: TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
    };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    await press(token, 'pay_agent');
    const a = await approvalOf(token);

    const rogue = deviceKeys();
    const refused = await t.engine.services.approvals
      .submit(a.id, token, { planSignature: rogue.sign(planApprovalMessage(a.id, a.planHash)) })
      .then(
        () => 200,
        (e) => (e as { status: number }).status,
      );
    expect(refused).toBe(422);
    expect(paid).toEqual([]);

    // Nothing was burned by the wrong key: the enrolled device signs the same
    // card and that is what pays.
    const row = await cardOf(token);
    expect(row.state).toBe('ready');
    expect(row.buttons.map((b) => b.id)).toContain('approve');
    expect(await approvalOf(token)).toMatchObject({ status: 'pending' });
    expect(await approve(token)).toEqual({ status: 'settled' });
    expect(paid).toHaveLength(1);
  });

  test('a second press cannot write to the card while the first is still reading', async () => {
    paid = [];
    payResult = {
      status: 'settled',
      price: '0.25',
      payee: OWNER,
      txHash: TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
    };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    // The press asks the seller again before it asks for the signature. Held
    // there, the first press is past its claim and inside its checks: the window
    // where a second tap used to reach the same writes and could put
    // "Paid: nothing" on a card that was about to become a live approval.
    let release: (q: ServiceQuote) => void = () => {};
    liveQuote = new Promise<ServiceQuote>((resolve) => {
      release = resolve;
    });
    const first = press(token, 'pay_agent');
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(paid).toHaveLength(0);

      const second = await press(token, 'pay_agent');
      expect(second.status).toBe(409);
      const mid = await cardOf(token);
      expect(mid.state).toBe('approving');
      expect(mid.lines).not.toContainEqual({ label: 'Paid', value: 'nothing' });
      expect(paid).toHaveLength(0);
    } finally {
      liveQuote = QUOTE;
      release(QUOTE);
    }

    expect((await first).status).toBe(200);
    const asking = await cardOf(token);
    expect(asking.type).toBe('pay_agent');
    expect(asking.state).toBe('ready');
    expect(paid).toHaveLength(0);

    // One approval, one payment: the presses never reached the payer at all.
    expect(await approvalOf(token)).toMatchObject({ kind: 'pay_agent', status: 'pending' });
    expect(await approve(token)).toEqual({ status: 'settled' });
    expect(paid).toHaveLength(1);
    const row = await cardOf(token);
    expect(row.state).toBe('done');
    expect(row.lines).toContainEqual({ label: 'Settlement', value: TX });
  });

  test('a seller that moves its payee after the card is drawn is not paid', async () => {
    paid = [];
    payResult = {
      status: 'settled',
      price: '0.25',
      payee: OWNER,
      txHash: TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
    };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    expect((await cardOf(token)).buttons).toContainEqual({
      id: 'pay_agent',
      label: 'Approve and pay 0.25 CCD',
      action: 'pay',
    });
    // The card still names OWNER; the seller now asks for somewhere else.
    liveQuote = { ...QUOTE, payTo: '4NmiXhD9VvJmBqPLZC2qmCzD5nkVXH1GkcGSyFfvh2yBEXVJZc' };
    try {
      const res = await press(token, 'pay_agent');
      expect(res.status).toBe(200);
      // Nothing reached the payer: the press refused before it started.
      expect(paid).toEqual([]);
      const row = await cardOf(token);
      expect(row.state).toBe('failed');
      expect(copyOf(row)).toContain('not the one on this card');
      expect(row.lines).toContainEqual({ label: 'Paid', value: 'nothing' });
    } finally {
      liveQuote = QUOTE;
    }
  });
  test('a registry outage at press time leaves the card pressable, and the retry asks for Face ID', async () => {
    paid = [];
    payResult = {
      status: 'settled',
      price: '0.25',
      payee: OWNER,
      txHash: TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
    };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    liveVerdict = 'unavailable';
    try {
      const first = await press(token, 'pay_agent');
      expect(first.status).toBe(200);
      // Nothing moved, nothing was claimed, and the button is still there: a
      // registry that did not answer is expected to answer next time.
      expect(paid).toEqual([]);
      const blocked = await cardOf(token);
      expect(blocked.state).toBe('ready');
      expect(blocked.buttons.map((b) => b.id)).toContain('pay_agent');
      expect(blocked.statusLine).toContain('press again');
      expect(copyOf(blocked)).toContain("the registry didn't answer");
      expect(blocked.lines.filter((l) => l.label === 'Why')).toHaveLength(1);
    } finally {
      liveVerdict = 'verified';
    }

    const retry = await press(token, 'pay_agent');
    expect(retry.status).toBe(200);
    // The retry gets as far as the approval, and no further: the signature is
    // still the only thing that moves money.
    expect(paid).toEqual([]);
    expect((await cardOf(token)).type).toBe('pay_agent');

    expect(await approve(token)).toEqual({ status: 'settled' });
    expect(paid).toHaveLength(1);
    const done = await cardOf(token);
    expect(done.state).toBe('done');
    expect(copyOf(done)).toContain(TX);
    expect(done.lines).toContainEqual({ label: 'Paid', value: '0.25 CCD' });
  });

  test('a retry copy that cannot be delivered still hands the card back', async () => {
    paid = [];
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    liveVerdict = 'unavailable';
    const cards = t.engine.services.cards;
    const realUpdate = cards.update.bind(cards);
    cards.update = async () => {
      throw new Error('transport is down');
    };
    try {
      const res = await press(token, 'pay_agent');
      expect(res.status).toBe(500);
    } finally {
      cards.update = realUpdate;
      liveVerdict = 'verified';
    }

    // The edit failed, so nothing was said in the thread; the card itself must
    // not be left mid-claim, because `approving` is a spinner nobody can press
    // and pressing again is exactly what this branch asks for.
    const stuck = await cardOf(token);
    expect(stuck.state).toBe('ready');
    expect(stuck.buttons.map((b) => b.id)).toContain('pay_agent');
    expect(paid).toEqual([]);

    const retry = await press(token, 'pay_agent');
    expect(retry.status).toBe(200);
    expect(paid).toEqual([]);
    expect(await approve(token)).toEqual({ status: 'settled' });
    expect(paid).toHaveLength(1);
    expect((await cardOf(token)).state).toBe('done');
  });

  test('a payment that settles is written to the card even when the edit cannot be sent', async () => {
    paid = [];
    payResult = {
      status: 'settled',
      price: '0.25',
      payee: OWNER,
      txHash: TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
    };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    await press(token, 'pay_agent');
    const cards = t.engine.services.cards;
    const realUpdate = cards.update.bind(cards);
    cards.update = async () => {
      throw new Error('transport is down');
    };
    try {
      // The money moved, so the approval settles: a transport that drops the
      // edit must not turn a settled payment into a failed one.
      expect(await approve(token)).toEqual({ status: 'settled' });
    } finally {
      cards.update = realUpdate;
    }

    // The thread never heard about it, so the stored card carries the outcome:
    // a card left `approving` would read as a payment that never happened.
    const row = await cardOf(token);
    expect(row.state).toBe('done');
    expect(copyOf(row)).toContain(TX);
    expect(row.lines).toContainEqual({ label: 'Paid', value: '0.25 CCD' });
    expect(paid).toHaveLength(1);
  });

  test('a payment the facilitator refuses leaves the card failed with its reason', async () => {
    paid = [];
    payResult = { status: 'refused', reason: 'insufficient funds in payer account' };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    await press(token, 'pay_agent');

    expect(await approve(token)).toEqual({ status: 'failed' });

    const row = await cardOf(token);
    expect(row.state).toBe('failed');
    expect(copyOf(row)).toContain("Couldn't pay that agent");
    expect(row.lines).toContainEqual({
      label: 'Why',
      value: 'insufficient funds in payer account',
    });
    expect(row.lines).toContainEqual({ label: 'Paid', value: 'nothing' });
    expect(row.receiptUrl).toBeNull();
    expect(row.buttons).toEqual([]);
    expect(row.statusLine).toBe('insufficient funds in payer account');
  });

  test('a payment nobody can confirm says so instead of "paid nothing"', async () => {
    paid = [];
    payResult = {
      status: 'unknown',
      reason: 'the payer took too long and was stopped before it reported back',
    };
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    await press(token, 'pay_agent');

    expect(await approve(token)).toEqual({ status: 'failed' });

    const row = await cardOf(token);
    expect(row.state).toBe('failed');
    expect(copyOf(row)).toContain("Couldn't confirm that payment");
    expect(row.lines).toContainEqual({
      label: 'Paid',
      value: 'unknown, check before paying again',
    });
    // No green check, no receipt, and nothing on the card claims money moved.
    expect(row.receiptUrl).toBeNull();
    expect(row.type).not.toBe('done');
  });

  test('a quote with no receipt on it cannot be pressed into a payment', async () => {
    paid = [];
    // No amount in the payload means there is nothing to authorise.
    await t.engine.services.cards.send({
      userId: u.userId,
      space: u.space,
      agent: 'penny',
      kind: 'info',
      type: 'plan',
      title: 'What guard/review charges',
      lines: [{ label: 'Price', value: '0.25 CCD' }],
      buttons: [{ id: 'pay_agent', label: 'Approve and pay', action: 'pay' }],
      state: 'ready',
      payload: { x402Url: SERVICE },
    });
    const res = await press(lastToken(), 'pay_agent');
    expect(res.status).toBe(409);
    expect(paid).toEqual([]);
  });
  test('a badge that stopped being valid before the press stops the payment', async () => {
    paid = [];
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    const token = lastToken();
    // The card was drawn with a live badge. The registry has moved since.
    liveVerdict = 'revoked';

    const res = await press(token, 'pay_agent');
    expect(res.status).toBe(200);
    expect(paid).toEqual([]);

    const row = await cardOf(token);
    expect(row.state).toBe('failed');
    expect(copyOf(row)).toContain("Couldn't pay that agent");
    expect(copyOf(row)).toContain('revoked');
    expect(row.lines).toContainEqual({ label: 'Paid', value: 'nothing' });
    expect(row.buttons).toEqual([]);
    expect(row.receiptUrl).toBeNull();
    // The reason the card carries is the badge, not a payment failure.
    expect(row.statusLine ?? '').toContain('badge');
  });
  test('a payee with no valid badge gets no card to press at all', async () => {
    paid = [];
    const reply = await surface({ client: fakeClient({ verdict: 'invalid' }).client }).answer(
      u.userId,
      u.space,
      { kind: 'quote' },
    );
    expect(reply).toContain("won't pay");
    const row = await cardOf(lastToken());
    expect(row.state).toBe('done');
    expect(row.payload?.x402Plan).toBeUndefined();
    expect(row.buttons.some((b) => b.id === 'pay_agent')).toBe(false);
    expect(copyOf(row)).toContain('the registry rejects its badge');
    expect(paid).toEqual([]);
  });

  test('an entry that says badge_valid under a revoked status is not payable', async () => {
    paid = [];
    // The registry can hand back one agent whose flag still reads true while its
    // status says revoked. The verdict is what decides, so no card to press is drawn.
    const revoked = { ...(record(PENNY_BADGE) as object), status: 'Revoked', badgeValid: true };
    const client = {
      async verifyOwner(account: string) {
        return {
          verdict: 'verified',
          badge: '',
          network: 'testnet',
          checkedAt: '2026-11-28T00:00:00.000Z',
          check: record(PENNY_BADGE),
          account,
          agents: [revoked],
          validCount: 1,
          invalidCount: 0,
        };
      },
    } as unknown as ConcordiumClient;

    const reply = await surface({ client }).answer(u.userId, u.space, { kind: 'quote' });
    expect(reply).toContain("won't pay");
    const row = await cardOf(lastToken());
    expect(row.payload?.x402Plan).toBeUndefined();
    expect(row.buttons.some((b) => b.id === 'pay_agent')).toBe(false);
    expect(copyOf(row)).toContain('no valid badge of its own');
    expect(paid).toEqual([]);
  });

  test('a price that went stale cannot be pressed into a payment', async () => {
    paid = [];
    await t.engine.services.cards.send({
      userId: u.userId,
      space: u.space,
      agent: 'penny',
      kind: 'info',
      type: 'plan',
      title: 'What guard/review charges',
      lines: [{ label: 'Price', value: '0.25 CCD' }],
      buttons: [{ id: 'pay_agent', label: 'Approve and pay', action: 'pay' }],
      state: 'ready',
      // A plan whose window closed at the moment it was drawn.
      payload: { x402Plan: plan({ expiresAt: '2026-11-05T19:00:00.000Z' }) },
    });
    const token = lastToken();
    const res = await press(token, 'pay_agent');
    expect(res.status).toBe(200);
    expect(paid).toEqual([]);
    const row = await cardOf(token);
    expect(row.state).toBe('failed');
    expect(copyOf(row)).toContain('too old');
  });
  test('a card that asks for more than this build will send is refused', async () => {
    paid = [];
    await t.engine.services.cards.send({
      userId: u.userId,
      space: u.space,
      agent: 'penny',
      kind: 'info',
      type: 'plan',
      title: 'What guard/review charges',
      lines: [{ label: 'Price', value: '2 CCD' }],
      buttons: [{ id: 'pay_agent', label: 'Approve and pay', action: 'pay' }],
      state: 'ready',
      payload: { x402Plan: plan({ amountAtomic: '2000000' }) },
    });
    const token = lastToken();
    const res = await press(token, 'pay_agent');
    expect(res.status).toBe(200);
    expect(paid).toEqual([]);
    // The refusal names the ceiling rather than leaving the person to guess it.
    expect(copyOf(await cardOf(token))).toContain(
      'more CCD than this build will send in one payment (1 CCD)',
    );
  });
  test('a service that cannot be reached answers without a card to press', async () => {
    const reply = await surface({
      quote: async () => ({ ok: false, status: 0, error: 'connection refused' }) as never,
    }).answer(u.userId, u.space, { kind: 'quote' });
    expect(reply).toContain('connection refused');
  });
  test('a free service says so and offers no pay button', async () => {
    await surface({
      quote: { ok: true, status: 200, needsPayment: false },
    }).answer(u.userId, u.space, { kind: 'quote' });
    const row = await cardOf(lastToken());
    expect(row.buttons).toEqual([
      { id: 'offer', label: 'See the offer', action: 'open', value: SERVICE },
    ]);
    expect(row.lines).toContainEqual({ label: 'Price', value: 'nothing' });
  });
  test('quote card copy is plain', async () => {
    await surface().answer(u.userId, u.space, { kind: 'quote' });
    expect(PLAIN.test(copyOf(await cardOf(lastToken())))).toBe(false);
  });
});

describe('the thread answers before the model is asked', () => {
  test('a badge question is answered by the surface, and the model is never called', async () => {
    const before = chatCalls();
    await handleInbound(inboundDeps(surface()), inbound('who is behind penny?'));
    const text = t.messaging.texts.at(-1)?.text ?? '';
    expect(text).toContain('checks out on chain');
    expect(text).toContain(PENNY_BADGE);
    expect(chatCalls()).toBe(before);
  });

  test('a price question sends a card to press, and spends nothing on its own', async () => {
    paid = [];
    const before = chatCalls();
    await handleInbound(inboundDeps(surface()), inbound('what does guard charge?'));
    expect(paid).toEqual([]);
    expect(chatCalls()).toBe(before);
    const row = await cardOf(lastToken());
    expect(row.buttons.some((b) => b.id === 'pay_agent')).toBe(true);
    expect(t.messaging.texts.at(-1)?.text ?? '').toContain('0.25 CCD');
  });

  test('a redelivered message sends one payable card, not two', async () => {
    paid = [];
    const s = surface();
    const evt = inbound('what does guard charge?');
    const cards = () => t.messaging.links.length + t.messaging.cards.length;
    const before = cards();
    await handleInbound(inboundDeps(s), evt);
    expect(cards()).toBe(before + 1);
    // The same message again, as a webhook redelivery after a later step failed:
    // the card is already out, so nothing new is offered to pay.
    await handleInbound(inboundDeps(s), evt);
    expect(cards()).toBe(before + 1);
    expect(paid).toEqual([]);
  });

  test("a price question about another agent is not answered with this build's price", async () => {
    await handleInbound(inboundDeps(surface()), inbound('how much does invest charge?'));
    const text = t.messaging.texts.at(-1)?.text ?? '';
    expect(text).toContain('can only read guard/review');
    expect(text).toContain('invest');
    expect(text).not.toContain('tap approve on the card');
  });

  test('a message that is not a trust question still reaches the model', async () => {
    const before = chatCalls();
    await handleInbound(
      inboundDeps(surface()),
      inbound('send $25 to amara.testnet for the tap fix'),
    );
    expect(chatCalls()).toBeGreaterThan(before);
  });

  test('a surface that throws leaves one line, not a card with a guess on it', async () => {
    const cardsBefore = t.messaging.cards.length;
    const broken = surface({ client: fakeClient().client });
    const original = broken.answer.bind(broken);
    broken.answer = async () => {
      throw new Error('boom');
    };
    await handleInbound(inboundDeps(broken), inbound('is guard legit?'));
    broken.answer = original;
    expect(t.messaging.texts.at(-1)?.text ?? '').toContain("couldn't look that up");
    expect(t.messaging.cards.length).toBe(cardsBefore);
  });
});

describe('a frozen account cannot press the quote card into a payment', () => {
  test('freeze stops the press itself, before the payer runs', async () => {
    await handleInbound(inboundDeps(surface()), inbound('what does guard charge?'));
    const token = lastToken();
    paid = [];
    await t.engine.services.approvals.freeze(u.userId);
    try {
      const res = await press(token, 'pay_agent');
      expect(res.status).toBe(423);
      const body = (await res.json()) as { error?: string; message?: string };
      expect(JSON.stringify(body)).toContain('frozen');
      expect(paid).toEqual([]);
    } finally {
      await t.engine.services.approvals.unfreeze(u.userId);
    }
  });
});

describe('a pay plan says exactly what it pays', () => {
  test('an amount, an account and an expiry are all required', () => {
    expect(PayAgentPlan.safeParse(plan()).success).toBe(true);
    for (const bad of [
      plan({ amountAtomic: '0' }),
      plan({ amountAtomic: '' }),
      plan({ payee: 'not-an-account' }),
      plan({ asset: 'USDC' }),
      plan({ expiresAt: 'soon' }),
      plan({ kind: 'pay' }),
    ]) {
      expect(PayAgentPlan.safeParse(bad).success).toBe(false);
    }
  });

  test('a valid plan is not a payment: the badge read now decides it', () => {
    const badge = {
      payee: OWNER,
      state: 'invalid' as const,
      why: 'the registry rejects its badge',
      agent: null,
      badge: null,
      validCount: 0,
      total: 1,
      checkedAt: new Date('2026-11-05T19:00:00Z'),
    };
    const at = new Date('2026-11-05T19:05:00Z');
    const blocked = evaluatePayAgent({
      plan: plan(),
      badge,
      now: at,
      ceilingAtomic: '1000000',
      age: { validUntil: AGE_OK },
    });
    expect(blocked.decision).toBe('block');
    expect(blocked.reasons.join(' ')).toContain('the registry rejects its badge');

    const allowed = evaluatePayAgent({
      plan: plan(),
      badge: { ...badge, state: 'valid', why: 'its badge is valid on chain', validCount: 1 },
      now: at,
      ceilingAtomic: '1000000',
      age: { validUntil: AGE_OK },
    });
    expect(allowed).toEqual({ decision: 'allow', reasons: [], retryable: false });
  });

  test('a registry that did not answer is a retry, not a verdict on the badge', () => {
    const at = new Date('2026-11-05T19:05:00Z');
    const badge = {
      payee: OWNER,
      state: 'unavailable' as const,
      why: 'the registry did not answer',
      agent: null,
      badge: null,
      validCount: 0,
      total: 0,
      checkedAt: new Date('2026-11-05T19:04:00Z'),
    };
    const outage = evaluatePayAgent({ plan: plan(), badge, now: at, age: { validUntil: AGE_OK } });
    expect(outage.decision).toBe('block');
    expect(outage.reasons.join(' ')).toContain('the registry did not answer');
    // The one state that clears itself: the person can press the same card again.
    expect(outage.retryable).toBe(true);

    const revoked = evaluatePayAgent({
      plan: plan(),
      badge: { ...badge, state: 'invalid', why: 'its badge is not valid now' },
      now: at,
      age: { validUntil: AGE_OK },
    });
    expect(revoked.decision).toBe('block');
    expect(revoked.retryable).toBe(false);

    const stale = evaluatePayAgent({
      plan: plan(),
      badge: { ...badge, state: 'valid', why: 'its badge is valid on chain' },
      now: new Date(new Date(plan().expiresAt).getTime() + 1),
      age: { validUntil: AGE_OK },
    });
    expect(stale.reasons.join(' ')).toContain('too old to pay');
    expect(stale.retryable).toBe(false);
  });

  test('a seller that asks for a different account at press time is not paid', () => {
    const valid = {
      payee: OWNER,
      state: 'valid' as const,
      why: 'its badge is valid on chain',
      agent: { name: 'Penny', badge: PENNY_BADGE },
      badge: PENNY_BADGE,
      validCount: 1,
      total: 1,
      checkedAt: new Date('2026-11-05T19:00:00Z'),
    };
    const at = new Date('2026-11-05T19:05:00Z');
    const base = {
      plan: plan(),
      badge: valid,
      now: at,
      ceilingAtomic: '1000000',
      age: { validUntil: AGE_OK },
    };
    expect(evaluatePayAgent({ ...base, sellerPayee: OWNER })).toEqual({
      decision: 'allow',
      reasons: [],
      retryable: false,
    });
    // A payee the seller moved after the card was drawn, and a seller that cannot
    // be asked at all: both stop the press instead of paying a new account.
    const moved = evaluatePayAgent({
      ...base,
      sellerPayee: '4NmiXhD9VvJmBqPLZC2qmCzD5nkVXH1GkcGSyFfvh2yBEXVJZc',
    });
    expect(moved.decision).toBe('block');
    expect(moved.reasons.join(' ')).toContain('not the one on this card');
    const unreachable = evaluatePayAgent({ ...base, sellerPayee: null });
    expect(unreachable.decision).toBe('block');
    expect(unreachable.reasons.join(' ')).toContain("couldn't confirm which account");
    // Nothing read the seller: the card's own payee is all there is to compare.
    expect(evaluatePayAgent(base)).toEqual({ decision: 'allow', reasons: [], retryable: false });
    // A seller that could not be asked is a check that did not run, not a payee
    // that moved; only the moved payee is final.
    expect(unreachable.retryable).toBe(true);
    expect(moved.retryable).toBe(false);
  });
});

describe('only a proof of age that still stands lets a payment out', () => {
  // The press tests below share the file's payer fake, and the tests before them
  // leave it holding a refusal. A standing proof should reach a payer that pays.
  beforeEach(() => {
    liveVerdict = 'verified';
    payResult = {
      status: 'settled',
      price: '0.25',
      payee: OWNER,
      txHash: TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`,
    };
  });

  const aValidBadge = {
    payee: OWNER,
    state: 'valid' as const,
    why: 'its badge is valid on chain',
    agent: { name: 'Penny', badge: PENNY_BADGE },
    badge: PENNY_BADGE,
    validCount: 1,
    total: 1,
    checkedAt: new Date('2026-11-05T19:00:00Z'),
  };
  const at = new Date('2026-11-05T19:05:00Z');
  const base = {
    plan: plan(),
    badge: aValidBadge,
    now: at,
    ceilingAtomic: '1000000',
  };

  test('no proof at all is a refusal that asks for the proof and can be retried', () => {
    const v = evaluatePayAgent({ ...base, age: { validUntil: null } });
    expect(v.decision).toBe('block');
    expect(v.reasons.join(' ')).toContain('proved you are over 18 with your Concordium ID');
    // A proof is something the person can go and produce, so the card stays pressable.
    expect(v.retryable).toBe(true);
  });

  test('a proof that ran out is refused, and says to prove it again', () => {
    const v = evaluatePayAgent({
      ...base,
      age: { validUntil: new Date('2026-11-05T18:00:00Z') },
    });
    expect(v.decision).toBe('block');
    expect(v.reasons.join(' ')).toContain('run out');
    expect(v.retryable).toBe(true);
  });

  test('a proof that still stands is the one thing that lets the payment through', () => {
    expect(evaluatePayAgent({ ...base, age: { validUntil: AGE_OK } })).toEqual({
      decision: 'allow',
      reasons: [],
      retryable: false,
    });
  });

  test('a press with no standing proof pays nothing and names the proof it needs', async () => {
    await t.db.db.execute(sql`delete from age_proofs where user_id = ${u.userId}`);
    try {
      paid = [];
      await surface().answer(u.userId, u.space, { kind: 'quote' });
      const token = lastToken();
      const res = await press(token, 'pay_agent');
      expect(res.status).toBe(200);
      expect(paid).toEqual([]);
      const row = await cardOf(token);
      // A proof is something the person can go and produce, so the card stays
      // pressable and gains the reason instead of burning itself.
      expect(row.state).toBe('ready');
      expect(copyOf(row)).toContain('proved you are over 18 with your Concordium ID');
      expect(row.lines).toContainEqual({ label: 'Paid', value: 'nothing' });
    } finally {
      await proveAge(u.userId);
    }
  });

  test('a proof that ran out stops the press until a fresh one stands', async () => {
    await t.db.db.execute(sql`delete from age_proofs where user_id = ${u.userId}`);
    await proveAge(u.userId, new Date('2026-11-01T00:00:00Z'));
    try {
      paid = [];
      await surface().answer(u.userId, u.space, { kind: 'quote' });
      const token = lastToken();
      await press(token, 'pay_agent');
      expect(paid).toEqual([]);
      const refused = await cardOf(token);
      expect(refused.state).toBe('ready');
      expect(copyOf(refused)).toContain('run out');

      // The same card, once the person has proved it again: the refusal is a
      // check that clears, so pressing again is the expected move. The press
      // mints the approval and the enrolled device's signature is what pays.
      await t.db.db.execute(sql`delete from age_proofs where user_id = ${u.userId}`);
      await proveAge(u.userId);
      const again = await press(token, 'pay_agent');
      expect(again.status).toBe(200);
      expect(await approve(token)).toEqual({ status: 'settled' });
      expect(paid).toHaveLength(1);
    } finally {
      await t.db.db.execute(sql`delete from age_proofs where user_id = ${u.userId}`);
      await proveAge(u.userId);
    }
  });
});

describe('a challenge is answered only by the credential it was minted for', () => {
  const OTHER_DID = `did:ccd:testnet:cred:${'cd'.repeat(48)}`;
  /**
   * What the fake age child answers on its next run; a test sets it. An `ok` line
   * is written to stdout and the child exits 0. `raw` makes it write `raw` to
   * stdout, `stderr` to stderr and exit `code`, the shape a wasm failure takes.
   */
  let answer: Record<string, unknown> & { raw?: string; code?: number; stderr?: string };
  let a: TestEngine;
  let au: Awaited<ReturnType<typeof enrolledUser>>;

  const alreadyThere = 'the proof did not verify';

  beforeAll(async () => {
    answer = {
      ok: true,
      did: AGE_DID,
      credId: 'ab'.repeat(48),
      account: AGE_ACCOUNT,
      range: { lower: AGE_FLOOR, upper: AGE_UPPER },
      minAge: AGE_MIN,
      network: 'testnet',
    };
    const spawnFn = (() => {
      const close: ((code: number | null) => void)[] = [];
      const child = {
        stdout: {
          on: (_event: 'data', cb: (chunk: unknown) => void) => {
            if (typeof answer.raw === 'string') queueMicrotask(() => cb(answer.raw as string));
            else queueMicrotask(() => cb(`${JSON.stringify(answer)}\n`));
          },
        },
        stderr: {
          on: (_event: 'data', cb: (chunk: unknown) => void) => {
            if (typeof answer.stderr === 'string') queueMicrotask(() => cb(answer.stderr));
          },
        },
        stdin: { end: () => {} },
        on: (event: string, cb: unknown) => {
          if (event === 'close') close.push(cb as (code: number | null) => void);
        },
        kill: () => {},
      };
      setTimeout(
        () =>
          close.forEach((cb) => void cb(typeof answer.raw === 'string' ? (answer.code ?? 0) : 0)),
        0,
      );
      return child;
    }) as unknown as SpawnFn;

    const ageVerify = new AgeVerifier({
      scriptPath: join(ROOT, 'services', 'x402', 'src', 'age-verify.mjs'),
      network: 'testnet',
      minAge: AGE_MIN,
      env: {},
      log: createLogger('silent'),
      spawn: spawnFn,
      nodeBin: 'node',
    });
    a = await makeEngine({ extra: { ageVerify } });
    au = await enrolledUser(a);
  }, 120_000);

  afterAll(async () => {
    await a?.db.close();
  });

  const post = (path: string, body: unknown) =>
    a.engine.app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  function presentation(challenge: string) {
    return {
      presentationContext: challenge,
      type: 'VerifiablePresentation' as const,
      proof: {},
      verifiableCredential: [{}],
    };
  }

  async function mintChallenge(did = AGE_DID) {
    const timestamp = Math.floor(Date.now() / 1000);
    const res = await post('/v1/me/age/challenge', {
      accountId: au.accountId,
      timestamp,
      did,
      signature: au.keys.sign(ageChallengeMessage(au.accountId, did, timestamp)),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      challenge: string;
      minAge: number;
      network: string;
      upper: string;
      request: { credentialStatements: { id: string; statement: unknown[] }[] };
    };
  }

  async function handBack(challenge: string) {
    const timestamp = Math.floor(Date.now() / 1000);
    return post('/v1/me/age/verify', {
      accountId: au.accountId,
      timestamp,
      signature: au.keys.sign(ageVerifyMessage(au.accountId, challenge, timestamp)),
      challenge,
      presentation: presentation(challenge),
    });
  }

  test('the challenge says which credential it is for, on the network it will verify', async () => {
    const minted = await mintChallenge();
    expect(minted.minAge).toBe(AGE_MIN);
    expect(minted.network).toBe('testnet');
    expect(minted.upper).toBe(AGE_UPPER);
    expect(minted.request.credentialStatements).toEqual([
      {
        id: AGE_DID,
        statement: [
          { type: 'AttributeInRange', attributeTag: 'dob', lower: AGE_FLOOR, upper: AGE_UPPER },
        ],
      },
    ]);
    // A signature over a challenge minted for another DID is not this request.
    const timestamp = Math.floor(Date.now() / 1000);
    const forged = await post('/v1/me/age/challenge', {
      accountId: au.accountId,
      timestamp,
      did: AGE_DID,
      signature: au.keys.sign(ageChallengeMessage(au.accountId, OTHER_DID, timestamp)),
    });
    expect(forged.status).toBe(401);
  });

  test('an answer from another credential is refused, and nothing stands', async () => {
    const minted = await mintChallenge();
    answer = {
      ok: true,
      did: OTHER_DID,
      credId: 'cd'.repeat(48),
      account: AGE_ACCOUNT,
      range: { lower: AGE_FLOOR, upper: AGE_UPPER },
      minAge: AGE_MIN,
      network: 'testnet',
    };
    const res = await handBack(minted.challenge);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string; why?: string };
    expect(body.error).toBe('not_verified');
    expect(body.why).toBe(alreadyThere);
    const standing = await a.engine.repos.ageProofs.latestVerified(au.userId);
    expect(standing).toBeNull();
  });

  test('a challenge can be answered once, and its refusal is never walked back', async () => {
    const minted = await mintChallenge();
    answer = {
      raw: '',
      code: 1,
      stderr:
        "Error: dummy value ('dummy') failed non-equality check\n    at <anonymous> (file:///x/oidc.mjs:1:1)",
    };
    const first = await handBack(minted.challenge);
    expect(first.status).toBe(400);
    const text = JSON.stringify(await first.json());
    // The child's wasm error is not a verdict on the person: it never reads as
    // "you are under 18", because nothing here knows their birth date.
    expect(text).not.toContain('under 18');
    expect(text).not.toContain('too young');

    // The same challenge, answered again after the child would say yes: it was
    // claimed once and refused, so it is gone, and the answer is the same
    // sentence a stranger's challenge gets.
    answer = {
      ok: true,
      did: AGE_DID,
      credId: 'ab'.repeat(48),
      account: AGE_ACCOUNT,
      range: { lower: AGE_FLOOR, upper: AGE_UPPER },
      minAge: AGE_MIN,
      network: 'testnet',
    };
    const second = await handBack(minted.challenge);
    expect(second.status).toBe(400);
    expect((await second.json()) as Record<string, unknown>).toEqual({
      error: 'not_verified',
      why: alreadyThere,
    });
    expect(await a.engine.repos.ageProofs.latestVerified(au.userId)).toBeNull();
  });

  test('a proof over the minted challenge is what leaves a standing proof behind', async () => {
    const minted = await mintChallenge();
    const res = await handBack(minted.challenge);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; range: unknown; validUntil: string };
    expect(body.ok).toBe(true);
    expect(body.range).toEqual({ lower: AGE_FLOOR, upper: AGE_UPPER });
    expect(new Date(body.validUntil).getTime()).toBeGreaterThan(Date.now());

    const standing = await a.engine.repos.ageProofs.latestVerified(au.userId);
    expect(standing?.did).toBe(AGE_DID);
    expect(standing?.account).toBe(AGE_ACCOUNT);
    expect(standing?.range).toEqual({ lower: AGE_FLOOR, upper: AGE_UPPER });
  });
});
