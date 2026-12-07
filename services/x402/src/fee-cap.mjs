// What the facilitator is willing to pay to sponsor one settlement.
//
// The facilitator signs the fee of a transaction someone else built. x402's
// contract puts that transaction in the request body, so `header.energy` — the
// number the chain charges the sponsor for — is the caller's number, and nothing
// in the scheme reads it before `addSponsorSignature`. A caller who posts the
// seller's exact issued terms (0.5 CCD to Guard's wallet) with a header energy of
// their own choosing gets that energy sponsored: they lose the 0.5 CCD, we pay
// whatever the header declared. So the sponsor needs its own ceiling on a number
// it did not choose, and a ceiling on how much of it one hour can spend.
//
// Energy, not CCD, is the unit this bounds. Energy is what the caller controls and
// what the chain charges; the CCD price of energy is a chain parameter, so a bound
// on energy is a bound on CCD that cannot be moved by the caller, and it needs no
// chain read on the refuse path — the gate still refuses when the node is
// unreachable.
//
// The charge cannot exceed the declared energy: a transaction that needs more
// energy than its header allows fails instead of being charged. Whether the chain
// charges the declared energy or the cost it calculates for the same transaction,
// the sponsor's exposure is bounded by the header, so the header is what we cap.
//
// Kept pure and dependency-free, apart from `Date.now`, so every branch is testable
// without a chain, a signer or a server.

/** Energy a two-signature sponsored CCD transfer costs, from a recorded settle. */
export const OBSERVED_TRANSFER_ENERGY = 635n;

/** microCCD the sponsor paid for that settle, from the same receipt. */
export const OBSERVED_TRANSFER_MICRO_CCD = 5_373_126n;

/**
 * Per-settlement ceiling, in NRG.
 *
 * A transfer is 635 NRG on testnet; this leaves room for a larger payload or a memo
 * without leaving room for a header nobody would pay for. At the rate the recorded
 * settle paid (5,373,126 microCCD for 635 NRG) it is about 16.9 CCD — three times
 * the fee of the settlement it is meant to allow.
 */
export const DEFAULT_MAX_FEE_ENERGY = 2_000n;

/** Ceiling on sponsored energy per window. */
export const DEFAULT_FEE_BUDGET_ENERGY = 20_000n;

/** Window the budget refills over. */
export const DEFAULT_FEE_WINDOW_MS = 3_600_000;

export const SETTING = {
  max: 'PENNY_X402_MAX_FEE_ENERGY',
  budget: 'PENNY_X402_FEE_BUDGET_ENERGY',
  window: 'PENNY_X402_FEE_WINDOW_MS',
};

/**
 * A setting as a positive whole number, or an error that names the setting.
 *
 * Refusing loudly beats a default: a typo that silently restored the default
 * ceiling is the failure this whole file exists to prevent.
 */
export function positiveWhole(name, raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text) || BigInt(text) === 0n) {
    throw new Error(`${name} must be a positive whole number, got "${text}"`);
  }
  return BigInt(text);
}

/**
 * The sponsorship budget this process runs under.
 *
 * `PENNY_X402_FEE_WINDOW_MS` stays a number because it only decides when to reset,
 * not how much is spent.
 */
export function readFeePolicy(env = process.env) {
  const windowText = env[SETTING.window];
  let windowMs = DEFAULT_FEE_WINDOW_MS;
  if (windowText !== undefined && windowText !== '') {
    const text = String(windowText).trim();
    if (!/^\d+$/.test(text) || Number(text) === 0 || !Number.isSafeInteger(Number(text))) {
      throw new Error(
        `${SETTING.window} must be a positive whole number of milliseconds, got "${text}"`,
      );
    }
    windowMs = Number(text);
  }
  return {
    maxEnergy: positiveWhole(SETTING.max, env[SETTING.max], DEFAULT_MAX_FEE_ENERGY),
    budgetEnergy: positiveWhole(SETTING.budget, env[SETTING.budget], DEFAULT_FEE_BUDGET_ENERGY),
    windowMs,
  };
}

