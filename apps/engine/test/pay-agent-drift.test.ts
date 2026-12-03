/**
 * pay_agent is read twice: once by the engine when it draws the card, once by the iPhone
 * when a press turns the card into a signature. Neither language can import the other, and
 * the Swift half cannot even be built on this machine, so these tests read the Swift sources
 * off disk and hold them to the TypeScript schemas. They fail when either side moves.
 *
 * The two sides are not identical on purpose: PayAgentWirePlan and the Swift parser are the
 * strict side (https, u64 amount), PayAgentPlan in apps/engine/src/x402/plan.ts is looser, and
 * createPayApproval refuses to draw a card the phone would reject. So the assert is that the
 * engine accepts every plan the schema accepts, not that the two schemas are the same object.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Approval,
  ApprovalKind,
  IntentPlan,
  isPlanSignedKind,
  PayAgentWirePlan,
  PLAN_SIGNED_KINDS,
} from '@penny/shared';
import { atomicToCcd } from '../src/brain/x402.ts';
import { isAccountAddress } from '../src/concordium/intents.ts';
import { PayAgentPlan, payAmountDisplay } from '../src/x402/plan.ts';

const ROOT = join(import.meta.dir, '..', '..', '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

const approval = read('ios/PennyKit/Sources/PennyCore/Approval.swift');
const liveCard = read('ios/PennyKit/Sources/PennyCore/LiveCard.swift');
const cardModel = read('ios/PennyKit/Sources/PennyUI/CardModel.swift');
const approvalCardModel = read('ios/PennyKit/Sources/PennyUI/ApprovalCardModel.swift');
const engine = read('apps/engine/src/approvals/service.ts');

const sorted = (xs: Iterable<string>): string[] => [...xs].sort();

/** One Swift declaration, from its header to its first 4-space closing brace. */
function swiftBody(source: string, header: string): string {
  const start = source.indexOf(header);
  if (start < 0) throw new Error(`missing from Swift source: ${header}`);
  const end = source.indexOf('\n    }\n', start);
  if (end < 0) throw new Error(`unterminated in Swift source: ${header}`);
  return source.slice(start, end);
}

/** `case invest` and `case payBill = "pay_bill"` pairs, keyed by the Swift case name. */
function swiftEnumCases(source: string): Map<string, string> {
  const start = source.indexOf('public enum ApprovalKind: String');
  if (start < 0) throw new Error('missing enum ApprovalKind from Approval.swift');
  const end = source.indexOf('\n}\n', start);
  if (end < 0) throw new Error('unterminated enum ApprovalKind in Approval.swift');
  const cases = new Map<string, string>();
  for (const m of source.slice(start, end).matchAll(/case\s+(\w+)(?:\s*=\s*"([^"]+)")?/g)) {
    const name = m[1];
    if (!name) throw new Error(`unreadable Swift case: ${m[0]}`);
    cases.set(name, m[2] ?? name);
  }
  return cases;
}

/** Every first capture of `re` in `source`; a match without a capture contributes nothing. */
function captures(source: string, re: RegExp): string[] {
  return [...source.matchAll(re)].flatMap((m) => (m[1] === undefined ? [] : [m[1]]));
}

/** The keys a StrictObject at `context: "<context>"` allows, in source order. */
function allowedKeys(source: string, context: string): string[] {
  const at = source.indexOf(`context: "${context}"`);
  if (at < 0) throw new Error(`missing StrictObject for context "${context}"`);
  const list = /allowed:\s*\[([^\]]*)\]/.exec(source.slice(at))?.[1];
  if (list === undefined) throw new Error(`missing allowed list for context "${context}"`);
  return captures(list, /"([^"]+)"/g);
}

const PAYEE = '4'.repeat(50);
const NEAR = (c: string): string => 'z'.repeat(49) + c;

const payPlan: PayAgentPlan = {
  kind: 'pay_agent',
  url: 'https://seller.penny.example/x402/quote',
  payee: PAYEE,
  amountAtomic: '500000',
  asset: 'CCD',
  network: 'concordium-testnet',
  badge: { agent: 'Alma', badge: 'ccd:abc', checkedAt: '2026-12-03T10:00:00Z' },
  expiresAt: '2026-12-03T10:10:00Z',
};

const payApproval = {
  id: `apr_${'A'.repeat(26)}`,
  userId: `usr_${'B'.repeat(26)}`,
  kind: 'pay_agent',
  plan: payPlan,
  title: 'Pay the other agent',
  amountDisplay: '0.5 CCD',
  facts: [],
  signerId: 'tobi.penny.near',
  receiverId: PAYEE,
  actions: [],
  nonce: '0',
  maxBlockHeight: '0',
  planHash: 'C'.repeat(43),
  expiresAt: '2026-12-03T10:10:00Z',
  status: 'pending',
};

const oneAction = [
  {
    type: 'FunctionCall',
    methodName: 'ft_transfer_call',
    args: { amount: '50000000' },
    gas: '30000000000000',
    deposit: '1',
  },
];

