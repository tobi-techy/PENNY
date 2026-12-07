# Penny on Concordium: accountability layer plan

Status: **plan plus a completed registration spike**. The four badges are live on testnet. The engine has a read-only `verify_agent` tool (off by default, `CONCORDIUM_VERIFY=on` turns it on) and public passport pages at `/agents`. The engine also verifies a Concordium ID age proof before it pays another agent (Verify and Access, §8.1): the challenge comes from the engine, the proof is made on the device with the payer's credential, and the verifier reads the commitments on chain, so the engine learns a range and never a birth date. Nothing pays without a proof that still stands. Approval-card facts are still open; Penny's operator NEAR key is bound through CIS-8 on testnet and reads back `Active` (§5.3). This document does not change `ARCHITECTURE.md` or `SECURITY.md`. If implementation would change either contract, propose that doc change first.

Hackathon: Concordium Trusted Agents (Encode Club), build window 19 Nov to 9 Dec 2026.
Decision: NEAR remains the money rail. Concordium is the identity and accountability rail.

## Spike result (13 Nov 2026)

The registration path is proven end to end on testnet.

Owner account: `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, created by a headless identity and funded with 20,000 test CCD from the faucet.

| Agent | Token | Badge | Card SHA-256 |
|---|---|---|---|
| Penny | 1169 | `JyP9Wd81dn3JwiAs6agks` | `3484d6ce155fac839e27dceaf9ff6e98f6df71ec6af5b1f1c2131dc245f25e44` |
| Guard | 1170 | `JyP9WeDVZoYEmqQfdWWtd` | `8414adfb9dc5c6e71e55f284a9690ac09e60e87160ee76522221cf32c2e41ffb` |
| Invest | 1171 | `JyP9WfJyVq3AbxeVcM9Sp` | `526367d2c3d51e52cdf6540acd8cc640780c3bd97fc4607aceb8e1cef1ea3497` |
| Mail | 1172 | `JyP9WgQTRrY6S5tFdiQi3` | `2832e329e65a1dbb584fd7792205cd70968e7d49f41d1218b6987430bc2f1dbe` |

Every badge returns `badge_valid: true` with zero issues, including `hash_matches_on_chain`, `owner_matches`, `verification_present`, and `verify_url_matches`. Cards are served from the permanent Vercel host `https://penny-passport.vercel.app` (re-pinned 16 Nov 2026; pin TXs in `CONCORDIUM_PROOF.md`). Public facts live in `config/concordium-agents.json`; the generated evidence is in `CONCORDIUM_PROOF.md`; the reproof command is `node scripts/concordium/verify.mjs`.

One caveat:

- The binding is done, so this is read back rather than assumed. On 28 Nov 2026 the registry returned `owner_of_key` for `near:testnet` key `be83f8c7…617a` as owner `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, `proof_scheme: solana-ed25519`, metadata `near_account = penny-tobi.testnet`, `status: Active`, `last_updated 2026-11-16T12:45:12Z`. `agent_by_external_reference` on `<12801,0>` with that key returned token `1169`, badge `JyP9Wd81dn3JwiAs6agks`, the Penny card URI, and `metadata_hash_hex 3484d6ce…`. What is still missing is the card side: the Agent Card does not carry the external reference (§5.3), so the lookup works from the registry outwards, not from a fetched card inwards.

## 1. What we are building

Register the four core Penny agents (Penny, Guard, Invest, Mail) as native CIS-8004 agents on Concordium testnet, each with:

- a public Agent Card whose bytes are pinned on-chain by SHA-256
- a Verified by Concordium badge that anyone can resolve without trusting Penny
- a passport page that shows what the badge proves and what it does not

Bind Penny's operator NEAR key through CIS-8 so the Concordium agent and the NEAR operator account are provably the same operator.

Add `verify_agent` to the engine so Penny and Guard can check a counterparty's badge inside the conversation, and put the result on the approval card the user already sees.

Nothing in the money path changes. No user key, user fund, or settlement step moves to Concordium.

## 2. Non-goals

- Do not migrate NEAR payments to Concordium.
- Do not rebuild Penny as a Concordium dApp.
- Do not build a parallel toy agent.
- Do not claim EU AI Act compliance or production regulatory readiness.
- Do not claim every built-in agent has its own funded NEAR account. The architecture specifies per-agent sub-accounts and engine-held keys; the current seeding path does not populate `bots.nearSubAccount`, so the CIS-8 binding uses the operator app key. If we run the per-agent bootstrap, update this document and the claim at the same time.
- Do not call the testnet identity a verified human. It is a testnet credential. Production uses a production ID provider.

## 3. Network facts

| Item | Testnet | Mainnet |
|---|---|---|
| CIS-8004 Agent Registry | `<12802,0>` | `<10082,0>` |
| CIS-8 External Key Registry | `<12801,0>` | `<10081,0>` |
| Chain id (CAIP-2) | `ccd:4221332d34e1694168c2a0c0b3fd0f27` | `ccd:9dd9ca4d19e9393877d2c44b70f89acb` |
| Explorer | `https://ccdexplorer.io/testnet` | `https://ccdexplorer.io` |
| Registry dashboard | `https://testnet-agent-registry.concordium.com/dashboard` | `https://agent-registry.concordium.com/dashboard` |
| Registry API | `https://agent-registry-api.testnet.concordium.com` | `https://agent-registry-api.mainnet.concordium.software` |

