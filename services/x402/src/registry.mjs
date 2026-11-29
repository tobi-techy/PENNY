// The one badge read, for both sides of an x402 payment.
//
// A payment has two parties asking the same question from opposite directions:
// the seller asks whether the buyer's account carries a valid Verified by
// Concordium badge (and refuses before charging), and the buyer asks whether the
// agent it is about to pay is registered, badged, and paid at the address the
// registry records. Answering them from two code paths is how they drift, so both
// go through `readBadge` and both get the same envelope: a verdict, when it was
// read, the accounts it is about, and the registry response it came from. A
// refusal can then show what was read instead of asserting a conclusion.
//
// `valid` is false when the registry cannot answer. Money decisions fail closed.
//
// The envelope carries both shapes on purpose: `valid` is the boolean the server
// gates on, and `state`/`why` is the tri-state a caller prints, so neither side
// has to interpret a boolean it did not make. `state` is never true/false, because
// "the registry did not answer" is not the same fact as "this account has no badge"
// and a caller guarding money must be able to say which one it hit.

import { CAIP2, NETWORK } from './shared.mjs';

const MCP = process.env.PENNY_REGISTRY_MCP ?? 'https://agent-registry-mcp.concordium.com';

export async function mcpTool(name, args) {
  const res = await fetch(`${MCP}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`${name} -> HTTP ${res.status}`);
  let raw = await res.text();
  if (raw.startsWith('event:')) {
    const dataLine = raw.split('\n').find((l) => l.startsWith('data: '));
    if (!dataLine) throw new Error(`${name}: no SSE data line`);
    raw = dataLine.slice(6);
  }
  const body = JSON.parse(raw);
  if (body.error) throw new Error(`${name}: ${body.error.message}`);
  const text = body.result?.content?.find((c) => c.type === 'text')?.text;
  if (!text) throw new Error(`${name}: empty result`);
  if (body.result?.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

/**
 * The agent an answer is about, named the way a caller prints it.
 *
 * The registry publishes no name field: the slug is the last path segment of the
 * published agent card URI, and `name` stays null until something reads the card.
 * Returning the slug without inventing a name is what keeps a refusal honest.
 */
export function agentOf(raw) {
  const uri = raw?.agent_uri ?? raw?.on_chain?.agent_uri ?? null;
  const slug = typeof uri === 'string' ? (uri.match(/\/agents\/([^/]+)\//)?.[1] ?? null) : null;
  const name = raw?.name ?? raw?.agent_name ?? null;
  if (!slug && !name) return null;
  return { slug, name };
}

/**
 * The same collapse the engine applies to a registry check, kept here because this
 * tree cannot import from `packages/concordium`. A revoked or inactive agent, or one
 * the chain has none of, is not verified whatever its `badge_valid` flag says.
 */
function verdictOf(check) {
  const status =
    typeof check?.on_chain?.status === 'string' ? check.on_chain.status.toLowerCase() : '';
  if (status === 'revoked' || check?.checks?.status_active === false) return 'revoked';
  if (check?.checks?.on_chain_agent_found === false) return 'unknown';
  return check?.badge_valid === true ? 'verified' : 'invalid';
}

/**
 * Map a registry answer to the shared envelope. Pure, so the mapping is testable
 * against a recorded response without a network.
 *
 * Agent reads (`check_badge`) answer with `checks`; account reads
 * (`check_account_badges`) answer with a per-account `agents` list and a count.
 */
export function badgeState(
  raw,
  { subject, wallet = null, checkedAt = new Date().toISOString() } = {},
) {
  const accountRead = Array.isArray(raw?.agents);
  const checks = raw?.checks ?? {};
  const agents = accountRead ? raw.agents : [];
  const validAgents = agents.filter((a) => verdictOf(a) === 'verified');
  // Admission comes from the per-agent checks alone. `summary.valid` and
  // `valid_count` are counts this reader does not recompute, and `Number(true)`
  // and `Number(['x'])` are both 1: an answer carrying no badged agent would
  // otherwise open the seller gate. The flag alone is not enough either: an entry
  // can carry `badge_valid: true` while its on-chain status is revoked, and this is
  // the last gate on the address the buyer actually signs for.
  const valid = accountRead ? validAgents.length > 0 : verdictOf(raw) === 'verified';
  const firstValid = validAgents[0] ?? (accountRead ? null : raw);
  const badge = accountRead
    ? (firstValid?.token_address ?? null)
    : (raw?.token_address ?? subject?.badge ?? null);
  return {
    state: valid ? 'valid' : 'invalid',
    why: valid
      ? 'ok'
      : accountRead && agents.length === 0
        ? 'not in the registry'
        : 'badge revoked',
    account: accountRead ? subject.account : (raw?.on_chain?.owner_account ?? null),
    agent: agentOf(firstValid),
    badge: valid ? badge : null,
    valid,
    checkedAt,
    network: raw?.network ?? NETWORK,
    chainId: raw?.expected?.chain ?? (NETWORK === 'mainnet' ? CAIP2.mainnet : CAIP2.testnet),
    subject: accountRead
      ? {
          kind: 'account',
          account: subject.account,
          agents: agents.length,
          validAgents: validAgents.length,
        }
      : {
          kind: 'agent',
          tokenId: String(raw?.token_id ?? subject.tokenId ?? ''),
          badge: raw?.token_address ?? subject.badge ?? null,
          cardSha256: raw?.card_sha256 ?? null,
          agentUri: raw?.agent_uri ?? null,
          ownerAccount: raw?.on_chain?.owner_account ?? null,
          wallet,
          active: checks.status_active === true,
          cardMatchesChain: checks.hash_matches_on_chain === true,
          badgeWellFormed: checks.badge_well_formed === true,
        },
    issues: Array.isArray(raw?.issues) ? raw.issues : [],
    registry: raw,
  };
}

/**
 * Read one agent's or one account's badge state.
 *
 *   readBadge({ tokenId: 1170 })   - an agent, by registry token id
 *   readBadge({ badge: 'JyP9…' })  - an agent, by badge token address
 *   readBadge({ account: '3ewJ…' }) - an account, for the payer-side gate
 *
 * Never throws: a registry failure comes back as `valid: false` with the reason in
 * `error`, because a reader that throws and a reader that returns false must take
 * the same branch at a call site guarding money.
 */
export async function readBadge(target, { checkedAt, now = () => new Date() } = {}) {
  const account = target?.account;
  const at = checkedAt ?? now().toISOString();
  try {
    if (account) {
      const raw = await mcpTool('check_account_badges', {
        network: NETWORK,
        owner_account: account,
      });
      return badgeState(raw, { subject: { account }, checkedAt: at });
    }
    let badge = target?.badge ?? null;
    const tokenId = target?.tokenId != null ? String(target.tokenId) : null;
    let wallet = null;
    if (tokenId && !badge) {
      const agent = await mcpTool('agent_of', { network: NETWORK, token_id: Number(tokenId) });
      badge = agent?.token_address ?? null;
      wallet = agent?.agent_wallet ?? null;
    }
    if (!badge) throw new Error('readBadge needs an account, a badge address, or a token id');
    const raw = await mcpTool('check_badge', { network: NETWORK, id: badge });
    if (wallet == null && raw?.token_id != null) {
      const agent = await mcpTool('agent_of', { network: NETWORK, token_id: Number(raw.token_id) });
      wallet = agent?.agent_wallet ?? null;
    }
    return badgeState(raw, { subject: { tokenId, badge }, wallet, checkedAt: at });
  } catch (e) {
    return {
      state: 'unknown',
      why: 'registry did not answer',
      account,
      agent: null,
      badge: null,
      valid: false,
      checkedAt: at,
      network: NETWORK,
      chainId: NETWORK === 'mainnet' ? CAIP2.mainnet : CAIP2.testnet,
      subject: account ? { kind: 'account', account } : { kind: 'agent', ...target },
      issues: [],
      registry: null,
      error: e.message,
    };
  }
}
