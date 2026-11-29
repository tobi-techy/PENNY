# Pre-flight for the iMessage demo

Everything a person needs to check on the Mac that runs Penny before recording the
Concordium payments video. Work through it top to bottom once, on the machine that
will do the recording, an hour before you record. It takes about fifteen minutes and
it will not be the last time you use it: every section names the exact line the
screen shows, so a failed step is a string to search for rather than a mystery.

## What has and has not been proven

Read this before you trust a single card.

The settlement is real. Transaction
`2f264730649000c47cc44fc2b768cf6d65ef399ab55dcf0cfc28de3b8976728f` on Concordium
testnet, 500000 atomic CCD (0.5 CCD), payer `4NmiXhDn…TFFFe`, sponsor
`3YYMAmbz…cAv7`, payee `3ewJGpdg…dpujfT`, status `finalized`. That hash is in
`docs/CONCORDIUM.md` and it does not change.

How it was produced is narrower than "the demo works". The press that paid it ran
from `apps/engine/scripts/x402-live-press.ts` (`PENNY_LIVE_PRESS=1`), a script rather
than a test so that no `bun test` run can ever move money. It builds the real engine,
draws the quote through the real `TrustSurface`, presses the real route
`POST /v1/cards/by-token/:token/press` and spawns the real `X402Payer`: real quote from
the seller over HTTP, real registry read, real transfer. The one part that is not real
is the message transport, which is the engine's in-memory port. What has never run is
the path from a message arriving in a real thread to that press — Photon webhook into
the engine, the engine drawing a live card, the PennyHost extension sending the press
back. Every step of it exists and is tested in pieces; no one has watched the whole
chain happen on a phone. That is what the dry run in §5 is for: it exercises
everything except the signature, without spending anything.

So the honest sentence for the video and for the docs is: the payment path is proven
end to end at the press, and the message-to-press segment is proven for the first time
by this run. Do the dry run before you believe it.

## 1. The four beats

Each beat is one message you send from the demo phone and one thing Penny sends back.
The exact strings below are the ones the build renders; if you see something else, go
to §7 with the string you actually got.

| You send | Penny replies in the thread | Card in the thread |
| --- | --- | --- |
| `what's guard's badge?` | `guard's badge checks out on chain. it's <badge id>.` | info card, title `Guard's badge`, lines `Badge`, `Status: verified on chain`, `Owner`, `Card pin`, `Network concordium testnet`, button `Open passport` (served from `PUBLIC_BASE_URL`) |
| `what does guard charge?` | `guard/review wants 0.5 CCD. tap approve on the card and it pays from the testnet account.` | title `What guard/review charges`: `Price 0.5 CCD`, `Pay to 3ewJG…`, `Agent badge Guard · JyP9We…`, `Network ccd:4221332d34e1694168c2a0c0b3fd0f27`, `What you get …`, `Most I can send 1 CCD per payment`, `Before it pays I only pay agents whose badge is valid now — checked HH:MM UTC.`; buttons `Approve and pay 0.5 CCD` and `See the offer` |
| press the approve button | — | on success: title `Paid the other agent`, lines `Paid: 0.5 CCD`, `Settlement: <64 hex>`, `Badge`, `Receipt: <explorer url>`, button `Open receipt` |
| `is guard legit?` | the same badge card, or `i can't check badges on this engine right now: badge checking is not set up.` when `CONCORDIUM_VERIFY` is off | as above |

Two things to notice, because they are the demo's argument and both are visible on
screen rather than in a terminal.

The badge line is read from the Concordium Agent Registry at the moment the card is
drawn, not stored on the card. `Before it pays` says when.

The press reads the registry and the seller again, immediately before any signature.
That is why the successful card says `Badge` — it is a second, independent read, and
a payment will not happen on a stale one.

Wording that routes: the quote question needs a crew name (`guard`, `invest`, `mail`)
or one of the words `agent`, `service`, `x402`, `endpoint`, `api` together with
`price`/`charge`/`fee`/`quote`/`how much`. `what does guard charge?` routes. `what's
the price of NEAR` does not, by design — that belongs to the model. A question naming
a crew member other than the one behind `X402_SERVICE_URL` gets
`i can only read guard/review's price from here, and that isn't invest.` and no pay
button: the build is set up to pay exactly one seller.

