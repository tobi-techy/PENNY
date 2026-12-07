# Penny — Trusted Agents submission

**Concordium Trusted Agents Hackathon**, Encode Club × Concordium. Concordium **testnet**.

Penny is a money crew that lives in an iMessage thread. This build gives its four agents a Concordium identity a stranger can check on chain before handing them money, and makes the seller — not just the buyer — check it.

Every claim below has a live URL, a transaction hash, or a test behind it. Everything on this page was re-fetched on **28 November 2026**, and the chain, passport and code claims were re-checked on **29 November 2026** against `droid/add-concordium` at `cb53766` and again on **3 December 2026** against `main` at `18ef0d9`, where `node --dns-result-order=ipv4first scripts/concordium/verify.mjs` passes every check from a clean checkout after `npm ci --prefix services/x402` — the badge job's own step, without which the verifier resolves a different `@concordium/web-sdk` and six x402 claims fail: all four settlements read `finalized` with `cost 0` through the wallet proxy, the passport index still answers, and Guard's served card still hashes to `8414adfb…41ffb`, its pin in `config/concordium-agents.json`. §4 shows what each check returned.

**Re-provisioned and deployed, 7 December 2026.** The accounts the earlier runs used were lost with their seed, so the identity was minted again on 7 December: sponsor `395WgiTqnaEK5pYJnCD3Sk2XSvJBpMnEb2qRmKRdfKTwYnBBr1` (credential 0), payer `4pdTMhHLQfNy5Er5eV21i5FjaYFbeGm3ST2cSd24LHbRXoyBqH` (credential 1), control `39s2f3garitZKJGA4TW4m16ouuLMgJmmMECWUxweKJFGD47PkG` (credential 2, unbadged), and the buyer agent was re-registered as token `1959`, badge `JyP9X3DMGueznKnDiMa2N`, card SHA-256 `68c333c5…e795c`. The seller and facilitator are now publicly deployed on Fly: `curl https://penny-x402-seller.fly.dev/guard/review?topic=acme-ltd` answers `402` with `payTo 3ewJGpdg…dpujfT` and `feePayer 395Wgi…nBBr1` in its `payment-required` header, and `https://penny-x402-facilitator.fly.dev/health` names the same sponsor. Two things had to be fixed before a real payment could settle there: the deployed image was baking an accounts file that still named the old sponsor, and `services/x402/src/fee-cap.mjs` was reading the SDK's energy declaration under a field name the SDK never emits (`header.energy`; the SDK writes `header.executionEnergyAmount`), so every real payment was refused `energy_unreadable` — caught by capturing a live `PAYMENT-SIGNATURE`, fixed in #51, and confirmed by a settlement against the public seller: tx `37fd6ceb6be790cc4d96e4a139c4a00794cbc13f65ec08931c75185dc6e23469`, HTTP 200, payer cost `0`, sponsor charged `6649716`. The evidence file was then rewritten from chain state with the new seed: settlement tx `2367dc9e3b49770a788fb25a8760e178a49087c0474f835474c32f58565c680d`, balances before and after, the `403 verified_badge_required` refusal, and all ten `checks` true. The dated runs below are left exactly as they were recorded, hashes and addresses together; where they name the earlier identity, this paragraph is the current one.

**Filling in the entry form?** Use [`SUBMISSION-FORM.md`](SUBMISSION-FORM.md): one paste-ready answer per form field, in the form's order. This page is the long read behind those answers.

**The receipts are in [`CONCORDIUM_PROOF.md`](../CONCORDIUM_PROOF.md)** — the machine-generated record of what each of the four agents has on Concordium testnet: its register transaction, the card-pin transaction and the SHA-256 the pin anchored, the card URL it pinned, and the CIS-8 binding. Read it beside this page: here is the argument, there is the chain.

---

## 1. The problem

Penny already moves real money: you text an ask, a specialist agent turns it into a typed plan, Guard applies spending limits, and money moves only after Face ID on the user's iPhone as a NEP-366 delegate action. The user's key never leaves the device and Penny never takes custody.

**One path is outside that sentence, and it is bounded by other means.** The x402 seller press in §6 is a card press, not a Guard approval: the engine draws a card from the live `402`, the press re-reads the seller's badge and spawns the payer script, and no device signature is involved. Three things hold it in place. It pays from a dedicated funded testnet account — `X402_PAYER_ACCOUNT`, credential 1 in [`config/concordium-testnet-accounts.json`](../config/concordium-testnet-accounts.json) — and not from the registry owner account the seller is paid into. It cannot exceed a bound it checks before signing: a card above `X402_MAX_CCD` (default `0.05` CCD) is refused at `apps/engine/src/x402/payer.ts:488-495`, and the child is then given the card's own amount as its spend control rather than that ceiling (`apps/engine/src/x402/payer.ts:498-500`), so the card is the authorisation and a price that moves between quote and pay cannot cost more than the press agreed to. And the payer script only runs once the badge read at press time returns an agent whose on-chain verdict is `verified` (`apps/engine/src/x402/plan.ts:108-110`). What it lacks is the device: authorising a pay plan with a signature needs a device that can sign a `pay_agent` plan, which the iOS client cannot do yet, so this entry is the one money path outside the Face ID claim above until that lands — tracked in #41, not covered here. The replay guard on this path is in-memory (`apps/engine/src/concordium/trust.ts:73`), so an engine restart between two deliveries of the same message still allows a second card.

