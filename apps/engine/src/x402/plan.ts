/**
 * Paying a peer agent is a plan before it is a button press: what it pays, to
 * which account, under which registry badge, and until when. The quote card
 * carries one, the press is the only reader, and nothing else can build one.
 *
 * The invariant this file exists for: the payee's badge is read again at press
 * time, from the registry, and a badge that is not valid now stops the payment
 * before the payer is ever started.
 */
import { type BadgeCheck, type ConcordiumClient, verdictOf } from '@penny/concordium';
import { approvalActionFor, standalonePlanHash } from '@penny/shared';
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
 * The four fields a person approves, from the plan alone. A pay has no NEAR
 * actions, so the action names the payee and the atomic amount.
 */
export function payApprovalAction(plan: PayAgentPlan): {
  type: string;
  to: string;
  amount: string;
  asset: string;
} {
  return approvalActionFor(plan);
}

/**
 * What the enrolled device signs over: sha256 of { plan, actions: [] }. The card
 * page recomputes the same bytes from the plan it is handed before it signs, so
 * this hash cannot drift from the payment it seals.
 */
export function payPlanHash(plan: PayAgentPlan): string {
  return standalonePlanHash(plan);
}

/** "0.01 CCD": the amount as the person reads it, on the card and the row. */
export function payAmountDisplay(plan: PayAgentPlan): string {
  return `${atomicToCcd(plan.amountAtomic)} CCD`;
}

/** The lines the approval card shows: who is paid, how much, for what. */
export function payApprovalFacts(plan: PayAgentPlan): { label: string; value: string }[] {
  return [
    { label: 'Pays', value: plan.payee },
    { label: 'Amount', value: payAmountDisplay(plan) },
    { label: 'Agent', value: plan.badge.agent },
  ];
}

/**
 * What the registry said about the payee: valid, invalid, not listed, or not
 * asked. `unavailable` is not a verdict on the account — it is a read that did
 * not happen, and the one state expected to change on its own.
 */
export type PayeeBadgeState = 'valid' | 'invalid' | 'unknown' | 'unavailable';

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
    // The verdict, not the raw flag: an entry can carry `badgeValid: true` and
    // still be revoked on chain, and a revoked badge is not one to pay behind.
    const valid = r.agents.filter((a) => verdictOf(a) === 'verified');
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
      state: 'unavailable',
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
  unavailable: { state: 'unavailable', why: "the registry didn't answer to check its badge" },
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

/**
 * What the engine knows about the payer's age proof at press time, read from
 * `age_proofs` rather than carried on the card: a card drawn before a proof
 * verified must not pass on the strength of that later proof, so the press reads
 * the table and this is what it finds.
 */
export type PayerAge = { validUntil: Date | null };

export type PayAgentVerdict = {
  decision: 'allow' | 'block';
  reasons: string[];
  /**
   * True when every reason is a check that could not run rather than a check
   * that failed: the registry or the seller not answering is nobody's decision
   * and is expected to clear on its own, so the card stays pressable.
   */
  retryable: boolean;
};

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
  /** The payer's standing age proof, or the absence of one. */
  age: PayerAge;
  /**
   * The account the seller asks to be paid in a price read at press time, or
   * null when the seller could not be asked. Undefined when nothing read it.
   * Either way it differs from the card's payee in a way that stops the payment:
   * a seller that moves its payee mid-quote would otherwise be paid anyway.
   */
  sellerPayee?: string | null;
}): PayAgentVerdict {
  const parsed = PayAgentPlan.safeParse(input.plan);
  if (!parsed.success) {
    return {
      decision: 'block',
      reasons: ["That card doesn't say exactly what it would pay, so I sent nothing."],
      retryable: false,
    };
  }
  const plan = parsed.data;
  const block: Array<{ why: string; retry: boolean }> = [];

  if (new Date(plan.expiresAt).getTime() <= input.now.getTime()) {
    block.push({ why: 'That price is too old to pay. Ask me for a fresh one.', retry: false });
  }
  // Paying another agent is what a proof of age unlocks, so the proof is checked
  // before the payee badge: a build with no standing proof refuses here whichever
  // way the registry answers. The sentence never says why the proof failed, since
  // the verifier does not know either and a named cause would be a guess.
  if (!input.age.validUntil || input.age.validUntil.getTime() <= input.now.getTime()) {
    block.push(
      input.age.validUntil
        ? {
            why: 'Your proof that you are over 18 has run out, so nothing was sent. Prove it again and press once more.',
            retry: true,
          }
        : {
            why: "I only pay another agent after you've proved you are over 18 with your Concordium ID, so nothing was sent.",
            retry: true,
          },
    );
  }
  if (input.badge.payee !== plan.payee) {
    block.push({
      why: "I couldn't re-read the badge for the account this would pay.",
      retry: true,
    });
  } else if (input.badge.state !== 'valid') {
    block.push({
      why: `I only pay agents whose badge is valid now, and ${input.badge.why}.`,
      retry: input.badge.state === 'unavailable',
    });
  }
  if (input.ceilingAtomic !== undefined) {
    try {
      if (BigInt(plan.amountAtomic) > BigInt(input.ceilingAtomic)) {
        block.push({
          why: `That is more CCD than this build will send in one payment (${atomicToCcd(input.ceilingAtomic)} CCD).`,
          retry: false,
        });
      }
    } catch {
      block.push({ why: "I couldn't read the amount on that card.", retry: false });
    }
  }
  if (input.sellerPayee !== undefined) {
    if (input.sellerPayee === null) {
      block.push({
        why: "I couldn't confirm which account that seller asks to be paid, so I sent nothing.",
        retry: true,
      });
    } else if (input.sellerPayee !== plan.payee) {
      block.push({
        why: 'The account the seller asks to be paid now is not the one on this card, so I sent nothing.',
        retry: false,
      });
    }
  }
  return block.length
    ? {
        decision: 'block',
        reasons: block.map((b) => b.why),
        retryable: block.every((b) => b.retry),
      }
    : { decision: 'allow', reasons: [], retryable: false };
}
