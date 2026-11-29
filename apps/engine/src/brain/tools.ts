import {
  addDecimal,
  CreateBotPlan,
  compareDecimal,
  Decimal,
  ErrandPlan,
  InvestPlan,
  type MoneyPlan,
  PayBillPlan,
  SendPlan,
  SplitPlan,
  ToolId,
  WritePlan,
} from '@penny/shared';
import { z } from 'zod';
import { normalizeOffsetDateTime } from '../bills/time.ts';
import { draftEmail, setReminder } from '../cards/everyday.ts';
import { INVEST_ASSETS } from '../market/invest.ts';
import type { MarketPort, ToolContext, ToolDef } from './registry.ts';
import { ToolRegistry } from './registry.ts';

/**
 * Every tool is a deterministic function. Money tools only accept typed plans
 * and go Guard -> approval card. The model never builds transactions.
 */

async function propose(ctx: ToolContext, plan: MoneyPlan) {
  // NEAR sends are sized in USD by Guard, so they need a live NEAR price.
  let nearUsdPriceMicros: bigint | undefined;
  if (plan.kind === 'send' && plan.asset === 'NEAR' && ctx.market.nearUsdPriceMicros) {
    try {
      nearUsdPriceMicros = await ctx.market.nearUsdPriceMicros();
    } catch {
      return { decision: 'needs_more_info', reasons: ["I can't get a NEAR price right now."] };
    }
  }
  const r = await ctx.approvals.createMoneyApproval({
    userId: ctx.userId,
    bot: ctx.bot,
    plan,
    space: ctx.space,
    ...(nearUsdPriceMicros !== undefined ? { nearUsdPriceMicros } : {}),
  });
  // never hand the card token back to the model
  if (r.decision === 'allow_with_approval') {
    return { decision: r.decision, approvalId: r.approvalId, reasons: r.reasons, cardSent: true };
  }
  return r;
}

const empty = z.object({}).strict();
const InvestInput = z.object({ portfolioId: z.enum(INVEST_ASSETS), amountUsd: Decimal }).strict();
const VerifyAgentInput = z
  .object({
    badge: z.string().min(1).optional(),
    account: z.string().min(1).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.badge ?? v.account), {
    message: 'give a badge or a Concordium account',
  });
const ManageCommitmentsInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('pause'), name: z.string().min(1).max(80) }).strict(),
  z.object({ action: z.literal('resume'), name: z.string().min(1).max(80) }).strict(),
]);
/** Accepts both `2026-11-14T18:00:00+01:00` and minute precision `2026-11-14T18:00+01:00`. */
const ReminderAt = z
  .string()
  .refine((s) => normalizeOffsetDateTime(s) !== null, {
    message: 'Use a date-time like 2026-11-14T18:00+01:00',
  })
  .transform((s) => normalizeOffsetDateTime(s) ?? s);

