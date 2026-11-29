// One badge read, two directions.
//
//   node --test test/badge.test.mjs
//
// The fixtures are recorded responses from the live registry for the accounts this
// repo actually pays with: the payer's account (one badged agent), the unbadged
// control (no agents), and Guard's own badge. They pin the mapping from registry
// JSON to the envelope both sides branch on, and they pin the branch that guards
// money: a registry that cannot answer is `valid: false`, never an exception.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentOf, badgeState } from '../src/registry.mjs';

const PAYER = '4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe';

/** check_account_badges, payer: one badged agent. Trimmed to the fields we read. */
const BADGED_ACCOUNT = {
  network: 'testnet',
  account: PAYER,
  agent_count: 1,
  summary: { valid: 1, invalid: 0 },
  agents: [{ token_id: 1560, badge_valid: true }],
};

/** check_account_badges, the funded control account that holds no agent token. */
const UNBADGED_ACCOUNT = {
  network: 'testnet',
  account: '3dYGZ9TRALDxmeY9S7VqPFkQyyNY2VsurDgTYMpvSoVTXc56iA',
  agent_count: 0,
  summary: { valid: 0, invalid: 0 },
  agents: [],
};

/** check_badge, Guard's token 1170. */
const GUARD_BADGE = {
  token_id: 1170,
  // A badge id is public registry data, not a credential: it is the string the
  // registry publishes and a buyer is expected to quote.
  token_address: 'JyP9WeDVZoYEmqQfdWWtd', // gitleaks:allow
  agent_uri: 'https://penny-passport.vercel.app/agents/guard/agent-card.json',
  card_sha256: '8414adfb9dc5c6e71e55f284a9690ac09e60e87160ee76522221cf32c2e41ffb',
  on_chain: {
    owner_account: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
    status: 'Active',
  },
  checks: {
    on_chain_agent_found: true,
    status_active: true,
    hash_matches_on_chain: true,
    badge_present: true,
    badge_well_formed: true,
    owner_matches: true,
    verification_present: true,
  },
  badge_valid: true,
  issues: [],
  network: 'testnet',
  expected: { chain: 'ccd:4221332d34e1694168c2a0c0b3fd0f27' },
};

test('a badged account passes the seller gate', () => {
  const state = badgeState(BADGED_ACCOUNT, { subject: { account: PAYER } });
  assert.equal(state.valid, true);
  assert.equal(state.subject.kind, 'account');
  assert.equal(state.subject.agents, 1);
  assert.equal(state.subject.validAgents, 1);
});

test('the funded control account does not', () => {
  const state = badgeState(UNBADGED_ACCOUNT, {
    subject: { account: UNBADGED_ACCOUNT.account },
  });
  assert.equal(state.valid, false);
  assert.equal(state.subject.agents, 0);
});

