/**
 * The two answers Penny gives from iMessage without the model: whether an agent's
 * badge checks out, and what a peer agent charges.
 *
 * Card copy here is user-facing and read by people, not terminals: no hashes
 * without a label, no protocol words, and never the word "verified" without the
 * badge it came from on the card.
 */
import type { BadgeCheck, BadgeVerdict, ConcordiumClient } from '@penny/concordium';
import type { CardButton, CardLine } from '@penny/shared';
import { atomicToCcd, type ServiceQuote } from '../brain/x402.ts';
import type { CardSender } from '../cards/sender.ts';
import type { Logger } from '../lib/logger.ts';
import {
  loadRegistry,
  type PassportDeps,
  type RegisteredAgent,
  type RegistryConfig,
} from '../passport/routes.ts';
import type { SpaceRef } from '../ports/messaging.ts';
import { badgeGateLine, checkedAtLine, payAgentPlan, readPayeeBadge } from '../x402/plan.ts';
import { isAccountAddress, type TrustAsk } from './intents.ts';

export type TrustDeps = {
  sender: CardSender;
  /** Where the passport pages are served, for the card's link. */
  publicBaseUrl: string;
  /** The same registry and pinned agent cards the passport pages serve. */
  passport: PassportDeps;
  /** Absent when CONCORDIUM_VERIFY is off, which is when nothing is checked. */
  concordium?: ConcordiumClient;
  /** Absent when X402_QUOTE is off, which is when no price can be read. */
  x402?: {
    quote: (url: string) => Promise<ServiceQuote>;
    serviceUrl: string;
    /** The most this build will send in one payment, shown before the press. */
    ceilingAtomic?: string;
  };
  log: Logger;
  /** Injected for tests; the badge read and the plan's expiry both use it. */
  now?: () => Date;
};

const STATUS: Record<BadgeVerdict, string> = {
  verified: 'verified on chain',
  invalid: 'rejected by the registry',
  revoked: 'revoked',
  unknown: 'no badge found',
  unavailable: "registry didn't answer",
};

function shortHash(hex: string, chars = 12): string {
  return hex.length > chars ? `${hex.slice(0, chars)}…` : hex;
}

/** A short human name for a service URL: "guard/review" for ".../guard/review". */
function serviceLabel(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean).slice(-2);
    return parts.length ? parts.join('/') : u.hostname;
  } catch {
    return 'that agent';
  }
}

function priceLine(amountCcd: string, asset: string): string {
  return asset === 'CCD' ? `${amountCcd} CCD` : `${amountCcd} of ${asset.slice(0, 40)}`;
}

export class TrustSurface {
  /**
   * message id -> the line already answered for it, in memory only. A message
   * that is redelivered after a later step failed would otherwise put a second
   * payable card in the thread, so the answer for one message is sent once.
   */
  private answered = new Map<string, string>();

  constructor(private readonly d: TrustDeps) {}

  /**
   * Answers one trust question: sends the card, returns the line for the thread.
   * With a message id, a redelivery of that message gets the first answer back
   * without a second card.
   */
  async answer(
    userId: string,
    space: SpaceRef,
    ask: TrustAsk,
    messageId?: string,
  ): Promise<string> {
    const key = messageId ? `${userId}:${messageId}` : null;
    const already = key ? this.answered.get(key) : undefined;
    if (already !== undefined) return already;
    let line: string;
    try {
      line =
        ask.kind === 'quote'
          ? await this.quote(userId, space, ask.subject)
          : await this.badge(userId, space, ask.subject);
    } catch (e) {
      this.d.log.warn({ err: (e as Error).name, kind: ask.kind }, 'trust card failed');
      return "i couldn't look that up just now. try again in a moment.";
    }
    if (key) this.remember(key, line);
    return line;
  }

  private remember(key: string, line: string) {
    this.answered.set(key, line);
    if (this.answered.size > 5_000) {
      const oldest = this.answered.keys().next().value;
      if (oldest) this.answered.delete(oldest);
    }
  }

  private async badge(userId: string, space: SpaceRef, subject: string): Promise<string> {
    const registry = loadRegistry(this.d.passport);
    const agent = registry?.agents.find((a) => a.slug === subject) ?? null;
    if (agent) return this.agentBadge(userId, space, agent, registry);
    if (isAccountAddress(subject)) return this.ownerBadges(userId, space, subject, registry);
    return this.badgeCode(userId, space, subject, registry);
  }

