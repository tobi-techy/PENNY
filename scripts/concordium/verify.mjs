#!/usr/bin/env node
// Independently verify every registered Penny agent and write CONCORDIUM_PROOF.md.
// No secrets. Reads the public config only.
//
// Usage: node scripts/concordium/verify.mjs

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBlockItemStatus, receiptOf } from '../../services/x402/src/receipt.mjs';

const MCP = 'https://agent-registry-mcp.concordium.com';
const CONFIG_FILE = join(process.cwd(), 'config', 'concordium-agents.json');
const PROOF_FILE = join(process.cwd(), 'CONCORDIUM_PROOF.md');
const config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));

async function fetchWithTimeout(url, ms = 20000) {
  return fetch(url, { signal: AbortSignal.timeout(ms) });
}

// The recorded pinTx is human-maintained evidence, so it is exactly the kind of
// fact that silently rots (it did once already: Mail's entry kept the original
// ngrok pin after the card moved to the permanent host). Ask the registry for the
// real event log instead of trusting the file.
async function mcpTool(name, args) {
  const res = await fetch(`${MCP}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`${name} HTTP ${res.status}`);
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
  return JSON.parse(text);
}

// URIUpdated payload: tag, discriminator, token_id (u64 LE), flag, uri len (u32 LE),
// uri, flag, then the 32-byte metadata hash the contract anchored.
function decodeUriUpdated(rawHex) {
  const tokenId = Buffer.from(rawHex.slice(4, 20), 'hex').readBigUInt64LE(0);
  const uriLen = Buffer.from(rawHex.slice(22, 30), 'hex').readUInt32LE(0);
  const uriStart = 30;
  const uri = Buffer.from(rawHex.slice(uriStart, uriStart + uriLen * 2), 'hex').toString('utf8');
  const hashStart = uriStart + uriLen * 2 + 2;
  const hash = rawHex.slice(hashStart, hashStart + 64);
  return { tokenId: tokenId.toString(), uri, hash };
}

async function auditPin(agent) {
  const history = await mcpTool('agent_history', { network: 'testnet', token_id: agent.tokenId });
  const updates = (history.events ?? []).filter((e) => e.event_name === 'URIUpdated');
  if (updates.length === 0) return ['no URIUpdated event on chain'];
  const latest = updates[updates.length - 1];
  const decoded = decodeUriUpdated(latest.payload.raw_hex);
  const issues = [];
  if (latest.tx_hash !== agent.pinTx) {
    issues.push(
      `recorded pinTx ${agent.pinTx.slice(0, 16)}… != latest on chain ${latest.tx_hash.slice(0, 16)}…`,
    );
  }
  if (decoded.uri !== agent.cardUrl)
    issues.push(`on-chain uri ${decoded.uri} != config ${agent.cardUrl}`);
  if (decoded.hash !== agent.cardSha256) {
    issues.push(
      `on-chain hash ${decoded.hash.slice(0, 16)}… != config ${agent.cardSha256.slice(0, 16)}…`,
    );
  }
  return issues;
}

const results = [];
let allOk = true;

for (const agent of config.agents) {
  let ok = false;
  let servedSha = 'unreachable';
  let check = null;
  let error = null;
  let pinIssues = [];
  try {
    const cardResponse = await fetchWithTimeout(agent.cardUrl);
    if (!cardResponse.ok) throw new Error(`card HTTP ${cardResponse.status}`);
    const cardBytes = Buffer.from(await cardResponse.arrayBuffer());
    servedSha = createHash('sha256').update(cardBytes).digest('hex');

    const badgeResponse = await fetchWithTimeout(
      `${MCP}/v1/check-badge/${agent.badge}?network=testnet`,
    );
    if (!badgeResponse.ok) throw new Error(`check-badge HTTP ${badgeResponse.status}`);
    check = await badgeResponse.json();
    const c = check.checks ?? {};
    ok =
      check.badge_valid === true &&
      c.on_chain_agent_found === true &&
      c.status_active === true &&
      c.card_fetched === true &&
      c.hash_matches_on_chain === true &&
      c.owner_matches === true &&
      c.extension_conformant === true &&
      c.verification_present === true &&
      servedSha === agent.cardSha256;
  } catch (e) {
    error = e.message;
  }

  try {
    pinIssues = await auditPin(agent);
  } catch (e) {
    pinIssues = [`pin audit failed: ${e.message}`];
  }
  if (pinIssues.length > 0) ok = false;

  if (!ok && !error) error = pinIssues.join('; ');
  if (!ok) allOk = false;
  results.push({ agent, ok, servedSha, check, error, pinIssues });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${agent.slug} ${agent.badge}`);
  for (const issue of pinIssues) console.log(`     pin: ${issue}`);
}

