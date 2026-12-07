# PENNY
Penny is a crew of AI agents that helps run your everyday life from iMessage. Text it like a friend — "what's in my inbox that matters?", "pay my DStv", "put $50 somewhere safer", "find someone to fix the tap" — and the crew gets to work: Mail reads your inbox, Finance keeps the picture straight, Errand finds people for small jobs, Invest builds a portfolio, Guard checks anything that acts in your name. Every action that matters shows up as a card in your thread, and nothing happens until you approve it with Face ID. Your keys live on your phone, the agents have their own NEAR accounts, and money moves across chains through NEAR Intents. Penny has a soul too: it remembers you, has moods, and gets better every week.

This build adds a second chain for a different question. Penny, Guard, Invest and Mail are registered in Concordium's CIS-8004 Agent Registry with a *Verified by Concordium* badge, and the operator's NEAR account is bound to Penny's token through CIS-8, so a stranger can check on chain who is accountable for the agent asking to be paid. Penny pays a peer agent over x402 on Concordium testnet, but only after Face ID on the phone and only when that peer carries a valid badge; paying a peer also needs a zero-knowledge proof that you are over 18, which reveals the range and never the birth date.

## Features

- Crew of agents in iMessage (Penny, Invest, Mail, Guard, your own bots), with memory and moods
- Every money move is a card approved with Face ID; server holds no user keys
- NEAR accounts per user and agent, delegate actions + relayer, NEAR Intents across chains
- Invest via NEAR Intents 1Click: "put $50 in SOL" gets a live preview (est. out, rate, fee, min received, expiry), Guard, a firm quote on a Face ID card, then the card follows the swap (pending, processing, success / refunded / failed). ETH, SOL, NEAR; real quotes and prices, mainnet broadcast off until explicitly enabled (see `docs/INVEST.md`)
- Add money from another chain: "add $20" gets a card and a copyable address for USDC on Base, Ethereum, Arbitrum or Solana through 1Click. Penny follows the deposit and texts you once when it lands on your own NEAR account; an unfilled deposit refunds to your own account, never to Penny. Mainnet only for now (1Click has no testnet, see `docs/FUNDING.md`)
- Finance's weekly check-in: a read-only card with what actually settled in the last seven days, how it compares to the week before, and where most of it went. "what did I spend this week?" answers any time from the same ledger, never from the model
- Guard before every card and again before relay: per-tx, daily, new-recipient and velocity rules, with mainnet launch caps on both per-tx and daily total; relayer limit per approval comes from the approved amount, bounded by an env ceiling
- Bills and reminders: Mail checks connected Gmail for bills (known Nigerian billers, amount and due date parsed by code, receipts skipped), texts you when a new one lands, and reminds you at 09:00 the day before it's due. Penny keeps one commitment per biller, so a repeat bill is named as a repeat ("DStv again… same as last month"), a paid bill closes with the next expected date, and if the next one never arrives she checks once, quietly. "remind me to call mum at 6" works too. Paying a bill only goes to a payee from the fixed biller list, never one taken from an email. Real billers aren't payable yet; the demo biller is (below)
- Smooth first contact: the first text gets a short welcome and Penny answers what you asked (a bare "hi" gets a first step). No setup card up front: it is sent only when something needs approval, and Penny confirms in the thread once the browser is linked. "connect my gmail" sends a connect card; Penny notices the connection on her own, says so, and checks for bills straight away
- Connected apps (Composio) with write approvals; App Attest for the iOS device
- Bots you make by text, with tools you grant: "make me a bot that watches my GitHub" drafts a name, a soul and a tool list, then a plain yes (read-only) or Face ID (anything that can post). A bot's tool list is its grant list and decides which apps load, so a GitHub bot gets GitHub and nothing else. Mid-task, a bot can ask for one more tool ("I can read your repo but not X"): the ask is free, the grant is a Face ID card, and money tools can never be added that way
- Private inference on NEAR AI Cloud with TEE attestation: Intel TDX + NVIDIA GPU evidence and per-response signatures verified, `private · verified in TEE` status at `GET /v1/attestation` (`NEARAI_ATTESTATION=off|warn|enforce`, see `docs/TEE.md`)
- Penny, Guard, Invest and Mail in Concordium's CIS-8004 Agent Registry (`12802,0`), a *Verified by Concordium* badge each, their Agent Card bytes hashed and pinned on chain, and CIS-8 (`12801,0`) binding the operator's NEAR account to Penny's token
- A seller that takes x402 payments on Concordium testnet, with a sponsor paying the network fee so the payer's cost is zero, a fee ceiling measured in energy and a Guard pass before anything is signed
- An over-18 proof over a Concordium Web3 ID that gates paying a peer, built on the phone, verified server-side, single-use and revoked the moment Face ID is switched off