/**
 * The energy the caller declared in the transaction they want sponsored.
 *
 * An account transaction serialises its energy as `executionEnergyAmount` — the
 * name the Concordium SDK emits and the one a real payment carries — while the
 * energy-only shape of an earlier draft used `header.energy`. Both name the same
 * NRG figure, so both are read, and neither is coerced into a bound.
 */
export function declaredEnergy(paymentPayload) {
  const header = paymentPayload?.payload?.signedTransaction?.header;
  const raw = header?.executionEnergyAmount ?? header?.energy;
  if (raw === undefined || raw === null || raw === '') {
    throw new Error(
      'payment payload carries no signedTransaction.header.executionEnergyAmount',
    );
  }
  const text = typeof raw === 'number' ? String(raw) : raw;
  if (typeof text !== 'string' || !/^\d+$/.test(text.trim())) {
    throw new Error(
      `signedTransaction.header.executionEnergyAmount must be whole NRG, got ${JSON.stringify(raw)}`,
    );
  }
  return BigInt(text.trim());
}

/**
 * The energy sponsored in the current window, and whether one more fits.
 *
 * A rolling window that starts at the first recorded settle: the budget refills
 * `windowMs` after that, not on a clock boundary, so a caller cannot land two
 * windows' worth inside one second.
 */
export function createEnergyBudget({ budgetEnergy, windowMs, now = Date.now }) {
  let spentEnergy = 0n;
  let startedAt = null;

  function roll(at) {
    if (startedAt !== null && at - startedAt >= windowMs) {
      spentEnergy = 0n;
      startedAt = null;
    }
  }

  return {
    budgetEnergy,
    windowMs,
    /** What the current window has spent so far. */
    spent() {
      roll(now());
      return spentEnergy;
    },
    /** When the current window refills, or null while nothing is spent. */
    resetsAt() {
      roll(now());
      return startedAt === null ? null : startedAt + windowMs;
    },
    /** Room left for one more settlement of `energy` NRG. */
    fits(energy) {
      roll(now());
      return spentEnergy + energy <= budgetEnergy;
    },
    /** Count a settlement the facilitator actually sponsored. */
    record(energy) {
      roll(now());
      if (startedAt === null) startedAt = now();
      spentEnergy += energy;
      return spentEnergy;
    },
  };
}

/**
 * Decide whether this payment payload may be sponsored, before anything signs.
 *
 * Every refusal names the setting that refused it and carries the numbers, because
 * the operator reading the response is the one who can change it. A payload whose
 * energy cannot be read is a malformed request; a readable one that is too large,
 * or that would overrun the window, is a refusal to sponsor (402), not a bad
 * request — the caller can pay a smaller fee or come back later.
 */
export function sponsorFeeGate(paymentPayload, { policy, budget }) {
  let energy;
  try {
    energy = declaredEnergy(paymentPayload);
  } catch (e) {
    return { ok: false, status: 400, errorReason: 'energy_unreadable', message: e.message };
  }
  if (energy > policy.maxEnergy) {
    return {
      ok: false,
      status: 402,
      errorReason: 'fee_above_cap',
      energy,
      message:
        `this facilitator sponsors at most ${policy.maxEnergy} NRG per settlement ` +
        `(${SETTING.max}); the transaction declares ${energy} NRG`,
    };
  }
  if (!budget.fits(energy)) {
    return {
      ok: false,
      status: 402,
      errorReason: 'fee_budget_exhausted',
      energy,
      message:
        `this facilitator sponsors at most ${budget.budgetEnergy} NRG per ${budget.windowMs} ms ` +
        `(${SETTING.budget}: ${budget.spent()} already spent); ${energy} NRG more does not fit`,
    };
  }
  return { ok: true, energy };
}