// The CIS-8 binding claims the Concordium account controls an external key, and
// that an agent is therefore findable by its other-chain address. Both halves
// are checked rather than trusted: the contract's own answer, and the reverse
// lookup that a counterparty would actually perform.
async function auditBinding(config) {
  const binding = config.cis8Binding;
  if (!binding) return { present: false, ok: false, issues: [], rows: [] };

  const externalKey = {
    namespace: binding.namespace,
    key_type: binding.keyType,
    public_key_hex: binding.publicKeyHex,
  };
  const issues = [];

  const registration = await mcpTool('owner_of_key', {
    network: 'testnet',
    external_key: externalKey,
  });
  if (!registration || registration.owner !== config.ownerAccount) {
    issues.push(
      `owner_of_key returned ${registration?.owner ?? 'nothing'}, not ${config.ownerAccount}`,
    );
  }
  if (registration && registration.status !== 'Active') {
    issues.push(`CIS-8 registration is ${registration.status}, not Active`);
  }

  const rows = [];
  for (const agent of config.agents) {
    if (!agent.externalReference) continue;
    const found = await mcpTool('agent_by_external_reference', {
      network: 'testnet',
      external_reference: {
        contract_address: { index: 12801, subindex: 0 },
        kind: 'Cis8',
        key: externalKey,
      },
    });
    if (found?.token_id !== agent.tokenId) {
      issues.push(
        `${agent.name}: external key resolves to token ${found?.token_id ?? 'nothing'}, not ${agent.tokenId}`,
      );
    }
    rows.push({
      name: agent.name,
      namespace: agent.externalReference.namespace,
      account: agent.externalReference.nearAccount ?? '—',
      resolvesTo: found?.token_id ?? 'nothing',
      ok: found?.token_id === agent.tokenId,
    });
  }
  return { present: true, ok: issues.length === 0, issues, rows, registration };
}

let binding;
try {
  binding = await auditBinding(config);
} catch (e) {
  // A registry that cannot answer the binding question is a failed check, not a
  // crashed verifier: the proof still writes, and says which call broke.
  binding = { present: true, ok: false, issues: [`binding audit failed: ${e.message}`], rows: [] };
}
if (binding.present && !binding.ok) allOk = false;
console.log(`${binding.ok ? 'PASS' : 'FAIL'} cis8 binding`);
for (const issue of binding.issues) console.log(`     cis8: ${issue}`);

// The published passport: one static host serves the cards that the on-chain
// metadata hash commits to, plus a crew index a reader can fetch instead of
// trusting this file. Checked, not assumed: the index must agree with the config
// and each page must answer.
async function auditPassport(config) {
  const base = config.passport?.baseUrl;
  if (!base) return { present: false, ok: false, issues: [], rows: [] };
  const issues = [];
  let index = null;
  try {
    const res = await fetchWithTimeout(`${base}/agents/index.json`);
    if (!res.ok) throw new Error(`index.json HTTP ${res.status}`);
    index = await res.json();
  } catch (e) {
    issues.push(`crew index: ${e.message}`);
  }
  if (index) {
    if (index.ownerAccount !== config.ownerAccount)
      issues.push(`index ownerAccount ${index.ownerAccount} != config`);
    if (index.chainId !== config.chainId) issues.push(`index chainId ${index.chainId} != config`);
  }
  const rows = [];
  for (const agent of config.agents) {
    const fromIndex = (index?.agents ?? []).find((a) => a.slug === agent.slug);
    let page = 'unreachable';
    try {
      const res = await fetchWithTimeout(`${base}/agents/${agent.slug}`);
      page = String(res.status);
    } catch (e) {
      page = e.message;
    }
    const ok =
      page === '200' &&
      fromIndex?.cardUrl === agent.cardUrl &&
      fromIndex?.cardSha256 === agent.cardSha256 &&
      fromIndex?.tokenId === agent.tokenId;
    if (!ok) {
      issues.push(
        `${agent.name}: page ${page}, index card ${fromIndex?.cardSha256?.slice(0, 8) ?? 'missing'}… vs config ${agent.cardSha256.slice(0, 8)}…`,
      );
    }
    rows.push({ slug: agent.slug, page, ok, cardUrl: agent.cardUrl });
  }
  return { present: true, ok: issues.length === 0, issues, rows, index };
}

