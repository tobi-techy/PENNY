# Penny — three-minute demo run sheet

Recording target: **2:50**, hard stop at 3:00. Do not fill the time; a beat that runs short is fine, a beat that stalls is not.

**The rule for this video: every beat is real.** A payment beat is a testnet transaction with a hash on CCDExplorer, or it is the refusal. No simulated payments, no placeholder hashes, no mocked screens. If a beat is not working on the day, drop it and say what is missing — a dropped beat costs nothing, a faked one costs the submission.

Beats are in the order agreed with the Captain: badge check, then the check inside the conversation, then a buyer refused, then a buyer who is allowed through, then the public passport pages.

---

## The beats

| Time | Beat | What is on screen | Why a judge cares |
| --- | --- | --- | --- |
| 0:00–0:15 | Cold open | iMessage thread with Penny | It is a real product surface, not a console |
| 0:15–0:50 | Badge, verified live | Passport page → badge JSON → `sha256sum` | The badge resolves, and the served card bytes are the pinned bytes |
| 0:50–1:20 | Check inside the conversation | iMessage: Penny calls `verify_agent` and answers | Verification is available to the agent while it is deciding to pay |
| 1:20–1:50 | A buyer with no badge is refused | Terminal: `403 verified_badge_required` | Trust runs the unusual direction: the seller checks the buyer |
| 1:50–2:35 | A buyer with a badge pays, and settles | iMessage approve-and-pay **or** terminal `pay.mjs` → the `settled: yes` line → CCDExplorer | The whole loop closes in a real testnet transaction: 0.5 CCD settled, fee paid by a third account |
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

Say: *"That hash is the one anchored on chain for token 1169 — so the bytes you got are the bytes the chain says they should be. If the two ever diverged, the registry's next badge check would come back false, because it re-fetches the card and compares it to the pin."*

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

That error message is Guard's own copy ("a verified human stands behind the buyer", `services/x402/src/server.mjs:157`). Do not repeat the phrase as our claim: on testnet the badge means an agent registered on chain by an identity-backed owner account, and our own rules forbid calling the testnet identity a verified human (`docs/CONCORDIUM.md:48`). If you read the message aloud, read it as the seller's wording.

## Beat 4 — a buyer with a badge pays, and it settles (1:50–2:35)

**Gate on this beat:** the press produces a settled hash *through the engine*. If it does, film the press. If it does not, film `pay.mjs` settling and say plainly on camera that the card is the wrapper and the payment is the same code path. Both are honest; the second is weaker, and a judge will notice which one we chose. Never substitute a 402 for a payment, and never narrate a settlement that did not happen.

