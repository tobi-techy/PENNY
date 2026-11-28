/**
 * Paying a peer agent is a plan before it is a button press: what it pays, to
 * which account, under which registry badge, and until when. The quote card
 * carries one, the press is the only reader, and nothing else can build one.
 *
 * The invariant this file exists for: the payee's badge is read again at press
 * time, from the registry, and a badge that is not valid now stops the payment
 * before the payer is ever started.
 */
import type { BadgeCheck, ConcordiumClient } from '@penny/concordium';
import { z } from 'zod';
import { atomicToCcd } from '../brain/x402.ts';
import { isAccountAddress } from '../concordium/intents.ts';

/** Atomic CCD, exactly: a positive whole number of atomic units, digits only. */
export const AtomicCcd = z
  .string()
  .regex(/^[1-9]\d{0,19}$/, 'must be a positive whole amount of atomic CCD');

export const PayAgentPlan = z
  .object({
    kind: z.literal('pay_agent'),
    /** The offer the price was read from, and the only place the payment goes. */
    url: z.string().url().max(1000),
    /** The account the 402 asked to be paid, verbatim. */
    payee: z.string().max(80).refine(isAccountAddress, 'not a Concordium account address'),
    amountAtomic: AtomicCcd,
    asset: z.literal('CCD'),
    network: z.string().min(2).max(40),
    /** The registry badge that stood behind the payee when the card was drawn. */
    badge: z
      .object({
        agent: z.string().min(1).max(80),
        badge: z.string().min(1).max(80),
        checkedAt: z.string().datetime(),
      })
      .strict(),
    /** After this the price the person saw is too old to pay on. */
    expiresAt: z.string().datetime(),
  })
  .strict();
export type PayAgentPlan = z.infer<typeof PayAgentPlan>;

/** How long a drawn pay card stays payable. */
export const PAY_PLAN_TTL_MS = 10 * 60_000;

/**
 * What the registry said about the account a payment would credit, just now:
 * valid, invalid, or unknown. `why` is the same verdict in words, so the card
 * and a refusal line say one thing rather than two.
 */
export type PayeeBadgeState = 'valid' | 'invalid' | 'unknown';

/** What the registry said about the account a payment would credit, just now. */
export type PayeeBadge = {
  payee: string;
  state: PayeeBadgeState;
  /** The verdict in a clause that finishes "…, and ". */
  why: string;
  /** The registered agent whose badge stands behind the account, when one does. */
  agent: { name: string; badge: string } | null;
  /** The first valid badge under the account, when there is one. */
  badge: string | null;
  /** Valid badges under the account, out of everything the registry listed. */
  validCount: number;
  total: number;
  checkedAt: Date;
};

/** A registered agent of ours, matched to the badges the registry returns. */
export type KnownAgent = { name: string; badge: string; tokenId?: string };

function matchAgent(check: BadgeCheck, known: readonly KnownAgent[]): KnownAgent | null {
  const byBadge = check.tokenAddress
    ? known.find((a) => a.badge === check.tokenAddress)
    : undefined;
  if (byBadge) return byBadge;
  if (check.tokenId === null) return null;
  return known.find((a) => a.tokenId !== undefined && a.tokenId === String(check.tokenId)) ?? null;
}

/**
 * Read the payee's registry record now. An account with no valid badge under it
 * is not payable, and neither is one we cannot ask about: a payment the registry
 * cannot vouch for waits rather than guesses.
 */
export async function readPayeeBadge(
  client: ConcordiumClient | undefined,
  payee: string,
  known: readonly KnownAgent[] = [],
  now: () => Date = () => new Date(),
): Promise<PayeeBadge> {
  const checkedAt = now();
  const noRead = (why: string): PayeeBadge => ({
    payee,
    state: 'unknown',
    why,
    agent: null,
    badge: null,
    validCount: 0,
    total: 0,
    checkedAt,
  });
  if (!client) return noRead('nothing here can read a Concordium badge');
  if (!isAccountAddress(payee)) return noRead('that is not a Concordium account address');
  try {
    const r = await client.verifyOwner(payee);
    const valid = r.agents.filter((a) => a.badgeValid === true);
    const first = valid[0];
    if (first) {
      const agent = matchAgent(first, known);
      return {
        payee,
        state: 'valid',
        why: 'its badge is valid on chain',
        agent: agent ? { name: agent.name, badge: agent.badge } : null,
        badge: first.tokenAddress ?? null,
        validCount: valid.length,
        total: r.agents.length,
        checkedAt,
      };
    }
    const said: { state: PayeeBadgeState; why: string } = NO_VALID_BADGE[r.verdict] ?? {
      state: 'unknown',
      why: "the registry didn't answer to check its badge",
    };
    return {
      payee,
      ...said,
      agent: null,
      badge: null,
      validCount: 0,
      total: r.agents.length,
      checkedAt,
    };
  } catch {
    return noRead("the registry didn't answer to check its badge");
  }
}