Testnet genesis hash: `4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796`.

Testnet module references, for independent verification:

- CIS-8004: `0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb`
- CIS-8: `3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd`

Testnet admin account for the canonical instances: `3whdieGHx43KKRwQYbC5pAUdmWZ61B7yreNRU9i36MtdCvajR8`.

Do not deploy our own registry instance. Use the canonical instances so the badges resolve in the public dashboard and the submission's explorer links point at real, shared infrastructure.

## 4. Badge mechanics

The badge string is the agent's CIS-2 token address, Base58Check encoded:

```
Base58Check(0x02 || ULEB128(contract_index) || ULEB128(subindex) || 8-byte LE token_id)
```

Example shape: `JyP9YQ12p23Tk9iFqSYa8` for `<12802,0>` token 1007.

Verification is trustless:

1. Parse the badge to the contract and token id.
2. Confirm the contract implements CIS-8004.
3. `agent_of(token_id)` returns a record with `status = "Active"`.
4. Fetch `agent_uri`, SHA-256 the **served bytes**, compare to the on-chain `metadata_hash`.
5. Optionally check the CIS-8 key binding.

The Agent Card carries the badge as an A2A extension:

```json
{
  "capabilities": {
    "extensions": [
      {
        "uri": "https://docs.concordium.com/a2a-extensions/concordium-badge/v1",
        "required": false,
        "params": {
          "tokenAddress": "<badge>",
          "owner": { "account": "ccd:<chain>:<account>" },
          "contracts": { "cis8004": "12802.0", "cis8": "12801.0" },
          "verify": "https://agent-registry-mcp.concordium.com/v1/check-badge/<badge>",
          "verification": {
            "service": "concordium-agent-registry",
            "verifyUrl": "https://agent-registry-mcp.concordium.com/v1/check-badge/<badge>",
            "mcp": "https://agent-registry-mcp.concordium.com/mcp",
            "docs": "https://docs.concordium.com/"
          }
        }
      }
    ]
  },
  "registrations": [
    { "agentId": "<token_id>", "agentRegistry": "ccd:<chain>:12802.0" }
  ]
}
```

The `verification` block is required for `verification_present: true` in `check_badge`. Cards without it can still be `badge_valid`, but the submission should show both true. Include it.

## 5. Registration runbook

The official registry UI currently generates a random `metadata_hash` instead of hashing the card at the metadata URL. Registering a real card through the UI therefore pins a hash that will not match `hash_matches_on_chain`. Use the MCP builders and a script, and verify the result. See section 12.

### 5.1 One-time owner account

Create a testnet owner account with a headless identity flow, or import a seed from a browser wallet. The script owns the seed locally; the seed never enters the engine runtime, the repo, or a card.

1. Generate or load a 24-word seed.
2. Derive the Concordium account key with `@concordium/web-sdk` (`ConcordiumHdWallet.fromHex(seed, 'Testnet')`).
3. Issue a testnet identity through the wallet proxy v0 flow, deploy the initial credential, and wait for finalization.
4. Fund the account from the testnet faucet (`PUT https://wallet-proxy.testnet.concordium.com/v0/testnetGTUDrop/<address>`). The faucet gives 20,000 CCD, far more than four registrations and pins need.
5. Write the account address and seed to a gitignored state file with mode `0600`.

If headless identity issuance is unavailable or flaky, fall back to exporting a seed from the browser wallet. Do not fall back to UI registration for a card with a real hash.

### 5.2 Per-agent registration

For each agent, in order: Penny, Guard, Invest, Mail.