Start here: `AGENT.md`, then `docs/IDEA.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/DESIGN.md`.

## Hackathons

Penny is entered in two. The NEAR work is the rail the money already moves on; the Concordium work is the accountability layer under it, and this tree is both, not one or the other.

### Concordium Trusted Agents Hackathon — 19 Nov to 9 Dec 2026

Concordium Trusted Agents Hackathon, run with Encode Club, on Concordium testnet (chain `ccd:4221332d34e1694168c2a0c0b3fd0f27`).

**What was built**

- Four agents registered in the CIS-8004 Agent Registry (`12802,0`) as tokens **1169–1172** — Penny, Guard, Invest, Mail — one owner account (`3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`), each with a *Verified by Concordium* badge.
- Each Agent Card's bytes hashed and written on chain, so the card a stranger fetches is the card the registry vouches for, byte for byte.
- CIS-8 (`12801,0`) binds the operator's NEAR account `penny-tobi.testnet` to Penny's token, in tx `aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d`. The NEAR account that signs Penny's moves now has an on-chain Concordium identity behind it.
- `verify_agent`: Penny checks a peer's badge inside the conversation before she pays it, and the same check refuses at the seller's door. A payer without a valid badge is answered `403 {"error":"verified_badge_required"}` with nothing settled.
- x402 agent payments on testnet, end to end, with the fee paid by a sponsor account rather than the payer.
- An over-18 zero-knowledge proof that gates paying a peer, revealing the age range and never the birth date.

**Check it in three commands** (nothing to install, no wallet, no account). Re-read on 3 December 2026:

```sh
# 1. the passport card, and the hash the registry holds for token 1169
curl -s https://penny-passport.vercel.app/agents/penny/agent-card.json | sha256sum
# 3484d6ce155fac839e27dceaf9ff6e98f6df71ec6af5b1f1c2131dc245f25e44

# 2. the registry's own verdict: token on chain, card fetched, hash matches, badge well formed
curl -s 'https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Wd81dn3JwiAs6agks?network=testnet' \
  | grep -o '"badge_valid":[a-z]*,"issues":\[[^]]*\]'
# "badge_valid":true,"issues":[]

# 3. the index the app reads: four agents, one owner
curl -s https://penny-passport.vercel.app/agents/index.json \
  | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["agents"]))'
# 4
```

**And one a judge can pay attention to from anywhere: the x402 seller is deployed.** `curl -s -D- -o /dev/null 'https://penny-x402-seller.fly.dev/guard/review?topic=acme-ltd'` answers `402` with the price, Guard's on-chain wallet as `payTo` and the sponsor as `feePayer` in the base64 `payment-required` header; `curl -s https://penny-x402-facilitator.fly.dev/health` names the same sponsor and the testnet chain. A real payment settled against that public pair on 7 December 2026, tx `2367dc9e3b49770a788fb25a8760e178a49087c0474f835474c32f58565c680d`, the payer's cost `0` and the sponsor charged `6,649,716`; `docs/x402-settlement-evidence.json` holds that record, its balances before and after, and the `403 verified_badge_required` refusal beside it.

Command 2's `token_id` comes back as `1169` and `status` as `Active`, with fourteen of its fifteen sub-checks `true` (the fifteenth reports `badge_embedding: extension`) — including `hash_matches_on_chain`, `owner_matches`, `contracts_match` and `verify_url_matches`.

**What holds it**