test('an agent read names the badge, the owner, and the recorded wallet', () => {
  const state = badgeState(GUARD_BADGE, {
    subject: { tokenId: '1170' },
    wallet: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
  });
  assert.equal(state.valid, true);
  assert.equal(state.subject.kind, 'agent');
  assert.equal(state.subject.tokenId, '1170');
  assert.equal(state.subject.badge, 'JyP9WeDVZoYEmqQfdWWtd');
  assert.equal(state.subject.wallet, state.subject.ownerAccount);
  assert.equal(state.subject.cardMatchesChain, true);
  // The registry answer travels with the verdict, so a refusal can show the reads.
  assert.equal(state.registry, GUARD_BADGE);
  assert.match(state.checkedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('a registry that cannot answer is invalid, not an exception', async () => {
  // Port 1 refuses immediately; nothing listens, and no timeout is waited out.
  process.env.PENNY_REGISTRY_MCP = 'http://127.0.0.1:1';
  const { readBadge } = await import(`../src/registry.mjs?unreachable`);
  const state = await readBadge({ account: PAYER });
  assert.equal(state.valid, false);
  assert.ok(state.error, 'the reason must travel with the refusal');
  assert.equal(state.registry, null);
});

test('the envelope carries the tri-state, not a boolean in disguise', () => {
  // "not in the registry" and "the registry did not answer" are different facts,
  // and a caller printing a refusal has to be able to say which one it hit.
  const notRegistered = badgeState(UNBADGED_ACCOUNT, {
    subject: { account: UNBADGED_ACCOUNT.account },
  });
  assert.equal(notRegistered.state, 'invalid');
  assert.equal(notRegistered.why, 'not in the registry');
  assert.equal(notRegistered.account, UNBADGED_ACCOUNT.account);
  assert.equal(notRegistered.badge, null);

  const ok = badgeState(BADGED_ACCOUNT, { subject: { account: PAYER } });
  assert.equal(ok.state, 'valid');
  assert.equal(ok.why, 'ok');
});

test('a valid agent read names the badge and its slug, and no name it does not have', () => {
  const state = badgeState(GUARD_BADGE, { subject: { tokenId: '1170' } });
  assert.equal(state.state, 'valid');
  assert.equal(state.badge, 'JyP9WeDVZoYEmqQfdWWtd');
  assert.deepEqual(state.agent, { slug: 'guard', name: null });
  assert.equal(state.account, GUARD_BADGE.on_chain.owner_account);
});

test('the read is stamped from the injected clock, so a test pins it', async () => {
  const { readBadge } = await import(`../src/registry.mjs?clock`);
  process.env.PENNY_REGISTRY_MCP = 'http://127.0.0.1:1';
  const state = await readBadge(
    { account: PAYER },
    { now: () => new Date('2026-11-28T20:00:00.000Z') },
  );
  assert.equal(state.checkedAt, '2026-11-28T20:00:00.000Z');
  assert.equal(state.state, 'unknown');
  assert.equal(state.why, 'registry did not answer');
});

test('a slug is read off the published card URI, and absent when there is no URI', () => {
  assert.deepEqual(agentOf({ agent_uri: 'https://x/agents/guard/agent-card.json' }), {
    slug: 'guard',
    name: null,
  });
  assert.equal(agentOf({}), null);
});

test('an account read admits on per-agent flags, not on a count that is not a number', () => {
  // `Number(true)`, `Number('2')` and `Number(['x'])` are all 1, so a summary
  // count is not evidence that any agent in the list carries a valid badge. Each
  // of these answers used to open the seller gate.
  const claims = [
    { agent_count: 0, summary: { valid: true }, agents: [] },
    { agent_count: 0, valid_count: '2', agents: [] },
    { agent_count: 1, summary: { valid: 1 }, agents: [{ token_id: 1560, badge_valid: 'true' }] },
    { agent_count: 1, summary: { valid: 1 }, agents: [{ token_id: 1560 }] },
  ];
  for (const raw of claims) {
    const state = badgeState(raw, { subject: { account: PAYER } });
    assert.equal(state.valid, false, JSON.stringify(raw));
    assert.equal(state.state, 'invalid', JSON.stringify(raw));
    assert.equal(state.badge, null, JSON.stringify(raw));
  }
});

test('an entry that still reads badge_valid under a revoked status is not admitted', () => {
  // The registry can answer with an agent whose flag lags its status. The buyer's
  // gate is the last check on the address actually being signed for, so it reads
  // the same verdict the engine does: revoked, inactive and unknown all fail.
  const claims = [
    { token_id: 1560, badge_valid: true, on_chain: { status: 'Revoked' } },
    { token_id: 1560, badge_valid: true, checks: { status_active: false } },
    { token_id: 1560, badge_valid: true, checks: { on_chain_agent_found: false } },
  ];
  for (const agent of claims) {
    const raw = { account: PAYER, agent_count: 1, summary: { valid: 1 }, agents: [agent] };
    const state = badgeState(raw, { subject: { account: PAYER } });
    assert.equal(state.valid, false, JSON.stringify(agent));
    assert.equal(state.badge, null, JSON.stringify(agent));
  }
  const ok = badgeState(BADGED_ACCOUNT, { subject: { account: PAYER } });
  assert.equal(ok.valid, true);
});

test('the recorded account reads keep their verdict with the count ignored', () => {
  assert.equal(badgeState(BADGED_ACCOUNT, { subject: { account: PAYER } }).valid, true);
  const control = badgeState(UNBADGED_ACCOUNT, { subject: { account: UNBADGED_ACCOUNT.account } });
  assert.equal(control.valid, false);
  assert.equal(control.why, 'not in the registry');
});