export function builtinTools(): ToolDef<never>[] {
  const defs: ToolDef<never>[] = [];
  const add = <I>(d: ToolDef<I>) => defs.push(d as unknown as ToolDef<never>);

  // ---- read ----
  add({
    id: 'get_balances',
    description: "Get the user's balances on their Penny account.",
    risk: 'read',
    input: empty,
    execute: async (ctx) =>
      ctx.accountId ? ctx.market.getBalances(ctx.accountId) : { ok: false, error: 'not set up' },
  });
  add({
    id: 'get_portfolios',
    description: 'List what Invest can buy (ETH, SOL, NEAR) with live USD prices.',
    risk: 'read',
    input: empty,
    execute: async (ctx) => {
      try {
        return await ctx.market.getPortfolios();
      } catch {
        return { ok: false, error: "I can't get prices right now." };
      }
    },
  });
  add({
    id: 'quote_invest',
    description:
      "Preview buying ETH, SOL or NEAR with the user's dollars: about how much they get, the least they get, fee, price, how long the price holds. Read-only. Then call propose_invest. Talk to the user in plain words, no crypto jargon.",
    risk: 'read',
    input: InvestInput,
    execute: async (ctx, i) =>
      ctx.approvals.previewInvest(ctx.userId, i.portfolioId, i.amountUsd, ctx.bot),
  });
  add({
    id: 'check_guard',
    description: 'Ask Guard whether a money plan would pass, without creating a card.',
    risk: 'read',
    input: z.union([InvestPlan, SendPlan, PayBillPlan, ErrandPlan]),
    execute: async (ctx, plan) => {
      const g = await ctx.approvals.checkGuard(ctx.userId, plan, ctx.bot);
      return { decision: g.decision, reasons: g.reasons };
    },
  });
  add({
    id: 'quote_agent_service',
    description:
      'Ask another agent what it charges for its paid service, and say so in plain words. Reads the price only; never pays. Use before offering to buy anything from another agent.',
    risk: 'read',
    input: empty,
    execute: async (ctx) => {
      if (!ctx.x402) return { ok: false, error: 'agent payments are off' };
      const q = await ctx.x402.quote(ctx.x402.serviceUrl);
      if (!q.ok) return q;
      if (!q.needsPayment) return { ok: true, free: true };
      return {
        ok: true,
        free: false,
        priceCcd: q.amountCcd,
        priceAtomic: q.amountAtomic,
        asset: q.asset,
        payTo: q.payTo,
        network: q.network,
        ...(q.description ? { what: q.description } : {}),
        note: 'Read-only price check. Nothing has been paid.',
      };
    },
  });
  add({
    id: 'verify_agent',
    description:
      'Check whether another agent carries a valid Verified by Concordium badge. Pass the badge string or the owner Concordium account. Returns verified, invalid, revoked, unknown, or unavailable with the public evidence. Read-only; never moves money.',
    risk: 'read',
    input: VerifyAgentInput,
    execute: async (ctx, input) => {
      if (!ctx.concordium) return { ok: false, error: 'concordium verification is off' };
      if (input.badge) {
        const result = await ctx.concordium.verifyBadge(input.badge);
        return {
          ok: true,
          verdict: result.verdict,
          subject: result.badge,
          network: result.network,
          checkedAt: result.checkedAt,
          owner: result.check.ownerAccount,
          status: result.check.status,
          agentUri: result.check.agentUri,
          checks: result.check.checks,
          issues: result.check.issues,
          ...(result.error ? { error: result.error } : {}),
        };
      }
      if (!input.account) return { ok: false, error: 'give a badge or a Concordium account' };
      // An account answers with every agent it owns, so report the roll-up.
      const owner = await ctx.concordium.verifyOwner(input.account);
      return {
        ok: true,
        verdict: owner.verdict,
        subject: owner.account,
        network: owner.network,
        checkedAt: owner.checkedAt,
        agentCount: owner.agents.length,
        validCount: owner.validCount,
        invalidCount: owner.invalidCount,
        agents: owner.agents.map((a) => ({
          tokenId: a.tokenId,
          status: a.status,
          agentUri: a.agentUri,
          valid: a.badgeValid,
          issues: a.issues,
        })),
        ...(owner.error ? { error: owner.error } : {}),
      };
    },
  });
  add({
    id: 'propose_split',
    description: 'Work out a bill split. No money moves.',
    risk: 'read',
    input: SplitPlan,
    execute: async (_ctx, plan) => {
      const sum = plan.participants.reduce((a, p) => addDecimal(a, p.share), '0');
      return { ok: compareDecimal(sum, plan.total) === 0, sum, plan };
    },
  });
  add({
    id: 'find_bills',
    description:
      "Check the user's connected Gmail for bills (read-only), save new ones, and return every open bill with payee, amount, due date and billId. A bill with repeat true is the same obligation as before: say so and use its comparison instead of calling it new. New bills due later get an automatic reminder the day before. If it says not connected, call connect_app for gmail; it sends the card.",
    risk: 'read',
    input: empty,
    execute: async (ctx) => {
      if (!ctx.bills || !ctx.connectors) return { ok: false, error: 'email not connected yet' };
      const r = await ctx.bills.scan(ctx.userId, { interactive: true });
      if (!r.ok) return { ok: false, error: r.error, hint: 'try connect_app gmail' };
      const open = await ctx.bills.open(ctx.userId);
      const fresh = new Set(r.newBills.map((b) => b.id));
      return {
        ok: true,
        newCount: r.newBills.length,
        bills: open.map((b) => {
          const c = r.contexts[b.billId];
          return {
            ...b,
            isNew: fresh.has(b.billId),
            ...(c?.repeat
              ? { repeat: true, ...(c.repeatLine ? { comparison: c.repeatLine } : {}) }
              : {}),
          };
        }),
      };
    },
  });
  add({
    id: 'get_spend_summary',
    description:
      'What the user actually spent in the last N days (default 7) from settled moves only, plus the recipient that took the most. Read-only; use it to answer "what did I spend this week?" and "where is my money going?".',
    risk: 'read',
    input: z.object({ days: z.number().int().min(1).max(90).optional() }).strict(),
    execute: async (ctx, i) => {
      if (!ctx.finance) return { ok: false, error: 'spending is not set up' };
      return { ok: true, ...(await ctx.finance.summary(ctx.userId, i.days ?? 7)) };
    },
  });
  add({
    id: 'add_money',
    description:
      'Give the user an address to move dollars into their Penny account from another chain, then Penny watches it land. Chains: base, ethereum, arbitrum, solana. Use it when they ask to add money, top up, fund or deposit. Sends a card and texts the address. Nothing leaves Penny; no approval is needed.',
    risk: 'read', // an address that only receives; the user moves their own money
    input: z
      .object({ amountUsd: Decimal, chain: z.enum(['base', 'ethereum', 'arbitrum', 'solana']) })
      .strict(),
    execute: async (ctx, i) => {
      if (!ctx.funding) return { ok: false, error: 'adding money is not set up' };
      const r = await ctx.funding.start({
        userId: ctx.userId,
        space: ctx.space,
        amountUsd: i.amountUsd,
        chain: i.chain,
      });
      if (typeof r !== 'object' || !r || !('ok' in r) || r.ok !== true) return r;
      // Never give the address back to the model: it is already in the card and
      // the text, and a restated address would be a way to lose someone's money.
      return {
        ok: true,
        sent: true,
        note: 'the address is in the card and the text just sent. do not repeat it; say you sent it.',
      };
    },
  });
  add({
    id: 'list_bills',
    description:
      'List open bills Penny already knows about (no inbox read). Soonest due first. Use find_bills to check the inbox for new ones, and manage_commitments for the recurring obligations behind them.',
    risk: 'read',
    input: empty,
    execute: async (ctx) =>
      ctx.bills ? { ok: true, bills: await ctx.bills.open(ctx.userId) } : { ok: false },
  });
  add({
    id: 'manage_commitments',
    description:
      "See and control the recurring bills Penny watches between emails (DStv, rent, power). list names every obligation with the last amount, rhythm and next expected date. pause stops all unprompted follow-ups for one; resume starts them again. This only changes Penny's own watching: no money moves, and the user does not need Face ID.",
    risk: 'read',
    input: ManageCommitmentsInput,
    execute: async (ctx, i) => {
      if (!ctx.commitments) return { ok: false, text: 'commitments are not set up' };
      if (i.action === 'list')
        return { ok: true, text: await ctx.commitments.describe(ctx.userId) };
      return i.action === 'pause'
        ? ctx.commitments.pause(ctx.userId, i.name)
        : ctx.commitments.resume(ctx.userId, i.name);
    },
  });
  add({
    id: 'close_bill',
    description:
      "Mark a bill as paid (the user says they paid it elsewhere) or dismissed (not a real bill / not theirs). Cancels its reminder and any open payment card for it. Only when the user says so. This only updates Penny's own list; nothing outside Penny changes, so no approval is needed.",
    // risk stays `read`: Penny's own bookkeeping, no outside effect. AGENT.md's
    // write rule covers acting in the user's name outside Penny (posting, sending,
    // spending); editing this user's bill list is not such an action.
    risk: 'read',
    input: z
      .object({ billId: z.string().min(1).max(64), status: z.enum(['paid', 'dismissed']) })
      .strict(),
    execute: async (ctx, i) =>
      ctx.bills ? ctx.bills.close(ctx.userId, i.billId, i.status) : { ok: false },
  });
  add({
    id: 'list_reminders',
    description: "List the user's upcoming reminders (theirs and bill due-date ones).",
    risk: 'read',
    input: empty,
    execute: async (ctx) =>
      ctx.bills ? { ok: true, reminders: await ctx.bills.reminders(ctx.userId) } : { ok: false },
  });
  add({
    id: 'cancel_reminder',
    description:
      "Cancel an upcoming reminder by reminderId (from list_reminders). This only updates Penny's own reminder list; nothing outside Penny changes, so no approval is needed.",
    // risk stays `read`: Penny's own bookkeeping, no outside effect (AGENT.md's
    // write rule is about acting in the user's name outside Penny).
    risk: 'read',
    input: z.object({ reminderId: z.string().min(1).max(64) }).strict(),
    execute: async (ctx, i) =>
      ctx.bills ? ctx.bills.cancelReminder(ctx.userId, i.reminderId) : { ok: false },
  });
  add({
    id: 'connect_app',
    description:
      "Connect the user's gmail or github. If already connected, says so. Otherwise Penny sends a connect card in the thread; never put a URL in your reply. Penny watches for the connection and texts the user herself when it is live (for gmail she also checks for bills), so do not ask them to say done.",
    risk: 'read',
    input: z.object({ toolkit: z.enum(['gmail', 'github']) }).strict(),
    execute: async (ctx, i) => {
      if (!ctx.connectors) return { ok: false, error: 'connectors not configured' };
      const r = await ctx.connectors.connect(
        ctx.userId,
        i.toolkit,
        ctx.onboarding ? { callbackUrl: ctx.onboarding.connectedUrl(i.toolkit) } : {},
      );
      if (r.status === 'connected') return { ok: true, connected: true, toolkit: i.toolkit };
      if (r.status === 'link') {
        // The card is the link. If it cannot be sent, say so; never hand the raw
        // provider URL to the model, or it will paste it into the thread.
        const sent = Boolean(ctx.onboarding);
        if (ctx.onboarding) {
          await ctx.onboarding.watchConnect(ctx.userId, i.toolkit, {
            link: r.redirectUrl,
            space: ctx.space,
          });
        }
        const what =
          i.toolkit === 'gmail'
            ? "i only read, and nothing gets sent from it without your ok. i'll text you the moment it's connected."
            : "i'll text you the moment it's connected.";
        const tellUser = sent
          ? `i sent you a connect card for ${i.toolkit}. tap it and approve.\n${what}`
          : 'i could not send the connect card just now. try again in a moment.';
        return { ok: false, connected: false, toolkit: i.toolkit, sentCard: sent, tellUser };
      }
      return { ok: false, connected: false, error: r.reason };
    },
  });
  add({
    id: 'send_setup_link',
    description:
      'Text the user a fresh link to turn on approvals (no app to install). Penny already sends it automatically when an action needs approval; use this when they ask for the link again or say it expired.',
    risk: 'read',
    input: empty,
    execute: async (ctx) =>
      ctx.onboarding
        ? ctx.onboarding.sendSetupLink(ctx.userId, ctx.space, { force: true })
        : { sent: false },
  });
  add({
    id: 'propose_write',
    description:
      'Propose a write in an outside app (send email, post comment, etc.). Creates a Face ID approval card; the write runs only if the user approves. Never use for money.',
    risk: 'write',
    input: WritePlan.omit({ kind: true }),
    execute: async (ctx, i) => {
      const r = await ctx.approvals.createWriteApproval({
        userId: ctx.userId,
        bot: ctx.bot,
        plan: { kind: 'write', ...i },
        space: ctx.space,
      });
      if (r.decision === 'allow_with_approval') {
        return {
          decision: r.decision,
          approvalId: r.approvalId,
          reasons: r.reasons,
          cardSent: true,
        };
      }
      return r;
    },
  });
  add({
    id: 'remember',
    description:
      'Save a short fact the user told you, for later. Never store secrets or card numbers.',
    risk: 'read', // internal to the user's own memory, no outside effect
    input: z
      .object({ kind: z.enum(['preference', 'fact', 'goal']), text: z.string().min(1).max(500) })
      .strict(),
    execute: async (ctx, i) => ({ id: await ctx.memory.remember(ctx.userId, i.kind, i.text) }),
  });
  add({
    id: 'recall',
    description: 'Look up things the user told you before.',
    risk: 'read',
    input: z.object({ query: z.string().min(1).max(200) }).strict(),
    execute: async (ctx, i) => ctx.memory.recall(ctx.userId, i.query, 5),
  });
  add({
    id: 'close_open_loop',
    description:
      'Close an open follow-up from your follow-up list once the user has settled it (done) or said to drop it. Use the loop id shown in your context.',
    risk: 'read', // Penny's own memory; no outside effect
    input: z
      .object({ loopId: z.string().min(1).max(80), status: z.enum(['done', 'dropped']) })
      .strict(),
    execute: async (ctx, i) =>
      ctx.followup
        ? { ok: await ctx.followup.close(ctx.userId, i.loopId, i.status) }
        : { ok: false, error: 'follow-up tracking is not set up' },
  });
  add({
    id: 'set_mood',
    description: 'Show a playful wink. Mood never changes money rules.',
    risk: 'read',
    input: z.object({ mood: z.enum(['wink']) }).strict(),
    execute: async (ctx) => ({ mood: await ctx.mood.on(ctx.userId, 'playful', ctx.bot.slug) }),
  });

  // ---- everyday info cards (no Face ID: nothing leaves Penny) ----
  add({
    id: 'set_reminder',
    description:
      "Set a reminder. dueAt is an ISO-8601 date-time with the user's UTC offset, e.g. 2026-11-09T07:00+01:00 (seconds optional). Sends a card with Undo. Nothing goes outside Penny; Penny texts the user when it is due.",
    // risk stays `read`: the reminder lives inside Penny and the later text is
    // Penny talking to the user, not an action in the user's name (AGENT.md).
    risk: 'read',
    input: z.object({ text: z.string().min(1).max(200), dueAt: ReminderAt }).strict(),
    execute: async (ctx, i) => {
      if (!ctx.everyday) return { ok: false, error: 'reminders are not set up' };
      const r = await setReminder(ctx.everyday, {
        userId: ctx.userId,
        space: ctx.space,
        agent: ctx.bot.builtIn ? 'penny' : ctx.bot.slug,
        text: i.text,
        dueAt: i.dueAt,
      });
      return r.ok ? { ok: true, cardSent: true, title: r.card.title } : r;
    },
  });
  add({
    id: 'draft_email',
    description:
      'Draft an email for the user. Sends a draft card with Send and Edit. Nothing is sent until the user taps Send and approves with Face ID. Never call propose_write for the same email.',
    risk: 'read', // a draft only; sending is send_email behind Face ID
    input: z
      .object({
        toName: z.string().min(1).max(60),
        toEmail: z.email().max(200),
        subject: z.string().max(200),
        body: z.string().max(5000),
      })
      .strict(),
    execute: async (ctx, i) => {
      if (!ctx.everyday) return { ok: false, error: 'drafts are not set up' };
      const r = await draftEmail(ctx.everyday, {
        userId: ctx.userId,
        space: ctx.space,
        agent: ctx.bot.builtIn ? (ctx.bot.slug === 'penny' ? 'mail' : ctx.bot.slug) : ctx.bot.slug,
        botId: ctx.bot.id,
        ...i,
      });
      return { ok: true, cardSent: true, title: r.card.title };
    },
  });

  // ---- money (Guard + Face ID card) ----
  add({
    id: 'propose_send',
    description:
      'Propose sending USDC or NEAR to a NEAR account. Creates a Face ID card if Guard allows.',
    risk: 'money',
    input: SendPlan,
    execute: propose,
  });
  add({
    id: 'propose_invest',
    description:
      'Propose investing USDC into ETH, SOL or NEAR. Guard checks first, then Penny fetches a firm quote and sends a Face ID card.',
    risk: 'money',
    input: InvestInput,
    execute: async (ctx, i) => {
      const r = await ctx.approvals.createInvestApproval({
        userId: ctx.userId,
        bot: ctx.bot,
        asset: i.portfolioId,
        amountUsd: i.amountUsd,
        space: ctx.space,
      });
      if (r.decision === 'allow_with_approval') {
        return {
          decision: r.decision,
          approvalId: r.approvalId,
          reasons: r.reasons,
          cardSent: true,
        };
      }
      return r;
    },
  });
  add({
    id: 'propose_pay_bill',
    description:
      "Propose paying one of the user's saved bills in USDC, by billId (from find_bills or list_bills). Penny fills in the biller's payout account and the exact amount from the bill; you never supply a payee. Only works when the bill shows payableInApp; otherwise tell the user notPayableBecause and offer a reminder.",
    risk: 'money',
    input: z.object({ billId: z.string().min(1).max(64) }).strict(),
    execute: async (ctx, i) => {
      if (!ctx.bills) return { decision: 'needs_more_info', reasons: ['bills are not set up'] };
      // Check the dollars are there before showing a card that can only fail.
      const wallet: { usdc?: string } = {};
      if (ctx.accountId) {
        try {
          const usdc = (await ctx.market.getBalances(ctx.accountId)).find(
            (b) => b.asset === 'USDC',
          );
          if (usdc) wallet.usdc = usdc.amount;
        } catch {
          /* balance unknown: Guard and the chain still stop a short payment */
        }
      }
      const p = await ctx.bills.paymentPlan(ctx.userId, i.billId, wallet);
      if (!p.ok) return { decision: 'needs_more_info', reasons: [p.reason] };
      const r = await ctx.approvals.createMoneyApproval({
        userId: ctx.userId,
        bot: ctx.bot,
        plan: p.plan,
        space: ctx.space,
        facts: p.facts,
      });
      if (r.decision === 'allow_with_approval') {
        return {
          decision: r.decision,
          approvalId: r.approvalId,
          reasons: r.reasons,
          cardSent: true,
        };
      }
      return r;
    },
  });
  add({
    id: 'propose_errand',
    description: 'Propose paying for an errand bid in USDC.',
    risk: 'money',
    input: ErrandPlan,
    execute: propose,
  });

  // ---- core-crew plumbing ----
  add({
    id: 'draft_bot',
    description:
      'Draft a new bot from what the user described: slug, name, SOUL.md and tool ids. Pick the fewest tools. Never add money tools unless the user named a spending cap.',
    risk: 'read',
    builtInOnly: true,
    input: CreateBotPlan,
    execute: async (ctx, plan) => ctx.botOps.draft(ctx.userId, plan, ctx.space),
  });
  add({
    id: 'request_access',
    description:
      'Ask the user to let this bot use one more tool it needs to finish the task. Name the tool id and why, in plain words. The user gets a Face ID card; the tool works from their next message. Only for a bot they made; money tools can never be added this way.',
    risk: 'read',
    input: z.object({ tool: ToolId, why: z.string().min(3).max(200) }).strict(),
    execute: async (ctx, i) =>
      ctx.botOps.requestTool(ctx.userId, ctx.bot, i.tool, i.why, ctx.space),
  });
  add({
    id: 'confirm_bot',
    description: 'Turn on a read-only bot the user just said yes to.',
    risk: 'read',
    builtInOnly: true,
    input: z.object({ slug: z.string().min(2).max(32) }).strict(),
    execute: async (ctx, i) => ctx.botOps.confirm(ctx.userId, i.slug),
  });

  // ---- app capabilities for custom bots ----
  // Each one is a grant, not a call: granting it loads that app's real tools into the
  // bot's turn. Reads read; a write grant still proposes one Face ID card per action.
  const grantOnly = async () =>
    ({ ok: false, error: 'this is a grant of an app, not a tool to call' }) as const;
  add({
    id: 'read_github',
    description:
      "Grant this bot the user's GitHub: read repos, issues and pull requests. Loads the GitHub tools; it is not called directly.",
    risk: 'read',
    capability: true,
    input: empty,
    execute: grantOnly,
  });
  add({
    id: 'read_x',
    description: "Grant this bot the user's X: read timeline and mentions. Loads the X tools.",
    risk: 'read',
    capability: true,
    input: empty,
    execute: grantOnly,
  });
  add({
    id: 'post_x',
    description:
      'Grant this bot X posting, one Face ID card per post. Loads the X tools; the post itself is a propose_write.',
    risk: 'write',
    capability: true,
    input: empty,
    execute: grantOnly,
  });
  add({
    id: 'github_comment',
    description:
      'Grant this bot GitHub comments, one Face ID card per comment. Loads the GitHub tools; the comment itself is a propose_write.',
    risk: 'write',
    capability: true,
    input: empty,
    execute: grantOnly,
  });

  return defs;
}

export function createRegistry(): ToolRegistry {
  const r = new ToolRegistry();
  for (const d of builtinTools()) r.register(d);
  return r;
}

/** Fixed data for DRY_RUN dev and tests. */
export class FakeMarket implements MarketPort {
  constructor(readonly now: () => Date = () => new Date()) {}
  async nearUsdPriceMicros() {
    return 4_000_000n;
  }
  async getBalances() {
    return [
      { asset: 'USDC', amount: '120.5' },
      { asset: 'NEAR', amount: '3.2' },
    ];
  }
  async getPortfolios() {
    return [
      { id: 'ETH', name: 'ETH', blurb: 'Ether', priceUsd: '2000' },
      { id: 'SOL', name: 'SOL', blurb: 'Solana', priceUsd: '100' },
      { id: 'NEAR', name: 'NEAR', blurb: 'NEAR', priceUsd: '4' },
    ];
  }
}
