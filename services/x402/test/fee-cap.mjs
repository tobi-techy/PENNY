// What the sponsor pays, bounded before it signs.
//
//   node --test test/fee-cap.mjs
//
// The facilitator signs the fee of a transaction the caller built, so `header.energy`
// — the number the chain charges us — is the caller's number. These tests pin the
// three ways that becomes safe: a normal transfer is sponsored, an inflated header is
// refused by the name of the setting that refused it, and one window's budget cannot
// be spent by a single caller however many transfers they post.
//
// Not named *.test.mjs on purpose, matching test/payee-gate.mjs: this tree is its own
// Node install and the repo-root `bun test` must not collect it. CI runs it through
// `npm run test:node` with the Node dependencies present.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createEnergyBudget,
  DEFAULT_FEE_BUDGET_ENERGY,
  DEFAULT_FEE_WINDOW_MS,
  DEFAULT_MAX_FEE_ENERGY,
  declaredEnergy,
  OBSERVED_TRANSFER_ENERGY,
  OBSERVED_TRANSFER_MICRO_CCD,
  readFeePolicy,
  SETTING,
  sponsorFeeGate,
} from '../src/fee-cap.mjs';

/**
 * A sponsored transfer as the payer's client emits it, trimmed to the header.
 *
 * `executionEnergyAmount` is the field the Concordium SDK serialises; the payload
 * shape is the one captured from `src/pay.mjs` against a 402 shim.
 */