1. `build_register` with `network`, `sender`, `agent_uri: null`, `metadata_hash_hex: null`, `initial_metadata: []`.
2. Sign and submit. Wait for finalization. Record the transaction hash.
3. Resolve the new token id from the indexer (`/agents?owner=<account>`) or from the register transaction events (`fe|f0|f5` followed by the 8-byte little-endian token id).
4. Compute the badge string from `<12802,0>` and the token id.
5. `build_agent_card` with the token id, name, description, skills, owner account, and card URL. The result includes the badge extension and a `metadata_hash_hex`.
6. Post-process deterministically: add `type`, `image`, `active: true`, `x402Support: false`, `documentationUrl`. Do not add timestamps or random values.
7. Write the exact UTF-8 bytes to `agents/<slug>/agent-card.json`. Compute SHA-256 locally. This is the hash that must be pinned.
8. Host the file. The permanent host is the static export at `https://penny-passport.vercel.app/agents/<slug>/agent-card.json` (regenerated with `bun run concordium:export` and deployed from `apps/engine/public-static`). The engine also serves the same bytes at `/agents/<slug>/agent-card.json`.
9. Fetch the hosted URL and confirm the served SHA-256 equals the local hash. Do not pin a hash you have not seen served.
10. `build_set_agent_uri` with the token id, `agent_uri`, `metadata_hash_hex`, and sender. The web-sdk `setAgentURI` parameter uses the double-nested newtype shape `{ Some: [[...32 bytes]] }`. Sign, submit, wait.
11. `check-badge` on the badge. Require `badge_valid`, `status_active`, `hash_matches_on_chain`, `owner_matches`, `extension_conformant`, `contracts_match`, and `verification_present`.
12. Append the public facts to `config/concordium-agents.json`: slug, name, token id, badge, owner account, card URL, card SHA-256, register tx, pin tx, network, timestamps.

The script is idempotent. It reads the state file first, skips an agent whose card hash and badge already verify, and only re-pins when the card bytes change. Re-pinning is a new transaction; never re-register an agent to change its card.

### 5.3 Penny CIS-8 binding, operator NEAR key

**Done on testnet, 16 Nov 2026.** Bound key: `ed25519` `be83f8c7d7f23b657053d1a17d69f302a0584beaf87bb30bc6f57e3cf629617a`, which controls the NEAR testnet account `penny-tobi.testnet` (full access, verified through the NEAR indexer rather than assumed).

Binding transaction: [`aece7c75…580d`](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d).
Attached to Penny's agent token: [`8905307…c62c`](https://ccdexplorer.io/testnet/transaction/890530761e1b1194a37f71f27b8f4f3fec60dce2a5ab6f0412bde8a35c31c62c).

**What was bound, precisely.** This is the *relayer* operator key, not the app key and not a user key. The relayer is the account Penny's backend operates to submit signed delegate actions, so it is the address Penny genuinely appears as on NEAR. The metadata field `near_account = penny-tobi.testnet` records that on chain. Do not describe this as the user's wallet; it is the operator's.

Procedure, as executed:

1. Derive the ed25519 public key from the operator key locally. The private key never leaves the machine and is never written to a file.
2. `build_cis8_canonical_bytes` with `network=testnet`, `concordium_account=<owner>`, `external_namespace=near:testnet`, `external_key_namespace=near:testnet`, `external_key_type=ed25519`, `external_public_key_hex=<32-byte hex>`, `proof_scheme=solana-ed25519`. Produces 195 bytes.
3. Sign those bytes with the NEAR ed25519 key. The signature is 64 bytes.
4. `node scripts/concordium/register.mjs cis8 --namespace near:testnet --pubkey <hex> --sig <hex> --near-account penny-tobi.testnet`. Builds and submits `CIS-8.registerExternalKey`.
5. `node scripts/concordium/register.mjs extref --slug penny --namespace near:testnet --pubkey <hex>`. Builds and submits `CIS-8004.setExternalReference`.
6. `node scripts/concordium/export-config.mjs` records the binding in `config/concordium-agents.json`.
7. `node scripts/concordium/verify.mjs` reads both back from the contracts.

The scripts take only the **public key and the signature**. They never receive the NEAR private key, so a compromised working copy cannot sign as the operator.

Use `near:testnet` while the engine runs NEAR testnet. Production changes to `near:mainnet` and re-binds the production operator key. The registry chain catalogue lists `near:mainnet` with key type `ed25519` and proof scheme `solana-ed25519`; NEAR is a first-class ecosystem there, not a workaround.

Only Penny carries the external reference. Binding all four agents to one key would make `agent_by_external_reference` ambiguous, and the lookup is the whole point.

**Not yet done:** the Agent Card does not yet carry the external reference. Editing a card changes its bytes and therefore its pinned hash, so card changes are batched into a single re-pin once the x402 endpoint exists (see `docs/CONCORDIUM-AGENT-PAYMENTS.md`).

## 6. Engine integration

Package: `packages/concordium`.

Implemented:

- `client.ts`: typed REST client for `check-badge`, `verify-agent-card`, `get-badge-JSON`. 5 second timeout, one retry on 429 with `Retry-After`, 60 second in-memory cache, injected fetch and clock for tests.
- `schemas.ts`: zod response schemas, strict enough to reject a wrong shape and loose enough for new fields.
- `verdict.ts`: `verified | invalid | revoked | unknown | unavailable`.
- Tests: 15 tests covering mapping, each verdict, 404, 500 retry, 429 retry, cache expiry, timeout, malformed JSON, and wrong shape.
- Engine: `verify_agent` in `apps/engine/src/brain/tools.ts`, risk `read`, input `{ badge?, account? }`. Wired through `ToolContext.concordium`, enabled by `CONCORDIUM_VERIFY=on`, and added to Penny and Guard. Returns the verdict plus owner, status, card URL, checks and issues; `unavailable` on a registry error. 5 engine tests.
- Passport routes: `GET /agents`, `GET /agents/:slug`, `GET /agents/:slug/agent-card.json`, `GET /agents/:slug/card.png`, `GET /.well-known/agent-card.json`. The card route serves the pinned bytes verbatim and returns 503 if the file no longer hashes to the pinned value, so the page can never disagree with the chain. 10 tests, including one through the mounted engine.

Planned:

- `card.ts`: deterministic Agent Card builder, skills map, canonical JSON, SHA-256.
- Approval-card facts, `concordium_checks`.

Engine surface:

- `verify_agent` tool: input `{ badge?, account? }`, one required. Risk `read`. No Face ID. Done for Penny and Guard. It never moves money.
- Policy: `verify_agent: false` in `APPROVAL_POLICY` (`apps/engine/src/cards/policy.ts`). Done.
- Tool behavior: if the MCP is unavailable, return `unavailable` and say so. Never say "verified" without a check. Done.
- Passport pages: done, `apps/engine/src/passport/routes.ts`. Same-origin stylesheet at `/agents/passport.css` rather than inline CSS, because the strict CSP has no `unsafe-inline`. Their own header policy in `http/security.ts` (`isPassportPath`, `passportHeaders`) so `default-src 'none'` does not block the stylesheet.
- Card facts: when a counterparty badge is supplied, add `{ label: "Accountability", value: "verified by concordium · <badge>" }` to `approval.facts`. Do not add the badge to `IntentPlan`; `planHash` and the test vectors stay unchanged.
- Pay gate: the approve press on a quote card is the only path that moves CCD without Face ID, and it now runs a plan (`apps/engine/src/x402/plan.ts`) rather than a URL: payee, atomic amount, asset, network, the badge that stood behind the payee, and a ten-minute expiry, all required by a strict schema. Before the payer child starts, the engine reads the payee's account from the registry again. That read is four states — `valid`, `invalid`, `unknown`, or `unavailable` — and carries one clause of why. It is the only badge gate on the money path: `services/x402/src/pay.mjs` has no payee gate of its own, printing `paying as` for the payer's own account and nothing about the payee. For the same reason the engine can stop a payment whose payee changed before the child starts, but it cannot prove after settlement that the transfer went to the account the card named — the card shows the hash the payer handed back, which is a receipt and not a payee proof. Anything but `valid` stops the payment, and the card names the agent, the reason, the read time and `Paid: nothing`. A check that could not run at all — the registry not answering, the seller not confirming its payee — is not a verdict on anybody, so it leaves the card pressable with the reason and `couldn't check, nothing moved. press again` instead of burning it. The press also asks the seller which account it wants paid now, through the same quote reader the card was drawn from, and a quote that names a different account stops the payment. A card that asks for more than `X402_MAX_CCD` is refused with the ceiling named in CCD, and the payable card shows that ceiling as `Most I can send <n> CCD per payment` before the press. A quote drawn for an account with no valid badge carries no pay button at all. Nothing is spent at quote time. 39 engine tests in `apps/engine/test/concordium-trust.test.ts`, and the settling press in `apps/engine/scripts/x402-live-press.ts`.
- `concordium_checks` table, phase 2: append-only log of subject, badge, network, verdict, checks, owner, card URL, checked at. No migration in phase 1. `approval_events` already records the approval side.

Environment additions, all optional with safe defaults so the engine still boots without them:

```
CONCORDIUM_VERIFY=off            # on for the testnet demo
CONCORDIUM_MCP_URL=https://agent-registry-mcp.concordium.com
CONCORDIUM_NETWORK=testnet
```

The owner seed and NEAR private key are ops-script only. They are not read by the engine.

### Payside environment: the contract, in full