/** An answered "no": why the registry lists no valid badge under the account. */
const NO_VALID_BADGE: Record<string, { state: PayeeBadgeState; why: string }> = {
  verified: { state: 'invalid', why: 'no valid badge of its own is in the registry' },
  revoked: { state: 'invalid', why: 'its badge has been revoked' },
  invalid: { state: 'invalid', why: 'the registry rejects its badge' },
  unknown: { state: 'unknown', why: 'the registry does not list it' },
  unavailable: { state: 'unknown', why: "the registry didn't answer to check its badge" },
};

/** The plan a quote card carries: built from the 402, never from a model. */
export function payAgentPlan(
  quote: { url: string; payee: string; amountAtomic: string; network: string },
  badge: PayeeBadge,
  now: Date,
): PayAgentPlan | null {
  if (badge.state !== 'valid' || !badge.agent) return null;
  const parsed = PayAgentPlan.safeParse({
    kind: 'pay_agent',
    url: quote.url,
    payee: quote.payee,
    amountAtomic: quote.amountAtomic,
    asset: 'CCD',
    network: quote.network,
    badge: {
      agent: badge.agent.name,
      badge: badge.agent.badge,
      checkedAt: badge.checkedAt.toISOString(),
    },
    expiresAt: new Date(now.getTime() + PAY_PLAN_TTL_MS).toISOString(),
  });
  return parsed.success ? parsed.data : null;
}

/** "19:42 UTC": enough to tell a person when a badge was read, and no more. */
export function checkedAtLine(at: Date): string {
  const hh = String(at.getUTCHours()).padStart(2, '0');
  const mm = String(at.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

/** The card line that says what the press will re-check. */
export function badgeGateLine(at: Date): string {
  return `I only pay agents whose badge is valid now — checked ${checkedAtLine(at)}.`;
}

export type PayAgentVerdict = { decision: 'allow' | 'block'; reasons: string[] };

/**
 * Guard's decision on one peer payment. Pure: no clock reads, no I/O, no model.
 * `badge` is the fresh registry read taken for this press, and it is the only
 * thing that can clear the badge gate.
 */
export function evaluatePayAgent(input: {
  /** The plan stored on the card, parsed here rather than trusted. */
  plan: unknown;
  /** What the registry says about the payee right now. */
  badge: PayeeBadge;
  now: Date;
  /** The most this build will ever send in one CCD payment. */
  ceilingAtomic?: string;
}): PayAgentVerdict {
  const parsed = PayAgentPlan.safeParse(input.plan);
  if (!parsed.success) {
    return {
      decision: 'block',
      reasons: ["That card doesn't say exactly what it would pay, so I sent nothing."],
    };
  }
  const plan = parsed.data;
  const block: string[] = [];

  if (new Date(plan.expiresAt).getTime() <= input.now.getTime()) {
    block.push('That price is too old to pay. Ask me for a fresh one.');
  }
  if (input.badge.payee !== plan.payee) {
    block.push("I couldn't re-read the badge for the account this would pay.");
  } else if (input.badge.state !== 'valid') {
    block.push(`I only pay agents whose badge is valid now, and ${input.badge.why}.`);
  }
  if (input.ceilingAtomic !== undefined) {
    try {
      if (BigInt(plan.amountAtomic) > BigInt(input.ceilingAtomic)) {
        block.push(
          `That is more CCD than this build will send in one payment (${atomicToCcd(input.ceilingAtomic)} CCD).`,
        );
      }
    } catch {
      block.push("I couldn't read the amount on that card.");
    }
  }
  return block.length ? { decision: 'block', reasons: block } : { decision: 'allow', reasons: [] };
}
