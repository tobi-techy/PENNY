# Penny — paste-ready answers for the submission form

Answers for the Concordium Trusted Agents Hackathon entry form, in the form's field order, written to be pasted into a web form without editing. The long-form read with the full evidence table is [`SUBMISSION.md`](SUBMISSION.md).

Everything factual below was re-fetched or read from code on **28 November 2026**. Section 4 of the long read shows what each check returned. Where something is implemented but not yet exercised, it says so in the answer rather than in a footnote.

## Paste this first

For any field with a tight limit — 60 words:

> Penny is a money crew of four agents in iMessage. We registered them in Concordium's CIS-8004 Agent Registry, pinned each Agent Card's bytes on chain, and bound the operator's NEAR account through CIS-8 — so any counterparty can check who is accountable for the agent asking to be paid, and a badge-gated x402 seller refuses the rest.

## 1. Project Description

Penny is a money assistant that lives in an iMessage thread. You text an ask — split a bill, pay a plumber, check what a subscription costs — and a crew of four specialist agents turns it into a typed plan. Guard applies spending limits, and money moves only after Face ID on the user's iPhone signs a NEAR delegate action. The user's key never leaves the device and Penny never takes custody.

That design has one hole: any agent can claim to act for a person, and a service being paid has no way to check whether an accountable operator stands behind the agent in front of it. This build answers that question on Concordium, without moving Penny's money onto Concordium.

We registered all four agents in the CIS-8004 Agent Registry (contract `<12802,0>`, tokens 1169–1172) from a single owner account, and each agent has a public Agent Card whose bytes are hashed and pinned on chain. Every card resolves to a Verified by Concordium badge that a stranger can check without trusting our website. Through CIS-8 (`<12801,0>`) we bound the operator's NEAR account to Penny's token, so the agent on Concordium and the agent on NEAR are provably the same operator. A public passport at `penny-passport.vercel.app` serves those pinned bytes or refuses to serve anything that does not match.

Inside the conversation, Penny gained two read-only tools: `verify_agent` checks a counterparty's badge before Penny pays them, and `quote_agent_service` performs a real x402 handshake to ask a peer what it charges. The seller side is the interesting half: our x402 endpoint on Concordium checks the buyer's badge before it takes money and fails closed when the registry is unreachable, so a registry outage degrades to refusal rather than to assumed trust. Settlement is honest about its state: the 402 exchange, the badge refusal and the spend cap are observed against a running seller, and no agent-to-agent payment has settled yet.

Judge it in three commands:

```bash
curl -s https://penny-passport.vercel.app/agents/penny/agent-card.json | sha256sum   # 3484d6ce…5f25e44
curl -s "https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Wd81dn3JwiAs6agks?network=testnet"
open https://penny-passport.vercel.app
```

The hash from the first command is the `cardSha256` anchored on chain for token 1169.

## 2. Link to Code

```
https://github.com/tobi-techy/PENNY
```

Public, confirmed. The repository's default branch is `main`.