## 2. What the Mac needs before anything starts

Check each of these; none of them can be fixed from the engine.

- **Node 22 or newer and Bun**, both on `PATH`. `node --version && bun --version`.
- **The repo checked out** at the commit you intend to record. Note the short hash:
  you will want it for the video description.
- **`services/x402` installed** — `cd services/x402 && npm install` once. It is a
  separate `package.json`, so the repo's `bun install` does not cover it.
- **A payer seed file on disk, outside the repo**, for example
  `~/.penny/seed.txt`, holding the hex seed of the funded testnet account. Its
  address must be the account that holds CCD: the payer's own account, not the
  registry owner. Never inside the checkout, never in `.env`, never on screen.
- **A public https URL for the engine.** The env schema refuses to boot with
  `SPECTRUM_PROJECT_ID` set and `PUBLIC_BASE_URL` not `https://`
  (`apps/engine/src/env.ts`, the `PUBLIC_BASE_URL` superRefine). Cards and passkeys
  are built from it, so a wrong value is a wrong card link, not a broken boot. An
  ngrok-style tunnel in front of `localhost:8787` is fine; a free tunnel gets a new
  hostname on every restart, which matters in §7.
- **The Spectrum webhook pointing at that same host.** In the Photon console, the
  webhook URL must be `https://<tunnel-host>/v1/photon/webhook` and the signing
  secret there must equal `SPECTRUM_WEBHOOK_SECRET`. If either drifts, messages
  arrive nowhere and nothing appears in the thread — the engine answers the webhook
  with `503 webhook_not_configured` when the secret is unset, and silently drops
  anything whose HMAC does not match.
- **A phone with PennyHost built and the iMessage extension installed, and that phone
  enrolled as an `ios_app` device with the extension present.** This is the one that
  bites. `pickChannel` (`apps/engine/src/cards/sender.ts:23`) draws a live card with
  real buttons only for an active `ios_app` device with `hasExtension`; everyone else
  gets the picture-link card, whose page has only `open` buttons and no press. If you
  get a card that looks right but has no pressable Approve, the device is not
  enrolled as an `ios_app` with the extension — re-install, re-enroll, and re-check
  before recording.
- **The four crew agents present in `config/concordium-agents.json` and their pinned
  cards in `agents/`.** The payee badge check matches the seller's account against
  that file; a missing file is `no badge found`, and no badge means no pay button.

## 3. The env block

Copy this into the shell that starts the engine, or into a `.env` you do not commit.
Names and defaults are from `apps/engine/src/env.ts`; the pay-side strings the boot
check enforces are from `apps/engine/src/x402/config.ts`.

```sh
# where it lives
export PENNY_ENV=dev
export PORT=8787
export PUBLIC_BASE_URL=https://YOUR-TUNNEL-HOST        # must be https once SPECTRUM_PROJECT_ID is set

# spending is allowed at all (three switches have to agree: this, DRY_RUN, testnet)
export DRY_RUN=0

# Spectrum / iMessage
export SPECTRUM_PROJECT_ID=YOUR_PROJECT_ID
export SPECTRUM_SECRET=YOUR_PROJECT_SECRET
export SPECTRUM_WEBHOOK_SECRET=YOUR_WEBHOOK_SECRET
export IMESSAGE_TEAM_ID=YOUR_APPLE_TEAM_ID

# the registry
export CONCORDIUM_VERIFY=on
export CONCORDIUM_NETWORK=testnet
export CONCORDIUM_MCP_URL=https://agent-registry-mcp.concordium.com

# reading a peer's price
export X402_QUOTE=on
export X402_SERVICE_URL=http://localhost:4020/guard/review

# paying it — 1 for the live take, 0 for the dry run in §5
export X402_PAY=1
export X402_MAX_CCD=1
export X402_PAYER_SEED_PATH=$HOME/.penny/seed.txt
export X402_PAY_SCRIPT=services/x402/src/pay.mjs
```