That design has an obvious hole. **Any agent can claim to act for a person.** The service on the other side has no way to check whether an accountable human stands behind the agent in front of it — and an agent buying a service has no way to prove anyone stands behind it.

This build is that missing layer, on Concordium, without moving Penny's money:

1. **Four agents registered** in the CIS-8004 Agent Registry, each with a public Agent Card whose bytes are hashed and pinned on chain.
2. **A Verified by Concordium badge** on each, resolvable on chain, through the Agent Registry MCP service, or from a plain HTTPS URL.
3. **Penny's identity bound across chains** through CIS-8: the agent answers to the NEAR account it already operates as.
4. **A badge check inside the conversation**, so Penny can verify a counterparty before it pays them.
5. **An x402 agent-payment path on Concordium**: a self-hosted facilitator that sponsors the fee, a paid endpoint that refuses buyers without a badge, and a paying client with its own spending cap.

The strategic line, stated plainly because it is the honest one: **NEAR is the money rail for users; Concordium is the accountability rail.** Face ID and signed delegate actions are what make Penny non-custodial, and a hackathon is no reason to rebuild a settlement path that works. Concordium is where the question *"who is accountable for this agent?"* gets an answer that does not depend on trusting our website.

## 2. Check it yourself in 60 seconds

No setup, no wallet:

| Open this | You should see |
| --- | --- |
| [`penny-passport.vercel.app/agents/`](https://penny-passport.vercel.app/agents/) | Four agents, one owner account, one badge each |
| [`…/agents/penny`](https://penny-passport.vercel.app/agents/penny) | Card SHA-256, the on-chain pin, and links to every transaction |
| [`…/agents/index.json`](https://penny-passport.vercel.app/agents/index.json) | The same crew as JSON: token ids, badges, card URLs and card hashes |
| [Badge check for `JyP9Wd81dn3JwiAs6agks`](https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Wd81dn3JwiAs6agks?network=testnet) | `"badge_valid": true`, every sub-check `true` |
| [The owner account on CCDExplorer](https://ccdexplorer.io/testnet/account/3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT) | Registration and card-pin transactions, in order |

Those pages are static files in `apps/engine/public-static/`, deployed to Vercel and reachable with no account. Hosting is the one part of this that leans on a third party we do not control, so it is worth saying plainly: the pages are a Vercel deployment, not a promise of permanence. The durable half is the chain record — the account pinned the card URL and its hash, so a host that went away would take the badge down with it and the registry would say so on the next check.

Then prove the pin is real, without trusting us:

```bash
curl -s https://penny-passport.vercel.app/agents/penny/agent-card.json | sha256sum
# 3484d6ce155fac839e27dceaf9ff6e98f6df71ec6af5b1f1c2131dc245f25e44
```

That hash is the `cardSha256` anchored on chain for token 1169. **The bytes a verifier receives are the bytes the chain says they should be** — not a copy of them, not a plausible replacement.

## 3. Which Concordium components we use

| Component | Contract / service | What it does here |
| --- | --- | --- |
| **CIS-8004 Agent Registry** | `<12802,0>` | Four agents registered, token ids 1169–1172 |
| **Verified by Concordium badge** | Agent Registry MCP | All four `badge_valid: true`, checked live |
| **Agent Card (ERC-8004 format)** | Served by `apps/engine` | Byte-identical to the on-chain SHA-256 anchor |
| **CIS-8 External Key Registry** | `<12801,0>` | Penny's NEAR operator key bound, resolving back to token 1169 |
| **Agent Registry MCP server** | `agent-registry-mcp.concordium.com` | `verify_agent` tool inside the engine; the passport and proof scripts |
| **x402 payments** | `services/x402/` | Self-hosted facilitator, badge-gated seller, paying client (§5) |
| **Sponsored transactions** | Facilitator | The facilitator pays the network fee; the buyer needs CCD for the price only |

## 4. Evidence

All of this was fetched on 28 November 2026. Nothing in this table is asserted from memory.

### Badges and cards

| Agent | Token | Badge | `badge_valid` | Card SHA-256 (served = pinned) |
| --- | --- | --- | --- | --- |
| Penny | 1169 | `JyP9Wd81dn3JwiAs6agks` | true | `3484d6ce…5f25e44` |
| Guard | 1170 | `JyP9WeDVZoYEmqQfdWWtd` | true | `8414adfb…32c2e41ffb` |
| Invest | 1171 | `JyP9WfJyVq3AbxeVcM9Sp` | true | `526367d2…cef1ea3497` |
| Mail | 1172 | `JyP9WgQTRrY6S5tFdiQi3` | true | `2832e329…0bc2f1dbe` |

Each badge check returns `issues: []` and every sub-check true: `on_chain_agent_found`, `status_active`, `hash_matches_on_chain`, `owner_matches`, `contracts_match`, `verification_present`, `verify_url_matches`. The four served card files hash to exactly the pinned values above — verified by fetching the live bytes and comparing to `config/concordium-agents.json`.

### Registration and card pins

Owner account: [`3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`](https://ccdexplorer.io/testnet/account/3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT). Every link in this section was fetched on 28 November 2026 and each one opens on the transaction it names. The status code is not the check — CCDExplorer answers `200` for any hash, a nonexistent one included — but its pages are server-rendered, so the body is: a real hash shows the block height, timestamp, sender and the contract function, and a nonexistent one renders "Can't find the transaction at `<hash>` on testnet" instead. CCDScan renders in the browser, so the same account appears there only with JavaScript on; checked in a browser, it shows the owner account with a balance and 27 transactions.

What the pin transactions themselves show is the part that needs no trust in our host: `setAgentURI` carries the card URL in `agent_uri` and the pinned digest in `metadata_hash`, whose bytes are exactly the SHA-256 above. Read the hash off the chain and the passport's copy of it is a convenience.

| Agent | Register | Card pin |
| --- | --- | --- |
| Penny | [6336cd40](https://ccdexplorer.io/testnet/transaction/6336cd403b406d1f2026d75bb619a5f167cbd1345318d4c64dc3d879c222b38b) | [3d52e2e2](https://ccdexplorer.io/testnet/transaction/3d52e2e26098cef61dd818892bf182cfb842a4a3b6e7f8c3668b5fbf7f6a06e4) |
| Guard | [c48114d5](https://ccdexplorer.io/testnet/transaction/c48114d5e1cc4b378ecd7eb38b4c8de997c8f16ccfa3d9aa69054b0080c6d634) | [6d91db5c](https://ccdexplorer.io/testnet/transaction/6d91db5cad09a03de2a2da90506dcf9f797597d5105ec7694eab9799ca4a45af) |
| Invest | [4c8578f6](https://ccdexplorer.io/testnet/transaction/4c8578f65e304502c79d08567d4706f008378520205212acccf5da8c1573f6f7) | [27645688](https://ccdexplorer.io/testnet/transaction/276456886bc419defe58d7ec7ba899d35d3c3b4b3be394ac61989a0e6b889db2) |
| Mail | [b9b681a5](https://ccdexplorer.io/testnet/transaction/b9b681a54ace7250183ebe752bab15be6114a381ae785f9b5e418c22481426eb) | [c917db85](https://ccdexplorer.io/testnet/transaction/c917db85fae9b4da692cb1571944f425141e67012dc1c1eed5f13600bda50c97) |

### Cross-chain identity (CIS-8)

- [`registerExternalKey` aece7c75](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d) — binds ed25519 `be83f8c7…617a` with metadata `near_account = penny-tobi.testnet`
- [`setExternalReference` 89053076](https://ccdexplorer.io/testnet/transaction/890530761e1b1194a37f71f27b8f4f3fec60dce2a5ab6f0412bde8a35c31c62c) — attaches that key to Penny's token 1169

Resolved live: `owner_of_key` returns the owner account, `status: Active`, and metadata `near_account = penny-tobi.testnet`, `proof_scheme: solana-ed25519`; `agent_by_external_reference` returns token 1169 and Penny's card hash. A counterparty queries the chain; it does not have to believe a website that says Penny runs as `penny-tobi.testnet`.

## 5. What is unusual about this build

**The card bytes are the arrow of trust.** A card's SHA-256 is pinned on chain and the passport serves the file verbatim. The engine's own passport route will not serve a card whose bytes no longer hash to the pin — it answers `503` instead (`apps/engine/src/passport/routes.ts:82`). The public host is a static Vercel deployment of that route's output, so a deployed byte mismatch cannot be caught at the host; it is caught instead by the registry, whose badge check re-fetches the card and returns `hash_matches_on_chain: false`, turning `badge_valid` false on the next call. A verifier that silently passes a changed card is worse than no verifier, so that failure is designed to be visible rather than quiet.

**The evidence is regenerated, not written down.** `CONCORDIUM_PROOF.md` is produced by `scripts/concordium/verify.mjs`, which pulls the registry's own `URIUpdated` event log for each token and checks that the recorded pin is the latest event, that the URI it carried is the configured URL, and that the hash it anchored is the configured hash. Building it caught a real stale hash in our own config that had survived a re-pin.

**Identity is crossed, not duplicated.** CIS-8 means `penny-tobi.testnet` resolves to token 1169 on Concordium. The binding is recorded on chain, so it cannot be misread later as a user wallet.

**The seller refuses buyers.** In the x402 flow the *server* checks the *client's* badge before it will take money. The usual direction of trust is reversed: an agent without a badge is turned away before it is charged.

## 6. x402 agent payments: exact status

Built in `services/x402/`, deliberately outside the Bun workspace so `@concordium/web-sdk` 12 can coexist with the 9.2.0 pin the registration scripts use.

**Working, observed against the live testnet registry and a locally running seller:**

- A **self-hosted facilitator** serving `/supported`, `/verify`, `/settle`, announcing `feePayer` so a paying agent never needs CCD for gas.
- A **badge-gated seller**. `GET /guard/review` answers `402` with correct requirements: 500,000 atomic CCD, `payTo` resolved from Guard's on-chain `agentWallet` rather than a constant, `feePayer` set to the sponsor.
- The **badge gate**, observed refusing an unverified payer before any payment is processed, and failing closed when the registry is unreachable — a registry outage degrades to "refuse", never "assume verified".
- A **paying client** that signs a sponsored transfer, enforces its own per-payment cap, and never broadcasts.
- **`quote_agent_service` inside the conversation.** Penny asks a peer what it charges and says so in plain words, by doing the real 402 handshake. Read-only, so it is safe on any turn; gated by `X402_QUOTE` (default off) and offered only to Penny. Against the running seller it reports 0.5 CCD, paid to Guard's on-chain wallet, for "Guard reviews a plan, a contract, or a counterparty and returns a risk note."

The pair is deployable as one compose file beside the live engine — an https host, Caddy in front of the seller and the facilitator, the sponsor seed the only secret it takes — with the runbook and the public-exposure review in [`docs/DEPLOY.md`](https://github.com/tobi-techy/penny/blob/main/docs/DEPLOY.md). It is deployed: `node scripts/check-x402-public.mjs https://penny-x402-seller.fly.dev` reads the 402 quote and the `403 verified_badge_required` refusal from anywhere with no checkout and no dependencies, and `curl https://penny-x402-seller.fly.dev/guard/review?topic=acme-ltd` shows the requirements in the `payment-required` header. The four settlements recorded below are the 28 November to 3 December runs under the earlier identity; the 7 December settlement against this deployed seller is `2367dc9e…c680d`. What a judge can check today is the four settled transactions and the refusal beside them, all readable from the chain and all recorded in [`docs/x402-settlement-evidence.json`](https://github.com/tobi-techy/penny/blob/main/docs/x402-settlement-evidence.json): the script settlement, the 28 November press with its drawn card and the seller's gate log, the refusal, the press from the merged tree under `mergedPress` — its `cb53766` checkout, block `51428271`, the finalized `submissionStatus` with `cost "0"` and sponsor `3YYMAmbz…`, the card and its states, and the post-press balances — and the press from `main` under `mainPress` — its `cfdee004` checkout, block `51430221`, the same finalized `submissionStatus` shape with the payer's `cost "0"` and the sponsor charged `5,492,570`, the card's drawn rows and press lines, and the post-press balances. One caution when reading that file: its `balances` block is the 28 November snapshot, so the post-press figures are the ones in `mergedPress.balancesAfter` (payer `19957685591`, payee `19784414010`, sponsor `19924655862`) and `mainPress.balancesAfter` (payer `19957185591`, payee `19784914010`, sponsor `19919163292`); the third settlement's own receipt is also cited above, because that is the one a reader reproduces. The recorded 402 exchange stays in `docs/CONCORDIUM-AGENT-PAYMENTS.md`, and the run sheet is `docs/DEMO.md`. That payments document's blocker section is dated 16 November and predates the identity issued on 28 November; where the two disagree, this one is current.

### Settlement: four payments, all finalised on testnet

Four x402 payments have settled on Concordium testnet, and the same endpoint refused an unbadged buyer at the same price without moving anything. Every figure below was read from chain state, not from our own logs.

Same payer, same payee, same facilitator, two entry points. `d46d701a…` was made by `services/x402/src/pay.mjs` run as a script. `2f264730…` was made by the approve press on a drawn card: the card came from the live 402, the press re-read the payee's badge and then spawned that same payer script. The recorded run drove the shipping press handler through a harness where the money path was real — the quote over HTTP, the registry read, the payer script, the settlement — and the surroundings were not: the message port in memory instead of iMessage, an in-process PGlite database instead of the deployed Postgres, and the fake chain, invest, market and model dependencies the engine's test helper wires. That harness is `apps/engine/scripts/x402-live-press.ts` on `main`; the recorded run predates the commit that moved it there, which is why `guardPress.what` in the evidence still names its earlier `apps/engine/test/` path. `34f9dbaf…` ran from a checkout detached at the merged branch's `cb53766`, with the facilitator, seller and engine killed and restarted from that tree first; `e5f859e6…` is the same press from `main` at `cfdee004` — `bfea179` plus the signer-shape fix `main` now carries — restarted from that tree the same way. Both are the approve press through the same shipping handler rather than the in-memory harness. `e5f859e6…` is the one to check out and repeat, because the code in its path is `main`'s.

| | Script entry (`pay.mjs`) | Press entry (approval card) | Press from the merged branch | Press from `main` |
| --- | --- | --- | --- | --- |
| Transaction | [`d46d701a…08f837`](https://ccdexplorer.io/testnet/transaction/d46d701a352034c9ce6c0c094357b313ac185a605d694b8bb50130876508f837) | [`2f264730…6728f`](https://ccdexplorer.io/testnet/transaction/2f264730649000c47cc44fc2b768cf6d65ef399ab55dcf0cfc28de3b8976728f) | [`34f9dbaf…a443c`](https://ccdexplorer.io/testnet/transaction/34f9dbafe6a6c6330a2003b03400659cf982ed458672783560e9a13fcb7a443c) | [`e5f859e6…83df0f`](https://ccdexplorer.io/testnet/transaction/e5f859e608004896bdf6800eedf1c62a07aee07f85db842c27e52138dd70d213) |
| Status | `finalized`, `outcome: success`, block `da3b44f3…4d99` | `finalized`, `outcome: success`, block `f7f9c25d…2f95` | `finalized`, `outcome: success`, block `db8fcc16…caf7` | `finalized`, `outcome: success`, block `51430221` |
| Payer → payee | `4NmiXhDn…TFFFe` → `3ewJGpdg…dpujfT` | `4NmiXhDn…TFFFe` → `3ewJGpdg…dpujfT` | `4NmiXhDn…TFFFe` → `3ewJGpdg…dpujfT` | `4NmiXhDn…TFFFe` → `3ewJGpdg…dpujfT` |
| Amount | 500,000 atomic CCD (0.5 CCD) | 500,000 atomic CCD (0.5 CCD) | 500,000 atomic CCD (0.5 CCD) | 500,000 atomic CCD (0.5 CCD) |
| Payer's fee | `0` | `0` | `0` | `0` |
| Sponsor charged | 5,373,126 atomic CCD | 5,380,604 atomic CCD | 5,421,060 atomic CCD | 5,492,570 atomic CCD |

The full addresses, because a row of ellipses is not evidence: payer `4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe`, payee `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, sponsor `3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9`.

The explorer page is for a human. For a sceptic, the chain's own wallet proxy answers for a hash in one request and returns the amount, both addresses, the sponsor, the block it finalised in and `status: finalized`:

```bash
curl -s https://wallet-proxy.testnet.concordium.com/v0/submissionStatus/d46d701a352034c9ce6c0c094357b313ac185a605d694b8bb50130876508f837
curl -s https://wallet-proxy.testnet.concordium.com/v0/submissionStatus/2f264730649000c47cc44fc2b768cf6d65ef399ab55dcf0cfc28de3b8976728f
curl -s https://wallet-proxy.testnet.concordium.com/v0/submissionStatus/34f9dbafe6a6c6330a2003b03400659cf982ed458672783560e9a13fcb7a443c
```

Read the body, not the status code. CCDExplorer answers `200` for a hash that does not exist and its page says "Can't find the transaction"; this endpoint has no such page, because the answer is the chain's own summary or nothing. The second line returns the same shape with `cost: "0"` for the sender and `sponsor.cost: "5380604"`; the third returns `cost: "0"` and `sponsor.cost: "5421060"`, from block `db8fcc16…caf7`, and the fourth returns `cost: "0"` with `sponsor.cost: "5492570"` in block `51430221` (`curl -s https://wallet-proxy.testnet.concordium.com/v0/submissionStatus/e5f859e608004896bdf6800eedf1c62a07aee07f85db842c27e52138dd70d213`).

**The script entry proves the rail.** The seller answered `402` with requirements rather than a constant: 500,000 atomic CCD at the registry's published price, `payTo` read from Guard's on-chain `agentWallet`, `feePayer` set to the sponsor. The client signed a sponsored transfer under its own per-payment cap and did not broadcast it. The facilitator settled it, and the chain shows the buyer paying the price and no fee of its own while a separate account paid the fee — and that sponsor is neither the payer nor the payee, which is x402 rule 9.

**The press entry proves the same rail entered through a card press, not the Guard approval path.** The card was drawn from the live 402 and read `Price: 0.5 CCD`, the resolved payee, Guard's badge (`Agent badge: Penny · JyP9Wd81dn3JwiAs6agks`), the CAIP-2 network, `Most I can send: 1 CCD per payment` from `X402_MAX_CCD`, and `Before it pays: I only pay agents whose badge is valid now — checked 20:20 UTC`. The press re-read that badge at press time, refused unless the state was `valid`, and only then spawned the same payer script; the card came back `result: Paid the other agent` with the hash in the thread. The drawn card's lines, the submission status and the seller's own gate log (`badge gate: 4NmiXhD… -> verified (1 agents)`) are recorded under `guardPress` in [`docs/x402-settlement-evidence.json`](https://github.com/tobi-techy/penny/blob/main/docs/x402-settlement-evidence.json).

**Why the seller let this payer through.** The gate is a badge, not a balance. The payer owns exactly one agent — token 1560, badge [`JyP9ULhEh2TBwC1YG3JdN`](https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9ULhEh2TBwC1YG3JdN?network=testnet) — whose pinned card is [`agents/buyer/agent-card.json`](https://github.com/tobi-techy/penny/blob/x402-settlement-proof/agents/buyer/agent-card.json), served bytes hashing to `e606b125…05fa`; `check_account_badges` re-fetches it and returns `badge_valid: true` with every sub-check true, including `hash_matches_on_chain`. The payer is badged in its own right, not just funded: `check_account_badges` for `4NmiXhD…` answers `agent_count: 1` and `summary.valid: 1`, and `agent_of` on token 1560 reports owner and `agent_wallet` both `4NmiXhD…`, `status: Active`, registered `2026-11-28T19:30:19Z`. Both of those are live registry calls rather than lines in the evidence file, so make them yourself: `tools/call check_account_badges` with `{"owner_account": "4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe", "network": "testnet"}`, and `agent_of` with `{"token_id": "1560", "network": "testnet"}`. Guard's payer gate reads exactly that count (`payerHasBadge` in `services/x402/src/server.mjs`, line 87 on `x402-settlement-proof`), so this account passes it — the gate is satisfied rather than untested. A third account, funded with the same 20,000 CCD and owning no agent, called the same URL at the same price and got `403 verified_badge_required` with no settlement header and no transaction; its balance was unchanged. The three accounts are recorded in [`config/concordium-testnet-accounts.json`](https://github.com/tobi-techy/penny/blob/x402-settlement-proof/config/concordium-testnet-accounts.json): sponsor, payer and control, credentials 0, 1 and 2 of one testnet identity issued against `ipIdentity 0`.

**One constraint on the card, because it is on chain.** That card's `agent_uri` is a raw GitHub URL on the branch it was proven from: `https://raw.githubusercontent.com/tobi-techy/penny/x402-settlement-proof/agents/buyer/agent-card.json`. Every pin is an on-chain record and the pin history cannot be rewritten, but the current `agent_uri` is not immutable: the owner can re-pin it with another `setAgentURI` transaction at any time. While this pin stands the registry re-fetches that URL on every badge check, so deleting or renaming the branch would 404 the card and could turn this badge invalid on the next read — until someone re-pins it. The branch has to outlive the submission. The same holds for `docs/x402-settlement-evidence.json` and `config/concordium-testnet-accounts.json`, which are cited from this branch too.

**What this proves.** An x402 payment settled for the registry's published 0.5 CCD price, four times, through two different entry points; the payer paid that price and no fee of its own each time; a separate account paid the fee each time; the same endpoint refused an unbadged payer without taking anything. Ten assertions cover the script entry and the refusal — `payerDebited`, `payeeCredited`, `sponsorPaidFee`, `payerIsNotPayee`, `payerIsNotSponsor`, `settled`, `payerPaidNoFee`, `sponsorChargedOnChain`, `refusalRefused`, `refusalMovedNothing` — all true in that file.

**What it does not prove.** Payer and sponsor are separate accounts, and a third account with no agent was refused, but one operator holds all of them and one identity issued all three credentials: this demonstrates the card press and the rail, not trade between independent parties. That sentence does not soften because the press worked. The seller's refusals hold on the passing path too — but both live presses took the passing path, and the rotation and multi-accept refusals are unit-tested only (`services/x402/test/payee-gate.mjs`). And `payTo` is Guard's owner account, which we hold — the seller is us.

**What can be rerun today, and what has now been shown.** Both entries live on `main`, which carries the engine press (PR #28), the credential parameter it needs (PR #30) and the credential-0 guards' removal (PR #37): `apps/engine/scripts/x402-live-press.ts` drives the shipping press, and `services/x402/src/pay.mjs` is the script both entries spawn. Either one needs a funded testnet payer whose account owns at least one valid agent badge, because the seller refuses an unbadged buyer with `403 verified_badge_required`; a seller they start themselves; and a seed path for that payer. Both entries run on the merged branch. PR #37 (`8e38d80`) removed the two stale credential-0 guards that outlived the script change: the engine boots with `X402_PAYER_CREDENTIAL=1` (`apps/engine/test/x402-config.test.ts:149`), forwards the index as `PENNY_X402_PAYER_CREDENTIAL` and the account as `PENNY_X402_PAYER` (`apps/engine/src/x402/payer.ts:191`, `:193`), and the child signs at that index (`services/x402/src/shared.mjs:281`), after checking that credential against the account the chain holds (`:183-229`). A credential the child cannot resolve stops it before it signs, and the engine reports the child's own sentence as a refusal (`apps/engine/test/x402-payer.test.ts:445`). The guards' history stays worth knowing: `f2ca58c` at 20:03 on 28 November made the boot refusal unconditional, `59c5154` at 20:20:58 exempted a credential that named its account, `9a0adad` at 20:41 restored it and made the press refuse any credential but `0`, and `8e38d80` took both out. Each earlier step was written while the child could sign credential 0 only, and the twenty minutes between the middle ones are the hole they closed: a credential-1 press passed both engine checks while the child still signed credential 0. The recorded run at 20:20:50 settled as credential `1`, so the tree it ran on cannot have carried the press-time refusal — inferred, since a refused press cannot settle — and that tree was never published. The merged branch has since produced a settlement of its own: `34f9dbaf…a443c`, the press from a checkout detached at `cb53766`, finalized at 01:19:53 UTC on 29 November 2026 with the payer's `cost: "0"` and the sponsor charged `5,421,060` (§6). Counted from the payer's own history as of 3 December 2026 — `curl -s 'https://wallet-proxy.testnet.concordium.com/v0/accTransactions/4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe?limit=25'` returns `count: 20` at 10:20Z on 3 December 2026 — seventeen finalized transfers of 500,000 atomic CCD to the registry's `agentWallet`, at block heights 51417859 through 51617043, one incoming 20,000,000,000-atomic transfer, and two contract invocations; all four cited settlements are in that evidence file — `settlement`, `guardPress`, `mergedPress` and `mainPress` — each with the checkout it ran from and the balances it left; four is a record count, not a chain count. That number grows with every press: the newest two transfers, `910da70c…983a60` in block `51616925` and `35efb1a5…6b038c` in block `51617043`, have no citation here, and #45 records the second of them as `rehearsalPress` — a rehearsal of the filmed beat, the seventeenth transfer, not one of the four cited — while `910da70c` has no record anywhere in the tree, so read the URL rather than trusting the count. What it still does not add is an independent counterparty — payer, payee and sponsor remain our accounts — and the take filmed for the video will be the first run through the real iMessage thread.

**Where the press is now.** The engine press came from PR #28 (`apps/engine/src/x402/payer.ts`, `plan.ts`): a pay plan that re-reads the payee's badge at press time, refuses unless it is `valid`, then spawns the same payer script and reports `settled`, `refused` or `unknown`. PR #30 added `PENNY_X402_PAYER_CREDENTIAL`, which matters because the signing key used to be derived for credential 0 only (`git show 9a0adad:services/x402/src/shared.mjs`, line 52) while the payer is credential 1. Neither branch settled from the press alone — #28's press called a payer script that still signed as credential 0, and #30 had the script but not the card — which is why the recorded press ran from both combined. Merging both gave the script the credential it needed; the engine's own refusal of any credential but `0` was the last thing still standing in front of it, and that came out too — PR #37 (`8e38d80`) boots a credential above `0` (`apps/engine/test/x402-config.test.ts:149`), hands it down as `PENNY_X402_PAYER_CREDENTIAL`, and turns a credential the child cannot resolve into a refusal that names it (`apps/engine/test/x402-payer.test.ts:445`). There is no signed approval artefact for a pay plan yet, and that gap is named in PR #28 rather than papered over here.

## 7. What is testnet or a stand-in

- **Identity.** The owner account's credential was issued by a **testnet identity provider**. A mainnet identity provider and a mainnet account are what production needs; this credential is a test artefact and is described as one everywhere.
- **Money.** Settlement is in **test CCD**, not a stablecoin. PLT testnet tokens need an issuer distribution that does not exist yet.
- **The seller.** We operate Guard. It is genuinely open to any badged agent, but it is not an independent third party.
- **The NEAR identity.** The account bound through CIS-8 is Penny's **relayer operator** account, not a user wallet. `near_account` is recorded on chain so this cannot be mistaken later.
- **The `payTo` address.** Resolved live from Guard's CIS-8004 `agentWallet`, which today returns the owner account: `get_agent_wallet` answers `3ewJ…` for tokens 1169 and 1170. A dedicated agent wallet is a build step, not a claim.
- **Three accounts, one identity.** The sponsor, the payer and the control account in §6 are credentials 0, 1 and 2 of the same testnet identity, issued on 28 November and again on 7 December (after the first seed was lost) against `ipIdentity 0` and recorded in `config/concordium-testnet-accounts.json` — not the earlier pilot identity whose credential-1 account appears in the demo run sheet as superseded. Three credentials from one seed file means three addresses we operate: the sponsor-must-not-be-payer rule holds on chain, not between independent parties. x402 rule 9 — a sponsor that is neither payer nor payee — is therefore satisfied by distinct *addresses* on chain, not by three independent parties. A production deployment gives each role its own identity; that is an ops run, not new code.

## 8. Path to production

Production means one mainnet owner account created with a production Concordium identity provider, the same four cards pinned to mainnet `<10082,0>`, and `<10081,0>` for the key binding. Concretely:

1. **Mainnet registration run.** The scripts are parameterised by network; this is an ops run, not new code.
2. **Owner key management.** The owner key is currently derived from a local seed file with `0600` permissions, and the registration scripts hold it and sign with it — `loadSeed()` reads the seed (`scripts/concordium/register.mjs:50`), `ConcordiumHdWallet.fromHex` derives keys from it (`:441`), and `sdk.signTransaction` signs in-process (`:147`). Production needs an HSM or managed signer with rotation, and a signatures-only interface so the operator key never lives on the signing machine. The registry's `build_*` MCP tools return unsigned payloads, so that boundary is a wiring change; it is not in place today.
3. **Resolver monitoring.** Badge checks sit in a payment path. The refuse-on-failure policy is implemented; it needs alerting.
4. **Payer identities for real.** One identity currently holds the sponsor, payer and control credentials, so the payment in §6 proves the rail, not a market. Production gives each counterparty its own identity-backed account and badge; the code already takes the credential and the address as configuration.
5. **A policy that blocks false badge claims.** A badge proves control of an owner account, not good behaviour. Penny must refuse a counterparty whose badge does not resolve, and say why.

On money: NEAR stays the settlement rail and no user funds or keys move to Concordium. Concordium carries identity, the cross-chain binding, and payment between agents for services.

On regulation: we do **not** claim EU AI Act compliance. Penny's append-only approval and Guard decision records are designed to support Article 12 record-keeping; we will map them with counsel before making that claim.

## 9. Honest limitations

- The x402 payment loop is proven through settlement four times, with hashes in §6: four records in `docs/x402-settlement-evidence.json` against seventeen transfers counted from the payer's account on 3 December 2026, and #45 adds a fifth record, `rehearsalPress`, a rehearsal of the filmed beat that §6 does not cite. Once from `pay.mjs`, three times through the approve press. The first press hash came from a local combination of PR #28 and PR #30 before they landed, so that tree was never published; the second, `34f9dbaf…a443c`, came from a checkout detached at the merged branch's `cb53766`, and the third, `e5f859e6…83df0f`, from `main`'s own tree at `cfdee004`, both with the services restarted from that tree first. `e5f859e6…` is the one anyone can check out and repeat today, because its tree is `main`. #37 (`8e38d80`) removed the credential-0 guards that outlived the script change, and #39 (`cb53766`) put the credential-and-account check before any signer is built, so a wrong setting is refused by name rather than surfacing as a bad signature mid-press.
- No user-facing money has ever moved through Concordium, and none will; that is deliberate.
- The registry labels the bound key's scheme `solana-ed25519` because it is an ed25519 key. It is the same key shape NEAR uses; the namespace `near:testnet` is recorded on chain beside it so the binding cannot be misread.
- Nothing here has been audited. Four agents and one owner account is a demonstration of the mechanism, not a fleet.

## 10. Repository map

| Path | What it is |
| --- | --- |
| `packages/concordium` | Typed registry client: badge, owner, card verification, retry and cache |
| `apps/engine/src/passport/` | Public passport routes; serves pinned bytes or refuses |
| `apps/engine/src/brain/tools.ts` | `verify_agent` and `quote_agent_service` tools |
| `apps/engine/src/brain/x402.ts` | Reads a peer agent's price from a real 402 challenge |
| `scripts/concordium/` | Register, pin, CIS-8 bind, export, verify |
| `services/x402/` | Facilitator, seller, paying client |
| `agents/<slug>/agent-card.json` | The pinned card bytes |
| `config/concordium-agents.json` | Public registry facts, no secrets |
| `CONCORDIUM_PROOF.md` | Generated proof, every check read back from chain |
| `docs/DEMO.md` | Three-minute run sheet for the recorded demo |
| `docs/CONCORDIUM.md` | Runbook, network facts, boundaries |
| `docs/CONCORDIUM-AGENT-PAYMENTS.md` | x402 design and precise build status |
| `docs/DEPLOY.md` | x402 pair deploy runbook, public-exposure review, proven vs unproven |
| `deploy/` | Compose file, Caddyfile, env example for the hosted pair |
