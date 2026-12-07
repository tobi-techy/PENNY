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
| 1:50–2:35 | A buyer with a badge pays, and settles | iMessage approve-and-pay → the hash in the thread → CCDExplorer (fallback: terminal `pay.mjs` → the `settled: yes` line) | The whole loop closes in a real testnet transaction: 0.5 CCD settled, fee paid by a third account |
| 2:35–2:50 | The pages stay up | Passport index | Nothing here is a one-off screenshot; a judge can re-check it alone |

---

## Beat 1 — badge, verified live (0:15–0:50)

Pre-open three browser tabs, in this order:

1. `https://penny-passport.vercel.app/agents/penny`
2. `https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Wd81dn3JwiAs6agks?network=testnet`
3. `https://ccdexplorer.io/testnet/transaction/3d52e2e26098cef61dd818892bf182cfb842a4a3b6e7f8c3668b5fbf7f6a06e4`

Switch to the pre-opened tab 2 for the badge JSON and hold on `"badge_valid": true` for a beat. Do not click the page's **Check the badge** link mid-take: it is a plain `<a href>` with no `target` (`apps/engine/src/passport/routes.ts:274`), so it navigates this tab away to the same JSON and Beat 5 then has no agent page to come back from. Keep the same tab order in both dry runs.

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

That is Guard's badge, copied from `https://penny-passport.vercel.app/agents/guard`. **The badge string has to be in the message** — the engine routes a badge check to the registry before the model sees the text (`apps/engine/src/inbound.ts:178-192`), and the parser needs a badge or an account to look up; "check Amara's agent" gives it neither.

Expected answer: one bubble, *"that badge checks out on chain. it's JyP9WeDVZoYEmqQfdWWtd."*, above a badge card whose rows are Badge, Status, Owner and Network (`apps/engine/src/concordium/trust.ts:158-170`). The owner account is on the card, not in the bubble. Say: *"Penny just checked a counterparty against the registry from inside the thread, before it decides anything about paying them. If the registry is down it says it cannot confirm the badge — it never assumes verified."*

No tool call appears in the thread by design: the answer comes from that registry route and the model never sees the message. If the reply is anything else, the badge string was mangled — retype `verify JyP9WeDVZoYEmqQfdWWtd`. If it still does not answer from the registry, cut this beat and say so — do not narrate a check that did not run.

## Beat 3 — a buyer with no badge is refused (1:20–1:50)

Facilitator and seller running (see Pre-flight). Terminal, one command, pasted:

```bash
cd services/x402 && \
PENNY_CONCORDIUM_SEED=/path/to/identity-seed.txt \
PENNY_X402_PAYER_CREDENTIAL=2 \
PENNY_X402_PAYER=<unbadged account address> \
node --dns-result-order=ipv4first src/pay.mjs 'http://localhost:4020/guard/review?topic=acme-ltd'
```

`PENNY_X402_PAYER_CREDENTIAL=2` is not decoration. The script signs with the credential index it is handed (`services/x402/src/shared.mjs:74-86`, `:281`), so leaving it unset falls back to `0` (`:81`) and signs with the sponsor's key while the message claims the control account — which the ownership check now refuses before a signature exists, naming both the account and the credential that would work (`:183-229`), rather than producing a signature that dies at the facilitator's verify. The `control` entry in `config/concordium-testnet-accounts.json` is the payer at credential 2.

Expected, and exit code 1:

```
HTTP 403
{
  "error": "verified_badge_required",
  "message": "This agent only sells to agents registered with a valid Verified by Concordium badge in the Concordium agent registry, so a registered, badged agent stands behind the buyer.",
  ...
}
```

Say: *"Penny signed a payment to buy a review. Guard's endpoint asked the registry who is behind the buyer, found no badge, and refused — before it processed anything. Nothing was charged."*

That error message is Guard's own copy, and on `droid/add-concordium` it reads "…so a registered, badged agent stands behind the buyer"; the earlier branch wording ("a verified human stands behind the buyer") is gone from the seller. Either way do not repeat the phrase as our claim: on testnet the badge means an agent registered on chain by an identity-backed owner account, and our own rules forbid calling the testnet identity a verified human (`docs/CONCORDIUM.md:48`). If you read the message aloud, read it as the seller's wording.