function payloadWithEnergy(energy) {
  return {
    x402Version: 2,
    accepted: { scheme: 'exact', network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27' },
    payload: {
      signedTransaction: {
        version: 1,
        header: {
          sender: '4pdTMhHLQfNy5Er5eV21i5FjaYFbeGm3ST2cSd24LHbRXoyBqH',
          expiry: 1_800_000_000,
          executionEnergyAmount: energy,
          numSignatures: 1,
          nonce: 7,
          sponsor: {
            account: '395WgiTqnaEK5pYJnCD3Sk2XSvJBpMnEb2qRmKRdfKTwYnBBr1',
            numSignatures: 1,
          },
        },
        payload: { type: 'transfer', amount: '500000' },
        signatures: {},
      },
    },
  };
}

function policyWith(overrides = {}) {
  return { maxEnergy: 2_000n, budgetEnergy: 20_000n, windowMs: 3_600_000, ...overrides };
}

function fixedClock(start = 1_700_000_000_000) {
  let at = start;
  return {
    now: () => at,
    advance(ms) {
      at += ms;
    },
  };
}

test('defaults bound a settlement above the fee a real settle paid', () => {
  const policy = readFeePolicy({});
  assert.equal(policy.maxEnergy, DEFAULT_MAX_FEE_ENERGY);
  assert.equal(policy.budgetEnergy, DEFAULT_FEE_BUDGET_ENERGY);
  assert.equal(policy.windowMs, DEFAULT_FEE_WINDOW_MS);

  // The recorded settle: 635 NRG, 5,373,126 microCCD paid by the sponsor. The
  // default ceiling has to admit it, or the cap would refuse the only fee we have
  // evidence for.
  assert.ok(OBSERVED_TRANSFER_ENERGY <= policy.maxEnergy);
  assert.ok(OBSERVED_TRANSFER_MICRO_CCD > 0n);
});

test('a setting that is not a positive whole number is refused by name', () => {
  for (const [name, raw] of [
    [SETTING.max, 'lots'],
    [SETTING.max, '0'],
    [SETTING.max, '-1'],
    [SETTING.max, '1.5'],
    [SETTING.budget, 'many'],
  ]) {
    assert.throws(
      () => readFeePolicy({ [name]: raw }),
      (e) => e.message.includes(name),
      `${name}=${raw}`,
    );
  }
  assert.throws(
    () => readFeePolicy({ [SETTING.window]: 'soon' }),
    (e) => e.message.includes(SETTING.window),
  );
});

test('a configured ceiling is read exactly', () => {
  const policy = readFeePolicy({
    [SETTING.max]: '1200',
    [SETTING.budget]: '9000',
    [SETTING.window]: '60000',
  });
  assert.deepEqual(policy, { maxEnergy: 1_200n, budgetEnergy: 9_000n, windowMs: 60_000 });
});

test('the declared energy is read from the transaction, as string or number', () => {
  assert.equal(declaredEnergy(payloadWithEnergy('635')), 635n);
  assert.equal(declaredEnergy(payloadWithEnergy(635)), 635n);
  assert.throws(() => declaredEnergy(payloadWithEnergy(undefined)), /executionEnergyAmount/);
  assert.throws(() => declaredEnergy(payloadWithEnergy('12a')), /whole NRG/);
  assert.throws(() => declaredEnergy({}), /executionEnergyAmount/);
  assert.throws(() => declaredEnergy(null), /executionEnergyAmount/);
});

test('the energy-only header spelling of an earlier draft is still read', () => {
  const payload = payloadWithEnergy(635);
  const { header } = payload.payload.signedTransaction;
  header.energy = header.executionEnergyAmount;
  delete header.executionEnergyAmount;
  assert.equal(declaredEnergy(payload), 635n);
});

test('a normal transfer is sponsored', () => {
  const budget = createEnergyBudget(policyWith());
  const result = sponsorFeeGate(payloadWithEnergy('635'), { policy: policyWith(), budget });
  assert.equal(result.ok, true);
  assert.equal(result.energy, OBSERVED_TRANSFER_ENERGY);
});

test('a header energy above the ceiling is refused before signing, naming the setting', () => {
  const budget = createEnergyBudget(policyWith());
  const result = sponsorFeeGate(payloadWithEnergy(String(10_000_000)), {
    policy: policyWith(),
    budget,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 402);
  assert.equal(result.errorReason, 'fee_above_cap');
  assert.match(result.message, new RegExp(SETTING.max));
  assert.match(result.message, /2000 NRG/);
  assert.equal(budget.spent(), 0n, 'a refusal spends nothing');
});

test('the ceiling is inclusive and refuses the next NRG over it', () => {
  const budget = createEnergyBudget(policyWith());
  const policy = policyWith();
  assert.equal(sponsorFeeGate(payloadWithEnergy('2000'), { policy, budget }).ok, true);
  const over = sponsorFeeGate(payloadWithEnergy('2001'), { policy, budget });
  assert.equal(over.ok, false);
  assert.equal(over.errorReason, 'fee_above_cap');
});

test('an unreadable energy is a malformed request, not a refusal to sponsor', () => {
  const budget = createEnergyBudget(policyWith());
  const result = sponsorFeeGate({ payload: {} }, { policy: policyWith(), budget });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.errorReason, 'energy_unreadable');
});

test('one window cannot be spent past its budget, and it refills after the window', () => {
  const clock = fixedClock();
  const policy = policyWith({ maxEnergy: 2_000n, budgetEnergy: 1_000n, windowMs: 60_000 });
  const budget = createEnergyBudget({ ...policy, now: clock.now });

  const first = sponsorFeeGate(payloadWithEnergy('635'), { policy, budget });
  assert.equal(first.ok, true);
  budget.record(first.energy);
  assert.equal(budget.spent(), 635n);
  assert.equal(budget.resetsAt(), clock.now() + 60_000);

  const second = sponsorFeeGate(payloadWithEnergy('635'), { policy, budget });
  assert.equal(second.ok, false);
  assert.equal(second.status, 402);
  assert.equal(second.errorReason, 'fee_budget_exhausted');
  assert.match(second.message, new RegExp(SETTING.budget));
  assert.equal(budget.spent(), 635n, 'a refusal spends nothing');

  clock.advance(60_000);
  assert.equal(budget.spent(), 0n);
  const afterWindow = sponsorFeeGate(payloadWithEnergy('635'), { policy, budget });
  assert.equal(afterWindow.ok, true);
});