Line by line, what each one changes:

| Line | What it does | If it is wrong |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | Origin for card links and the passkey relying party. | Boot refuses if `SPECTRUM_PROJECT_ID` is set and it is not `https://`. A wrong host means cards whose links go nowhere. |
| `DRY_RUN=0` | Lets a press sign. | `paying another agent needs DRY_RUN=0 on this build` on the press, `Paid: nothing`. |
| `CONCORDIUM_VERIFY=on` | Builds the registry client. Without it there is no badge read, and a card with no badge has no pay button. | Quote reply: `i can't read another agent's price on this engine: it isn't set up.` Badge reply: `i can't check badges on this engine right now: badge checking is not set up.` |
| `CONCORDIUM_NETWORK=testnet` | Which chain the badge read uses, and the only network the payer signs on. | `CONCORDIUM_NETWORK is mainnet and the payer only signs on testnet` at boot with `X402_PAY=1`; on a press, `paying another agent runs on testnet only, and this build is on mainnet`. |
| `X402_QUOTE=on` | Builds the quote client in front of `X402_SERVICE_URL`. | No quote card at all: `i can't read another agent's price on this engine: it isn't set up.` |
| `X402_SERVICE_URL` | The one seller this build reads and pays, labelled by its last two path segments (`guard/review`). | With the seller down: `i couldn't get a price from guard/review: I can't reach that agent right now.` |
| `X402_PAY=1` | Lets the approve press spawn the payer. Also turns on a boot-time check: the process exits before serving if anything it reads from its own environment is wrong — DRY_RUN, the network, the seed file, the payer script, the ceiling, the seller's price. Which account the credential controls is not a boot problem: the child checks that when it signs. A credential index that is not a number is refused earlier, by the env schema, whatever `X402_PAY` is. | `paying another agent needs X402_PAY=1 on this build`. |
| `X402_MAX_CCD=1` | Ceiling per payment, in CCD. The payable card shows it as `Most I can send 1 CCD per payment`, and `payBootProblems` refuses to boot when the seller's current price is above it. | `X402_MAX_CCD is 0.05 but http://localhost:4020/guard/review charges 0.5 CCD: set X402_MAX_CCD=0.5`. |
| `X402_PAYER_SEED_PATH` | The file handed to the payer child as `PENNY_CONCORDIUM_SEED`. Relative paths resolve against the repo root; use an absolute path outside the checkout. | `X402_PAYER_SEED_PATH is /path and there is no file there`, or on the press `paying another agent needs X402_PAYER_SEED_PATH set, at a file that exists`. |
| `X402_PAY_SCRIPT` | The Node payer the engine spawns. | `X402_PAY_SCRIPT is … and there is no file there`. |
| `X402_PAYER_ACCOUNT` | Only set this if the payer account is not the registry owner account; it becomes the child's `PENNY_X402_PAYER`. | `this name is checked in the child against the key the credential derives, and a mismatch is refused before signing, naming the account, and the credential that controls it when one of the first eight credentials on the seed does`. |
| `X402_PAYER_CREDENTIAL=1` | Which credential of the seed signs. The funded payer `4NmiXh…` is credential 1 and the sponsor is credential 0, and the payer child signs at whatever index it is handed. Leave it out and the press signs as credential 0, which is the facilitator's own account, so the settlement is refused as sponsor-equals-sender. | `paying another agent needs X402_PAYER_CREDENTIAL set to a credential index, and "one" is not one` for a value that is not a number; for an index with no account behind it, the child's own `credential 2 has no known account; set PENNY_X402_PAYER or run the provisioning script`, shown on the card. |

`NEARAI_API_KEY` is deliberately absent from that block. The badge and quote answers
are answered before the model is called (`apps/engine/src/inbound.ts:178`), so the
four beats in §1 do not need the model at all. Leave the key out and the trust beats
still work; ordinary conversation degrades to an error bubble. That is a useful
property to know on the day, and a useful thing to say in the video if it comes up.

## 4. Start order

The facilitator, then the seller, then the engine. The engine's boot check reads the
seller's live price with `X402_PAY=1`, so starting it first is a refusal, not a crash.