- `services/x402/test/payee-gate.mjs` — a seller that rotates to an unbadged payee, or a payee that changes after the card was drawn, is refused as `payee_changed`; a registry that cannot answer refuses rather than paying blind.
- `services/x402/test/fee-cap.mjs` — an estimate above `PENNY_X402_MAX_FEE_ENERGY`, or a spent budget, is refused before anything is signed.
- `services/x402/test/age-proof.mjs` — the challenge is single-use, the row only stands while verified and unexpired, and a refusal never walks back to verified.
- `apps/engine/test/x402-payer.test.ts` — the payer spends nothing unless a settled payment comes back, a moved payee before the signature is a refusal, and a payment signed before the request failed is `unknown`, not `refused`.
- `apps/engine/test/pay-agent-drift.test.ts` — it reads the Swift off disk and holds each `ApprovalKind` raw value to the engine's, both `faceIDReason` switches to each other, the plan-signed four (`PLAN_SIGNED_KINDS`) to the phone's set, the base58 alphabet over all 58 characters, and the two engine lines that are the fix. It proves the two sides say the same thing, not that the Swift compiles.
- `apps/engine/test/concordium-trust.test.ts`, `services/x402/test/badge.test.mjs` — the registry reads and the badge verdicts.
- `packages/shared/test/schemas.test.ts` — canonical JSON and `planHash`, the bytes the registry hashes and the device signs.

The whole suite, as measured on `main` at `18ef0d9` on 3 Dec 2026, is 889 tests across 68 files: **888 pass, 1 skip, 0 fail** (the skip is the check that reaches the live registry, which the three commands above do instead). The five PRs this file describes add their own tests on top; that is the number measured, not a projection.

**Where to read it**

`docs/CONCORDIUM.md` is the identity work, `docs/CONCORDIUM-AGENT-PAYMENTS.md` is the payments work, and `docs/x402-settlement-evidence.json` is what actually went on chain, each transfer cited by hash. `docs/SUBMISSION.md` and `docs/SUBMISSION-FORM.md` are the submission itself, including what each hash proves and what it does not.

### NEAR Hackathon — 1 to 14 Nov 2026

Built for **NEAR HACKATHON** (1 to 14 Nov 2026). The repository was created on 5 Nov 2026, so every commit is inside the hackathon window; there is no pre-hackathon baseline to separate. The code is MIT and the repository is public.

**Tracks:** `realworld`, `security`, `agents`, `privacy`.

**What was built**

- A crew of agents in iMessage: Penny, Mail, Finance, Invest, Guard, Errand, plus bots the user makes by text.
- One card per action. A connect link, a bill, an email draft, a reminder, a send, a swap and a new bot all arrive as cards; links never arrive as pasted URLs.
- Approvals with Face ID on the phone, or a WebAuthn passkey in the browser with no app to install. The server holds no user keys.
- Bills from Gmail: known Nigerian billers, amount and due date parsed by code, a reminder the day before, and a test-dollar bill payment on NEAR testnet.
- A Rust Guard contract with per-owner budgets and per-agent caps, deployed to testnet with no access keys.
- Private inference on NEAR AI Cloud with TEE attestation; the deployed engine reports `mode=enforce` and `verified=true`.

**How NEAR is used**

- A named account per user (`<slug>.penny-tobi.testnet`) and per agent, not a shared hot wallet.
- NEP-366 delegate actions: the phone or browser signs the action, the relayer pays gas, and the engine verifies the signed action byte for byte before relaying.
- The Guard contract enforces per-token per-tx and UTC-day caps, allowlists, expiry, pause, revoke and nonce on agent spending. The engine also checks policy before a card and again before relay; the contract is the backstop.
- tUSD on testnet is the demo stablecoin. The same code path uses USDC on mainnet.
- NEAR AI Cloud for inference, with Intel TDX and NVIDIA GPU evidence checked before money or mail tools run.

**Testnet and mainnet**

Everything in this demo runs on NEAR testnet with test funds. `DRY_RUN=0` is set only for the testnet engine; mainnet relay stays off. The demo biller and tUSD are testnet-only; `contracts/guard/mock-ft` never deploys to mainnet. Real billers are not payable yet.

**Proof and demo**