## Beat 4 — a buyer with a badge pays, and it settles (1:50–2:35)

**Gate on this beat:** the press produces a settled hash on screen. It has, three times through this press, in blocks `51419319`, `51428271` and `51430221`. `34f9dbafe6a6c6330a2003b03400659cf982ed458672783560e9a13fcb7a443c` is the press from the merged branch at `cb53766`: settled at 01:19:53 UTC on 29 November 2026, block `db8fcc16…f877caf7`, run from a checkout detached at that commit with the facilitator, seller and engine killed and restarted from it first, so nothing from before PR #39 was in the path. The receipt's own numbers: 500,000 atomic CCD from `4NmiXhDn…FFFe` to `3ewJGpdg…dpujfT`, the payer's `cost: "0"`, the sponsor `3YYMAmbz…` charged `5,421,060`. The payer's own history, read on 3 December 2026, is twenty transactions: seventeen finalized transfers of 500,000 atomic CCD to the registry wallet at block heights `51417859` through `51617043`, one incoming 20,000,000,000-atomic transfer, two contract invocations. The newest two transfers, blocks `51616925` and `51617043`, are cited nowhere; #45 records the second as `rehearsalPress` ([`35efb1a5…6b038c`](https://ccdexplorer.io/testnet/transaction/35efb1a55b33a8cbaef5794db0ad74b8265fd6049657ee8df941e7a52e6b038c)) — the seventeenth transfer, a rehearsal of this beat, not one of the four cited — and the first, `910da70c…983a60`, has no record at all. All four are recorded in `docs/x402-settlement-evidence.json`: the script settlement, the 28 November press under `guardPress`, the press from the merged tree under `mergedPress` with its `cb53766` checkout, block `51428271` and post-press balances, and the press from `main` under `mainPress` — `e5f859e608004896bdf6800eedf1c62a07aee07f85db842c27e52138dd70d213`, from a checkout at `cfdee004` (`main` `bfea179` plus the signer-shape fix `main` now carries), settled at 02:24:53 UTC on 29 November 2026 in block `51430221`, the payer's `cost` `0` and the sponsor `3YYMAmbz…` charged `5,492,570`. The file's `balances` block is the 28 November snapshot, so the post-press figures are the ones in `mergedPress.balancesAfter` and `mainPress.balancesAfter`. The 28 November `2f264730…` keeps its own place: the same press on a drawn card, from a local merge of PR #28 and PR #30 before they landed, with its card, hash and the seller's gate log in `docs/x402-settlement-evidence.json` under `guardPress`. The 28 November run drove the shipping press handler with the message port in memory instead of iMessage and an in-process database instead of the deployed Postgres, so the filmed take is the first time this path runs through the real message thread — if it refuses on the day, say so and take the fallback rather than describing the recorded run as if it were filmed. The harness lives at `apps/engine/scripts/x402-live-press.ts` on `droid/add-concordium`, where it moved in `ddad443`; the recorded run predates that move and its own evidence (`guardPress.what`) still names the earlier `apps/engine/test/` location. Film the press. The script take below is the fallback for the day the phone or the seller misbehaves, and it is the same payment code either way — same payer account, same payee, same facilitator.

**The take — the approve press.** Text the service ask, Penny returns a quote card, read the card out loud, press **Approve and pay 0.5 CCD**, and the settlement hash comes back in the same thread. The press is `apps/engine/src/x402/payer.ts` and `plan.ts` on PR #28: the plan carries the payee, the price and the badge the card thread showed; the press re-reads that badge from the registry at press time, refuses unless the state is `valid`, then spawns `services/x402/src/pay.mjs` — the same script the fallback runs by hand — and reports `settled`, `refused` or `unknown`. On the iMessage transport the card moves `ready` → `approving` → `done` (`apps/engine/src/cards/actions.ts:288`, `:432`); on the `/demo` web transport it moves `ready` → `done` with nothing in between, because `editCard` there is an empty method (`apps/engine/src/ports/demo-messaging.ts:66`). This take is the iMessage thread, so the `approving` state is what the thread shows; do not describe an intermediate state a `/demo` viewer will never see.