const passport = await auditPassport(config);
// The passport is presentation, not registration: a broken page is reported in
// the proof, but only a mismatch between what the index claims and what the chain
// commits to is a failed check.
const passportOk = !passport.present || passport.ok;
if (!passportOk) allOk = false;
console.log(`${passportOk ? 'PASS' : 'FAIL'} passport (${passport.rows.length} pages)`);
for (const issue of passport.issues) console.log(`     passport: ${issue}`);

// The x402 half of the proof. Every figure here has one of two sources, and the
// section says which: the finalized summary of the settlement transaction, re-read
// from the node on every run, or the captured run in
// docs/x402-settlement-evidence.json. Nothing is quoted from prose.
async function auditSettlement() {
  const evidencePath = join(process.cwd(), 'docs', 'x402-settlement-evidence.json');
  let evidence;
  try {
    evidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
  } catch (e) {
    return {
      present: false,
      ok: false,
      issues: [`no captured evidence: ${e.message}`],
      section: '',
    };
  }
  const accountsFile = JSON.parse(
    readFileSync(join(process.cwd(), 'config', 'concordium-testnet-accounts.json'), 'utf8'),
  );
  const { settlement, balances, refusal, accounts } = evidence;
  const claims = [];
  const claim = (what, source, ok, detail) => claims.push({ what, source, ok, detail });

  let receipt = null;
  try {
    receipt = await receiptOf(settlement.transaction);
  } catch (e) {
    receipt = { error: e.message };
  }
  const r = receipt ?? {};
  claim(
    'the settlement transaction is finalized',
    'chain now',
    r.state === 'finalized',
    r.state ?? r.error ?? 'no status',
  );
  claim(
    "the sender is the payer's account",
    'chain now',
    r.sender === settlement.payer,
    r.sender ?? 'missing',
  );
  claim(
    `the transfer is ${settlement.amountAtomic} atomic CCD to Guard's registry wallet`,
    'chain now',
    r.transfer?.amount === settlement.amountAtomic && r.transfer?.to === settlement.payee,
    r.transfer ? `${r.transfer.amount} -> ${r.transfer.to}` : 'no transfer',
  );
  claim(
    "the sender's cost is zero",
    'chain now',
    r.senderCost === '0',
    `cost ${r.senderCost ?? 'missing'}`,
  );
  claim(
    'a sponsor paid the network fee and is not the payer or the payee',
    'chain now',
    r.sponsor === accounts.sponsor.address &&
      r.sponsor !== settlement.payer &&
      r.sponsor !== settlement.payee,
    `${r.sponsor ?? 'missing'} paid ${r.sponsorCost ?? 'missing'}`,
  );
  const d = balances.settlementDelta;
  claim(
    "the sponsor's charge equals its balance change, to the atomic unit",
    'captured run',
    r.sponsorCost != null && `-${r.sponsorCost}` === d.sponsor,
    `${r.sponsorCost ?? 'missing'} vs ${d.sponsor}`,
  );
  claim(
    'the payer was debited exactly the price and nothing else',
    'captured run',
    d.payer === `-${settlement.amountAtomic}`,
    d.payer,
  );
  claim(
    'the payee was credited exactly the price',
    'captured run',
    d.payee === settlement.amountAtomic,
    d.payee,
  );
  claim(
    'the unbadged control moved by nothing, in the settlement or the refusal',
    'captured run',
    d.control === '0' && balances.refusalDelta.control === '0',
    `settlement ${d.control}, refusal ${balances.refusalDelta.control}`,
  );
  claim(
    'the refusal is a 403 with no settlement and no transaction',
    'captured run',
    refusal.httpStatus === 403 &&
      refusal.settled === false &&
      !refusal.error.includes('"settled":true'),
    `${refusal.httpStatus} ${refusal.response?.error ?? ''}`,
  );
  claim(
    'the refusal moved no balance for any of the four accounts',
    'captured run',
    Object.values(balances.refusalDelta).every((v) => v === '0'),
    Object.entries(balances.refusalDelta)
      .map(([k, v]) => `${k} ${v}`)
      .join(', '),
  );

  // Each cited account transaction is re-read, so a hash in the table is a
  // finalized transaction that names that account and not a recollection.
  for (const [role, account] of Object.entries(accountsFile.accounts)) {
    let status = null;
    try {
      status = await readBlockItemStatus(account.credentialTx);
    } catch (e) {
      status = { error: e.message };
    }
    claim(
      `credential ${account.credential} deployed ${role}'s account`,
      'chain now',
      status?.status === 'finalized' && status?.outcome?.summary?.address === account.address,
      status?.error ?? `${status?.status}, ${status?.outcome?.summary?.address ?? 'no address'}`,
    );
  }
  for (const [what, tx, expected] of [
    [
      "the buyer's agent is registered",
      accountsFile.buyerAgent.registerTx,
      accountsFile.buyerAgent.tokenId,
    ],
    [
      "the buyer's card hash is pinned",
      accountsFile.buyerAgent.pinTx,
      accountsFile.buyerAgent.tokenId,
    ],
  ]) {
    let status = null;
    try {
      status = await readBlockItemStatus(tx);
    } catch (e) {
      status = { error: e.message };
    }
    claim(
      what,
      'chain now',
      status?.status === 'finalized',
      status?.error ?? `${status?.status} (token ${expected})`,
    );
  }

  const distinct = new Set([
    accounts.sponsor.address,
    accounts.payer.address,
    accounts.payee.address,
    accounts.control.address,
  ]);
  claim(
    'the four roles are four different accounts',
    'captured run',
    distinct.size === 4,
    `${distinct.size} distinct`,
  );

  const issues = claims.filter((c) => !c.ok).map((c) => `${c.what}: ${c.detail}`);
  return {
    present: true,
    ok: issues.length === 0,
    issues,
    claims,
    evidence,
    receipt: r,
    accounts,
    index: null,
  };
}