Two sets of names meet at the approve press and they are not interchangeable. The engine reads plain
`X402_*` (plus `DRY_RUN` and `CONCORDIUM_NETWORK`); the Node child it spawns reads `PENNY_X402_*` (plus
`PENNY_CONCORDIUM_SEED`). Setting the child's names on the engine does nothing, and setting the engine's
names on the child does nothing. The authoritative list is `PAYER_ENV` in
`apps/engine/src/x402/payer.ts`, the child's environment is built from it, and
`apps/engine/test/x402-payer.test.ts` fails if either half drifts. Every row is optional in the sense
that the engine still boots; all of them must be right before a press can pay.

| Engine reads | Child receives | Default when unset | A press shows instead of paying |
| --- | --- | --- | --- |
| `X402_PAY` | — (build switch) | `0` | `paying another agent needs X402_PAY=1 on this build` |
| `DRY_RUN` | — (build switch) | `1` | `paying another agent needs DRY_RUN=0 on this build` |
| `CONCORDIUM_NETWORK` | `PENNY_X402_NETWORK` | `testnet` | `paying another agent runs on testnet only…` |
| `X402_PAYER_SEED_PATH` | `PENNY_CONCORDIUM_SEED` | none | `…needs X402_PAYER_SEED_PATH set, at a file that exists` |
| `X402_PAYER_ACCOUNT` | `PENNY_X402_PAYER` | absent → the child's `config.ownerAccount` | the child checks this name against the key the credential derives and refuses a mismatch before signing, naming the account, and the credential that controls it when one of the first eight credentials on the seed does |
| `X402_PAYER_CREDENTIAL` | `PENNY_X402_PAYER_CREDENTIAL` | `0` | `paying another agent needs X402_PAYER_CREDENTIAL set to a credential index, and "one" is not one` for a value that is not a number. Any index crosses to the child, whose `loadSigner` derives the key at `PENNY_X402_PAYER_CREDENTIAL`, so credential 1 signs as the payer `4NmiXh…` and credential 0 signs as the sponsor; a credential with no account behind it is refused by the child with `credential N has no known account`, shown on the card as a refusal rather than an unknown outcome |
| `X402_MAX_CCD` | `PENNY_X402_MAX_PER_PAYMENT` | `0.05` | `…needs X402_MAX_CCD set to a positive amount`, or `over the … CCD ceiling` |
| `X402_PAY_SCRIPT` | — (the script to run) | `services/x402/src/pay.mjs` | `…needs the payer script at X402_PAY_SCRIPT, which is not there` |

`PENNY_X402_MAX_PER_PAYMENT` is the amount on the card, not `X402_MAX_CCD`: the card is the
authorisation, so `X402_MAX_CCD` only bounds what any card may ask for. The child also inherits `PATH`,
`HOME`, `NODE_OPTIONS` and `NODE_EXTRA_CA_CERTS` unchanged, and nothing else — in particular no
`SPECTRUM_*` secret and no other `PENNY_*` value. For the demo, `X402_MAX_CCD` has to be at least `0.5`,
because that is what the seller quotes.

## 7. Agent Cards and passport pages

Each card is one document valid as an ERC-8004 registration file and an A2A v1 Agent Card. Required fields:

- `type`: `https://eips.ethereum.org/EIPS/eip-8004#registration-v1`
- `name`, `description`, `image`, `active`, `x402Support: false`
- `services`: only real endpoints. Omit if there is no public service.
- `skills`: product-level, stable ids. No internal prompts, no soul text, no user data.
- `registrations`: token id and `ccd:<chain>:12802.0`
- `capabilities.extensions`: the Concordium badge extension with the `verification` block

Suggested skills:

| Agent | Skills |
|---|---|
| Penny | send money, check balances, split a bill, remember a preference, route to the crew |
| Guard | check a spend against policy, explain a block, recall past decisions |
| Invest | quote a swap, invest, review a portfolio, sell |
| Mail | read mail, draft a reply, send a draft |

Every skill id must map to a real tool or a real product capability before the card is published. Add a test for that mapping.

Passport page content:

- agent name, role, one-line description
- badge string, owner account, network, status
- "Check this badge" link to the MCP `verifyUrl`
- "Agent Card" link to the pinned bytes
- CCDExplorer link for the registration and pin transactions
- skills list
- a box titled "What this proves" and one titled "What this does not prove"

"What this proves": a Concordium account owns this agent, the agent is active, the card served at this URL hashes to the on-chain record, and the badge was issued by the canonical registry.

"What this does not prove": that the agent is honest, that its output is correct, that a testnet identity is a real person, or that the agent complies with the EU AI Act.

Do not use the official Concordium logomark unless the brand asset is cleared for this use. Text plus a link is enough.

## 8. Verification flow in the conversation