  /** One of the crew, named by slug: we know its badge from the registry. */
  private async agentBadge(
    userId: string,
    space: SpaceRef,
    agent: RegisteredAgent,
    registry: RegistryConfig | null,
  ): Promise<string> {
    const check = await this.check(agent.badge);
    const name = agent.name;
    const owner = check?.record?.ownerAccount ?? registry?.ownerAccount;
    const lines: CardLine[] = [
      { label: 'Badge', value: agent.badge },
      { label: 'Status', value: check ? STATUS[check.verdict] : 'not checked here' },
      ...(owner ? [{ label: 'Owner', value: owner } satisfies CardLine] : []),
      { label: 'Card pin', value: shortHash(agent.cardSha256) },
      ...(registry
        ? [{ label: 'Network', value: `concordium ${registry.network}` } satisfies CardLine]
        : []),
    ];
    await this.d.sender.send({
      userId,
      space,
      agent: 'penny',
      kind: 'info',
      type: check?.verdict === 'verified' ? 'done' : 'plan',
      title: `${name}'s badge`.slice(0, 80),
      lines,
      buttons: [
        {
          id: 'passport',
          label: 'Open passport',
          action: 'open',
          value: `${this.d.publicBaseUrl.replace(/\/$/, '')}/agents/${agent.slug}`,
        },
      ],
      state: 'done',
      ...(check && check.verdict !== 'verified'
        ? { subcaption: `not verified: ${STATUS[check.verdict]}`.slice(0, 120) }
        : {}),
    });

    if (!check)
      return `i can't check badges on this engine right now: badge checking is not set up.`;
    switch (check.verdict) {
      case 'verified':
        return `${name.toLowerCase()}'s badge checks out on chain. it's ${agent.badge}.`;
      case 'unavailable':
        return `i couldn't reach the registry, so ${name.toLowerCase()}'s badge is unconfirmed right now.`;
      case 'unknown':
        return `i couldn't find a badge for ${name.toLowerCase()} in the registry.`;
      default:
        return `${name.toLowerCase()}'s badge doesn't check out: ${STATUS[check.verdict]}.`;
    }
  }

  /** A badge id the person typed: whatever the registry says about it. */
  private async badgeCode(
    userId: string,
    space: SpaceRef,
    code: string,
    registry: RegistryConfig | null,
  ): Promise<string> {
    const check = await this.check(code);
    if (!check)
      return "i can't check badges on this engine right now: badge checking is not set up.";
    const lines: CardLine[] = [
      { label: 'Badge', value: code },
      { label: 'Status', value: STATUS[check.verdict] },
      ...(check.record?.ownerAccount
        ? [{ label: 'Owner', value: check.record.ownerAccount } satisfies CardLine]
        : []),
      ...(registry
        ? [{ label: 'Network', value: `concordium ${registry.network}` } satisfies CardLine]
        : []),
    ];
    await this.d.sender.send({
      userId,
      space,
      agent: 'penny',
      kind: 'info',
      type: check.verdict === 'verified' ? 'done' : 'plan',
      title: 'Badge check',
      lines,
      buttons: [],
      state: 'done',
      subcaption: STATUS[check.verdict].slice(0, 120),
    });
    switch (check.verdict) {
      case 'verified':
        return `that badge checks out on chain. it's ${code}.`;
      case 'unavailable':
        return "i couldn't reach the registry just now, so that badge is unconfirmed.";
      case 'unknown':
        return "i couldn't find that badge in the registry.";
      default:
        return `that badge doesn't check out: ${STATUS[check.verdict]}.`;
    }
  }

  /** An account the person typed: every badge it owns, and how many hold up. */
  private async ownerBadges(
    userId: string,
    space: SpaceRef,
    account: string,
    registry: RegistryConfig | null,
  ): Promise<string> {
    const client = this.d.concordium;
    if (!client)
      return "i can't check badges on this engine right now: badge checking is not set up.";
    let r: Awaited<ReturnType<ConcordiumClient['verifyOwner']>>;
    try {
      r = await client.verifyOwner(account);
    } catch (e) {
      this.d.log.warn({ err: (e as Error).name }, 'owner badge check failed');
      return "i couldn't reach the registry just now, so that account is unconfirmed.";
    }
    const total = r.agents.length;
    const lines: CardLine[] = [
      { label: 'Account', value: account },
      { label: 'Badges', value: total === 0 ? 'none found' : `${r.validCount} of ${total} valid` },
      ...(registry
        ? [{ label: 'Network', value: `concordium ${registry.network}` } satisfies CardLine]
        : []),
    ];
    await this.d.sender.send({
      userId,
      space,
      agent: 'penny',
      kind: 'info',
      type: r.verdict === 'verified' ? 'done' : 'plan',
      title: 'Badges under that account',
      lines,
      buttons: [],
      state: 'done',
      ...(r.verdict === 'verified' ? {} : { subcaption: STATUS[r.verdict] }),
    });
    if (r.verdict === 'unavailable')
      return "i couldn't reach the registry just now, so that account is unconfirmed.";
    if (total === 0) return "that account doesn't own any badges in the registry.";
    return `${r.validCount} of ${total} badges under that account are valid on chain.`;
  }

