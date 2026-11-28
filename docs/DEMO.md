# Penny — three-minute demo run sheet

Recording target: **2:50**, hard stop at 3:00. Do not fill the time; a beat that runs short is fine, a beat that stalls is not.

**The rule for this video: every beat is real.** A payment beat is a testnet transaction with a hash on CCDExplorer, or it is the refusal. No simulated payments, no placeholder hashes, no mocked screens. If a beat is not working on the day, drop it and say what is missing — a dropped beat costs nothing, a faked one costs the submission.

Beats are in the order agreed with the Captain: badge check, then the check inside the conversation, then a buyer refused, then a buyer who is allowed through, then the permanent pages.

---

## The beats

| Time | Beat | What is on screen | Why a judge cares |
| --- | --- | --- | --- |
| 0:00–0:15 | Cold open | iMessage thread with Penny | It is a real product surface, not a console |
| 0:15–0:50 | Badge, verified live | Passport page → badge JSON → `sha256sum` | The badge resolves, and the served card bytes are the pinned bytes |
| 0:50–1:20 | Check inside the conversation | iMessage: Penny calls `verify_agent` and answers | Verification is available to the agent while it is deciding to pay |
| 1:20–1:50 | A buyer with no badge is refused | Terminal: `403 verified_badge_required` | Trust runs the unusual direction: the seller checks the buyer |
| 1:50–2:35 | A buyer with a badge pays, and settles | iMessage approve-and-pay **or** terminal `pay.mjs` → CCDExplorer | The whole loop closes in a real testnet transaction |
| 2:35–2:50 | The pages stay up | Passport index | Nothing here is a one-off screenshot; a judge can re-check it alone |

---

## Beat 1 — badge, verified live (0:15–0:50)

Pre-open three browser tabs, in this order:

1. `https://penny-passport.vercel.app/agents/penny`
2. `https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Wd81dn3JwiAs6agks?network=testnet`
3. `https://ccdexplorer.io/testnet/transaction/3d52e2e26098cef61dd818892bf182cfb842a4a3b6e7f8c3668b5fbf7f6a06e4`

Switch to the pre-opened tab 2 for the badge JSON and hold on `"badge_valid": true` for a beat. Do not click the page's **Check the badge** link mid-take: it is a plain `<a href>` with no `target` (`apps/engine/src/passport/routes.ts:265`), so it navigates this tab away to the same JSON and Beat 5 then has no agent page to come back from. Keep the same tab order in both dry runs.

Say: *"Four agents, one owner account. This badge resolves on chain, and the registry checks that the card that account published is still the card it pinned."*

Then the hash. This is pasted from the clipboard, not typed:

```bash
curl -s https://penny-passport.vercel.app/agents/penny/agent-card.json | sha256sum
```

Say: *"That hash is the one anchored on chain for token 1169 — so the bytes you got are the bytes the chain says they should be. If they ever stop matching, our own server returns 503 rather than serve them."*

Also on this page, one glance only, no narration: the line *"The badge proves the owner account published this card and controls it. It does not prove the agent is safe, correct, or honest, and it is not a payment guarantee."*

## Beat 2 — the check inside the conversation (0:50–1:20)

Penny must be running with Concordium verification **on** (the default is off):

```
CONCORDIUM_VERIFY=on
```

Type this into the iMessage thread, exactly:

```
verify JyP9WeDVZoYEmqQfdWWtd
```

That is Guard's badge, copied from `https://penny-passport.vercel.app/agents/guard`. **The badge string has to be in the message** — the `verify_agent` tool takes a badge or an account, and "check Amara's agent" gives it nothing to look up.

Expected answer: a plain-language verdict that the badge is valid, naming the owner account. Say: *"Penny just checked a counterparty against the registry from inside the thread, before it decides anything about paying them. If the registry is down, it refuses — it never assumes verified."*

If Penny answers without calling the tool, retype as `verify agent JyP9WeDVZoYEmqQfdWWtd`. If it still will not call the tool, cut this beat and say so — do not narrate a check that did not run.

## Beat 3 — a buyer with no badge is refused (1:20–1:50)

Facilitator and seller running (see Pre-flight). Terminal, one command, pasted:

```bash
cd services/x402 && \
PENNY_CONCORDIUM_SEED=/path/to/unbadged-seed.txt \
PENNY_X402_PAYER=<unbadged account address> \
node --dns-result-order=ipv4first src/pay.mjs 'http://localhost:4020/guard/review?topic=acme-ltd'
```

Expected, and exit code 1:

```
HTTP 403
{
  "error": "verified_badge_required",
  "message": "This agent only sells to agents that carry a Verified by Concordium badge, so a verified human stands behind the buyer.",
  ...
}
```

Say: *"Penny signed a payment to buy a review. Guard's endpoint asked the registry who is behind the buyer, found no badge, and refused — before it processed anything. Nothing was charged."*

## Beat 4 — a buyer with a badge pays, and it settles (1:50–2:35)

**Gate on this beat:** if no payment has a settled transaction hash by recording time, cut Beat 4 entirely and say in Beat 5 what is still pending. Do not substitute a 402 for a payment and do not narrate a settlement that did not happen.

**Preferred version, if PENN-3's approve-and-pay is live in iMessage:** text the service ask, Penny returns a quote card, approve it, and the settlement hash comes back in the same thread. Point at the hash, open it on CCDExplorer, hold on the confirmed transaction. Say: *"That is a real testnet payment: Guard quoted 0.5 CCD, Penny approved it through the same Guard-and-approval path as every other money move, and it settled."*

**Fallback version (use this if the iMessage path is not working by recording time):**

