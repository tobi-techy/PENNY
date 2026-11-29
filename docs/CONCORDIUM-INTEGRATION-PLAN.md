# Deep Concordium integration: plan

## Status (28 Nov 2026)

This header replaces the 16 November one, which said "nothing pushed yet" and listed Phase 2 as untouched. Both were true then and are false now.

- **Cards are live and serving.** `https://penny-passport.vercel.app` answers for the crew index and all four agents; the four card files at `/agents/<slug>/agent-card.json` return 200. Re-fetched 28 Nov 2026.
- **All four badges read valid**, with no issues and the served bytes matching the on-chain pins — the checks are spelled out below.
- **The CIS-8 binding is done** (plan item 5): `registerExternalKey` [`aece7c75`](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d) and `setExternalReference` [`89053076`](https://ccdexplorer.io/testnet/transaction/890530761e1b1194a37f71f27b8f4f3fec60dce2a5ab6f0412bde8a35c31c62c). The first is linked in the generated `CONCORDIUM_PROOF.md` (`verify.mjs` emits it from `config.cis8Binding.explorer`); the second is recorded in `config/concordium-agents.json` under `agents[penny].externalReference.txHash`, not in the generated proof. `owner_of_key` resolves to the owner account with `near_account = penny-tobi.testnet`; `agent_by_external_reference` returns token 1169.
- **The passport shows it** (item 7): Penny's page carries "Also answers to `penny-tobi.testnet (near:testnet)`". The other three pages show no binding row, because `externalReference` is set on token 1169 alone in `config/concordium-agents.json` and `apps/engine/src/passport/routes.ts` renders the row only when it is set.
- **Pushed.** The work is on a branch in [capy#27](https://github.com/tobi-techy/PENNY/pull/27), based on `droid/add-concordium`.

Still open: Phase 2.6 (`verify_agent` does not surface the external reference) and Phase 3 in full. Phase 1.4 is closed and was never open in this tree: `.github/workflows/ci.yml` has a `concordium-badges` job running `node --dns-result-order=ipv4first scripts/concordium/verify.mjs` on `cron: "17 3 * * *"`, on push to `main` and on every pull request, with no `continue-on-error`; `verify.mjs` sets `process.exitCode = allOk ? 0 : 1`, so a dead card host fails the job.

## Where we actually are

Done and verified on testnet:

- Owner account `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, headless identity, faucet funded.
- Four agents registered on canonical CIS-8004 `<12802,0>`: Penny 1169, Guard 1170, Invest 1171, Mail 1172.
- Four Agent Cards built from the MCP builders, pinned, and verified `badge_valid: true` with zero issues (28 Nov 2026; the 16 Nov outage and its cause are recorded below).
- `packages/concordium`: typed client, verdict mapping, 22 tests.
- `verify_agent` tool wired into the engine, off by default, 7 tests.
- Passport routes at `/agents`, `/agents/:slug`, `/agents/:slug/agent-card.json`, `/agents/:slug/card.png`, `/.well-known/agent-card.json`, 12 tests.

**Badge status: resolved.** On 16 November 2026 the badges were reading invalid, and it was not a contract problem: the pinned cards pointed at a temporary ngrok tunnel that had died, so every card URL returned 404 and the registry correctly reported `card_fetched: false` and `hash_matches_on_chain: false`.

Re-fetched on **28 November 2026**: all four `check-badge` calls return `badge_valid: true` with `issues: []` and every sub-check true (`on_chain_agent_found`, `status_active`, `hash_matches_on_chain`, `owner_matches`, `contracts_match`, `verification_present`, `verify_url_matches`), and the four served card files hash to exactly the pinned `cardSha256` values in `config/concordium-agents.json`. The cards live at `https://penny-passport.vercel.app/agents/<slug>/agent-card.json`.

## The one structural risk

The card URL is inside the bytes that get hashed and pinned on chain. So hosting is not a deployment detail, it is part of the identity. Every hosting change forces a re-pin and a new card hash. Until the cards live somewhere we intend to keep, we will keep re-breaking our own badges. That is why stable hosting is task 1, not task 6.

## Phase 1: make the evidence true again (no new concepts)

1. **Choose the permanent card host.** ✅ **Done: Vercel, static only.** See "Hosting" below for why the engine cannot go there. Run `bun run concordium:export` and deploy `apps/engine/public-static` as a static project.

   The exporter writes the pinned card bytes verbatim, the passport pages, `agents/index.json`, `.well-known/agent-card.json`, and a `vercel.json` that sets `content-type: application/json` plus `access-control-allow-origin: *` on the card paths, because a verifier on another origin has to be able to read them. It refuses to write a card whose bytes do not hash to the pinned SHA-256, so a bad pin fails the build instead of silently invalidating a badge.

   Automate the deploy with [`vercel build --prod` / `vercel deploy --prebuilt --prod`](https://vercel.com/docs/cli/deploy) so the exported directory is what ships. Vercel also serves `/agents/penny/agent-card.json` only if the file exists at that path, which is why the exporter writes both `agent-card.json` and `card.json`.

2. **Set `CONCORDIUM_CARD_BASE_URL`** to the chosen base and rebuild all four cards. ✅ **Done** — `https://penny-passport.vercel.app`, rebuilt and re-pinned.
3. **Re-pin** all four with `bun run concordium:register pin <slug> <card-url>`, then re-run `bun run concordium:verify` and confirm `badge_valid: true` with zero issues for all four. ✅ **Done** — see the badge status above.
4. **Guard against silent drift.** ✅ **Done.** `.github/workflows/ci.yml` runs `node --dns-result-order=ipv4first scripts/concordium/verify.mjs` on `cron: "17 3 * * *"`, on push to `main` and on every pull request, and `verify.mjs` exits non-zero when any badge or served card byte fails its check. A dead card host fails the job loudly instead of quietly invalidating four badges — the check that would have caught the 16 November outage. It landed in `cb02e38`, before this PR's base.

Done when: `CONCORDIUM_PROOF.md` shows four green badges against URLs we control, and CI re-checks them daily.

## Phase 2: make the identity binding real

5. **CIS-8 bind Penny's operator NEAR key.** ✅ **Done 16 Nov 2026.** ed25519 `be83f8c7…617a` bound with metadata `near_account = penny-tobi.testnet` ([`aece7c75`](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d)), then attached to token 1169 ([`89053076`](https://ccdexplorer.io/testnet/transaction/890530761e1b1194a37f71f27b8f4f3fec60dce2a5ab6f0412bde8a35c31c62c)). Resolved back on 28 Nov 2026: `owner_of_key` returns the owner account and `agent_by_external_reference` returns token 1169 with Penny's card hash. The registry labels the scheme `solana-ed25519` because it is an ed25519 key of the shape NEAR uses; the on-chain namespace `near:testnet` is what identifies it.
6. **Assert the binding inside `verify_agent`.** ⬜ **Still open.** When a badge check returns an `external_reference`, surface the NEAR account so the tool can answer "is this agent the same operator as that NEAR account". That is the actual product claim and it is currently unproven: `tools.ts` returns verdict, owner, status and checks, and nothing about the reference.
7. **Passport page shows the binding.** ✅ **Done for the token that has one.** Penny's page carries one line: "Also answers to `penny-tobi.testnet (near:testnet)`", next to a "Key binding" link to the CIS-8 transaction. The other three pages carry no binding row because only token 1169 has an `externalReference` in `config/concordium-agents.json`, and `apps/engine/src/passport/routes.ts` renders the row only when it is set.

Done when: `verify_agent` on Penny's badge returns both the Concordium owner and the bound NEAR account, and a test covers a mismatched binding.

## Phase 3: put the badge where the money decision happens

8. **Accountability fact on approval cards.** When the payee has a checked badge, add one fact line to the approval card. Constraint from `ARCHITECTURE.md`: do not touch `IntentPlan`, `planHash`, or the test vectors. Store the check result on the approval row, render it as a fact.
9. **`concordium_checks` append-only table.** Every `verify_agent` call writes subject, badge, network, verdict, checks, owner, checked at. No secrets, and no PII beyond a public badge string. This is the audit trail that makes the accountability claim concrete.
10. **Guard cites the verdict.** If Guard holds a recorded `invalid` or `revoked` verdict for a counterparty, the guard decision cites it. Still advisory: it must not silently block, and it must never claim a badge is required.

Done when: an approval card visibly carries the counterparty's badge verdict, and the verdict is reconstructable from the database after the fact.

## Phase 4: prove it end to end

11. **A live end-to-end test** (`apps/engine/test/concordium.e2e.test.ts`, skipped unless `CONCORDIUM_LIVE=1`) that hits the real registry for all four badges and asserts `verified`. ✅ **Done** — the file exists and is the one test `bun test` skips by default (710 pass, 1 skip on 28 Nov 2026), so CI never depends on a third party.
12. **Demo script pass.** ⬜ **Partly done.** `docs/DEMO.md` now exists as a three-minute run sheet. `docs/CONCORDIUM.md` section 10 is another thread's file and still needs the new URLs.
13. **Submission text.** ✅ **Done** — `docs/SUBMISSION.md`, rewritten 28 Nov 2026 with a verification path a judge can run, the evidence for each claim, and settlement marked pending rather than implied.

## Hosting

**The split:** Vercel hosts the static accountability surface. It cannot host the engine.

The engine is not serverless-shaped:

- It keeps state in PGlite on local disk (`new PGlite()` in `apps/engine/src/db/client.ts`), which does not survive a Vercel function.
- It is a long-lived process with rate limiters, an in-memory Concordium cache, and inbound iMessage webhooks that expect a stable origin (`PUBLIC_BASE_URL` also drives passkey `rpId`).
- Moving it would mean Postgres plus a queue plus a key custody rethink. Not a hackathon week, and it touches money and keys.

What Vercel is genuinely good for here: the four pinned Agent Cards and the passport pages. Those are pure reads over files in the repo. No database, no secrets, no money. That is exactly the slice that must be stable, because the card URL is inside the hashed bytes.

Deployed layout:

```
/                                   crew index
/agents/index.json                  machine-readable crew summary
/agents/:slug/                       passport page
/agents/:slug/agent-card.json        the pinned bytes (hashed on chain)
/agents/:slug/card.json              same bytes, transport alias
/agents/passport.css                 the one stylesheet
/.well-known/agent-card.json         Penny, for A2A discovery
```

Re-pinning after a host change is expected, not a mistake: the URL is part of the hashed document. Budget one re-pin per host change and avoid host churn.

## What this needed from you

All three asks in this section were answered — the login and the key on 16 November 2026, the push approval later. They are recorded with what proves each one rather than deleted, because the plan is unreadable without knowing what it was waiting on.

- **Push approval for `droid/add-concordium`.** ✅ Obtained. The work is on a branch in [capy#27](https://github.com/tobi-techy/PENNY/pull/27).
- **A Vercel login** so the cards could be deployed and re-pinned against the deployed URL. ✅ Obtained. The static export is deployed and serving: `https://penny-passport.vercel.app` and the four card files answered 200 when re-fetched on 28 November 2026.
- **A testnet ed25519 NEAR operator key** for the CIS-8 binding. ✅ Obtained and bound on chain: [`aece7c75`](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d), [`89053076`](https://ccdexplorer.io/testnet/transaction/890530761e1b1194a37f71f27b8f4f3fec60dce2a5ab6f0412bde8a35c31c62c).

Nothing here is waiting on a person. The one open engineering item in Phases 1 and 2 is surfacing the external reference in `verify_agent` (Phase 2.6); the CI drift check (Phase 1.4) has been running in `ci.yml` since `cb02e38`.

## Review findings from this pass

Three bugs found in my own work and fixed:

1. **Account lookups were silently broken.** The registry answers an owner account with `{account, agent_count, agents: []}`, not a single verdict. My schema rejected that as `invalid_response`, so `verify_agent` in account mode always returned `unavailable`. Added `verifyOwner`, which rolls up per-agent results and only reports `verified` when every agent passes. Live-confirmed against the four-agent account.
2. **Passport paths resolved against `process.cwd()`.** `bun run dev` runs from `apps/engine`, where `config/` and `agents/` do not exist, so the routes would 404 in dev. Now resolved from the module location, which works from the repo root, from `apps/engine`, and in a container at `/app`.
3. **The Docker image never copied `config/` or `agents/`.** The passport routes would have 404'd in production. Added both to the Dockerfile.

Also fixed: the passport cache ignored its config path, so two configs shared one cache entry.

One thing I left alone on purpose: `/agents` is not in `isWebPagePath`, so it gets its own header policy (`passportHeaders`) and stays indexable, unlike the approval pages. A passport that cannot be found is not a passport.

## Vercel assessment

Answered: **yes for the cards and passports, no for the engine.**

Implemented `scripts/concordium/export-static.mjs` (`bun run concordium:export`). It imports the same renderers the runtime routes use, so the static pages and the live pages cannot drift apart, and it writes only bytes that hash to the pinned values. 5 tests cover it:

- every exported card matches its pinned SHA-256
- `.well-known/agent-card.json` equals Penny's card byte for byte
- pages and `agents/index.json` are written, with no inline style
- `vercel.json` sets `application/json` and `access-control-allow-origin: *` on card paths
- a tampered card makes the export exit 1 with `!= pinned` instead of writing a bad pin

Verified over real HTTP on 28 November 2026: each agent's served card file hashes to exactly its pinned value — Penny `3484d6ce…5f25e44`, Guard `8414adfb…32c2e41ffb`, Invest `526367d2…cef1ea3497`, Mail `2832e329…0bc2f1dbe` — against the `cardSha256` entries in `config/concordium-agents.json`.

An earlier pass recorded `6f10957e…cb67` here as the served hash. That is a card revision from before the final re-pin, it matches none of the current pins, and calling it "the" served hash would have sent a reader looking for something that no longer exists.