Demo flow:

1. User: "check amara's agent before I pay her."
2. Penny calls `verify_agent` with the badge or card URL.
3. Penny replies with the verdict and the evidence: owner, active, card hash matches, checked just now.
4. If the verdict is `invalid` or `revoked`, Penny says so and does not offer to send.
5. If the verdict is `unavailable`, Penny says it could not check and links the raw `verifyUrl`.

Phase 1 is informational. Phase 2, if time: when a badge is explicitly claimed for a counterparty, block an approval on `invalid` or `revoked`, and warn but allow on `unavailable`. The badge is not a security control for the user's funds; the NEAR recipient and Face ID still are.

### 8.1 Proving you are over 18, before any peer payment

Paying another agent is the one thing in Penny a stranger's identity decides, so it is behind a Verify and Access step: the person proves with their Concordium ID that they are over 18, and the engine learns nothing else about them. Three steps, two of them signed by the device:

1. `POST /v1/me/age/challenge` `{accountId, timestamp, did, signature}`. The device signs `penny-age:challenge:v1:<accountId>:<did>:<timestamp>`. The engine draws 32 random bytes, computes `upper` from `AGE_MIN` and its own clock, stores the challenge against the user and that DID for ten minutes, and answers `{challenge, minAge, network, upper, request, expiresAt}` where `request` is the `AgeProofRequest` the verifier expects.
2. The device builds the proof with the SDK's `createWeb3IdProof`: the commitment statement is `dob in [AGE_FLOOR, upper]` on the DID's credential, and the proof reveals the range, not the date. The credential secret never leaves the device.
3. `POST /v1/me/age/verify` `{accountId, timestamp, signature, challenge, presentation}`, signed over `penny-age:verify:v1:<accountId>:<challenge>:<timestamp>`. The engine claims the challenge, spawns `services/x402/src/age-verify.mjs` on Node — Bun cannot load `@concordium/web-sdk` 12 — and writes a row only on `ok: true`. `validUntil` is 30 days from the proof, read from `AGE_PROOF_TTL_MS`.

What the engine holds afterwards is `{did, credId, account, range, minAge, network, validUntil}`. No attribute value, no date of birth, no seed, nothing an attestation could be replayed from. The proof is checked against the commitments the credential published on chain, not against a field the device sends, so a self-signed credential with no issuance behind it fails.

The press reads `age_proofs` at press time rather than trusting the card, so a card drawn before a proof verified cannot pass on a later proof, and a proof that ran out between drawing and pressing is refused with `your proof that you are over 18 has run out`. The refusal keeps the card pressable: proving the age again and pressing once more is the whole retry. Absent a proof the gate refuses every peer payment, and the sentence names the step rather than the cause, because the verifier does not know the cause either.

Fail-closed, and only on testnet: a verifier that cannot start, times out after 120 seconds, exits without a line, or answers for another DID, another bound, another age, or another network is a refusal, and the reason lands in the log without an attribute value. A build on mainnet refuses the step by name instead of pretending. The engine compares `upper` with the bound it stored and refuses a mismatch, which is what a year rollover between minting and verifying looks like.

The iOS half is `ios/PennyKit/Sources/PennyCore/AgeProof.swift`: the two signed messages, a strict challenge parse, an `AgeProver` seam the app fills with `createWeb3IdProof`, and a validator that refuses a presentation answering another challenge or a DID on another network. **It has never been compiled**, because this machine has no Swift toolchain and no Concordium SDK adapter for `ios/`; the wire shape is pinned by `services/x402/test/age-proof.mjs` and the six schema tests in `packages/shared/test/schemas.test.ts`, and the device build, the Face ID prompt and the proof itself are unproven until someone builds it on a Mac.

## 9. Privacy and security boundaries

- No user key, seed, or private key goes to Concordium, the MCP service, logs, or a card.
- The owner seed lives in a local gitignored file with mode `0600`. The engine never reads it.
- The Agent Card contains only public product facts: name, role, skills, owner account, badge, links. No user names, handles, balances, messages, or memories.
- The passport page is public and contains no PII.
- `verify_agent` is read-only. It cannot move money, change permissions, or write to the registry.
- The MCP service holds no keys. All builder calls return sign-ready payloads that the ops script signs locally.
- Logs record badge, verdict, latency, and error code. Never the full response body at info, never a signature, never a seed.
- Do not pin a card containing a timestamp, a random nonce, or a build id. The hash must be reproducible.

## 10. Demo script, 3 minutes