```sh
# terminal 1 — facilitator (sponsors gas, verifies and settles)
cd services/x402 && npm run facilitator
curl -s http://localhost:4021/health

# terminal 2 — seller, the paid endpoint
cd services/x402 && npm start
curl -s http://localhost:4020/health

# one request that proves the seller will quote a price rather than serve for free
curl -s -o /dev/null -D - http://localhost:4020/guard/review | head -20
```

Expect the `curl` to answer `402` with a `PAYMENT-REQUIRED` header. That header is
what the engine's quote reads; if it is missing, the thread reply is `that agent
wants paying but named no price`, and no card is drawn.

Then the engine, in a shell that has §3 exported:

```sh
cd apps/engine && bun start
```

Launch it from a shell, not from a terminal you will later scroll through, and make
sure no other window on that screen holds a seed or a `.env` while you record.

## 5. The dry run: quote, card, press, no CCD

Do this once before the live take and do not skip it. It proves the whole chain
except the signature, costs nothing, and takes about two minutes.

Set `X402_PAY=0` (everything else as in §3), restart the engine, and send
`what does guard charge?` from the phone.

You should see, in order: Penny typing, then the reply line, then the card with
`Price 0.5 CCD`, `Pay to 3ewJG…`, `Agent badge`, `Network`, `Before it pays`, and a
live `Approve and pay 0.5 CCD` button. That already proves inbound → the trust branch
→ the seller's 402 → the price parsed → the payee's badge read from the registry → a
payable card, on a real phone, through a real webhook.

Now press it. The card comes back as:

```
Couldn't pay that agent
Why      paying another agent needs X402_PAY=1 on this build
Paid     nothing
```

with no buttons, and the subcaption repeats the sentence. That is the pass. The refusal
is reached in the payer, which runs *after* the press has re-read the payee's badge and
re-asked the seller which account it wants
(`apps/engine/src/cards/actions.ts:272`). So the Why line naming `X402_PAY` rather than
a badge or payee problem is the proof that the two re-reads also succeeded. If the Why
line names the registry or the seller instead, the wiring is fine and the network is
not — go to §7.

The card is spent after this: a refusal burns it. That is correct behaviour; ask for a
fresh quote when you want another one. It costs nothing.

Set `X402_PAY=1` again and restart before the live take. The boot check will now refuse
to start if anything in §3 is wrong, which is one more free check.

## 6. The live take

Boot, confirm no `x402 pay boot refused` in the log, then run the four beats in §1 in
the order the video needs. Ask last for the press, because after it the card is `done`
and cannot be pressed again.

When the press succeeds the card is `Paid the other agent` with `Settlement:` and a
`Receipt` link to ccdexplorer. Note the hash and the time on camera or in your notes;
that is the evidence the video hangs on. Do not edit it, do not re-render it, and do
not type it by hand into a slide — copy it.

The engine calls a payment settled only when the payer's report names the account the
card named and an amount at or under the card's price. That means the payer has to
print its `payee=` and `amount=` lines after it settles; a payer that prints only a
hash gets the `Couldn't confirm that payment` card below even though the money moved.
`services/x402/pay.mjs` prints both as of PENN-2; check that build is the one on the
Mac before the live take.

If the card says `Couldn't confirm that payment` with `Paid: unknown, check before
paying again`, treat the payment as possibly made. Search the payer account on
ccdexplorer before doing anything else. Pressing again risks paying twice, which is
why that card does not say "nothing moved" — it cannot know.

## 7. When it goes wrong

Find the string you saw, apply the recovery, and note which one it was: the fallback
in §8 is a legitimate way to finish the video, but only after one honest attempt at
the press, so the video and the notes agree about what happened.

### Nothing appears in the thread at all

No typing indicator, no reply. The message did not reach the engine.
Check, in this order: the tunnel is up and its host matches both `PUBLIC_BASE_URL` and
the Spectrum webhook URL in the Photon console; `SPECTRUM_WEBHOOK_SECRET` matches the
one the console signs with; the engine log shows a `POST /v1/photon/webhook`. A `503
webhook_not_configured` means the secret is unset; identical timestamps with no
handler line usually means the HMAC was rejected. Restart the tunnel, update the
console, restart the engine. Fallback: run §8 — the payer does not need Spectrum at
all, only the seller.