describe('pay_agent agrees between the engine and the iPhone', () => {
  const cases = swiftEnumCases(approval);

  test('every ApprovalKind raw value exists on both sides, pay_agent included', () => {
    expect(cases.get('payAgent')).toBe('pay_agent');
    expect(sorted(cases.values())).toEqual(sorted(ApprovalKind.options));
  });

  test('the plan-signed set is the same four kinds on both sides', () => {
    const body = swiftBody(approval, 'public var isPlanSigned: Bool {');
    const kinds = captures(body, /\.(\w+)/g).map((name) => {
      const raw = cases.get(name);
      if (raw === undefined) throw new Error(`unknown Swift case .${name} in isPlanSigned`);
      return raw;
    });
    expect(sorted(kinds)).toEqual(sorted(PLAN_SIGNED_KINDS));
    for (const kind of ApprovalKind.options) {
      expect(isPlanSignedKind(kind)).toBe(kinds.includes(kind));
    }
    expect(isPlanSignedKind('pay_agent')).toBe(true);
  });

  test('a pay can never become a NEAR delegate action', () => {
    expect(approval).toContain(
      'guard !kind.isPlanSigned else { throw PennyError.invalidResponse("delegateAction on a plan-signed approval") }',
    );
  });

  test('the phone names every kind and speaks a pay as the engine does', () => {
    const from = swiftBody(
      liveCard,
      'public static func from(plan: JSONValue) -> ApprovalIntent? {',
    );
    const named = [
      ...captures(from, /s\("kind"\) == "([^"]+)"/g),
      ...captures(from, /case "([^"]+)":/g),
    ];
    // Approval has no split kind; the split card is drawn from a plan alone, so the arms in
    // from(plan:) cover every plan kind and every approval kind both.
    const planKinds = IntentPlan.options.map((o) => o.shape.kind.value);
    expect(sorted(named)).toEqual(sorted([...planKinds, 'pay_agent']));
    for (const kind of ApprovalKind.options) expect(named).toContain(kind);
    expect(from).toContain(
      'return ApprovalIntent(type: "pay_agent", to: payee, amount: amountAtomic, asset: "CCD")',
    );

    const reason = swiftBody(liveCard, 'public var faceIDReason: String {');
    for (const kind of ApprovalKind.options) {
      expect(reason, `no Face ID reason for ${kind}`).toContain(`case "${kind}":`);
    }
    expect(reason).toContain(
      'case "pay_agent": return "Approve paying \\(CcdAmount.display(atomic: intent.amount)) CCD"',
    );

    // Approval.swift phrases the same sheet from its own switch over kind, so the model and the
    // ticket have to name every kind too: a missing arm there stops the phone compiling.
    const modelReason = swiftBody(approval, 'public var faceIDReason: String {');
    for (const name of cases.keys()) {
      expect(modelReason, `no Face ID reason in Approval.swift for .${name}`).toContain(
        `case .${name}:`,
      );
    }
    expect(modelReason).toContain('case .payAgent: verb = "Pay"');

    // CardKind picks the art and the sheet's tag; every kind needs a row, and pay_agent is the
    // bill card. An arm dropped here is a build error on a Mac and nothing here would hear it.
    const cardKindInit = swiftBody(cardModel, 'init(_ kind: ApprovalKind) {');
    const arms = [...cardKindInit.matchAll(/case \.(\w+): self = \.(\w+)/g)].map(
      (m) => `${m[1]}=${m[2]}`,
    );
    expect(sorted(arms.map((arm) => arm.slice(0, arm.indexOf('='))))).toEqual(sorted(cases.keys()));
    expect(arms).toContain('payAgent=bill');
    expect(arms).toContain('write=write');
  });

  test('the phone parses exactly the plan keys the wire schema allows', () => {
    expect(sorted(allowedKeys(approval, 'plan'))).toEqual(
      sorted(Object.keys(PayAgentWirePlan.shape)),
    );
    expect(sorted(allowedKeys(approval, 'plan.badge'))).toEqual(
      sorted(Object.keys(PayAgentWirePlan.shape.badge.shape)),
    );
    expect(sorted(Object.keys(PayAgentPlan.shape))).toEqual(
      sorted(Object.keys(PayAgentWirePlan.shape)),
    );
    expect(sorted(Object.keys(PayAgentPlan.shape.badge.shape))).toEqual(
      sorted(Object.keys(PayAgentWirePlan.shape.badge.shape)),
    );
    expect(approval).toContain('public var payAgentFields: PayAgentFields? {');
  });

  test('the Concordium account rule is one set, character by character', () => {
    const alphabet = captures(approval, /static let concordiumBase58 = Set\("([^"]+)"/g)[0];
    if (alphabet === undefined) throw new Error('missing concordiumBase58 from Approval.swift');
    const bounds = /static let concordiumLength = (\d+)\.\.\.(\d+)/.exec(approval);
    expect(alphabet).toBe('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz');
    expect([Number(bounds?.[1]), Number(bounds?.[2])]).toEqual([48, 56]);

    for (const c of alphabet) {
      expect(isAccountAddress(NEAR(c)), `${c} should be base58`).toBe(true);
      expect(PayAgentWirePlan.safeParse({ ...payPlan, payee: NEAR(c) }).success, c).toBe(true);
      expect(PayAgentPlan.safeParse({ ...payPlan, payee: NEAR(c) }).success, c).toBe(true);
    }
    for (const c of '0OIl') {
      expect(isAccountAddress(NEAR(c)), `${c} should not be base58`).toBe(false);
      expect(PayAgentWirePlan.safeParse({ ...payPlan, payee: NEAR(c) }).success, c).toBe(false);
      expect(PayAgentPlan.safeParse({ ...payPlan, payee: NEAR(c) }).success, c).toBe(false);
    }
    for (const n of [48, 56]) expect(isAccountAddress('z'.repeat(n))).toBe(true);
    for (const n of [47, 57]) expect(isAccountAddress('z'.repeat(n))).toBe(false);
  });

  test('the engine accepts every plan the schema accepts, and a card fixture parses', () => {
    expect(PayAgentWirePlan.safeParse(payPlan).success).toBe(true);
    expect(PayAgentPlan.safeParse(payPlan).success).toBe(true);
    expect(Approval.safeParse(payApproval).success).toBe(true);
    expect(payApproval.title).toBe('Pay the other agent');
    expect(payApproval.amountDisplay).toBe(payAmountDisplay(payPlan));
    expect(atomicToCcd(payPlan.amountAtomic)).toBe('0.5');
  });

  test('a pay carries no NEAR action and pays the account the plan names', () => {
    const nearReceiver = { ...payApproval, receiverId: 'tobi.penny.near' };
    expect(Approval.safeParse(nearReceiver).success).toBe(false);

    const otherPayee = { ...payApproval, receiverId: '5'.repeat(50) };
    expect(Approval.safeParse(otherPayee).success).toBe(false);

    expect(Approval.safeParse({ ...payApproval, actions: oneAction }).success).toBe(false);

    const asSend = { ...payApproval, kind: 'send' };
    expect(Approval.safeParse(asSend).success).toBe(false);
    expect(Approval.safeParse({ ...asSend, actions: oneAction }).success).toBe(false);

    // The engine's own PayAgentPlan is looser than the phone, but createPayApproval gates on
    // PayAgentWirePlan, so nothing it would refuse can be drawn.
    expect(
      PayAgentPlan.safeParse({ ...payPlan, url: 'http://seller.penny.example/x402/quote' }).success,
    ).toBe(true);
    expect(
      PayAgentWirePlan.safeParse({ ...payPlan, url: 'http://seller.penny.example/x402/quote' })
        .success,
    ).toBe(false);
    expect(
      PayAgentWirePlan.safeParse({ ...payPlan, amountAtomic: '99999999999999999999' }).success,
    ).toBe(false);
    expect(
      PayAgentPlan.safeParse({ ...payPlan, amountAtomic: '99999999999999999999' }).success,
    ).toBe(true);

    const otherBad = [
      { ...payPlan, amountAtomic: '0' },
      { ...payPlan, amountAtomic: '0500000' },
      { ...payPlan, asset: 'USDC' },
      { ...payPlan, url: 'http://seller.penny.example/x402/quote' },
      { ...payPlan, network: 'x' },
      { ...payPlan, extra: 'nope' },
      { ...payPlan, badge: { ...payPlan.badge, extra: 'nope' } },
      { ...payPlan, expiresAt: 'tomorrow' },
    ];
    for (const plan of otherBad) {
      expect(PayAgentWirePlan.safeParse(plan).success, JSON.stringify(plan)).toBe(false);
    }
  });

  test('the engine refuses to draw a card the phone would refuse', () => {
    expect(engine).toContain('if (!PayAgentWirePlan.safeParse(plan).success) {');
    // Formatted across lines by biome: pin the branch itself, not its layout.
    expect(engine).toMatch(
      /return isPlanSignedKind\(row\.kind\)\s*\?\s*this\.submitPlanSigned\(row, body\)\s*:\s*this\.submitMoney\(row, body\);/,
    );
    expect(cardModel).toContain('case .payAgent: self = .bill');
    expect(approvalCardModel).toContain('approval.payAgentFields');
    expect(approvalCardModel).toContain('CcdAmount.display(atomic: paying.amountAtomic)');
  });

  test('the atomic CCD scale is the same literal on both sides', () => {
    expect(/let scale = 1_000_000 as UInt64/.test(liveCard)).toBe(true);
    expect(atomicToCcd('1000000')).toBe('1');
    expect(atomicToCcd('500000')).toBe('0.5');
    expect(atomicToCcd('1')).toBe('0.000001');
  });
});
