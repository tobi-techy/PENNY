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
import { badgeState } from '../src/registry.mjs';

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
