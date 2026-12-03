import { and, desc, eq, gt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { ageProofs } from '../db/schema.ts';
import { newId } from '../lib/ids.ts';

/** pending -> checking -> verified | refused. Only `verified` passes the payment gate. */
export type AgeProofState = 'pending' | 'checking' | 'verified' | 'refused';

export type AgeProofRow = typeof ageProofs.$inferSelect;

/** What the gate reads: a standing proof, never the birth date behind it. */
export type StandingAgeProof = {
  did: string;
  account: string;
  range: { lower: string; upper: string };
  minAge: number;
  validUntil: Date;
};

/**
 * Age proofs, from the challenge this build minted to the answer the verifier
 * gave. Two rules hold the table honest:
 *
 * A challenge is single-use and bound to one user and one DID, and claiming it is
 * an atomic pending -> checking update, so two presses racing on the same
 * challenge cannot both spend it and a second one finds nothing to claim.
 *
 * A row only stands while `state` is `verified` and `validUntil` is in the future.
 * A refusal is written down and never walks back to verified; a new proof needs a
 * new challenge.
 */
export class AgeProofsRepo {
  constructor(private readonly db: Db) {}

  async issue(input: {
    userId: string;
    did: string;
    challenge: string;
    upper: string;
    minAge: number;
    expiresAt: Date;
  }): Promise<string> {
    const id = newId('agep');
    await this.db.insert(ageProofs).values({
      id,
      userId: input.userId,
      did: input.did,
      challenge: input.challenge,
      upper: input.upper,
      minAge: input.minAge,
      expiresAt: input.expiresAt,
    });
    return id;
  }

  /**
   * Take a pending challenge this user was given; returns the DID and the bound
   * the engine minted it under, or null when there is nothing claimable (unknown
   * challenge, another user's, already used, already refused, or expired) so the
   * route answers one generic refusal for all of them.
   *
   * The presentation's DID is not known here, only the one the challenge was
   * minted for: the verifier holds the proof to that DID after it checks it, so a
   * challenge drawn for one credential cannot be answered with another.
   */
  async claim(input: { userId: string; challenge: string; now: Date }): Promise<{
    did: string;
    upper: string;
    minAge: number;
  } | null> {
    const rows = await this.db
      .update(ageProofs)
      .set({ state: 'checking', updatedAt: input.now })
      .where(
        and(
          eq(ageProofs.challenge, input.challenge),
          eq(ageProofs.userId, input.userId),
          eq(ageProofs.state, 'pending'),
          gt(ageProofs.expiresAt, input.now),
        ),
      )
      .returning({ did: ageProofs.did, upper: ageProofs.upper, minAge: ageProofs.minAge });
    const row = rows[0];
    return row ? { did: row.did, upper: row.upper, minAge: row.minAge } : null;
  }

  async markVerified(input: {
    challenge: string;
    account: string;
    range: { lower: string; upper: string };
    validUntil: Date;
    now: Date;
  }): Promise<void> {
    await this.db
      .update(ageProofs)
      .set({
        state: 'verified',
        account: input.account,
        rangeLower: input.range.lower,
        rangeUpper: input.range.upper,
        reason: null,
        validUntil: input.validUntil,
        updatedAt: input.now,
      })
      .where(and(eq(ageProofs.challenge, input.challenge), eq(ageProofs.state, 'checking')));
  }

  /** Record a refusal. The reason is this build's own sentence, never a value. */
  async markRefused(input: { challenge: string; reason: string; now: Date }): Promise<void> {
    await this.db
      .update(ageProofs)
      .set({ state: 'refused', reason: input.reason.slice(0, 300), updatedAt: input.now })
      .where(and(eq(ageProofs.challenge, input.challenge), eq(ageProofs.state, 'checking')));
  }

  /**
   * The newest proof this user ever had verified, expired or not, or null when
   * they never proved. Whether it still stands is the gate's call, not this
   * read's: a proof that ran out gets "prove it again", which is a different
   * sentence from never having proved at all, and a read that answered null for
   * both would make that distinction impossible to say.
   */
  async latestVerified(userId: string): Promise<StandingAgeProof | null> {
    const rows = await this.db
      .select({
        did: ageProofs.did,
        account: ageProofs.account,
        rangeLower: ageProofs.rangeLower,
        rangeUpper: ageProofs.rangeUpper,
        minAge: ageProofs.minAge,
        validUntil: ageProofs.validUntil,
      })
      .from(ageProofs)
      .where(and(eq(ageProofs.userId, userId), eq(ageProofs.state, 'verified')))
      .orderBy(desc(ageProofs.createdAt))
      .limit(1);
    const row = rows[0];
    if (!row?.account || !row.rangeLower || !row.rangeUpper || !row.validUntil) return null;
    return {
      did: row.did,
      account: row.account,
      range: { lower: row.rangeLower, upper: row.rangeUpper },
      minAge: row.minAge,
      validUntil: row.validUntil,
    };
  }
}
