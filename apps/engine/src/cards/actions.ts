import { type Card, type CardButton, type CardLine, WritePlan } from '@penny/shared';
import {
  AFTER_EXPIRY_BUTTON_MS,
  ApprovalError,
  type ApprovalService,
  FROZEN_TEXT,
} from '../approvals/service.ts';
import { sha256Hex } from '../lib/crypto.ts';
import type { Logger } from '../lib/logger.ts';
import type { ApprovalRow } from '../repo/approvals.ts';
import type { BotsRepo } from '../repo/bots.ts';
import type { CardRow, CardsRepo, RemindersRepo } from '../repo/cards.ts';
import type { PayAgent } from '../x402/payer.ts';
import {
  badgeGateLine,
  checkedAtLine,
  evaluatePayAgent,
  PayAgentPlan,
  type PayeeBadge,
} from '../x402/plan.ts';
import { needsApproval } from './policy.ts';
import { type CardSender, toCardDto } from './sender.ts';

function safeUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? raw : null;
  } catch {
    return null;
  }
}

export type PressResult = {
  card: Card;
  /** For Edit: the text the user can change. */
  editable?: { label: string; value: string };
  /** For Open: where to go. */
  openUrl?: string;
  /** For Get a new card: the new approval (its card arrives in the thread). */
  renewedApprovalId?: string | null;
};

/**
 * Card buttons (POST /v1/cards/by-token/:token/press). Small changes (Undo,
 * Edit, Pick, Open) happen right away with no Face ID. A button that sends,
 * pays or posts turns the card into an approval card first; the change itself
 * only happens after Face ID through the approve endpoints.
 */
export class CardActions {
  constructor(
    private readonly d: {
      cards: CardsRepo;
      sender: CardSender;
      approvals: ApprovalService;
      reminders: RemindersRepo;
      bots: BotsRepo;
      /** Turn a found bill into a pay_bill approval (Guard runs inside). */
      payBill?: (input: {
        userId: string;
        billId: string;
        space: NonNullable<CardRow['space']>;
        card: CardRow;
      }) => Promise<{ decision: string; reasons?: string[] }>;
      /**
       * Pay a peer agent the price on a quote card. Wired straight to the x402
       * payer; it is the only thing that moves CCD without Face ID, and the
       * only caller is the approve press below.
       */
      payAgent?: PayAgent;
      /**
       * Read the payee's registry badge now. Wired to the same registry the badge
       * cards read; without a client the answer is "unavailable", which pays
       * nothing.
       */
      payeeBadge?: (account: string) => Promise<PayeeBadge>;
      /** The most CCD this build will send in one payment, atomic. */
      payCeilingAtomic?: string;
      /**
       * The payer's newest verified age proof, read from `age_proofs` at press
       * time. It may have run out since; the plan tells those two apart.
       * Absent means no proof, which refuses every peer payment: the card's
       * presence is not evidence that the person proved anything.
       */
      standingAge?: (userId: string) => Promise<{ validUntil: Date | null } | null>;
      /**
       * Ask the seller which account it wants paid, right before the payer is
       * started: the same read the card was drawn from. A seller that names a
       * different account now has its payment refused, so a payee that moves
       * after the card is drawn cannot be paid.
       */
      payeeNow?: (url: string) => Promise<string | null>;
      /** Mark a saved bill not mine, without touching money. */
      dismissBill?: (userId: string, billId: string) => Promise<{ ok: boolean; error?: string }>;
      now: () => Date;
      log: Logger;
    },
  ) {}