**The Concordium work is not on `main` yet.** It is on `droid/add-concordium`, open as [PR #26](https://github.com/tobi-techy/PENNY/pull/26) against `main` — 15 commits and 54 files ahead of `main`, including `packages/concordium`, `apps/engine/src/passport/`, `scripts/concordium/` and `services/x402/`. The documentation rewrite and the demo run sheet are in [PR #27](https://github.com/tobi-techy/PENNY/pull/27), which targets that branch.

## 3. Link to Demo Video

<!-- DEMO-VIDEO-SLOT: Tobi records and hosts this. Replace the pending line with the URL, then delete this note. -->

> **Demo video — awaiting recording.**
>
> - URL: _pending_
> - Length: 2:50 target, 3:00 hard cap
> - Recorded from: the run sheet in [`DEMO.md`](DEMO.md)

The run sheet is six beats in order: a badge verified live, `verify_agent` answering inside iMessage, an unbadged buyer refused, a badged buyer paying, the passport pages as the proof surface, and the honest statement of what settlement does not yet show. Beat 4 opens with a gate — no settled transaction at recording time means the beat is cut, never simulated.

## 4. Testnet link

**Primary:**

```
https://ccdexplorer.io/testnet/transaction/6336cd403b406d1f2026d75bb619a5f167cbd1345318d4c64dc3d879c222b38b
```

The transaction that created agent 1169: a CIS-8004 `register_agent` call on contract `<12802,0>` from owner account `3ewJ…dpujfT`, with Penny's card URI and card hash in the parameter. Follow the contract or the account from there and the other three agents are in the same place.

**Alternates:**

| Link | What the judge sees |
| --- | --- |
| [`ccdexplorer.io/testnet/account/3ewJ…dpujfT`](https://ccdexplorer.io/testnet/account/3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT) | The owner account with all ten transactions in order: four registrations, four card pins, the two CIS-8 key-binding calls |
| [`ccdexplorer.io/testnet/transaction/aece7c75…e1580d`](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d) | The CIS-8 `registerExternalKey` call that binds the operator's NEAR key to the owner account — `near_account = penny-tobi.testnet` |
| [`testnet.ccdscan.io/?dentity=account&daddress=3ewJ…dpujfT`](https://testnet.ccdscan.io/?dentity=account&daddress=3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT) | The same account on CCDScan, if you prefer that explorer |

Both explorers render client-side, so their pages return `200` even for a token id or transaction hash that does not exist. The hashes above come from the registry's own records and from `CONCORDIUM_PROOF.md`, not from a page that loaded.

## 5. Which Concordium components does your project use?

Six of the eight are ticked, and the reasons matter more than the ticks. The two boxes we could have argued for are left unticked because neither the code nor the chain supports them.

| Component | Use it? | What justifies it |
| --- | --- | --- |
| **Concordium ID / Verify and Access** | ☑ Yes, issuance only | Every Penny account is identity-backed rather than a bare key. The owner account `3ewJGpdg…` registered the four agents; on 28 November a fresh testnet identity was issued against `ipIdentity 0` and two credentials deployed from it for the payer accounts — `3faPuks7…` ([`d06d45d5`](https://ccdexplorer.io/testnet/transaction/d06d45d5225f77af2904e2b8291d7dd8593bcd092c3660c367c0533599cb8fee)) and `3MxMB6Ha…` ([`6c9f333a`](https://ccdexplorer.io/testnet/transaction/6c9f333acc0cbe276dc3e6b71939c06ef8c53861513ea32db30bd98ceddea4cb)). That is how the ID layer is used here: an identity provider issues an identity, credentials are deployed to accounts, and accounts come into existence through that path. The two hashes are provenance from that provisioning run rather than something a reader can authenticate — by the rule stated above, an explorer page answers `200` for any hash — so the evidence we stand on is the credential on the account, not the link. **The gate reads no identity attribute:** `payerHasBadge` (`services/x402/src/server.mjs:94`) admits a buyer only when an agent its account owns has `badge_valid === true`, which is the Agent Registry's badge, not a credential claim — no proof-of-age or web3Id credential is requested or verified at runtime, and `grep -rin "web3id\|proofOfAge\|concordiumId"` over `packages apps services scripts config` returns nothing. We tick issuance, not human verification: this is a testnet credential and we do not call it a verified human. |
| **Agent Registry & Verified by Concordium badge** | ☑ Yes | Four agents registered on CIS-8004 `<12802,0>` (tokens 1169–1172), each with a card hash pinned on chain. All four badges resolve `badge_valid: true` with `issues: []` and every sub-check true. Trace: `scripts/concordium/register.mjs`, `config/concordium-agents.json`, [`register 6336cd40`](https://ccdexplorer.io/testnet/transaction/6336cd403b406d1f2026d75bb619a5f167cbd1345318d4c64dc3d879c222b38b), [`pin 3d52e2e2`](https://ccdexplorer.io/testnet/transaction/3d52e2e26098cef61dd818892bf182cfb842a4a3b6e7f8c3668b5fbf7f6a06e4). |
| **x402 payments** | ☑ Yes, with one honest gap | A badge-gated seller and a self-hosted facilitator exist in `services/x402/` and were exercised against testnet: the endpoint answers `402` with requirements (500,000 atomic CCD, `payTo` read from Guard's on-chain `agentWallet`), refuses an unbadged payer with `403`, and fails closed when the registry is unreachable. **No agent-to-agent payment has settled**, so there is no settlement transaction to show; §6 of the long read states the blocker (`sponsor_as_sender`, one account acting as payer, payee and sponsor). |
| **Protocol-Level Tokens** | ☐ No | Checked against the deployed contract, not the SDKs. Each agent badge is a CIS-2 token on the registry contract: the registry's own payload returns `"tokenAddress": "ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9Wd81dn3JwiAs6agks"`, and Guard's card declares `"cis8004": "ccd:4221332d34e1694168c2a0c0b3fd0f27:12802.0"`. So we do create on-chain tokens — smart-contract tokens on `<12802,0>`. Protocol-Level Tokens are Concordium's protocol-native token feature, and Penny creates, holds and moves none: nothing in `packages`, `apps`, `services` or `scripts` imports a PLT interface. Contract tokens are not PLTs, so the box stays unticked. |
| **Sponsored transactions** | ☑ Yes, implemented and unexercised | The facilitator countersigns as sponsor so a paying agent needs CCD for the price only, not for the fee: `services/x402/src/facilitator.mjs` builds `toConcordiumFacilitatorSigner(sponsor, accountSigner, …)` and registers `ExactConcordiumScheme`, and `/supported` publishes `feePayer`. **No sponsored transaction has been submitted**, because that requires a settlement to run, so the evidence today is the code path and the published `feePayer`, not a hash. |
| **Agent Registry MCP server** | ☑ Yes | `scripts/concordium/` calls `https://agent-registry-mcp.concordium.com` for both reading and building: `build_agent_card` (`build-cards.mjs:197`), `build_register`, `build_set_agent_uri`, `build_cis8_canonical_bytes`, `build_cis8_register`, `build_set_external_reference`, `owner_of_key`, `agent_by_external_reference` (`register.mjs`), and `agent_history` (`verify.mjs`). The engine's `packages/concordium` client calls the same service over HTTPS (`/v1/check-badge`, `/v1/get-badge-JSON`, `/v1/verify-agent-card`). |
| **A2A** | ☐ No | Not implemented. Our cards declare the Concordium A2A badge extension (`https://docs.concordium.com/a2a-extensions/concordium-badge/v1`) inside `capabilities.extensions`, and we serve `.well-known/agent-card.json`, but Penny exposes no A2A JSON-RPC endpoint — no `message/send`, no task objects. Declaring the extension is discovery, not the protocol, so we leave it unticked. |
| **Other — CIS-8 External Key Registry** | ☑ Yes | `<12801,0>`. The operator's ed25519 NEAR key is registered with `near_account = penny-tobi.testnet` and attached to token 1169, and it resolves both ways: `owner_of_key` returns the owner account, `agent_by_external_reference` returns token 1169. [`registerExternalKey aece7c75`](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d), [`setExternalReference 89053076`](https://ccdexplorer.io/testnet/transaction/890530761e1b1194a37f71f27b8f4f3fec60dce2a5ab6f0412bde8a35c31c62c). The registry labels the scheme `solana-ed25519` because an ed25519 key is the same shape; the `near:testnet` namespace is what identifies it. |

## 6. Your path to mainnet

Penny's users are people who already text an assistant to move money, and the agents they transact with are the services those agents buy from — API access, reviews, data, computation. The path to mainnet is not a redesign; it is five pieces we deliberately did not fake on testnet.

**What is missing, specifically.**

1. **A production identity and account.** Our owner account's credential came from a testnet identity provider. Mainnet needs a real identity provider, a real credential per operator, and an answer to who pays for identity verification per agent onboarded — plus KYB if the operator is a company. This is the gating cost, not a technical one.
2. **Key custody.** The owner key is currently a local seed file with `0600` permissions, and the registration scripts both hold it and sign with it: `loadSeed()` reads `.concordium/seed.txt` (`scripts/concordium/register.mjs:50`), `ConcordiumHdWallet.fromHex(seed)` derives the keys (`:441`), and `sdk.signTransaction` signs in-process (`:147`). Production needs an HSM or a managed signer with rotation, and a signatures-only interface so the signing machine never holds the key. The registry's MCP `build_*` tools already return unsigned payloads, so that boundary is a wiring change, not new cryptography — but it is not in place today.
3. **Settlement money and fee sponsorship on mainnet.** Mainnet CCD has to be provisioned for the sponsor account, and the three-account split the testnet demo needs has to become a provisioned, monitored setup. Sponsorship itself is implemented; it needs a funded mainnet sponsor and a spend limit on how much fee it will ever cover. The payer signer also hardcodes `getAccountSigningKey(0, 0, 0)` (`services/x402/src/shared.mjs:52`), so running each role on its own credential is a small parameterisation step, not a design change.
4. **Operating the seller as a service.** Guard's paid endpoint needs a stable public URL, rate limiting, an alerting path on the fail-closed branch (a registry outage currently means every payment is refused — correct, but someone must be paged), and a policy for the buyer side: Penny refuses a counterparty whose badge does not resolve, and says why.
5. **Compliance.** A badge proves control of an owner account, not good behaviour. We do not claim EU AI Act compliance; our append-only approval and Guard decision records are designed to support Article 12 record-keeping, and that mapping needs counsel before we make the claim. Payments between agents for services also need a view on what the paid service is, since "agent pays agent" covers a wide range.

**The sequence.** Mainnet registration is an ops run with the existing scripts, parameterised by network — do it first, because a mainnet badge is what every later step is evidenced against. Then mainnet card pinning and the passport pointing at `<10082,0>` and `<10081,0>`. Then key custody, because it is the change that touches money and must not be rushed at the end. Then the three-account provisioning and one real settled agent-to-agent payment, with the hash published the same way the testnet ones are. Compliance work runs alongside from step one, since it can change what the seller is allowed to sell.

Money stays on NEAR for users. Concordium carries identity, the cross-chain binding, and payments between agents for services — which is the part of this design we would keep even if everything around it changed.