const settlementAudit = await auditSettlement();
if (settlementAudit.present && !settlementAudit.ok) allOk = false;
console.log(
  `${settlementAudit.ok ? 'PASS' : 'FAIL'} x402 settlement (${settlementAudit.claims?.length ?? 0} claims)`,
);
for (const issue of settlementAudit.issues) console.log(`     x402: ${issue}`);

const badgeRows = results
  .map(({ agent, ok, check, pinIssues }) => {
    const c = check?.checks ?? {};
    return `| ${agent.name} | ${agent.tokenId} | \`${agent.badge}\` | ${ok ? 'yes' : 'no'} | ${c.hash_matches_on_chain ? 'yes' : 'no'} | ${c.owner_matches ? 'yes' : 'no'} | ${c.verification_present ? 'yes' : 'no'} | ${pinIssues.length === 0 ? 'yes' : 'no'} | [register](${agent.explorer.register}) | [pin](${agent.explorer.pin}) |`;
  })
  .join('\n');

const cardRows = results
  .map(
    ({ agent, servedSha }) =>
      `| ${agent.name} | ${agent.cardUrl} | \`${agent.cardSha256}\` | ${servedSha === agent.cardSha256 ? 'yes' : 'no'} |`,
  )
  .join('\n');

const failures = [
  ...results
    .filter(({ ok }) => !ok)
    .map(({ agent, error }) => `- ${agent.name}: ${error ?? 'one or more checks failed'}`),
  ...(binding.present && !binding.ok ? binding.issues.map((i) => `- CIS-8: ${i}`) : []),
].join('\n');

const passportRows = passport.present
  ? passport.rows
      .map(
        (r) =>
          `| ${r.slug} | ${config.passport.baseUrl}/agents/${r.slug} | ${r.page === '200' ? 'yes' : r.page} | [card](${r.cardUrl}) |`,
      )
      .join('\n')
  : '';