  private async load(token: string, graceMs = 0): Promise<CardRow> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new ApprovalError(401, 'unauthorized', 'unauthorized');
    const row = await this.d.cards.byTokenHash(sha256Hex(token));
    if (!row || this.d.now().getTime() > row.tokenExpiresAt.getTime() + graceMs) {
      throw new ApprovalError(401, 'unauthorized', 'unauthorized');
    }
    return row;
  }

  async press(token: string, buttonId: string, confirm = false): Promise<PressResult> {
    // Not me (freeze) and Get a new card show on blocked/expired cards: allow them after expiry
    const row = await this.load(token, AFTER_EXPIRY_BUTTON_MS);
    const button = row.buttons.find((b) => b.id === buttonId);
    if (!button) throw new ApprovalError(404, 'no_button', 'that button is gone');
    const late = this.d.now().getTime() > row.tokenExpiresAt.getTime();
    if (late && button.action !== 'freeze' && button.action !== 'renew') {
      throw new ApprovalError(401, 'unauthorized', 'unauthorized');
    }
    const payload = row.payload ?? {};

    // Policy decides, not the card: approve happens only through Face ID endpoints.
    if (button.action === 'approve' || button.action === 'unfreeze') {
      throw new ApprovalError(409, 'use_face_id', 'approve with Face ID');
    }
    if (button.action === 'pay') {
      if (payload.x402Plan !== undefined) return this.payQuoted(row, payload.x402Plan);
      const billId = typeof payload.billId === 'string' ? payload.billId : null;
      if (!billId || !row.space || !this.d.payBill) {
        throw new ApprovalError(409, 'not_payable', 'nothing to pay here');
      }
      // Same card, same URL: the found bill becomes a Face ID approval in place.
      if (!(await this.d.cards.claimForApproval(row.id))) {
        throw new ApprovalError(409, 'already_paid', 'this bill is already waiting for Face ID');
      }
      let r: { decision: string; reasons?: string[] };
      try {
        r = await this.d.payBill({
          userId: row.userId,
          billId,
          space: row.space,
          card: row,
        });
      } catch (e) {
        await this.d.cards.update(row.id, { kind: 'info' });
        throw e;
      }
      if (r.decision !== 'allow_with_approval') {
        await this.d.cards.update(row.id, { kind: 'info' });
        throw new ApprovalError(409, 'blocked', r.reasons?.[0] ?? "i can't pay this bill yet");
      }
      const fresh = await this.d.cards.get(row.id);
      return { card: toCardDto(fresh ?? row) };
    }
    if (button.action === 'dismiss') {
      const billId = typeof payload.billId === 'string' ? payload.billId : null;
      if (!billId || !this.d.dismissBill) {
        throw new ApprovalError(409, 'not_dismissable', 'nothing to dismiss here');
      }
      const r = await this.d.dismissBill(row.userId, billId);
      if (!r.ok) {
        throw new ApprovalError(409, 'could_not_dismiss', r.error ?? "couldn't dismiss that bill");
      }
      const card = await this.d.sender.update(
        row.id,
        {
          state: 'done',
          type: 'done',
          title: 'Bill dismissed',
          buttons: [],
        },
        { subcaption: 'dismissed.' },
      );
      return { card: card ?? toCardDto(row) };
    }
    if (needsApproval({ button: button.action })) {
      // send: the draft becomes an approval card (same card, same URL)
      const plan = WritePlan.safeParse(payload.writePlan);
      if (!plan.success || row.kind !== 'info' || !row.space) {
        throw new ApprovalError(409, 'not_sendable', 'nothing to send here');
      }
      // one press wins: claim the draft (info -> approval) before creating anything
      if (!(await this.d.cards.claimForApproval(row.id))) {
        throw new ApprovalError(409, 'already_sent', 'this draft is already waiting for Face ID');
      }
      // seal what is in the card now (an edit may have landed between our read and the claim)
      const claimed = await this.d.cards.get(row.id);
      const sealed = WritePlan.safeParse(claimed?.payload?.writePlan);
      if (!sealed.success) {
        await this.d.cards.update(row.id, { kind: 'info' });
        throw new ApprovalError(409, 'not_sendable', 'nothing to send here');
      }
      const botId = typeof payload.botId === 'string' ? payload.botId : null;
      const bot = botId ? await this.d.bots.byId(botId) : null;
      const r = await this.d.approvals
        .createWriteApproval({
          userId: row.userId,
          bot,
          plan: sealed.data,
          space: row.space,
          fromCard: { id: row.id, tokenHash: row.tokenHash },
        })
        .catch(async (e: unknown) => {
          await this.d.cards.update(row.id, { kind: 'info' });
          throw e;
        });
      if (r.decision !== 'allow_with_approval') {
        await this.d.cards.update(row.id, { kind: 'info' });
        throw new ApprovalError(409, 'blocked', r.reasons[0] ?? "can't send that");
      }
      const fresh = await this.d.cards.get(row.id);
      return { card: toCardDto(fresh ?? row) };
    }

    switch (button.action) {
      case 'undo': {
        const id = typeof payload.reminderId === 'string' ? payload.reminderId : null;
        if (!id || !(await this.d.reminders.undo(id))) {
          throw new ApprovalError(409, 'too_late', 'that already happened');
        }
        const card = await this.d.sender.update(row.id, {
          state: 'undone',
          title: 'Reminder removed',
          buttons: [],
        });
        return { card: card ?? toCardDto(row) };
      }
      case 'edit': {
        const plan = WritePlan.safeParse(payload.writePlan);
        const body = plan.success ? String(plan.data.arguments.body ?? '') : '';
        return { card: toCardDto(row), editable: { label: 'Message', value: body } };
      }
      case 'open':
        return { card: toCardDto(row), ...(button.value ? { openUrl: button.value } : {}) };
      case 'pick': {
        const card = await this.d.sender.update(row.id, {
          state: 'done',
          lines: [{ label: 'You picked', value: (button.value ?? button.label).slice(0, 120) }],
          buttons: [],
        });
        return { card: card ?? toCardDto(row) };
      }
      case 'decline': {
        if (row.approvalId) await this.d.approvals.decline(row.approvalId, token);
        const fresh = await this.d.cards.get(row.id);
        return { card: toCardDto(fresh ?? row) };
      }
      case 'renew': {
        const r = await this.d.approvals.renewByToken(token);
        return { card: toCardDto(row), renewedApprovalId: r.approvalId };
      }
      case 'freeze': {
        // freezing switches off every key: ask first ("Freeze everything?"), then do it
        if (!confirm) throw new ApprovalError(409, 'confirm_freeze', 'confirm to freeze');
        await this.d.approvals.freeze(row.userId);
        if (row.space) {
          await this.d.sender.update(row.id, { buttons: [] }).catch(() => null);
        }
        const fresh = await this.d.cards.get(row.id);
        return { card: toCardDto(fresh ?? row) };
      }
      default:
        throw new ApprovalError(400, 'unknown_action', 'unknown button');
    }
  }

  /**
   * Pay what a quote card asked for. The press reads the payee's badge and the
   * seller's account now, and when both stand it turns this same card, at this
   * same URL, into a Face ID approval card. The payment itself does not start
   * here.
   *
   * The payer runs in payApproved, which the approve path calls only after the
   * enrolled device signed this exact plan hash. A press with no signed artefact
   * therefore spends nothing, and neither does a payment whose price went stale
   * while it waited for Face ID.
   */
  private async payQuoted(row: CardRow, plan: unknown): Promise<PressResult> {
    if (!this.d.payAgent)
      throw new ApprovalError(409, 'not_configured', 'paying another agent is not set up');
    const parsed = PayAgentPlan.safeParse(plan);
    if (!parsed.success) throw new ApprovalError(409, 'not_payable', 'nothing to pay here');
    const paying = parsed.data;
    if (!row.space) throw new ApprovalError(409, 'not_configured', 'nothing to approve here');
    // Freeze takes power away from everything that moves money, the plain card
    // press included: it is checked here and again by the approval endpoints.
    if (await this.d.approvals.isFrozen(row.userId)) {
      throw new ApprovalError(423, 'frozen', FROZEN_TEXT);
    }
    // The claim is the door, and it comes before any read. Every branch below
    // writes to the card, and a write that lands while a payment is in flight
    // would tell the person nothing moved about money that did. One conditional
    // update decides which press owns this card; the others never reach a write.
    if (!(await this.d.cards.claimState(row.id, 'ready', 'approving'))) {
      throw new ApprovalError(409, 'already_paid', 'this one is already paying or paid');
    }
    let badge: PayeeBadge;
    let verdict: ReturnType<typeof evaluatePayAgent>;
    try {
      const read = await this.readPayVerdict(paying, row.userId);
      badge = read.badge;
      verdict = read.verdict;
    } catch (e) {
      // A read that threw is a check that did not run, so the press is released
      // and can be tried again rather than leaving the card stuck mid-claim.
      await this.d.cards.claimState(row.id, 'approving', 'ready');
      throw e;
    }
    if (verdict.decision === 'block') {
      const why = verdict.reasons.join(' ');
      // A check that could not run is not a badge that failed. Burning the card
      // for a registry that did not answer tells the person "that button is gone"
      // about a payment nothing ever decided, and the expected next move — press
      // again — is the one thing a burned card cannot do. Nothing was claimed, so
      // the same press is allowed to try the checks again.
      if (verdict.retryable) {
        // The card keeps what it was asked to pay, and gains only the reason and
        // the same "Paid: nothing" every refusal carries. Repeated presses replace
        // those two lines instead of stacking copies of them. The claim is handed
        // back after the write, so the button works again.
        const kept = row.lines.filter((l) => l.label !== 'Why' && l.label !== 'Paid');
        try {
          const asked = await this.d.sender.update(
            row.id,
            {
              lines: [
                ...kept,
                { label: 'Why', value: why.slice(0, 120) },
                { label: 'Paid', value: 'nothing' },
              ],
            },
            { subcaption: "couldn't check, nothing moved. press again" },
          );
          return { card: asked ?? toCardDto(row) };
        } finally {
          // The claim goes back whether or not the edit landed. A card left in
          // `approving` after a check that never ran is a spinner nobody can
          // press, and pressing again is the whole point of this branch.
          await this.d.cards.claimState(row.id, 'approving', 'ready').catch(() => false);
        }
      }
      // Nothing was claimed and nothing was spawned: the card keeps its record
      // of what was asked, and the person is told which badge was read and when.
      const refused = await this.d.sender.update(
        row.id,
        {
          state: 'failed',
          title: "Couldn't pay that agent",
          lines: [
            { label: 'Why', value: why.slice(0, 240) },
            ...(badge.agent
              ? [
                  {
                    label: 'Agent',
                    value: `${badge.agent.name} · ${badge.agent.badge}`,
                  } satisfies CardLine,
                ]
              : []),
            { label: 'Badge', value: badge.why },
            { label: 'Checked', value: checkedAtLine(badge.checkedAt) },
            { label: 'Paid', value: 'nothing' },
          ],
          buttons: [],
        },
        { subcaption: why.slice(0, 120) },
      );
      return { card: refused ?? toCardDto(row) };
    }
    // The quote becomes a Face ID approval card in place: same row, same URL,
    // same person's phone. Guard's money rules and the device binding are the
    // approval service's to apply, and it refuses here if they do not stand.
    const created = await this.d.approvals.createPayApproval({
      userId: row.userId,
      plan: paying,
      space: row.space,
      fromCard: { id: row.id, tokenHash: row.tokenHash },
    });
    if (created.decision !== 'allow_with_approval') {
      const why = created.reasons[0] ?? "i can't set that payment up";
      // Nothing was signed and nothing moved: say why, and give the press back.
      await this.d.sender
        .update(
          row.id,
          {
            lines: [
              ...row.lines.filter((l) => l.label !== 'Why'),
              { label: 'Why', value: why.slice(0, 120) },
              { label: 'Paid', value: 'nothing' },
            ],
          },
          { subcaption: why.slice(0, 120) },
        )
        .catch(() => null);
      await this.d.cards.claimState(row.id, 'approving', 'ready').catch(() => false);
      throw new ApprovalError(409, 'blocked', why);
    }
    const fresh = await this.d.cards.get(row.id);
    return { card: toCardDto(fresh ?? row) };
  }

  /** The registry and the seller, read now: the checks every payment passes. */
  private async readPayVerdict(
    paying: PayAgentPlan,
    userId: string,
  ): Promise<{ badge: PayeeBadge; verdict: ReturnType<typeof evaluatePayAgent> }> {
    // The proof of age, read now: paying another agent is the thing that proof
    // unlocks, so a build with no proof that still stands refuses here before
    // any chain read is spent on a payment that could not have gone out.
    const age = (this.d.standingAge ? await this.d.standingAge(userId) : null) ?? {
      validUntil: null,
    };
    // The registry, read now: not the badge this card was drawn with. No client
    // means no badge, and no badge means no payment.
    const badge: PayeeBadge = this.d.payeeBadge
      ? await this.d.payeeBadge(paying.payee)
      : {
          payee: paying.payee,
          state: 'unknown',
          why: 'nothing here can read a Concordium badge',
          agent: null,
          badge: null,
          validCount: 0,
          total: 0,
          checkedAt: this.d.now(),
        };
    // The seller is asked again, in the same breath as the registry: the account
    // it asks for now has to be the account this card was drawn to pay.
    let sellerPayee: string | null | undefined;
    if (this.d.payeeNow) {
      try {
        sellerPayee = await this.d.payeeNow(paying.url);
      } catch {
        sellerPayee = null;
      }
    }
    const verdict = evaluatePayAgent({
      plan: paying,
      badge,
      age,
      now: this.d.now(),
      ...(this.d.payCeilingAtomic !== undefined ? { ceilingAtomic: this.d.payCeilingAtomic } : {}),
      ...(sellerPayee !== undefined ? { sellerPayee } : {}),
    });
    return { badge, verdict };
  }

  /**
   * Start the payer for an approval the enrolled device has signed. The approve
   * path calls this after the signature over this exact plan hash verified, and
   * nothing else calls it: a press on a card never reaches the payer.
   *
   * The badge and the seller's account are read again here, because the card may
   * have waited for Face ID: when either moved in the meantime the payment is
   * refused before the payer starts, and the approval fails instead of settling.
   */
  async payApproved(approval: ApprovalRow): Promise<{ ok: true } | { ok: false; reason: string }> {
    const payAgent = this.d.payAgent;
    if (!payAgent) return { ok: false, reason: 'paying another agent is not set up' };
    const parsed = PayAgentPlan.safeParse(approval.plan);
    if (!parsed.success)
      return { ok: false, reason: "that card doesn't say exactly what it would pay" };
    const paying = parsed.data;
    const card = approval.cardId ? await this.d.cards.get(approval.cardId) : null;
    const { badge, verdict } = await this.readPayVerdict(paying, approval.userId);
    if (verdict.decision === 'block') {
      if (card) {
        const why = verdict.reasons.join(' ').slice(0, 120);
        await this.settleWrite(
          card,
          {
            state: 'failed',
            title: "Couldn't pay that agent",
            lines: [
              { label: 'Why', value: why },
              { label: 'Badge', value: badge.why },
              { label: 'Paid', value: 'nothing' },
            ],
            buttons: [],
          },
          why,
        );
      }
      return { ok: false, reason: verdict.reasons.join(' ') };
    }
    const r = await payAgent({
      userId: approval.userId,
      url: paying.url,
      amountAtomic: paying.amountAtomic,
      payTo: paying.payee,
    });
    if (r.status !== 'settled') {
      const why = r.reason.slice(0, 120);
      // "Unconfirmed" is not "failed": a payment that may have gone through must
      // not tell the person nothing moved, or they will pay twice.
      const unconfirmed = r.status === 'unknown';
      const patch: Parameters<CardsRepo['update']>[1] = {
        state: 'failed',
        title: unconfirmed ? "Couldn't confirm that payment" : "Couldn't pay that agent",
        lines: [
          { label: 'Why', value: why },
          {
            label: 'Paid',
            value: unconfirmed ? 'unknown, check before paying again' : 'nothing',
          },
        ],
        buttons: [],
      };
      if (card) await this.settleWrite(card, patch, why);
      return { ok: false, reason: why };
    }
    const receipt = safeUrl(r.explorerUrl);
    const lines: CardLine[] = [
      { label: 'Paid', value: `${r.price} CCD`.slice(0, 120) },
      { label: 'Settlement', value: r.txHash.slice(0, 120) },
      { label: 'Badge', value: badgeGateLine(badge.checkedAt) },
      ...(receipt ? [{ label: 'Receipt', value: receipt.slice(0, 120) } satisfies CardLine] : []),
    ];
    const buttons: CardButton[] = receipt
      ? [{ id: 'receipt', label: 'Open receipt', action: 'open', value: receipt }]
      : [];
    if (card) {
      // The money moved, so the approval settles whatever the transport does: the
      // stored card already carries the receipt, and a re-labelled failure here
      // would tell the person a settled payment did not happen.
      await this.settleWrite(
        card,
        {
          state: 'done',
          type: 'done',
          title: 'Paid the other agent',
          amount: `${r.price} CCD`.slice(0, 40),
          lines,
          buttons,
          ...(receipt ? { receiptUrl: receipt } : {}),
        },
        'settled.',
      ).catch((e: unknown) => {
        this.d.log.error({ cardId: card.id, err: (e as Error).message }, 'receipt write failed');
      });
    }
    return { ok: true };
  }

  /**
   * The card reaches its final state even when delivery does not. Money has
   * already moved by the time this is called, so a card left in `approving` is
   * the worst outcome available: it reads as a spinner while the payment may be
   * real. The stored card is written either way, and the transport error still
   * surfaces to the caller.
   */
  private async settleWrite(
    row: CardRow,
    patch: Parameters<CardsRepo['update']>[1],
    subcaption: string,
  ): Promise<Card> {
    try {
      const card = await this.d.sender.update(row.id, patch, { subcaption });
      return card ?? toCardDto(row);
    } catch (e) {
      await this.d.cards
        .update(row.id, { ...patch, statusLine: subcaption.slice(0, 120) })
        .catch(() => null);
      throw e;
    }
  }

  /** Edit a draft's text. No Face ID: nothing is sent until Send + Face ID. */
  async editDraft(token: string, text: string): Promise<Card> {
    const row = await this.load(token);
    const payload = row.payload ?? {};
    const plan = WritePlan.safeParse(payload.writePlan);
    if (!plan.success || row.kind !== 'info')
      throw new ApprovalError(409, 'not_editable', 'nothing to edit');
    const next = { ...plan.data, arguments: { ...plan.data.arguments, body: text.slice(0, 5000) } };
    // atomic: once Send turned the draft into an approval, the text is sealed
    if (!(await this.d.cards.updateDraftPayload(row.id, { ...payload, writePlan: next }))) {
      throw new ApprovalError(409, 'not_editable', 'this draft is already waiting for Face ID');
    }
    const lines = row.lines.map((l, i) =>
      i === row.lines.length - 1 && !l.label ? { value: text.slice(0, 120) || '(empty)' } : l,
    );
    const card = await this.d.sender.update(row.id, { lines });
    return card ?? toCardDto(row);
  }
}