  /** What the peer agent charges, with a button that actually pays it. */
  private async quote(userId: string, space: SpaceRef, subject?: string): Promise<string> {
    const x = this.d.x402;
    if (!x) return "i can't read another agent's price on this engine: it isn't set up.";
    const label = serviceLabel(x.serviceUrl);
    // This build reads one agent's price, the one behind X402_SERVICE_URL. A
    // question that names a different member of the crew gets that answer
    // instead of the wrong agent's price on a card with a pay button.
    if (subject && !label.toLowerCase().includes(subject)) {
      return `i can only read ${label}'s price from here, and that isn't ${subject}. ask ${label} directly for its own price.`;
    }
    const q = await x.quote(x.serviceUrl);
    if (!q.ok) return `i couldn't get a price from ${label}: ${q.error}`;

    if (!q.needsPayment) {
      await this.d.sender.send({
        userId,
        space,
        agent: 'penny',
        kind: 'info',
        type: 'done',
        title: `${label} is free`,
        lines: [{ label: 'Price', value: 'nothing' }],
        buttons: [{ id: 'offer', label: 'See the offer', action: 'open', value: x.serviceUrl }],
        state: 'done',
        subcaption: 'no payment needed',
      });
      return `${label} is free right now, so there's nothing to pay.`;
    }

    const price = priceLine(q.amountCcd, q.asset);
    // Who would get the money, checked against the registry before any card
    // offers to pay it. The press checks again; this only decides what is drawn.
    const registry = loadRegistry(this.d.passport);
    const at = this.d.now ? this.d.now() : new Date();
    const badge = await readPayeeBadge(
      this.d.concordium,
      q.payTo,
      registry?.agents ?? [],
      () => at,
    );
    const plan =
      badge.state === 'valid'
        ? payAgentPlan(
            {
              url: x.serviceUrl,
              payee: q.payTo,
              amountAtomic: q.amountAtomic,
              network: q.network,
            },
            badge,
            at,
          )
        : null;
    if (!plan) {
      // Not payable: say which account and what the registry said about it, and
      // offer no button at all. A pay card is only ever drawn for a live badge,
      // so the reason has to name the thing that actually stopped it: a valid
      // badge on an agent outside the four this build is set up to pay, or an
      // amount the plan will not carry, is not an invalid badge.
      const why =
        badge.state !== 'valid'
          ? badge.why
          : badge.agent
            ? "the amount on that quote isn't one I can pay"
            : "its badge is valid, but it isn't one of the agents this build is set up to pay";
      await this.d.sender.send({
        userId,
        space,
        agent: 'penny',
        kind: 'info',
        type: 'plan',
        title: `I won't pay ${label}`.slice(0, 80),
        lines: [
          { label: 'Price', value: price },
          { label: 'Account', value: q.payTo },
          { label: 'Badge', value: badge.agent ? `${badge.agent.name}: ${why}` : why },
          { label: 'Checked', value: checkedAtLine(badge.checkedAt) },
        ],
        buttons: [{ id: 'offer', label: 'See the offer', action: 'open', value: x.serviceUrl }],
        state: 'done',
        subcaption: why.slice(0, 120),
      });
      return `i won't pay ${label} ${price}: ${why}`;
    }
    const lines: CardLine[] = [
      { label: 'Price', value: price },
      { label: 'Pay to', value: q.payTo },
      ...(badge.agent
        ? [
            {
              label: 'Agent badge',
              value: `${badge.agent.name} · ${badge.agent.badge}`,
            } satisfies CardLine,
          ]
        : []),
      { label: 'Network', value: q.network },
      ...(q.description
        ? [{ label: 'What you get', value: q.description.slice(0, 120) } satisfies CardLine]
        : []),
      ...(x.ceilingAtomic
        ? [
            {
              label: 'Most I can send',
              value: `${atomicToCcd(x.ceilingAtomic)} CCD per payment`,
            } satisfies CardLine,
          ]
        : []),
      { label: 'Before it pays', value: badgeGateLine(badge.checkedAt) },
    ];
    const buttons: CardButton[] = [
      {
        id: 'pay_agent',
        label: `Approve and pay ${q.amountCcd} CCD`.slice(0, 32),
        action: 'pay',
      },
      { id: 'offer', label: 'See the offer', action: 'open', value: x.serviceUrl },
    ];
    await this.d.sender.send({
      userId,
      space,
      agent: 'penny',
      kind: 'info',
      type: 'plan',
      title: `What ${label} charges`.slice(0, 80),
      amount: price.slice(0, 40),
      lines,
      buttons,
      state: 'ready',
      payload: { x402Plan: plan },
    });
    return `${label} wants ${price}. tap approve on the card and it pays from the testnet account.`;
  }

  private async check(
    badge: string,
  ): Promise<{ verdict: BadgeVerdict; record: BadgeCheck | null } | null> {
    const client = this.d.concordium;
    if (!client) return null;
    try {
      const r = await client.verifyBadge(badge);
      return { verdict: r.verdict, record: r.check };
    } catch (e) {
      this.d.log.warn({ err: (e as Error).name }, 'badge check failed');
      return { verdict: 'unavailable', record: null };
    }
  }
}