Current as of 28 Nov 2026. Beats marked **[built]** are demonstrated, not described. The x402 beat is **[built]** with one qualifier stated in the row itself: the press that settled it was driven through the engine's own test harness, not from a message arriving on a phone. `docs/IMESSAGE-DEMO-PREFLIGHT.md` is the run that closes that gap on the demo Mac, and until it has run the message-to-press segment is unexercised.

| Time | Beat |
|---|---|
| 0:00–0:10 | Penny is a crew in iMessage that already moves money. The missing piece is proof of who is accountable. |
| 0:10–0:35 | **[built]** Text: "send $25 to amara.testnet for the tap fix." Penny routes, Guard checks limits, the card appears. |
| 0:35–0:55 | **[built]** Face ID. The card flips to Sent. Show the NearBlocks testnet receipt. The key never left the phone. |
| 0:55–1:20 | **[built]** Text: "who's behind you?" Penny sends `https://penny-passport.vercel.app/agents/penny`. Show the badge, owner, card hash, and the pin link. |
| 1:20–1:45 | **[built]** Hit the registry directly: `check-badge` returns `badge_valid: true`, `owner_matches`, `hash_matches_on_chain`, `verification_present`. Then re-fetch the card and hash the served bytes to prove they match the pin. |
| 1:45–2:05 | **[built]** Text: "check amara's agent before I pay her." `verify_agent` answers in the thread with a verdict and evidence. |
| 2:05–2:30 | **[built]** CIS-8. Open `penny-passport.vercel.app/agents/penny` and point at "Also answers to penny-tobi.testnet". The NEAR address resolves to token 1169 — no website required to believe it. |
| 2:30–2:50 | **[built]** x402. `curl` the paid endpoint: 402 with a price, `payTo` taken from Guard's on-chain wallet. Retry as an agent with no badge and show it refused *before* being charged. Then press the quote card in the thread and show the hash that lands on the card: [`2f264730…`](https://ccdexplorer.io/testnet/transaction/2f264730649000c47cc44fc2b768cf6d65ef399ab55dcf0cfc28de3b8976728f) is a finalized testnet transfer of 0.5 CCD from the payer `4NmiXhD…` to Guard `3ewJGpdg…` with the fee sponsored by the facilitator, settled on 28 Nov 2026. Retry the no-badge part against a seller that is down, and say why nothing moved. Two qualifiers: the press re-reads the payee's badge and the seller's `payTo` before it starts the payer and reports only the hash the payer hands back, and that press was driven from `apps/engine/scripts/x402-live-press.ts` — real quote, real registry read, real payer, real transfer, pressed through the real card route, with the engine's in-memory message transport standing in for the thread — so the segment from an arriving iMessage to that press has never run outside that script. `docs/IMESSAGE-DEMO-PREFLIGHT.md` is the procedure that exercises it on the demo Mac, dry-run first; rerunning the settling run itself needs the payer seed and the funded credential on whichever machine runs it. The press is not behind Face ID yet — the typed approval rail is the open follow-up (§11). |
| 2:50–3:00 | Architecture: NEAR is the money rail, Concordium is the accountability rail. One owner, four agents. |

Rules for recording: do not rely on live model latency for the money card; pre-warm the conversation and keep prompts short. Record a backup take. Never show a terminal containing a seed, key, or `.env`. The full checklist — env block, what each line renders, the CCD-free dry run, and the recovery for each way a take can fail — is `docs/IMESSAGE-DEMO-PREFLIGHT.md`.

## 11. Path to production paragraph

Penny already runs a multi-agent crew in iMessage with non-custodial NEAR accounts, Face ID approvals, Guard spending limits, and TEE-attested inference. This build adds Concordium as the accountability rail: four core agents are registered in CIS-8004 on testnet, each with a public Agent Card whose bytes are pinned on chain and a Verified by Concordium badge any counterparty can resolve directly, over MCP, or from an HTTPS URL. Penny's NEAR operator key is bound through CIS-8, so the address it already uses resolves back to token 1169 without trusting a web page. An x402 payment path is built through to settlement: a self-hosted facilitator that sponsors the fee, a seller whose `payTo` comes from the registry rather than a constant, and a gate that refuses buyers without a badge before charging them. It has settled seventeen times on testnet as of 3 December 2026, every one a 0.5 CCD transfer from the payer account with the sender's cost `0` and the fee sponsored, by two paths: `d46d701a352034c9ce6c0c094357b313ac185a605d694b8bb50130876508f837` from `services/x402/src/pay.mjs` called directly, and `2f264730649000c47cc44fc2b768cf6d65ef399ab55dcf0cfc28de3b8976728f` from the engine's own approve press, the press repeated from the merged tree as `34f9dbafe6a6c6330a2003b03400659cf982ed458672783560e9a13fcb7a443c`, and `e5f859e608004896bdf6800eedf1c62a07aee07f85db842c27e52138dd70d213` from the same press on `main` at `cfdee004`. The count is read from the payer's own history and grows with every press, so it is dated to the moment it was read. Four is a record count, not a chain count: `docs/x402-settlement-evidence.json` holds those four records under `settlement`, `guardPress`, `mergedPress` and `mainPress`, and #45 adds a fifth, `rehearsalPress`, the seventeenth transfer, settled in block `51617043` ([`35efb1a5…`](https://ccdexplorer.io/testnet/transaction/35efb1a55b33a8cbaef5794db0ad74b8265fd6049657ee8df941e7a52e6b038c)) as a rehearsal of the filmed beat, which this page does not cite. The press does not yet sit behind Face ID, which is the one gap in that path.