### A reply but no card

The reply sentence tells you which half failed:

- `i can't read another agent's price on this engine: it isn't set up.` — `X402_QUOTE`
  is not `on`. Restart with it.
- `i couldn't get a price from guard/review: I can't reach that agent right now.` — the
  seller is down or on another port. Check `curl http://localhost:4020/health` and that
  `X402_SERVICE_URL` names the same port. Restart the seller; nothing else changes.
- `i couldn't get a price from guard/review: that agent answered 500` — the seller is up
  and broken, usually its facilitator. Check `curl http://localhost:4021/health`.
- `… that agent wants paying but named no price` / `I couldn't read that agent's price`
  — the 402 came back without a parseable `PAYMENT-REQUIRED` header. The seller and the
  engine disagree about the x402 version; they must be started from the same checkout.
- `i can only read guard/review's price from here, and that isn't invest.` — you named a
  different crew member. Send `what does guard charge?`.

### A card, but the title is `I won't pay guard/review`

The price was read and the badge was not valid, so no button was drawn. The card names
which: `Badge: registry didn't answer`, `no badge found`, `rejected by the registry`, or
`revoked`, with `Checked: HH:MM UTC`. For `registry didn't answer`, the fix is the
network: the registry client tries twice, waits 250 ms between attempts, times out at
5 s, and caches for 60 s (`packages/concordium/src/client.ts`). Check
`curl -s https://agent-registry-mcp.concordium.com/v1/check-badge/<badge from
config/concordium-agents.json>?network=testnet`. A 429 means rate limiting — wait a
minute, ask again; the cache means an immediate retry may answer from the previous
read. For `no badge found` on an account that should hold one, `CONCORDIUM_NETWORK` is
probably `mainnet` while the agents are on testnet.

Also possible, and different: `its badge is valid, but it isn't one of the agents this
build is set up to pay`, which means the seller's `payTo` is not an account in
`config/concordium-agents.json`. Someone changed the seller's payee; stop and ask, do
not proceed.

### A pressable card but the device shows no press

The card is a link card, not a live card. `pickChannel` chose `link` because the device
is not an active `ios_app` with the extension. Re-install PennyHost, enroll again,
confirm the device row has `hasExtension`, and ask for a fresh quote. Fallback: §8.

### The press comes back pressable, with `Why` and `Paid: nothing`

The card stayed `ready` with the subcaption `couldn't check, nothing moved. press
again`. That is the retryable path: a check could not run, no decision was made, and
nothing was spent. The two causes are the registry not answering at press time and the
seller not confirming its payee. Both are expected to clear. Wait a few seconds and
press the same button again — this is the one failure where pressing again is the
correct move, and the card is deliberately not burned for it.

### The press comes back `Couldn't confirm that payment`, and `Why` names an account

The card could not be checked against what the payer reported, so it says `Paid:
unknown, check before paying again`. Two shapes, both in `Why`:

| `Why` | Cause | Recovery |
| --- | --- | --- |
| `the payer settled without saying which account it paid, so check the chain before paying again` | The payer build does not print its `payee=` line, so the receipt could not be tied to this card's account. | Assume the money moved. Open the payer account on ccdexplorer and find the transfer; if it is there, the payment is real and the card is merely unconfirmed. Update `services/x402/pay.mjs` before the recording so the card reads settled. |
| `the payer settled to a different account than the card named, so check the chain` | The child paid an account the card did not name. | Stop the take. This is the check working; investigate before recording. |
| `the payer reports paying X CCD, more than the Y CCD the card named, so check the chain` | The settled amount is above the approved price. | Stop the take and investigate the seller's quote path. |

Never press again on one of these cards: the engine has no receipt it can trust, which
is exactly the case where a second press could pay twice.

### The press comes back `Couldn't pay that agent` with `Paid: nothing`

Nothing was spent, and the reason is in `Why`. The ones you can hit live:

| `Why` | Cause | Recovery |
| --- | --- | --- |
| `That price is too old to pay. Ask me for a fresh one.` | More than ten minutes since the card was drawn (`PAY_PLAN_TTL_MS`). | Ask for a fresh quote. |
| `I only pay agents whose badge is valid now, and registry didn't answer.` | Registry failed at press time with a hard failure, not an outage-tolerated one. | Wait, press again; if it persists, §8. |
| `The account the seller asks to be paid now is not the one on this card, so I sent nothing.` | The seller's `payTo` changed between card and press. | Stop. This is the check working. Do not press again; investigate the seller before recording. |
| `That is more CCD than this build will send in one payment (1 CCD).` | `X402_MAX_CCD` below the price. | Raise it to at least the price and restart. |
| `paying another agent needs X402_PAY=1 on this build` | You are still on the dry-run build. | Restart with `X402_PAY=1`. |
| `paying another agent needs DRY_RUN=0 on this build` | `DRY_RUN` is not 0. | Restart with `DRY_RUN=0`. |
| `paying another agent needs X402_PAYER_SEED_PATH set, at a file that exists` | The seed path is unset or wrong in the engine's environment, not the child's. | Fix the path and restart. |
| a facilitator or chain error, quoted verbatim | The payment was attempted and did not settle. | Read the sentence: it is the facilitator's own reason. Nothing was sent. §8 is the fallback. |

`Paid: nothing` is only printed when the build knows nothing moved. Anything ambiguous
comes back as `Couldn't confirm that payment` with `Paid: unknown`, and that card is
the one that deserves a check on the explorer, never a second press.

### The engine exits at boot with `x402 pay boot refused`

It prints a `problems` array, each entry a sentence naming the exact setting. Fix that
setting, not the symptom. This happens before anything serves, so it is the cheapest
failure on the list. A seller that is down is deliberately *not* one of the boot
problems: the boot check does not need the seller to be up, only for its price to fit
the ceiling when it can reach it.

### The model stops answering

`NEARAI_API_KEY` quota or outage shows up as a failed ordinary reply, and not as a lost
beat: the badge and quote answers never reach the model. If the trust beats work and
the small talk does not, carry on and record the beats. If you need ordinary
conversation on camera, put the key back and expect to see it spend quota.

## 8. The fallback: pay from the command line

This is the fallback when the thread cannot press — no live card, no extension, a
webhook that will not cooperate. It pays the same seller the same way with the same
signer, so the settlement is equally real; what it does not show is the card and the
press. Say so in the video if you use it, and in one sentence say why.

```sh
cd services/x402
PENNY_CONCORDIUM_SEED=$HOME/.penny/seed.txt \
PENNY_X402_MAX_PER_PAYMENT=500000 \
node src/pay.mjs http://localhost:4020/guard/review
```

It prints `paying as <account>`, the cap, the URL, then `HTTP 200` and the settlement
response header with the transaction hash. `--json` is what the engine passes to its
child; without it you get the human lines above, which are what you want on camera.

Same rules as the card: one attempt, read the result, and if the outcome is ambiguous
check the explorer before running it again. The cap is the card's authorisation in
spirit — keep it at the quoted price, not above it.

## 9. Things that must stay true

- **Never show a terminal containing a seed, a key, or a `.env`.** Not in a screenshot,
  not in a cut, not in a reflection. `PENNY_CONCORDIUM_SEED` and
  `X402_PAYER_SEED_PATH` are paths, and even the paths do not need to be on camera.
- **The card is the authorisation.** The amount on it is what gets signed; a price that
  changes after the card is drawn stops the payment rather than paying the new number.
- **Nothing the model can do reaches the payer.** Only the approve press spawns it.
  If a demo step seems to need the model to pay, the step is wrong.
- **A refusal is a result.** `Paid: nothing` on camera is a better thirty seconds than
  an unexplained success, and the video's claim is that the checks are real.
- **Do not edit `docs/CONCORDIUM.md`'s hash, qualifier, or demo timings to match what
  you recorded.** If the recording earns a different claim, say what changed and why.