const passportSection = passport.present
  ? `
### Published pages

Each agent's card and working page are served from one static host, so the URL a
registry entry points at is a page a person can open:

Crew index: ${config.passport.baseUrl}/agents/index.json

| Agent | Page | Answers | Card |
|---|---|---|---|
${passportRows}

The page is presentation and the card is the artifact: the on-chain \`metadata_hash\`
commits to the card's bytes, and the index repeats the same hashes, so a reader can
compare all three instead of trusting one.
`
  : '';

const bindingRows = binding.present
  ? binding.rows
      .map(
        (r) =>
          `| ${r.name} | \`${r.namespace}\` | ${r.account} | ${r.resolvesTo} | ${r.ok ? 'yes' : 'no'} |`,
      )
      .join('\n')
  : '';

const bindingSection = binding.present
  ? `
## Cross-chain binding (CIS-8)

CIS-8 records a proven link between this Concordium account and an external key.
Penny binds its NEAR operator key, so the agent is findable by the address it
already uses on the other chain, and a counterparty can resolve that address to
this agent without trusting a website.

Binding: \`${binding.registration?.status ?? 'unknown'}\` in \`${config.cis8Binding.namespace}\`
([binding](${config.cis8Binding.explorer}))

| Agent | Namespace | Also answers to | Resolves to token | Matches |
|---|---|---|---|---|
${bindingRows}

\`owner_of_key\` must name the owner account above, and \`agent_by_external_reference\`
must return the agent's own token id. Both are read back from the contracts, so
the binding is proven rather than described.
`
  : '';

const claimRows = (settlementAudit.claims ?? [])
  .map((c) => `| ${c.what} | ${c.source} | ${c.ok ? '✔' : '✘'} ${c.detail} |`)
  .join('\n');

const b = settlementAudit.evidence?.balances;
const settle = settlementAudit.evidence?.settlement;
const refusal = settlementAudit.evidence?.refusal;
const settlementSection = settlementAudit.present
  ? `
## x402 settlement (agent payments)

A paying agent settled a real CCD payment against the badge-gated seller, and an
identical call from a funded account with no agent token was refused. This section
is regenerated by \`node scripts/concordium/verify.mjs\`, which re-reads the
settlement transaction and every account transaction cited below from the chain on
each run; the rows marked **chain now** were read microseconds before this file was
written, and the rows marked **captured run** come from
\`docs/x402-settlement-evidence.json\`.

| Claim | Read from | Result |
|---|---|---|
${claimRows}

### The settlement

\`GET /guard/review?topic=acme-ltd\` quoted ${settle?.amountAtomic} atomic CCD, the payer
signed a sponsored transfer to Guard's registry wallet, the facilitator verified and
sponsored it, and the seller answered **${settle?.httpStatus}** after finalisation:

[${settle?.transaction?.slice(0, 8)}](${settle?.explorer})

| Account | Before | After | Change |
|---|---|---|---|
| Payer (credential ${settle?.payerCredential}) | ${b?.before?.payer} | ${b?.afterSettlement?.payer} | ${b?.settlementDelta?.payer} |
| Guard's registry wallet | ${b?.before?.payee} | ${b?.afterSettlement?.payee} | ${b?.settlementDelta?.payee} |
| Sponsor (credential 0) | ${b?.before?.sponsor} | ${b?.afterSettlement?.sponsor} | ${b?.settlementDelta?.sponsor} |
| Unbadged control (credential 2) | ${b?.before?.control} | ${b?.afterSettlement?.control} | ${b?.settlementDelta?.control} |

Those four rows are balances read over gRPC around that one run, not a general
statement about the wallets: the same accounts have been paid and spent since, so
current balances differ. What a reader can re-derive at any time is the transaction
itself — that it moves exactly ${settle?.amountAtomic} atomic CCD to Guard's wallet, that its
sender is the payer, and that the sender's cost is zero.

The payer paid the price and nothing else; the sponsor paid the fee and nothing
else. That is the claim x402 makes about gas, and it is the one the chain records.

### The refusal

The same URL at the same price, called by credential 2 — same identity, funded, no
agent token — returned **${refusal.httpStatus}** \`{"error":"${refusal.response?.error}"}\` with no
settlement header and no transaction. All four balances were unchanged afterwards,
so the refusal cost nothing.

### What a buyer can check before paying

The seller publishes its own badge read, so the payee side is answerable without
trusting a page:

\`\`\`bash
curl -s http://localhost:4020/badge | jq '{valid, checkedAt, wallet: .subject.wallet, payTo}'
\`\`\`

\`valid\` is computed from Guard's registry entry and the served card bytes, \`checkedAt\`
says when, and \`wallet\` is the \`agentWallet\` the registry records — the address a
buyer is asked to pay. The seller's own gate reads badges through the same function
(\`readBadge\` in \`services/x402/src/registry.mjs\`), so both sides of the payment agree
about what a valid badge is.

Two limits, stated plainly. The payer and the sponsor are two credentials of one
identity, so this is not two unrelated parties transacting. And \`payTo\` is the
registry wallet as recorded, which today is Guard's owner account; the state behind
this proof holds no key for it, so the CCD that landed there is not movable by us.
`
  : '';