The recorded card, so you recognise the shape on the day:

- `Price: 0.5 CCD`
- `Pay to: 3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`
- `Agent badge: Penny · JyP9Wd81dn3JwiAs6agks`
- `Network: ccd:4221332d34e1694168c2a0c0b3fd0f27`

Those four rows are the whole card. The card's data carries seven: `What you get`, `Most I can send: 1 CCD per payment` and `Before it pays: I only pay agents whose badge is valid now — checked 20:20 UTC` are appended in `apps/engine/src/concordium/trust.ts:352-383`, and the draw keeps the first four — `card.lines.slice(0, 4)`, `apps/engine/src/cards/render.ts:160` — so the image shows the price, the payee, the badge and the network and nothing else. Say the cap and the gate sentence aloud rather than pointing at them: they are in the card's data, not in the drawn picture, and the card layout is not changing this week.

and it came back `result: Paid the other agent`, `paid: 0.5 CCD`, with the hash in the thread. Point at the hash, open `https://ccdexplorer.io/testnet/transaction/2f264730649000c47cc44fc2b768cf6d65ef399ab55dcf0cfc28de3b8976728f`, hold. Say: *"That is a real testnet payment: Guard quoted 0.5 CCD, I pressed pay on the card that carried the quote, and it settled."*

**Do not say "I approved it through the same approval path as every other money move".** That sentence is false for this press. On a pay plan the press goes straight to `payQuoted` (`apps/engine/src/cards/actions.ts:117-118`) and nothing signs with a device key — no Face ID, no Guard call — which the code says in its own words at `:258-271`. What stands in for approval is the plan: the card names the payee, the atomic amount, the badge behind it and an expiry, the payee's badge is re-read from the registry before the payer starts, a badge that is not valid now stops the payment, and the payer caps the child at the card's amount. Say that instead, and say the gap plainly if a judge asks: the typed approval rail that would put this behind Face ID is not in this build.