```bash
cd services/x402 && \
PENNY_CONCORDIUM_SEED=/path/to/payer-seed.txt \
PENNY_X402_PAYER=<badged funded payer address> \
node --dns-result-order=ipv4first src/pay.mjs 'http://localhost:4020/guard/review?topic=acme-ltd'
```

Expected:

```
HTTP 200
{ "reviewer": "Guard", "verdict": "caution", ... "paidBy": "<payer>", "settledIn": "CCD on Concordium testnet" }
settled: yes tx <hash>
explorer: https://ccdexplorer.io/testnet/transaction/<hash>
```

Paste that explorer URL into the browser and hold on the transaction. Say: *"Penny saw a 402, signed a sponsored transfer, and never held CCD for gas — the facilitator paid the fee. Paid in full and settled on testnet."*

Then, plainly: *"The approve-and-pay path inside the thread is being wired now; this is the same client it will call."*

**What Beat 4 needs, and why it does not work today.** x402 rule 9 requires the sponsor to be neither payer nor payee, and right now one account is all three — hence `sponsor_as_sender`. Three distinct funded testnet accounts are needed:

| Role | Account | Env |
| --- | --- | --- |
| Sponsor (pays the fee only) | owner account (already funded) | `PENNY_X402_SPONSOR` (defaults to owner) |
| Payer (holds the 0.5 CCD price) | a second account that owns a registered, badged agent | `PENNY_X402_PAYER` + `PENNY_CONCORDIUM_SEED` |
| Payee (receives the 0.5 CCD) | a third account | `PENNY_X402_PAY_TO`, or re-point Guard's on-chain `agentWallet` |

The payer is not just funded. Guard's gate calls `check_account_badges(owner_account)` and lets the request through only if an agent owned by that account has `badge_valid === true` (`payerHasBadge` in `services/x402/src/server.mjs`), so the payer needs its own owner account, its own pinned card and a passing verification. A funded key with no registered agent films the 403 from Beat 3, not a payment.

That is the piece nothing in this repo can currently produce. `scripts/concordium/register.mjs` pins testnet `ipIdentity 0` for identity issuance, and the 16 November attempt logged in `docs/CONCORDIUM-AGENT-PAYMENTS.md` failed on every route: provider unreachable, `extra --cred` rejected by the node, the two live providers needing onboarding. Until a second identity exists, Beat 4 cannot be recorded honestly — cut it and say in Beat 5 what is still pending.

Prefer re-pointing `agentWallet` on chain: it keeps "where to pay is read from the registry" true on camera. If you use `PENNY_X402_PAY_TO` instead, do not say `payTo` came from the registry in that take.

One check before recording: the seed file named by `PENNY_CONCORDIUM_SEED` must be the key for the address in `PENNY_X402_PAYER`, and nothing enforces it. `pay.mjs` only asserts an address was supplied, and web-sdk 12's `signTransaction` signs the digest without comparing the key to the sender in the header. A mismatch surfaces later, as an invalid signature at the facilitator's verify (rule 8) — and in Beat 3 not even there, because the gate reads the address out of the header and returns 403 before any verification runs. Derive the address from the seed once and compare it instead of trusting the refusal on camera.

## Beat 5 — the pages stay up (2:35–2:50)

Back to the passport index, `https://penny-passport.vercel.app/`. Scroll the four agents once.

Say: *"These pages outlive the video. Every badge, card hash and transaction behind them can be checked by a judge in a minute, without us."*

Stop recording. Do not add a summary card, a logo, or music.

---

## Pre-flight, T-30 minutes

Nothing in this list happens for the first time on camera.

1. **Is the seller's loop ready?** `curl -s localhost:4020/health` should answer with `payTo`, `price`, `network`, `facilitator`. If it 404s, the seller is not running.
2. **Dependencies.** `cd services/x402 && npm ci` (its own Node tree; the repo's `bun install` does not cover it).
3. **Facilitator.** `cd services/x402 && node --dns-result-order=ipv4first src/facilitator.mjs` — it needs the sponsor seed and must log that it is listening on 4021.
4. **Seller.** `cd services/x402 && node --dns-result-order=ipv4first src/server.mjs` — logs `payTo …`, `price 500000 (atomic CCD)`, `network`, `facilitator http://localhost:4021`.
5. **Everything remote still answers.** Fetch the four passport pages, the four card files and the four badge checks. Do not use an explorer page as the check: both CCDExplorer and CCDScan answer `200` for a transaction hash that does not exist, so the badge JSON is the only remote link whose content you can confirm. A dead link on camera is worse than a dropped beat.
6. **Penny with `CONCORDIUM_VERIFY=on`** — restart after changing the variable, then run Beat 2's message once to confirm the wording.
7. **A funded payer.** Check the payer's balance covers 0.5 CCD plus nothing else; the fee is the facilitator's.
8. **Two dry runs, end to end, timed.** Run one: all six beats, stopwatch, note where you ran long. Run two: identical to the take, in the same window and the same tab order.

## Recording recipe

- **Tooling.** macOS screen recording of the apps (window capture of Messages and the browser), not a full-desktop grab; `ffmpeg` only if a segment needs trimming. 1440×900 app windows, browser zoom 110%, terminal font 16px so the status code and the hash are legible at 720p.
- **Two surfaces, one story.** Messages window on the left, browser or terminal on the right, so a cut never loses the thread of what is being verified.
- **Do Not Disturb on, notifications off, one browser profile with no other tabs.** Close anything showing a seed, a `.concordium/` path, or a wallet balance you would not show a judge.
- **Cuts.** Cut dead air and loading, never causality: a beat that shows a result must show the action that produced it, in that order, in the same take.
- **Say the number.** Whenever a hash or an amount is on screen, say what it is out loud. A judge watching without sound should still see hash, explorer page, and confirmed status.
- **Export.** 1080p H.264 MP4, under three minutes, audio normalised and no music bed.
