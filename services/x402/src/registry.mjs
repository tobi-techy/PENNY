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
  const validAgents = agents.filter((a) => a?.badge_valid === true);
  const valid = accountRead
    ? Number(raw?.summary?.valid ?? raw?.valid_count ?? validAgents.length) > 0
    : raw?.badge_valid === true;
  return {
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
export async function readBadge(target, { checkedAt } = {}) {
  const account = target?.account;
  try {
    if (account) {
      const raw = await mcpTool('check_account_badges', {
        network: NETWORK,
        owner_account: account,
      });
      return badgeState(raw, { subject: { account }, checkedAt });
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
    return badgeState(raw, { subject: { tokenId, badge }, wallet, checkedAt });
  } catch (e) {
    return {
      valid: false,
      checkedAt: checkedAt ?? new Date().toISOString(),
      network: NETWORK,
      chainId: NETWORK === 'mainnet' ? CAIP2.mainnet : CAIP2.testnet,
      subject: account ? { kind: 'account', account } : { kind: 'agent', ...target },
      issues: [],
      registry: null,
      error: e.message,
    };
  }
}