**What the merged branch does with the credential, and what is not yet proven.** The engine press (PR #28) and the credential parameter (PR #30) are both on `droid/add-concordium`, and PR #37 (`8e38d80`) removed the two credential-0 guards that landed after the recorded run. A build started with `X402_PAY=1` and `X402_PAYER_CREDENTIAL=1` now boots: `apps/engine/test/x402-config.test.ts:149` asserts exactly that, with `payBootProblems` returning no problems for the index `1`. The press forwards the index to the script as `PENNY_X402_PAYER_CREDENTIAL` and the card's account as `PENNY_X402_PAYER` (`apps/engine/src/x402/payer.ts:191`, `:193`, mapped at `:132-137`); the child signs at the index it is handed (`services/x402/src/shared.mjs:281`) and takes the account variable as the payer's own claim about which account that signature is for (`:104-107`), so the two settings have to agree or the child refuses before it signs, naming the account and the credential that fits it (`:183-229`). A credential the child cannot resolve to an account stops it before it signs, and the engine puts that sentence on the card — "credential 1 has no known account; set PENNY_X402_PAYER or run the provisioning script" — as a `refused`, not an `unknown` (`apps/engine/test/x402-payer.test.ts:445`). The press settled from this tree on 29 November — `34f9dbaf…7a443c` — so what the filmed take adds is the transport, not the money path: the recorded settlement in the evidence file ran with the message port in memory, and this one runs through the real iMessage thread. The guards have a history of their own: `f2ca58c` at 20:03 on 28 November made the boot refusal unconditional; `59c5154` at 20:20:58 exempted a credential that named its account and relaxed the press-time test to a digits check; `9a0adad` at 20:41 restored the unconditional boot refusal at `config.ts:147` and made the press refuse any credential but `0` at `payer.ts:372` (`git show 9a0adad:apps/engine/src/x402/payer.ts`); and `8e38d80` took both out once the child could sign the index it was handed. Every step up to `9a0adad` was written while the child could sign credential 0 only, and the twenty minutes between the middle steps are exactly the hole the guards existed to close: a credential-1 press passed both engine checks while the child still signed credential 0. The recorded run at 20:20:50 settled as credential `1`, so the tree it ran on cannot have carried the press-time refusal — that the guard was absent is inferred, not read, since a refused press cannot settle — and that tree was never published; its evidence file also names the harness's earlier path because the harness moved from `apps/engine/test/` to `apps/engine/scripts/` at `ddad443`, eight minutes after the run.

**The fallback — the payer script.** Run it from `droid/add-concordium`, where the credential parameter and the receipt read now sit. It is the payment the card makes, with the card removed; the hash below is the other settled payment, `d46d701a…`.

```bash
cd services/x402 && \
PENNY_CONCORDIUM_SEED=/path/to/identity-seed.txt \
PENNY_X402_PAYER_CREDENTIAL=1 \
node --dns-result-order=ipv4first src/pay.mjs 'http://localhost:4020/guard/review?topic=acme-ltd'
```

Expected, on screen and in the record. `[hh:mm:ss]` is the script's own timestamp; the figures are the recorded settlement's, read back from the chain:

```
[hh:mm:ss] HTTP 200
[hh:mm:ss] settled: yes tx 2367dc9e3b49770a788fb25a8760e178a49087c0474f835474c32f58565c680d
[hh:mm:ss] receipt: payer cost 0, fee 6649716 paid by 395WgiTqnaEK5pYJnCD3Sk2XSvJBpMnEb2qRmKRdfKTwYnBBr1
{ "reviewer": "Guard", "verdict": "caution", ..., "settledIn": "CCD on Concordium testnet" }
```

The hash line is the gate. The receipt line puts the sponsored-transaction claim on screen without leaving the terminal: the payer was charged `0`, the fee was `6,649,716` atomic, and a different account paid it. Then open `https://ccdexplorer.io/testnet/transaction/<hash>` and hold on the confirmed transaction.

Say, over the terminal: *"Penny saw a 402, signed a sponsored transfer, and never held CCD for gas — the facilitator paid the fee. 0.5 CCD settled on testnet, and the hash is public."*

Then, and only if this is the version you filmed: *"The card in the thread is the wrapper. This script is the payment, and the press runs this script."*

**What Beat 4 needs.** x402 rule 9 requires the sponsor to be neither payer nor payee, so three distinct accounts, all under the identity re-provisioned on 7 December (the earlier identity, `3YYM…` / `4Nmi…` / `3dYGZ…`, is what the dated November runs above used and what their hashes settle against):

| Role | Account | How the run names it |
| --- | --- | --- |
| Sponsor (pays the fee, never the price) | `395WgiTqnaEK5pYJnCD3Sk2XSvJBpMnEb2qRmKRdfKTwYnBBr1` — credential 0 | `PENNY_X402_SPONSOR` on the facilitator; it signs with credential 0 |
| Payer (holds and pays the 0.5 CCD) | `4pdTMhHLQfNy5Er5eV21i5FjaYFbeGm3ST2cSd24LHbRXoyBqH` — credential 1, owner of buyer agent token 1959 | `X402_PAYER_CREDENTIAL=1` for the engine, `PENNY_X402_PAYER_CREDENTIAL=1` for the script; the address comes from `config/concordium-testnet-accounts.json` |
| Payee (receives the 0.5 CCD) | `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT` — Guard's registry wallet | the token's on-chain `agentWallet` |
| Control (Beat 3's refusal) | `39s2f3garitZKJGA4TW4m16ouuLMgJmmMECWUxweKJFGD47PkG` — credential 2, deliberately unbadged | `PENNY_X402_PAYER_CREDENTIAL=2` |

The three roles of the payment are three different accounts: sponsor `395Wgi…`, payer `4pdTMh…`, payee `3ewJ…`. The public seller is already deployed, so no local seller is needed for the take: set `X402_SERVICE_URL=https://penny-x402-seller.fly.dev/guard/review`, and the press pays against the same publicly reachable endpoint a judge can `curl`. The payee is Guard's own owner account, which is what makes the badge gate one-directional — the seller checks the buyer — and also what a judge means when he asks whether this is two-party trade. It is not. Say so if asked rather than being caught by it.

**Three processes, two naming schemes.** The engine reads `X402_*`; the Node services read `PENNY_X402_*`; `apps/engine/src/x402/payer.ts` translates across the boundary and hands the child nothing else.

```bash
# terminal 1 — facilitator signs as credential 0, which is the sponsor
PENNY_CONCORDIUM_SEED=/path/to/identity-seed.txt \
PENNY_X402_SPONSOR=395WgiTqnaEK5pYJnCD3Sk2XSvJBpMnEb2qRmKRdfKTwYnBBr1 \
node --dns-result-order=ipv4first src/facilitator.mjs

# terminal 2 — seller
node --dns-result-order=ipv4first src/server.mjs

# terminal 3 — Penny, drawing the card and paying as credential 1 through the press
cd apps/engine && \
X402_PAY=1 DRY_RUN=0 X402_QUOTE=on \
CONCORDIUM_VERIFY=on CONCORDIUM_NETWORK=testnet \
X402_PAYER_SEED_PATH=/path/to/identity-seed.txt \
X402_PAYER_ACCOUNT=4pdTMhHLQfNy5Er5eV21i5FjaYFbeGm3ST2cSd24LHbRXoyBqH \
X402_PAYER_CREDENTIAL=1 \
X402_MAX_CCD=1 \
bun src/main.ts
```

`X402_QUOTE=on` is what builds the quote client the card comes from (`apps/engine/src/main.ts`); it defaults to `off`, and with it off the engine answers "i can't read another agent's price on this engine: it isn't set up." and draws no card, so there is no Approve and pay button to press. `X402_SERVICE_URL` defaults to `http://localhost:4020/guard/review`, which is where terminal 2's seller listens; point it at `https://penny-x402-seller.fly.dev/guard/review` to press against the deployed seller and skip terminal 2. For the fallback take, terminal 3 is the `pay.mjs` command above instead, and the engine only needs `CONCORDIUM_VERIFY=on`.

`X402_MAX_CCD` is not optional: its default is `0.05` and the press refuses a 0.5 CCD price against it, by design. Do not leave `PENNY_X402_SPONSOR` to its default either: the default is the registry owner account `3ewJGpdg…`, which has no key in the identity seed, and `services/x402/src/facilitator.mjs:69-72` throws `sponsor … is not the account credential 0 controls (…)` at startup. That startup error is the intended behaviour — it fails before the payer commits rather than after, unlike the invalid-signature failure that used to land at verify.

Set `PENNY_CONCORDIUM_SEED` explicitly on both services. With it unset, `services/x402/src/shared.mjs` falls back to the repo's own `.concordium/seed.txt`, which derives the owner account's credential-0 key — so the sponsor check passes, the facilitator starts, and the payer's credential-1 signature fails at verify, mid-take. The check only protects you when the seed is the identity's.

**The blocker this beat used to carry was wrong twice over.** It said the credential-0 account was the only one that could pay and named `3faPuks7…` as the payer. `services/x402/src/shared.mjs` used to hardcode `getAccountSigningKey(0, 0, 0)` (`git show 9a0adad:services/x402/src/shared.mjs`, line 52); it now derives the key for the credential it is handed at `:281`, and both recorded settlements were signed with credential 1 from the account in `config/concordium-testnet-accounts.json`. The last thing in front of it was the engine's own credential-0 guard, added in `9a0adad` after that settlement and taken out with the other one in `8e38d80`, not the script. The `3faPuks7…` and `3MxMB6Ha…` addresses this sheet used to carry are superseded; the settlements and the badge on token 1560 belong to the accounts in that config file. One more trap for whoever types the command: `PENNY_CONCORDIUM_CREDENTIAL` is a retired name and raises an error, `shared.mjs:75-78`. The variable is `PENNY_X402_PAYER_CREDENTIAL`.

**The credential is checked against the account before anything signs.** Both entries resolve their signer through `services/x402/src/shared.mjs:252-288`, which derives the public key at `PENNY_X402_PAYER_CREDENTIAL`, reads the named account's accepted keys off the chain, and refuses unless that key is one of them — before `buildBasicAccountSigner` is built (`:281`), because deriving a key says nothing about the account it opens. The check is `assertCredentialOwns`, `:183-229`, called from `loadSigner` at `:274`; `services/x402/src/pay.mjs:79` and `services/x402/src/facilitator.mjs:58` are the two callers. So a mismatch fails on the spot, with the addresses named, instead of surfacing as `invalid signature` at the facilitator's verify and costing the take: the child exits 4 (`PAYER_ACCOUNT_MISMATCH_EXIT`, `:129`) with a `PayerAccountMismatch`, and its sentence is the refusal reason the engine stores: the child prints `error: e.message` as JSON before exiting (`pay.mjs:82-86`), and `apps/engine/src/x402/payer.ts:397-412` reads that `error` field as the reason. The stderr fallback for a child that names nothing is `complaintOf`, `:241`. The clause that survives the card's 120-character cut (`apps/engine/src/cards/actions.ts:400`, and the window is asserted in `services/x402/test/payer-credential.mjs:102-105`) is the address, the credential that was named, and the setting that fixes it — naming the control account against the payer address reads `credential 2 does not control 4NmiXhDn… — set X402_PAYER_CREDENTIAL=1.` The rest of the sentence is for a shell reader: which credential of the seed does control that account, the account the named credential actually signs as when the config can place it, and a closing `Nothing was signed.` A credential with no provisioned account has no second address to name, so the sentence promises the account and the credential that controls it, not always two addresses; both branches are pinned in `services/x402/test/payer-credential.mjs` (`:103`, `:128`).

For the press take confirm the pair anyway, because the engine forwards them and a wrong pair now buys a refusal beat on camera rather than a broken settlement: `X402_PAYER_ACCOUNT` becomes `PENNY_X402_PAYER` (`apps/engine/src/x402/payer.ts:132-137`) and must name `4NmiXhDn…`; `X402_PAYER_CREDENTIAL` becomes `PENNY_X402_PAYER_CREDENTIAL` (`:139-144`) and must be `1` — unset is `0` (`:142`), which the check then refuses against that account. In the fallback, terminal 3 is `pay.mjs` reading the same seed directly, so `PENNY_X402_PAYER_CREDENTIAL=1` is the setting it needs.

## Beat 5 — the pages stay up (2:35–2:50)

Back to the passport index, `https://penny-passport.vercel.app/`. Scroll the four agents once.

Say: *"These pages outlive the video. Every badge, card hash and transaction behind them can be checked by a judge in a minute, without us."*

Stop recording. Do not add a summary card, a logo, or music.

---

## Pre-flight, T-30 minutes

Nothing in this list happens for the first time on camera.

1. **Is the seller's loop ready?** `curl -s localhost:4020/health` should answer with `payTo`, `price`, `network`, `facilitator`. If it 404s, the seller is not running.
2. **Dependencies.** `cd services/x402 && npm ci` (its own Node tree; the repo's `bun install` does not cover it).
3. **Facilitator.** `cd services/x402 && PENNY_X402_SPONSOR=3YYMAmbz… PENNY_CONCORDIUM_SEED=… node --dns-result-order=ipv4first src/facilitator.mjs` — it must log that it is listening on 4021. Pass the seed as a real value, never leave it unset: the fallback is the repo's `.concordium/seed.txt`, which derives the owner account's credential-0 key, so the sponsor check passes against the wrong account and the failure moves to verify, mid-take. If it throws `sponsor … is not the account credential 0 controls`, `PENNY_X402_SPONSOR` is still the default owner account; set it to the credential-0 address above and start again.
4. **Seller.** `cd services/x402 && node --dns-result-order=ipv4first src/server.mjs` — logs `payTo …`, `price 500000 (atomic CCD)`, `network`, `facilitator http://localhost:4021`.
5. **Everything remote still answers.** Fetch the four passport pages, the four card files and the four badge checks, and confirm each card's `sha256sum` still equals its pin in `config/concordium-agents.json`. Do not read a status code as the check: CCDExplorer and CCDScan both answer `200` for a transaction hash that does not exist. CCDExplorer's page body does separate the two — a real hash shows sender, block height and the contract function, a fake one says "Can't find the transaction" — while CCDScan renders in the browser and shows nothing in a plain fetch. A dead link on camera is worse than a dropped beat.
6. **Penny with `CONCORDIUM_VERIFY=on` and the press settings** — restart after changing them, then run Beat 2's message once to confirm the wording. For the press take, the tree must be `droid/add-concordium` at `cb53766` or later — that is the commit the 29 November press settled from, and it carries PR #39 (`services/x402/test/payer-credential.mjs`):  `apps/engine/src/x402/payer.ts` hands the index to the script and `services/x402/src/shared.mjs` derives the key at it, so `git log --oneline` should show PR #37's `8e38d80`, the commit that forwards the credential instead of pinning it to `0`. Confirm `X402_PAY=1`, `DRY_RUN=0`, `X402_QUOTE=on`, `X402_MAX_CCD=1`, `X402_PAYER_ACCOUNT=4NmiXhDn…FFFe`, `X402_PAYER_CREDENTIAL=1` and `X402_PAYER_SEED_PATH` at the identity seed; a press with any of them wrong refuses and names the setting rather than paying.
7. **A funded, badged payer.** Open `4pdTMhHL…oyBqH` on CCDScan and confirm the balance covers 0.5 CCD — do not film an unfunded account and do not take a provisioning report's word for the balance. Then run the registry's `check_account_badges` for that account — live, because the evidence file records the two payments and the refusal, not this read; call the registry MCP with `tools/call check_account_badges {"owner_account": "4pdTMhHLQfNy5Er5eV21i5FjaYFbeGm3ST2cSd24LHbRXoyBqH", "network": "testnet"}` — and confirm `agent_count: 1`, `summary: { valid: 1, invalid: 0 }` and `badge_valid: true`. Confirm the facilitator's sponsor is `3YYMAmbz…`, not the owner account, and that the seed in `PENNY_CONCORDIUM_SEED` derives both credential 0 and credential 1 of the same identity. The payer's 0.5 CCD and the sponsor's fee come out of that one seed; nothing else needs funding. Also confirm the buyer card's pinned URL still answers: `https://raw.githubusercontent.com/tobi-techy/penny/x402-settlement-proof/agents/buyer/agent-card.json`. The chain holds that pin and the registry re-fetches the URL on every check, and only a new `setAgentURI` from the owner changes it, so if the branch is gone the badge turns invalid on the next read until someone re-pins — and it would do it on the day, not on camera.
8. **Two dry runs, end to end, timed.** Run one: all six beats, stopwatch, note where you ran long. Run two: identical to the take, in the same window and the same tab order.

## Recording recipe

- **Tooling.** macOS screen recording of the apps (window capture of Messages and the browser), not a full-desktop grab; `ffmpeg` only if a segment needs trimming. 1440×900 app windows, browser zoom 110%, terminal font 16px so the status code and the hash are legible at 720p.
- **Two surfaces, one story.** Messages window on the left, browser or terminal on the right, so a cut never loses the thread of what is being verified.
- **Do Not Disturb on, notifications off, one browser profile with no other tabs.** Close anything showing a seed, a `.concordium/` path, or a wallet balance you would not show a judge.
- **Cuts.** Cut dead air and loading, never causality: a beat that shows a result must show the action that produced it, in that order, in the same take.
- **Say the number.** Whenever a hash or an amount is on screen, say what it is out loud. A judge watching without sound should still see hash, explorer page, and confirmed status.
- **Export.** 1080p H.264 MP4, under three minutes, audio normalised and no music bed.