const proof = `# Concordium registration proof

Network: testnet (\`${config.chainId}\`)
Owner account: \`${config.ownerAccount}\`
Contracts: CIS-8004 \`<${config.contracts.cis8004.replace('.', ',')}>\`, CIS-8 \`<${config.contracts.cis8.replace('.', ',')}>\`
Checked: ${new Date().toISOString()} (badges, card hashes, CIS-8 binding, passport, x402 settlement)

## Badges

| Agent | Token | Badge | Verified | Card hash | Owner | Verification block | Pin evidence | Register | Pin |
|---|---|---|---|---|---|---|---|---|---|
${badgeRows}

## Card hashes

| Agent | Card URL | SHA-256 | Served bytes match |
|---|---|---|---|
${cardRows}
${passportSection}${bindingSection}${settlementSection}
## Verify it yourself

\`\`\`bash
# Replace <badge> with any badge above.
curl -s "https://agent-registry-mcp.concordium.com/v1/check-badge/<badge>?network=testnet" | jq .
\`\`\`

Every check above is computed from the registry MCP response and the served card bytes. The script does not trust the cards or the owner's local state. The cards are served by the passport host, which also publishes a crew index at
\`${config.passport?.baseUrl ?? ''}/agents/index.json\` and a page per agent at
\`${config.passport?.baseUrl ?? ''}/agents/<slug>\`; the script fetches the index and each page and
fails if the index disagrees with this config.

The **Pin evidence** column is an independent cross-check of the \`pinTx\` recorded in
\`config/concordium-agents.json\`: the script pulls the registry's own \`URIUpdated\`
event log for each token and asserts that the recorded transaction really is the
latest one, that the URI it carried is the configured \`cardUrl\`, and that the
SHA-256 it anchored is the configured \`cardSha256\`. A recorded hash can therefore
never drift from chain unnoticed.

## Hosting

Cards and passport pages are served from static hosting at
\`https://penny-passport.vercel.app\` (source: \`apps/engine/public-static\`,
regenerated with \`bun run concordium:export\`). That URL is the card's
\`agent_uri\` as anchored on chain, and the registry re-fetches it, so the host
has to keep serving these exact bytes for as long as the tokens are claimed. The
pin records what was published; it does not make a deployment permanent. A host
change therefore means rebuilding the cards with the new
\`CONCORDIUM_CARD_BASE_URL\`, re-pinning, and redeploying:

\`\`\`bash
CONCORDIUM_CARD_BASE_URL=https://penny-passport.vercel.app \\
  node scripts/concordium/build-cards.mjs penny guard invest mail
node scripts/concordium/register.mjs pin penny https://penny-passport.vercel.app/agents/penny/agent-card.json
# repeat pin for guard, invest, and mail
# the pin is what records the anchored URL and hash, so export after it:
node scripts/concordium/export-config.mjs
bun run concordium:export
# subshell: the deploy needs that working directory, the commands after it do not
(cd apps/engine/public-static && vercel --yes --prod)
# the proof re-reads the chain, so it runs last and records the evidence this run anchored
node scripts/concordium/verify.mjs
\`\`\`

${failures ? `## Failures\n\n${failures}\n` : ''}`;

writeFileSync(PROOF_FILE, proof);
console.log(`wrote ${PROOF_FILE} (${allOk ? 'all checks pass' : 'failures present'})`);
process.exitCode = allOk ? 0 : 1;