**Version A — the press (film this if PR #30 has landed).** Text the service ask, Penny returns a quote card, press **Approve and pay 0.5 CCD**, and the settlement hash comes back in the same thread. That path is `apps/engine/src/x402/payer.ts` on PR #30: the press re-reads the payee's badge at press time, refuses unless the state is `valid`, then spawns `services/x402/src/pay.mjs` — the same script Version B runs by hand — and reports `settled`, `refused` or `unknown`. Point at the hash, open it on CCDExplorer, hold. Say: *"That is a real testnet payment: Guard quoted 0.5 CCD, I approved it through the same approval path as every other money move, and the payment settled."*

**Version B — the payer script (works today, and this is what produced the settled hash in the submission).** Run it on branch `x402-settlement-proof` (PR #30): the credential parameter and the receipt read are there, and neither is on `droid/add-concordium`.

```bash
cd services/x402 && \
PENNY_CONCORDIUM_SEED=/path/to/identity-seed.txt \
PENNY_X402_PAYER_CREDENTIAL=1 \
node --dns-result-order=ipv4first src/pay.mjs 'http://localhost:4020/guard/review?topic=acme-ltd'
```

Expected, on screen and in the record. `[hh:mm:ss]` is the script's own timestamp; the figures are the recorded settlement's, read back from the chain:

```
[hh:mm:ss] HTTP 200
[hh:mm:ss] settled: yes tx d46d701a352034c9ce6c0c094357b313ac185a605d694b8bb50130876508f837
[hh:mm:ss] receipt: payer cost 0, fee 5373126 paid by 3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9
{ "reviewer": "Guard", "verdict": "caution", ..., "settledIn": "CCD on Concordium testnet" }
```

The hash line is the gate. The receipt line puts the sponsored-transaction claim on screen without leaving the terminal: the payer was charged `0`, the fee was `5,373,126` atomic, and a different account paid it. Then open `https://ccdexplorer.io/testnet/transaction/<hash>` and hold on the confirmed transaction.

Say, over the terminal: *"Penny saw a 402, signed a sponsored transfer, and never held CCD for gas — the facilitator paid the fee. 0.5 CCD settled on testnet, and the hash is public."*

Then, in the same breath, because a judge will ask: *"The card in the thread is the wrapper. This script is the payment, and the press runs this script. The press has not produced a hash yet, so I am not showing it as one that has."*

**What Beat 4 needs.** x402 rule 9 requires the sponsor to be neither payer nor payee, so three distinct accounts, all under the identity issued on 28 November:

| Role | Account | How the run names it |
| --- | --- | --- |
| Sponsor (pays the fee, never the price) | `3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9` — credential 0 | `PENNY_X402_SPONSOR` on the facilitator; it signs with credential 0 |
| Payer (holds and pays the 0.5 CCD) | `4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe` — credential 1, owner of buyer agent token 1560 | `PENNY_X402_PAYER_CREDENTIAL=1`; the address comes from `config/concordium-testnet-accounts.json` |
| Payee (receives the 0.5 CCD) | `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT` — Guard's registry wallet | the token's on-chain `agentWallet` |
| Control (Beat 3's refusal) | `3dYGZ9TRALDxmeY9S7VqPFkQyyNY2VsurDgTYMpvSoVTXc56iA` — credential 2, deliberately unbadged | `PENNY_X402_PAYER_CREDENTIAL=2` |

The three roles of the payment are three different accounts: sponsor `3YYM…`, payer `4Nmi…`, payee `3ewJ…`. The payee is Guard's own owner account, which is what makes the badge gate one-directional — the seller checks the buyer — and also what a judge means when he asks whether this is two-party trade. It is not. Say so if asked rather than being caught by it.

**Two processes, two credential settings.** The facilitator sponsors with the credential it signs with and refuses to start if `PENNY_X402_SPONSOR` is not that account, so the two terminals carry different variables:

```bash
# terminal 1 — facilitator signs as credential 0, which is the sponsor
PENNY_CONCORDIUM_SEED=/path/to/identity-seed.txt \
PENNY_X402_SPONSOR=3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9 \
node --dns-result-order=ipv4first src/facilitator.mjs

# terminal 2 — payer signs as credential 1
PENNY_CONCORDIUM_SEED=/path/to/identity-seed.txt \
PENNY_X402_PAYER_CREDENTIAL=1 \
node --dns-result-order=ipv4first src/pay.mjs 'http://localhost:4020/guard/review?topic=acme-ltd'
```

Do not leave `PENNY_X402_SPONSOR` to its default: the default is the registry owner account `3ewJGpdg…`, whose key is not in the seed, and `facilitator.mjs:64` throws `sponsor … is not the account credential 0 controls` at startup. That startup error is the intended behaviour — it fails before the payer commits rather than after, unlike the invalid-signature failure that used to land at verify. Both processes read the same seed file, the identity's: credential 0 is the sponsor, credential 1 the payer.

**The blocker this beat used to carry was wrong twice over.** It said the credential-0 account was the only one that could pay and named `3faPuks7…` as the payer. `services/x402/src/shared.mjs:52` on `droid/add-concordium` does hardcode `getAccountSigningKey(0, 0, 0)`, but PR #30 replaces that with `PENNY_X402_PAYER_CREDENTIAL`, and the recorded settlement was signed with credential 1 from the account in `config/concordium-testnet-accounts.json`. The `3faPuks7…` and `3MxMB6Ha…` addresses this sheet used to carry are superseded; the settlement and the badge on token 1560 belong to the accounts in that config file. One more trap for whoever types the command: `PENNY_CONCORDIUM_CREDENTIAL` is a retired name and raises an error, `shared.mjs:59`. The variable is `PENNY_X402_PAYER_CREDENTIAL`.

**One check before recording.** `pay.mjs` resolves the payer address from the credential in the accounts config, and nothing compares that address to the key in the seed: web-sdk 12 signs the digest without checking that the key is the sender's. Print the derived address once and compare it to `4NmiXhDn…` rather than trusting the refusal you will not get — a mismatch surfaces at the facilitator's verify, mid-take.

## Beat 5 — the pages stay up (2:35–2:50)

Back to the passport index, `https://penny-passport.vercel.app/`. Scroll the four agents once.

Say: *"These pages outlive the video. Every badge, card hash and transaction behind them can be checked by a judge in a minute, without us."*

Stop recording. Do not add a summary card, a logo, or music.

---

## Pre-flight, T-30 minutes

Nothing in this list happens for the first time on camera.

1. **Is the seller's loop ready?** `curl -s localhost:4020/health` should answer with `payTo`, `price`, `network`, `facilitator`. If it 404s, the seller is not running.
2. **Dependencies.** `cd services/x402 && npm ci` (its own Node tree; the repo's `bun install` does not cover it).
3. **Facilitator.** `cd services/x402 && PENNY_X402_SPONSOR=3YYMAmbz… PENNY_CONCORDIUM_SEED=… node --dns-result-order=ipv4first src/facilitator.mjs` — it must log that it is listening on 4021. If it throws `sponsor … is not the account credential 0 controls`, `PENNY_X402_SPONSOR` is still the default owner account; set it to the credential-0 address above and start again.
4. **Seller.** `cd services/x402 && node --dns-result-order=ipv4first src/server.mjs` — logs `payTo …`, `price 500000 (atomic CCD)`, `network`, `facilitator http://localhost:4021`.
5. **Everything remote still answers.** Fetch the four passport pages, the four card files and the four badge checks, and confirm each card's `sha256sum` still equals its pin in `config/concordium-agents.json`. Do not read a status code as the check: CCDExplorer and CCDScan both answer `200` for a transaction hash that does not exist. CCDExplorer's page body does separate the two — a real hash shows sender, block height and the contract function, a fake one says "Can't find the transaction" — while CCDScan renders in the browser and shows nothing in a plain fetch. A dead link on camera is worse than a dropped beat.
6. **Penny with `CONCORDIUM_VERIFY=on`** — restart after changing the variable, then run Beat 2's message once to confirm the wording.
7. **A funded, badged payer.** Open `4NmiXhDn…FFFe` on CCDScan and confirm the balance covers 0.5 CCD — do not film an unfunded account and do not take a provisioning report's word for the balance. Then run the registry's `check_account_badges` for that account and confirm `agent_count: 1`, `summary: { valid: 1, invalid: 0 }` and `badge_valid: true`; the record of that answer is `docs/x402-settlement-evidence.json` on `x402-settlement-proof`. Confirm the facilitator's sponsor is `3YYMAmbz…`, not the owner account, and that the seed in `PENNY_CONCORDIUM_SEED` derives both credential 0 and credential 1 of the same identity. The payer's 0.5 CCD and the sponsor's fee come out of that one seed; nothing else needs funding. Also confirm the buyer card's pinned URL still answers: `https://raw.githubusercontent.com/tobi-techy/penny/x402-settlement-proof/agents/buyer/agent-card.json`. That `agent_uri` is immutable on chain and the registry re-fetches it on every check, so if the branch is gone the badge turns invalid on the next read — and it would do it on the day, not on camera.
8. **Two dry runs, end to end, timed.** Run one: all six beats, stopwatch, note where you ran long. Run two: identical to the take, in the same window and the same tab order.

## Recording recipe

- **Tooling.** macOS screen recording of the apps (window capture of Messages and the browser), not a full-desktop grab; `ffmpeg` only if a segment needs trimming. 1440×900 app windows, browser zoom 110%, terminal font 16px so the status code and the hash are legible at 720p.
- **Two surfaces, one story.** Messages window on the left, browser or terminal on the right, so a cut never loses the thread of what is being verified.
- **Do Not Disturb on, notifications off, one browser profile with no other tabs.** Close anything showing a seed, a `.concordium/` path, or a wallet balance you would not show a judge.
- **Cuts.** Cut dead air and loading, never causality: a beat that shows a result must show the action that produced it, in that order, in the same take.
- **Say the number.** Whenever a hash or an amount is on screen, say what it is out loud. A judge watching without sound should still see hash, explorer page, and confirmed status.
- **Export.** 1080p H.264 MP4, under three minutes, audio normalised and no music bed.