`PROOF.md` is a real run against the deployed testnet engine: a settled `0.1 NEAR` transfer ([receipt](https://testnet.nearblocks.io/txns/6F6eTAyyQH9YdM82fUfDgm6cFgPZE2bC6FbV7RNy4kSD)), a reused signature refused, an over-limit send blocked by Guard, a wrong key refused, and TEE attestation verified. The walkthrough video and X post are linked from the hackathon submission.

## Agent payments over x402

`quote_agent_service` asks a peer what it charges and the seller answers `402` with requirements: `amount`, `asset`, `payTo`, the network, what the buyer gets, and an expiry. The engine draws that as a quote card in the thread, in the exact atomic amount and against the exact account it would pay. The quote is free and it is how a buyer learns the price.

**The tap does not spend.** A press re-reads two things that can move: the payee's badge from the Concordium registry, and the seller's account from the seller itself. When both stand, the press turns that same card, at the same URL, into a `pay_agent` Face ID approval, and the payment starts only after the enrolled device signs that exact plan hash. If the badge does not verify, or `signer == payee` in the quote's payment requirements (the shape that would let a seller name the payer as its own payee), the press writes the reason onto the card and releases its claim: no signature, no transaction. A plan that moves between the press and the signature is refused on the second read.

**What bounds the spend.** The engine's `X402_MAX_CCD` caps one payment and defaults to `0.05` when unset; Guard runs on the card amount before the card and again before relay. The fee has its own ceiling, in energy rather than CCD so it holds when the rate moves: `PENNY_X402_MAX_FEE_ENERGY` defaults to `2000` per settlement and `PENNY_X402_FEE_BUDGET_ENERGY` to `20000` in a rolling hour, so an hour holds at most ten settlements at the ceiling (`services/x402/src/fee-cap.mjs`). Against `OBSERVED_TRANSFER_ENERGY = 635` and `OBSERVED_TRANSFER_MICRO_CCD = 5373126` recorded there — about 8,462 micro-CCD per energy on the presses that measured them — the ceiling sits near three times an observed transfer and the hour near thirty. An estimate above the ceiling is refused before anything is signed, and `/health` publishes `spentEnergy` and `resetsAt` so the budget is visible from outside.

**What went on chain.** `docs/x402-settlement-evidence.json` records five transfers, each cited by hash: the direct `pay.mjs` run `d46d701a352034c9ce6c0c094357b313ac185a605d694b8bb50130876508f837`, and four presses the engine itself made, named `guardPress`, `mergedPress`, `mainPress` and `rehearsalPress`, run from 28 November to 3 December 2026, with the three that record a block height at 51428271, 51430221 and 51617043. Every one is `500000` atomic CCD to the same payee, `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, and every one is `finalized`. The payer's recorded `cost` is `0` in each: a sponsor account paid the fee, with the sponsor's cost recorded per press (for example `5380604` micro-CCD on the first, `5835317` on the last). The refusal is in the file too: `403 verified_badge_required`, `settled: false`, no settlement header and no transaction.

## The over-18 proof

Paying a peer agent is one thing Penny will not do on your word alone. It needs a proof you are over 18, and the proof says the range, never the date.

The challenge is single-use and bound to one user and one DID. `apps/engine/src/repo/age.ts` claims a row with one atomic `pending → checking` update, so two concurrent presses cannot both use it; the row stands only while `state = 'verified'` and `valid_until` is in the future, and a refusal never walks a row back to verified. `apps/engine/drizzle/0016_moaning_true_believers.sql` is the whole shape: `age_proofs` holds a state, a challenge, a DID, the upper bound, the account, the range and an expiry — and no date of birth, because the engine never learns one.

The proof is built on the phone with `createWeb3IdProof` over `dob in [18, upper]`, where `PENNY_AGE_MIN` (or `AGE_MIN`) sets `upper`. It is verified in a child process on Node, because Bun cannot load `@concordium/web-sdk` 12, with a 120-second timeout; the row is written only on `ok: true`, and the result lasts 30 days before Penny asks again. When it has run out, the card says so plainly ("your proof that you are over 18 has run out") and stays pressable, so the fix is one tap away. Freezing your keys cancels everything in flight, the proof included.

## The public seller

`services/x402/src/server.mjs` is a small seller behind the same Guard: `GET /guard/review` is the paid resource, `GET /health` publishes `payTo`, `network`, price, facilitator and the fee budget's `spentEnergy`, and `GET /badge` publishes the payee's own badge alongside the account it is paid at.

It refuses to start on a lie. `PENNY_X402_PUBLIC_URL` must be an absolute `https` URL with no query and no fragment, so a `402` can never name a resource a buyer cannot reach. The order on every request is the same as everywhere else in Penny: the free quote first, then the badge check before settlement, then the fee ceiling, then anything signed. The buyer is the side that pins itself to testnet, and says so by name when it is not: `paying another agent runs on testnet only, and this build is on mainnet` (`apps/engine/src/x402/payer.ts`).

`docs/DEPLOY.md` is the runbook: seller behind Caddy, facilitator beside it in compose. **No hosted instance is live yet.** The runbook still carries a placeholder host, so `localhost` is what you get today; the three commands at the top of this README are the parts that answer from the internet.

## Try it

Text Penny's number on iMessage. Everything Penny does or proposes shows up as a card in the thread: a reminder set, an email drafted, a bill found, a payment. Small things (Undo a reminder, Edit a draft) are one tap. Anything that spends money or acts in your name (send, pay, post, send an email) needs Face ID. There are two ways to get the cards:

**1. With the app (live cards).** Install Penny from TestFlight, open it once and tap the setup link Penny texted you. Your key is made on the phone, behind Face ID, and never leaves it. From then on cards are live iMessage cards that change in place. Try:

- "send 0.1 NEAR to amara.testnet" → a Send card with a countdown → Approve with Face ID → the card flips to Sent with a View receipt button.
- "remind me to call mum at 7" → "Reminder set for 7am" with Undo. No Face ID.
- "email Amara the invoice" → "Email to Amara ready" with Send and Edit. Send asks for Face ID.
- "send 5000 NEAR to stranger.testnet" → a Blocked card. No approval card is ever sent for it.
- "add $20" → an Add money card and a copyable address for USDC on Base, Ethereum, Arbitrum or Solana. No Face ID: the address only receives.
- "what does the other agent charge for a review?" → an x402 quote card with the price and the account it pays, and nothing spent → Approve with Face ID → the card follows the payment and settles. A peer without a valid badge gets the reason on the card instead, and nothing is signed.

**2. Without the app (picture cards).** Just text Penny. Tap the setup link: your browser makes an approval key and a passkey behind Face ID. Cards arrive as picture links; tap one, then Approve with Face ID on the page. Penny checks the passkey on its server, sends the move, and sends a fresh card showing Sent or Blocked.

**3. With nothing installed (the public demo).** `PENNY_DEMO=1` serves `/demo`: a judge-driven
message thread that looks and behaves like the one Penny lives in. It renders the same cards the
phone gets (the engine's own render, not a mock-up), and tapping one opens the real card page, so
Face ID or a passkey, the signature check and the Guard decision all run live. The account behind it
is a throwaway that is never created on chain, so the one simulated step is the broadcast, and the
page says so next to the policy it enforces. The engine refuses to boot with the demo on mainnet.

```sh
bun run --cwd apps/web build   # the engine serves this build at /demo
PENNY_DEMO=1 bun run dev       # then open http://localhost:8787/demo
```

Text **freeze** any time (or tap Not me on a Blocked card, which asks you to confirm first): every key Penny trusts for you is switched off and every open card is cancelled. Text **unfreeze** to start again: Penny sends an Unfreeze card, and only Face ID on it (with the key that was switched off) turns your keys back on. A text alone never does.

Testnet only for now (`NEAR_NETWORK=testnet`, and Concordium testnet for the agent payments). Proof of the approval path: `PROOF.md`, from a real run against the deployed engine on 10 Nov 2026. All checks green, including a settled `0.1 NEAR` transfer ([receipt](https://testnet.nearblocks.io/txns/6F6eTAyyQH9YdM82fUfDgm6cFgPZE2bC6FbV7RNy4kSD)) and TEE attestation `enforce` with `verified=true`.

## What is unproven

- **The phone's half of the over-18 proof has never compiled.** `ios/PennyKit/Sources/PennyCore/AgeProof.swift` holds the two signed messages, the challenge parse and the presentation validator; there is no Swift toolchain on the machine this was built on, so it has not been built or run, and the Face ID sheet over a real quote has not been seen. The server half is tested. The device half is written and its source text is pinned by `apps/engine/test/pay-agent-drift.test.ts`, but nothing here has compiled or run it.
- **The public seller has no hosted instance.** The code path, the fee ceiling and the refusal are tested and the settlement evidence is on chain, but the runbook's host is still a placeholder, so nothing answers at a public URL for the seller today.
- **Concordium is testnet only here, and stays that way for now.** CCD on testnet is the paid asset. The buyer refuses on mainnet by name; the seller takes its CAIP-2 network from `NETWORK` and has never run on mainnet; and either way one payment is bounded by `X402_MAX_CCD`.
- **The payer, the sponsor and the payee are three accounts of one operator's identity, not independent parties.** They are separate accounts on chain with separate keys, and the accounting is real, but no second person participated.
- **The energy-to-CCD rate is observed, not promised.** The fee ceiling is in energy for that reason, and `OBSERVED_TRANSFER_MICRO_CCD` is a measurement of four recorded presses, not a schedule.

## Repo

```
apps/engine/      Bun + Hono API (webhook, crew, Guard, approvals, age proofs)
packages/shared/  zod schemas, bigint money, RFC 8785 canonical JSON, planHash, test vectors
packages/chain/   NEAR accounts, delegate actions + relayer, Intents, Glider
services/x402/    x402 seller, facilitator, fee cap, over-18 verifier child
ios/              PennyHost app + PennyMessages extension
souls/            one SOUL file per built-in agent
docs/             contracts and design
```

## Local run (dev, DRY_RUN)

| Do | See |
|---|---|
| install Bun 1.4 (`curl -fsSL https://bun.sh/install \| bash`) | `bun --version` |
| `bun install` | one root `bun.lock` |
| `cp .env.example .env` | dev defaults, `DRY_RUN=1` |
| `bun run typecheck` | no output = good |
| `bun test` | all suites green, no network |
| `bun run lint` | Biome clean |
| `bun run dev` | engine on http://localhost:8787, `/healthz` → `{"ok":true}` |

More: `apps/engine/README.md`. iOS: `ios/README.md`. The seller and its fee cap: `services/x402/`.

### Run the testnet proof

`bun run prove` with no settings runs every check against an in-process engine (fake chain, no transactions). For the real proof against a deployed testnet engine, set on the engine `NEAR_NETWORK=testnet`, `DRY_RUN=0`, the testnet relayer keys and `PENNY_PROVE_SECRET`, then run locally with `PUBLIC_BASE_URL`, `PENNY_PROVE_SECRET`, `PENNY_PROVE_ACCOUNT_ID` (a funded `*.testnet` account) and `PENNY_PROVE_PRIVATE_KEY` (its test key). The proof routes are off unless the secret is set and the engine refuses to boot with it on mainnet.

The Concordium side has its own runbook, `docs/CONCORDIUM.md` and `docs/CONCORDIUM-AGENT-PAYMENTS.md`: register, then pin the card, then bind the NEAR account, then press. The three commands at the top of this README check the result from outside, without any of these settings.

## Demo: pay a bill on testnet

| Do | See |
|---|---|
| Create a testnet account for the biller, e.g. `penny-demo-biller.testnet` | it exists on [testnet NearBlocks](https://testnet.nearblocks.io) |
| Set `NEAR_NETWORK=testnet`, `NEAR_RPC_URL=https://rpc.testnet.near.org`, the testnet app and relayer keys, and `PENNY_DEMO_BILLER_ACCOUNT=penny-demo-biller.testnet` | engine boots and talks to testnet |
| Set `NEAR_USDC_CONTRACT` to your Penny test dollar (tUSD) contract id, deployed from `contracts/guard/mock-ft` | every dollar action uses that token |
| Set `DRY_RUN=0` | Penny really sends. Left at its default `1`, nothing is sent: the card settles as a test run, the bill is not crossed off and its reminder stays, and Penny texts `paid (test run, nothing sent)` with no receipt on the card |
| Optional: set `PENNY_GUARD_CONTRACT=<shared guard id>` (e.g. `guard.penny.testnet`) | Guard also checks that user's allowance for the handling agent in the shared Guard contract, before the card and again before relay: paused/revoked/expired, allowlist for direct recipients, and the per-payment and daily caps. A failed read blocks. The agent is `<bot>.<NEAR_APP_ACCOUNT_ID>` (e.g. `invest.penny.near`), or `NEAR_APP_ACCOUNT_ID` for Penny. Unset = no contract check |
| Text Penny, open the setup link | your Penny account is made on testnet; its `account_id` is on your `users` row |
| Give that account tUSD: call `mint` on the tUSD contract from its owner account with `{"account_id":"<your penny account>","amount":"10000000"}` | 6 decimals, so `10000000` is `$10.00` |
| Text "connect my gmail" and authorize | Penny texts "gmail's connected ✓" and checks for bills |
| Email yourself: subject `Penny Demo Utility bill: $5.00 due <date>` | Mail texts you about the new bill |
| Text "pay it" | a card: `$5.00 in USDC`, paying `penny-demo-biller.testnet` |
| Approve with Face ID | the card goes to done, the bill is crossed off, the reminder is cancelled, and the card carries a View receipt button (only when the transfer really went out, so `DRY_RUN=0`) |

On both networks the bill card shows `$5.00 in USDC`; on testnet that token is tUSD, and the payment is the same token transfer (`ft_transfer`) as mainnet USDC. `PENNY_RELAYER_MAX_DEPOSIT_NEAR` caps NEAR the relayer fronts for one approval. A tUSD token transfer is not NEAR, so that cap does not block this demo. The mock token's `mint` is owner-only and never deploys to mainnet.

### Deploy notes

- **Migrations.** A fresh database runs `0000..0016` at boot, ending with `0016` (age proofs); `0015` adds funding quotes, `0014` persisted invest quotes, `0011` recurring commitments and `0010` the follow-up loop. All are additive. An environment that already ran an earlier shape of this branch's migrations must be dropped and recreated: the merged journal renumbers them, so drizzle skips main's `0005`/`0006`/`0007` or a later step fails on a missing column. There is no repair path; only a fresh database is supported. See `apps/engine/README.md`.
- **Concordium.** The registry tokens, the pinned card hashes and the CIS-8 binding are on testnet and already exist; deploying again means a new token, not a new row. Keep the card bytes stable between reads, or the on-chain hash stops matching and the badge check fails closed. `docs/DEPLOY.md` covers the seller.

## Safety defaults

- `DRY_RUN=1` until someone explicitly says go. Live relay needs `PENNY_ENV=mainnet` **and** `DRY_RUN=0` **and** a relayer key; the env schema fails closed. The payer refuses to pay another agent on mainnet by name (`apps/engine/src/x402/payer.ts`), and needs `X402_MAX_CCD` set to a positive amount.
- No user keys on the server. Ever.
- Mood never overrides money rules.
- `NEARAI_ATTESTATION=enforce` in `.env.example` (code default `off`). `enforce` needs `NEARAI_API_KEY` and blocks money and mail turns unless NEAR AI's TEE attestation and the response signature verify.

## Libraries

Bun · TypeScript · Hono · Drizzle ORM · Postgres (Neon) and PGlite with pgvector · zod · Vercel AI SDK · NEAR AI Cloud · `@near-js/*` · `@noble/curves` and `@noble/hashes` · Photon Spectrum (`spectrum-ts`, `@spectrum-ts/imessage`) · `@simplewebauthn/server` and `@simplewebauthn/browser` · `@resvg/resvg-js` · Composio · Langfuse · pino · ulid · `@phala/dcap-qvl` · React and Vite · Biome · Geist fonts (SIL OFL) · iOS: SwiftUI, CryptoKit, LocalAuthentication, Messages, App Attest, XcodeGen · Concordium: `@concordium/web-sdk` 12 (over Node, for the proof verifier) and the CIS-8004 and CIS-8 contracts on testnet.

## About this code

Much of this code was written with AI coding agents, under human review: every change is a pull request with tests, checked by CI (typecheck, tests, Biome, gitleaks).

Code counts from 19 Oct 2026.

## License

MIT. See `LICENSE`.