Production means one mainnet owner account created with a production Concordium identity provider — the testnet credential here is a test artefact and is described as one — the same cards pinned to `<10082,0>`, the key binding on `<10081,0>`, and owner key material moved from a local `0600` file into a managed signer with rotation. Today's registration scripts are the opposite of a signatures-only flow: `scripts/concordium/register.mjs` reads the owner seed from disk, derives the signing key from it in-process, and submits signed transactions itself, so the seed and the signing flow share a machine. Moving the owner key into a managed signer that hands back only signatures is a requirement of the mainnet path, not a property of this build. Badge checks sit inside a payment path, so the resolver must be monitored and must fail closed; that policy is implemented and needs alerting. The three-account path exists on testnet and has settled seventeen times as of 3 December 2026; closing it for production means the same press behind a typed Face ID approval rather than the card token, and a counterparty that is not us — the buyer in every settlement is our own second credential. NEAR remains the settlement rail for user money and no user funds or keys move to Concordium. We do not claim EU AI Act compliance: the append-only approval and Guard records are designed to support Article 12 record-keeping, and we will map them with counsel before making that claim.

## 12. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Registry UI pins a random metadata hash | Do not register cards through the UI. Use the MCP builders and the script. If a UI demo is required, set the hidden `metadataHashHex` to the real SHA-256 before Sign and Register. |
| Headless identity issuance fails | Fall back to a browser wallet seed. Keep the script as the only registration path. Ask at Workshop 6 or office hours for the recommended programmatic flow. |
| Card hash mismatch after hosting | Fetch the served bytes and hash them. Pin only the hash you observed. Re-run `verify_agent_card` after pinning. |
| MCP rate limits or downtime | 5 second timeout, one retry on 429, 60 second cache, `unavailable` verdict. The passport page shows the raw verify link when the check fails. |
| Indexer `/cis8/keys` returns a blank record | Do not depend on it. Use `owner_of_key`, `agent_by_external_reference`, and the canonical bytes builder. |
| Testnet reset | Keep the seed and state file. Re-registration is four registrations and four pins, minutes of work. Do not delete the state file. |
| Token id resolution | Prefer the indexer owner query. Fall back to register transaction events. Record the token id in the state file immediately. |
| Card hosting is not production-grade | GitHub raw is the hackathon URI. The engine `/agents` route is the production path. Both serve the same bytes. |
| Overclaiming | The passport page states what the badge proves and does not prove. The submission says testnet identity is a test credential. |

## 13. Timeline

| Dates | Work |
|---|---|
| 13 to 18 Nov | Registration spike: owner account, Penny registration, card hosting, pin, one clean `badge_valid: true`. |
| 19 to 25 Nov | `packages/concordium`, `verify_agent`, passport pages, tests. Register Guard, Invest, Mail. Checkpoint 1 on 22 Nov. |
| 26 Nov to 2 Dec | Badge facts on approval cards, `concordium_checks` if time, demo script, backup recording. |
| 3 to 9 Dec | `CONCORDIUM_PROOF.md`, submission text, production paragraph, buffer. Submit early. |

## 14. Definition of done

- Four agents registered on canonical testnet `<12802,0>`.
- Four badges return `badge_valid: true`, `status_active: true`, `hash_matches_on_chain: true`, `owner_matches: true`, `verification_present: true`.
- Four Agent Cards publicly resolvable and byte-identical to the on-chain hash.
- Penny's operator NEAR key bound through CIS-8 and resolvable back to Penny.
- `verify_agent` works in the iMessage thread and returns a verdict with evidence.
- The existing Penny money flow is unchanged: Guard, Face ID, NEP-366, relayer, NearBlocks receipt.
- `CONCORDIUM_PROOF.md` lists every badge, card hash, owner, and transaction link.
- The submission states which Concordium components are used and includes the production paragraph.
- No secrets, user data, or private keys in the repo, the cards, or the logs.
