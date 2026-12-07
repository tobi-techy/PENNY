# Concordium agent payments

Status: **built, and it settles.** The badged payer pays Guard's registry wallet on Concordium testnet in 0.5 CCD transfers, each with the sender's cost `0` and the network fee paid by the sponsor of a self-hosted facilitator, by two paths: `pay.mjs` called directly, and the engine's approve press. Five of those transfers are cited below by hash, because each has a run record behind it; any transfer without a record is counted from the account when the account is read, and that count is dated with the read rather than stated as a fixed total. `docs/x402-settlement-evidence.json` names four press records — `guardPress`, `mergedPress`, `mainPress` and `rehearsalPress` — and each carries its own receipt. Balances were read back from chain before and after the `pay.mjs` run (the presses have their hashes and their cards, and one carries a balance reading taken after it, not a before-and-after table). The history below still calls this a proposal; *Build status* describes what runs, and *What we will not claim* applies in full.

## Why this exists

The hackathon judges on four things, and the first is the one that carries the most weight:

> **Depth of integration**: how meaningfully the project uses Concordium identity, the Agent Registry **and agent payments**.

Penny currently has two of those three, deeply. Identity is four live badges. The Agent Registry is CIS-8004 registration, pinned Agent Cards, public passports, and a `verify_agent` tool inside the conversation. Agent payments: **none**, as of 16 Nov 2026. All money moves on NEAR.

That strategic split was deliberate and is still right for the product. Face ID and NEP-366 delegate actions are what make Penny non-custodial, and no hackathon is a good reason to rebuild a working settlement rail. But the split leaves a visible hole against the stated rubric, and x402 appears in the brief three separate times, including as a core requirement: *"pay and get paid on its own."*

This document set out to close that hole with a narrow, genuine payment path on Concordium, alongside NEAR rather than instead of it. It now closes it: settled payments, five of them cited by hash, and one refused buyer, read from chain state.

## What actually exists

Checked on 16 November 2026, not assumed.

| Fact | Detail |
| --- | --- |
| Package | `@x402/concordium`, latest **2.31.0**, Apache-2.0 |
| Provenance | Merged into the official x402 Foundation repository, PR #2390, 26 June 2026 |
| Roles | Client, server, **and facilitator** — all three are in the package |
| Scheme | x402 `exact`, with **V1 sponsored transactions** |
| Gas | The facilitator sponsors. The paying agent never needs CCD for fees |
| Assets | Native **CCD** (6dp), or PLT stablecoins (`EURR`, `USDR`, …) |
| Finality | Waits for ConcordiumBFT finalisation, ~10s |
| Testnet CAIP-2 | `ccd:4221332d34e1694168c2a0c0b3fd0f27` |
| Testnet gRPC | `grpc.testnet.concordium.com:20000` |
| An independent testnet facilitator is referenced in x402 discussion | `concordium-facilitator.onrender.com` — host resolves, but `/`, `/health` and `/supported` all return 404 as of 16 Nov 2026. Not usable. |

The important consequence: **we run the facilitator ourselves.** No external dependency, no waiting on anyone, no "our integration partner" caveat. The facilitator verifies 9 rules and then adds its own sponsor signature, so it can only ever sponsor the transfer it was asked to sponsor.

## Design

The whole idea in one line: **the Agent Registry says where to pay, the badge says who is paying, x402 actually moves the money.**

```
Penny (client)                    Guard's seller (server)              Facilitator
  │                                      │                                │
  │ 1. GET /guard/risk-report            │                                │
  │─────────────────────────────────────>│                                │
  │                                      │ look up Guard via CIS-8004     │
  │                                      │ payTo := Guard.agentWallet     │
  │ 2. 402 + PaymentRequirements         │                                │
  │<─────────────────────────────────────│                                │
  │                                      │                                │
  │ 3. sign sponsored transfer to payTo  │                                │
  │ 4. retry + PAYMENT-SIGNATURE         │                                │
  │─────────────────────────────────────>│                                │
  │                                      │ 5. verify caller's badge       │
  │                                      │ 6. verify(payload)             │
  │                                      │───────────────>│               │
  │                                      │                │ sponsor, submit,
  │                                      │                │ wait finalised
  │                                      │ 7. settled     │               │
  │                                      │<───────────────│               │
  │ 8. 200 + report                      │                                │
  │<─────────────────────────────────────│                                │
```

Three properties make this more than a checkout flow:

1. **`payTo` is not hardcoded.** It is read from the agent's on-chain `agentWallet` via CIS-8004 `getAgentWallet`. Change the registry entry and every client that resolves it pays the new address. The registry becomes the source of truth for where an agent gets paid.
2. **The seller checks the buyer's badge before charging.** That is the reverse of the usual flow, where you prove yourself to a bank. Here a machine asks the Concordium agent registry whether the paying agent is registered there with a valid badge, and refuses if it is not.
3. **The payer account and the checked badge are the same identity.** This is the claim worth making in the demo: on Concordium the payment sender is linked to a verified owner at account creation, so identity and payment are the same object rather than two records glued together afterwards.

### What Penny does with it

Penny's crew already has specialist agents. The flow that reads naturally to a real user:

> *"Penny, get Guard to look at that contract before I sign it."*

Penny knows Guard, resolves Guard's registered wallet, pays Guard's published price in CCD over x402, and returns the report. The user sees one sentence and one approval. The interesting part is happening underneath.

Keeping this honest: Penny and Guard are both ours, so a closed loop alone would be theatre. The seller should therefore be **open to any verified agent**, so a judge can point their own agent at it and watch it work. That turns a demo into a live service.

### Where NEAR stays

Unchanged. User money — sending, splitting, bill pay — stays on NEAR with Face ID and signed delegate actions. Concordium payments are for **agent-to-agent service payment**, a different flow with a different risk profile, and they say so plainly in the docs. We are not migrating settlement, and we will not claim to have.

## Technical constraints

These are the things that make this more than an afternoon, in order of annoyance.

1. **web-sdk version collision.** The repo pins `@concordium/web-sdk@9.2.0`; `@x402/concordium` requires `^12.0.0`. Bumping the root pin risks the working registration scripts. Handled by keeping the payment service outside the Bun workspace (`services/x402/`, since workspaces are only `packages/*` and `apps/*`) with its own `node_modules` and its own web-sdk 12. The 9.2.0 pin stays where it is, and both versions run side by side without arguing.
2. **Bun cannot import the Concordium SDK.** Already known: the `bun` export condition points at TypeScript source. The existing registration scripts are `.mjs` on Node 24. The payment service inherits the same constraint: Node, not Bun.
3. **Testnet CCD, not stablecoin, for the first cut.** PLT testnet tokens (`EURR`) require a manual issuance request to Concordium through a form. CCD needs only the faucet we already used. Sponsored transactions mean gas is not the issue; the asset is. Start with CCD and say so.
4. **The facilitator needs a funded sponsor account.** The owner account works and already holds test CCD, but `exact` refuses a sponsor that is also the payer, so the working build uses a dedicated third credential as sponsor and lets the facilitator verify at boot that the seed it was given controls the address it advertises.
5. **Deterministic finality means ~10s per settlement.** Fine for a server-side call, too slow to sit inside a chat turn without a progress state.

## Build order

Each step is independently useful, so a partial build is still worth submitting.

1. **Facilitator, self-hosted.** Done: `services/x402/src/facilitator.mjs`, with a dedicated sponsor account distinct from the payer. It settles a sponsored CCD transfer on testnet.
2. **One paid endpoint, badge-gated.** Done: `services/x402/src/server.mjs`, `payTo` resolved from the registry, the 402 → pay → 200 loop proven with a chain-read receipt.
3. **Penny as client.** Done in #28: `X402_QUOTE` lets the engine read a peer's price mid-conversation, the quote becomes an approval card, and pressing that card spawns the buyer child in `services/x402`. A spend never leaves the model — it leaves a press.
4. **Surface it.** `x402Support: true` on the Agent Card (it is currently `false`), the paid endpoint advertised in the card, and the settlement linked from the passport page. ~hours.
5. **Set a real `agentWallet`.** Not done. `payTo` is the registry's `agentWallet` as recorded, which today is Guard's owner account. Pointing it at a dedicated wallet needs a `setAgentWallet` signed by the account that owns the token, and no seed for Guard's owner account is available to this work.

Steps 1–2 are the ones that turn the rubric from 2-of-3 into 3-of-3. Step 3 is what makes it a Penny feature rather than a demo, and it is the step with a settlement behind it: `2f264730…` came from a press, not from a script.

## What we will not claim

- That Penny's **user** payments run on Concordium. They do not, and they will not before the deadline.
- That the seller is an independent third party. It is ours, and it will be described as ours. Its openness to any verified agent is real, the independence is not.
- That PLT stablecoin settlement is live. CCD only, until the issuer distribution exists.
- That per-agent NEAR accounts exist. Unchanged from the existing honesty note.
- That "sponsored transactions" means the user never touches gas in Penny's product. In the x402 flow the facilitator sponsors; in Penny's NEAR flows a relayer does. These are different mechanisms and will not be conflated.
- That the payer and the sponsor are different parties. They are two credentials of one verified identity: three accounts, two sides of the payment, one of them ours twice over.
- That we can move CCD out of the account the seller was paid into. `payTo` is the registry's `agentWallet`, and the state directory behind this proof holds no key for it.
- That the settlement proves the seller is independent or that a real customer paid. It proves the seller takes money from any agent carrying a verified badge and refuses one that does not. The seller is ours.

## Cost of getting this wrong

The failure mode is a bolted-on payment demo that a judge reads as decorative — traffic in test tokens that proves a loop closed, not a payment. The defence is the coupling: the payment is only possible because the registry supplied the address and only permitted because the badge check passed. If a version of this can run with those two steps deleted, it is not deep enough.

## Deployed, 7 Dec 2026

The seller and the facilitator run publicly on Fly: `https://penny-x402-seller.fly.dev` (`/guard/review`, `/health`, `/badge`) and `https://penny-x402-facilitator.fly.dev` (`/health`, `/supported`). Both name sponsor `395WgiTqnaEK5pYJnCD3Sk2XSvJBpMnEb2qRmKRdfKTwYnBBr1`; the 402 names `payTo 3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT` and that same `feePayer`. `node scripts/check-x402-public.mjs https://penny-x402-seller.fly.dev` reads both the quote and the `403 verified_badge_required` refusal.

Two faults surfaced only once a real buyer paid a deployed seller, and both are fixed:

- the image baked a `config/concordium-testnet-accounts.json` that still named the previous identity's sponsor, so the facilitator refused to start against its own seed; the config now travels with the image;
- `services/x402/src/fee-cap.mjs` read the declared energy at `paymentPayload.payload.signedTransaction.header.energy`, a field the Concordium SDK never writes, so every real payment was refused `{"error":"energy_unreadable"}`. The SDK writes `header.executionEnergyAmount`; #51 reads it, keeps `energy` as a fallback, and pins the test fixture to the payload captured from a live 402.

With both in place a public settlement completed end to end: `node src/pay.mjs https://penny-x402-seller.fly.dev/guard/review?topic=acme-ltd` returned `200`, tx [`37fd6ceb…469`](https://ccdexplorer.io/testnet/transaction/37fd6ceb6be790cc4d96e4a139c4a00794cbc13f65ec08931c75185dc6e23469), payer cost `0`, sponsor charged `6,649,716`. `scripts/concordium/settle-evidence.mjs` then rewrote `docs/x402-settlement-evidence.json` from chain state against the new seed: settlement tx [`2367dc9e…0d`](https://ccdexplorer.io/testnet/transaction/2367dc9e3b49770a788fb25a8760e178a49087c0474f835474c32f58565c680d), balances before and after (payer `19954871018` → `19954371018`, payee `19786914010` → `19787414010`, sponsor `19986700568` → `19980050852`, control unchanged), the refusal, and all ten `checks` true.

## Build status, 28 Nov 2026

Built in `services/x402/`, outside the Bun workspace so it can carry `@concordium/web-sdk` 12 without disturbing the 9.2.0 pin the registration scripts depend on. Provisioning is `scripts/concordium/provision-testnet.mjs`. The settlement numbers below are written by `scripts/concordium/settle-evidence.mjs` against the live stack and checked into `docs/x402-settlement-evidence.json`, beside a `guardPress` record that script carries forward untouched: that one was written by hand from a press run, and nothing in the repo reproduces it. The script reads that record before it pays anything and stops on a file it cannot parse, so a conflicted merge cannot cost a capture or the record.

| Piece | State |
| --- | --- |
| Identity and accounts (`provision-testnet.mjs accounts`) | Working: one verified identity, three credentials, each faucet-funded to 20,000 CCD |
| Buyer agent token (`provision-testnet.mjs buyer`) | Live: token `1560`, badge `JyP9ULhEh2TBwC1YG3JdN`, owned by the paying account — superseded on 7 December by token `1959`, badge `JyP9X3DMGueznKnDiMa2N`, owned by payer `4pdTMhHL…oyBqH` (see above) |
| Self-hosted facilitator (`src/facilitator.mjs`) | Working: settles, and refuses to start unless the sponsor address is the account its seed actually controls |
| Badge-gated seller (`src/server.mjs`) | Working: `payTo` resolved from the registry, 403 `verified_badge_required` for an unbadged payer |
| Paying agent (`src/pay.mjs`) | Working: settles a sponsored transfer and prints one JSON object with a chain-read receipt |
| Penny engine tool | Working (merged from #28): Guard's price is read in the conversation, and a press on the quote card pays — `2f264730…`, see below |
| Guard's card `x402Support` | Still `false`. Flipping it needs a re-pin of Guard's card, and Guard's token is owned by an account this state directory cannot sign for |

### The three accounts

x402's `exact` scheme refuses a run where the sponsor, the payer, or the payee is the same account as another. One verified identity holds three credentials, so the three roles are three real accounts:

| Role | Credential | Address | Ed25519 key, credential 0 on chain | What it does |
| --- | --- | --- | --- | --- |
| Sponsor | 0 | `3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9` | `bb1b7659…d95842` | the facilitator's fee payer |
| Payer | 1 | `4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe` | `5d4cde09…e89897c` | pays, and owns the buyer agent token |
| Unbadged control | 2 | `3dYGZ9TRALDxmeY9S7VqPFkQyyNY2VsurDgTYMpvSoVTXc56iA` | `ba7d2531…e895f38` | funded, holds no agent token: the badge gate must refuse it |

That last column is the one worth re-deriving before a rerun, because the wrong
credential is the mistake a rerun makes first. The index is not visible in an address,
and it is checkable end to end without trusting this table: with the seed,
`ConcordiumHdWallet.fromHex(seed, 'Testnet').getAccountPublicKey(0, 0, n)` gives
credential `n`'s Ed25519 key, and it must equal the `verifyKey` under `keys['0']` of
that account's entry in `getAccountInfo`. Read that way on 29 Nov 2026, credential 0
is the sponsor, credential 1 the payer, credential 2 the control — so a press must be
told its credential explicitly (`PENNY_X402_PAYER_CREDENTIAL=1` for the buyer child,
`X402_PAYER_CREDENTIAL=1` on the engine); the default of 0 signs as the fee payer, and
the facilitator will not sponsor a transfer whose sender is its own sponsor account.

Credential deployments, all finalized on testnet: sponsor [`b063677c…`](https://ccdexplorer.io/testnet/transaction/b063677c79c7d344c5b896ca640818401b4272e2f75f0fd1e2aac49da5b971cd), payer [`dd1588be…`](https://ccdexplorer.io/testnet/transaction/dd1588bec5ed63971d7b909aeeeab85ab749abed13cf9ddbb74f3b0799ab34fd), control [`aaf9a3df…`](https://ccdexplorer.io/testnet/transaction/aaf9a3df4b3a98c64f2fa513acbc35cefc7091a0ade6043b6cedd6ac95c79127).

The sponsor and the payer are two **accounts** of one identity, so they are not two parties. What is separate is the seller: `payTo` is whatever the registry says Guard's `agentWallet` is, and this state directory holds no key for it.

### What is proven: two paths, settled transfers

Settlement is not blocked, and it does not rest on one run. The payer account `4NmiXhD…` shows
five finalized transfers of 500,000 atomic CCD to the registry's `agentWallet`
`3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, at block heights 51417859 through 51617043,
between 19:32 on 28 Nov and 10:20 on 3 Dec 2026, and in every one the sender's cost was `0` and a
sponsor paid the network fee. They arrived by two paths. These five are cited here by hash, because
each has a run record behind it; the account holds more transfers than that, and their number is
whatever the account shows when it is read:

| Path | Transaction | What drove it |
| --- | --- | --- |
| `pay.mjs` called against the live seller, no engine in the loop | [`d46d701a…`](https://ccdexplorer.io/testnet/transaction/d46d701a352034c9ce6c0c094357b313ac185a605d694b8bb50130876508f837) | the buyer child directly: 402, badge read, sponsored transfer |
| The engine's Guard approve card, drawn and pressed (the engine change came in #28) | [`2f264730…`](https://ccdexplorer.io/testnet/transaction/2f264730649000c47cc44fc2b768cf6d65ef399ab55dcf0cfc28de3b8976728f) | the press route spawning that same buyer child against the same live seller |
| The same press again from the merged tree, `cb53766`, after #39's payer-account check landed | [`34f9dbaf…`](https://ccdexplorer.io/testnet/transaction/34f9dbafe6a6c6330a2003b03400659cf982ed458672783560e9a13fcb7a443c) | `apps/engine/scripts/x402-live-press.ts` against a facilitator and seller freshly started from that tree, with `X402_PAYER_ACCOUNT` set to the payer and credential 1 declared |
| The same press again from the merged tree, `cfdee00`, the first with the payer-account check already in `main` | [`e5f859e6…`](https://ccdexplorer.io/testnet/transaction/e5f859e608004896bdf6800eedf1c62a07aee07f85db842c27e52138dd70d213) | `apps/engine/scripts/x402-live-press.ts` against a facilitator and seller started from that tree; recorded as `mainPress` |
| The rehearsal for the filmed press, from `5de0e34`, a tree byte-identical to `main` `18ef0d9` with #44's `trackSigner` in it | [`35efb1a5…`](https://ccdexplorer.io/testnet/transaction/35efb1a55b33a8cbaef5794db0ad74b8265fd6049657ee8df941e7a52e6b038c) | the same harness, run before Tobi films the beat, with balances read before and after; recorded as `rehearsalPress` |

All five transferred 500,000 atomic CCD to the registry's `agentWallet`
`3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, all five from the payer credential
`4NmiXhD…`, in all five the sender's cost was `0` and the sponsor `3YYMAmbz…` paid the
network fee (`5373126`, `5380604`, `5421060` and `5835317` atomic CCD respectively, from
each transaction's finalized summary). Four press records sit in
`docs/x402-settlement-evidence.json`: `guardPress` for `2f264730…`, written from that run
on 28 Nov and carried forward untouched by `settle-evidence.mjs`; `mergedPress` for
`34f9dbaf…`, written from the merged-tree run on 29 Nov with its receipt, its block
height and the three balances read back after it; `mainPress` for `e5f859e6…`, the same
shape from `cfdee00`; and `rehearsalPress` for `35efb1a5…`, written on 3 Dec from a tree
byte-identical to `main` `18ef0d9`. The harness that drove all four is now
`apps/engine/scripts/x402-live-press.ts`, where it moved from
`apps/engine/test/x402-live-press.test.ts` at `ddad443`, so the press can be run again
from a checkout with the payer seed and the funded credential. `rehearsalPress` is the
record a reader should expect to reproduce: it was written from a tree byte-identical to
`main`, so credential 1 is accepted there rather than refused at boot, which is what the
first press needed, and it is the only record with a before-and-after balance reading
taken in the same run — the payer fell by exactly the 500,000 it sent, the registry wallet
rose by exactly 500,000, and the sponsor fell by 5,835,317, matching the fee in that
transaction's receipt.

`2f264730…` proves the press route reaches settlement; it has no balance table of its
own, so the measured movement comes from the `pay.mjs` run. There,
`GET /guard/review?topic=acme-ltd` answered **200** to the payer after a 402 quote of
500,000 atomic CCD, and balances were read over gRPC before and after each leg:

| account | before | after payment | after refusal | change |
| --- | --- | --- | --- | --- |
| payer (credential 1) | 19962185591 | 19961685591 | 19961685591 | −500000 |
| Guard's registry wallet | 19779914010 | 19780414010 | 19780414010 | +500000 |
| sponsor (credential 0) | 19973124820 | 19967751694 | 19967751694 | −5373126 |
| unbadged control (credential 2) | 20000000000 | 20000000000 | 20000000000 | 0 |

That table is the `pay.mjs` run of 28 Nov and nothing wider. Both accounts have moved
since: after the merged-tree press on 29 Nov the payer reads `19957685591` and Guard's
wallet `19784414010`, each exactly `4000000` atomic CCD from the after-payment column
above. Read it as one run's before-and-after, not as the account's history;
`docs/x402-settlement-evidence.json` carries the 28 Nov snapshot, and
`mergedPress.balancesAfter` holds the reading taken after that last press.

The transaction's own finalized summary isolates the fee: the sender's cost is `0` and the sponsor is charged `5373126` atomic CCD, which is exactly the sponsor's balance change. So the payer's balance fell by the price and not a unit more, and the sponsor's fall is a network fee, not a payment. The fee being larger than the price is a testnet energy-price fact, not a design choice; the sponsor is faucet-funded and the payer never needs CCD for gas.

The same URL, same seller, same price, then refused the unbadged control account — same identity, funded, no agent token:

- HTTP **403** with `{"error":"verified_badge_required"}`, no settlement header, no transaction
- all four balances unchanged to the atomic unit, so the refusal was free

That pair is the claim worth making: the seller takes money from a verified agent and refuses an unverified one, and both outcomes are visible on chain.

### What is still narrower than a reader might assume

- **The buyer in every settlement is ours.** Two credentials of one verified identity, and the sponsor is a third; the seller accepts any badged agent, but nobody outside this work has paid it.
- **The badge gate is about who is accountable, not who is safe.** It refuses an account with no agent token. A badged stranger is still a stranger: nothing here scores a buyer's intent.
- **The rotation guard is set by the press, not by an operator.** `pay.mjs` refuses a 402 whose `payTo` differs from the card's address when its caller passes `PENNY_X402_EXPECT_PAYEE`; the engine sets that name on every press from the payee it drew the quote from, so a seller that moves its `payTo` between the card and the press is stopped before anything is signed. It is deliberately not an `X402_*` setting: nothing outside a press chooses it.
- **The press settlement ran behind a harness.** The quote over HTTP, the registry badge read, the payer child and the transfer were real; the message transport, the database and the unrelated ports were in-memory stand-ins. `guardPress.stoodInFor` and `mergedPress.stoodInFor` in the evidence file name each one.
- **The card's mid-press state is a live edit, and the demo channel does not carry it.** The approval row is claimed `ready`, then `approving`, then `done`; each change is pushed to the transport as an in-place edit, and the `approving` bubble reads `approving…`. Over `/demo` the port's `editCard` is an empty method, so a `/demo` viewer sees the ready card and then the done card with no `approving` state between them, while a real iMessage thread receives the edit and shows `approving…` in place. Both press logs record the finished card, not the edit sequence, so the state order here is read from the code and from the test that pins it, not from the run's output.
- **`payTo` is Guard's owner account, not a dedicated wallet**, and Guard's `x402Support` is still `false` because flipping it needs a re-pin this state directory cannot sign for.

### Reading a badge from either side

The badge check exists on both ends of the payment and is one function, in
`services/x402/src/registry.mjs`, so the two ends cannot disagree about what a valid
badge is.

`readBadge` takes one selector and returns the whole envelope, already mapped:

```js
import { readBadge } from './services/x402/src/registry.mjs';

const badge = await readBadge({ account: '3ewJ…' }); // or { tokenId: 1170 }, or { badge: 'JyP9…' }
// {
//   state: 'valid',            // 'valid' | 'invalid' | 'unknown' — never a boolean
//   why: 'ok',                 // 'ok' | 'not in the registry' | 'badge revoked' | 'registry did not answer'
//   account: '3ewJ…',          // the account read, or the agent's chain owner
//   agent: { slug, name },     // slug from the published card URI; name is null until something reads the card
//   badge: 'JyP9…',            // the badge id, and only when state is 'valid'
//   checkedAt: '…',            // ISO, stamped from the injected clock at the moment of the read
//   valid: true,               // the boolean the server's gate branches on
//   network: 'testnet',
//   subject: { … },            // what was asked about, in detail
//   issues: [],                // every reason it is not valid, empty when it is
//   registry: { … }            // the registry's own answer, unmodified
// }
```

`state` exists beside `valid` because "this account holds no agent token" and "the
registry did not answer" are different facts, and a buyer refusing to pay has to be
able to print which one it hit.

The buyer uses it before it signs. `pay.mjs` wraps the fetch the payment scheme uses
(`services/x402/src/payee-gate.mjs`), so every 402 that the scheme is about to sign is
verified first and refused when `state !== 'valid'`. It is deliberately not a check on
the earlier quote: a payment is a second request, and a seller can answer the first
with one `payTo` and the second with another, so verifying the quote would guard a
different address than the key signs for.

A 402 may offer several requirements and the scheme signs whichever one it can pay, so
the gate reads every `payTo` among the entries on the network this buyer registered and
refuses unless all of them are badged. Checking only the first entry would let a seller
put a badged address on a chain we cannot pay ahead of the unbadged one we can. A
hand-run `node services/x402/src/pay.mjs <url>` therefore cannot sign for an address
the registry does not carry a live badge for:

```
payee_unbadged: 3dYGZ9… is not a badged Concordium agent on ccd:4221332d34e1694168c2a0c0b3fd0f27 (state: invalid, reason: not in the registry)
```

It never throws. A registry outage returns `valid: false` with `error` set and the
reason in `issues`, because a payment gate that throws on a network blip either fails
open or takes the seller down; neither is acceptable.

A live badge says who the payee is; it does not say it is the address the card was
drawn for, and a seller can rotate from one badged address to another between the card
and the press. The gate therefore takes that address as an argument, from
`PENNY_X402_EXPECT_PAYEE`, and refuses any 402 on this network naming a different one,
exit code `3` and nothing signed:

```
payee_changed: the 402 asks for 2zRdeS… on ccd:4221332d34e1694168c2a0c0b3fd0f27, the card was drawn for 3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT
```

The variable is the entire enforcement: `pay.mjs` reads it at startup and a caller that
does not set it gets the registry check only, because the buyer has no other way to
learn which address a card was drawn for. Nothing in this branch sets it yet — wiring
the drawn card's payee through to the press is the engine's half of the guard, and it
ships with the engine change rather than with this buyer. Until it lands, this refusal
covers presses whose caller passes the address (`PENNY_X402_EXPECT_PAYEE=3ewJGpdg… node
services/x402/src/pay.mjs <url>`); a caller that does not pass it has only the badge
check, so a rotation between two badged addresses reaches the seller's account.

Once the receipt carries the transfer, the child stamps the address and amount the
chain moved, so the engine checks the payment rather than the quote it started from:

```
[20:20:50] payee=3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT
[20:20:50] amount=500000
```

Nothing is stamped when the receipt never arrived: with no transfer read, `payee` and
`amountAtomic` still hold the seller's quote and `receipt.error` says why the read
failed, so a line claiming those values were moved would be wrong.

The seller exposes its own badge read, so a buyer can check the payee before signing:

```bash
curl -s localhost:4020/badge | jq
```

```json
{
  "valid": true,
  "checkedAt": "2026-11-28T20:00:31.253Z",
  "network": "testnet",
  "chainId": "ccd:4221332d34e1694168c2a0c0b3fd0f27",
  "subject": { "tokenId": 1170, "badge": "JyP9WeDVZoYEmqQfdWWtd", "agentWallet": "3ewJ…", "ownerAccount": "3ewJ…" },
  "issues": [],
  "payTo": "3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT"
}
```

`payTo` is computed by the same resolution the 402 quote uses, so the address a buyer
is asked to pay is the address it just verified. When the payee's badge cannot be
read the endpoint still answers 200 with `valid: false` and the reasons in `issues`:
the point is to report, not to hide.

The payer side is the seller's gate: the same `readBadge({ account })` runs on every
request before a quote is issued, and a request whose sender holds no valid badge gets
403 `verified_badge_required` — the outcome measured in *The refusal* above.

### The bug that blocked settlement, and its fix

A Concordium identity can hold several accounts, and deploying another credential needs no identity provider — only the seed's signing key for *that credential*. The derivation takes `(identityProviderIndex, identityIndex, credentialCounter)`, as `node_modules/@concordium/web-sdk/lib/esm/wasm/HdWallet.d.ts` states. The code passed the credential number in the identity slot, so every extra credential was signed with the owner account's key and the node answered `The credential deployment contained invalid signatures`. The fix is one line: `getAccountSigningKey(0, 0, credNumber)`.

Two things recorded earlier in this document were wrong, and they are corrected here rather than quietly deleted:

- **Identity issuance was never blocked.** The 16 Nov note blamed an unreachable identity provider (`ENOTFOUND`, then `500`). On 28 Nov that provider answered and issued a fresh identity on the first attempt. No provider change, no second provider, no API key.
- **The blocker was not "only one account exists".** It was the signing-key argument above. Separating the three roles was a config change once the credentials could be deployed at all.

### Reproduce it

The state directory holds the seed and must live outside the repo; the tooling refuses one inside it.

```bash
export CONCORDIUM_STATE_DIR=$HOME/.capy/work/x402-state   # anything outside the repo
node scripts/concordium/provision-testnet.mjs accounts     # identity, credentials 0-2, faucet funding
node scripts/concordium/provision-testnet.mjs buyer        # register the buyer token, pin its card, check the badge

# One seed export reaches every command below, including the payer subprocesses
# settle-evidence.mjs spawns. The addresses come from the account facts the
# provisioning script just wrote, not from an earlier run's proof.
export PENNY_CONCORDIUM_SEED=$CONCORDIUM_STATE_DIR/seed.txt
ACCOUNTS=config/concordium-testnet-accounts.json
SPONSOR=$(node -p "require('./$ACCOUNTS').accounts.sponsor.address")
PAYER=$(node -p "require('./$ACCOUNTS').accounts.payer.address")

PENNY_X402_PAYER_CREDENTIAL=0 PENNY_X402_SPONSOR=$SPONSOR \
  node services/x402/src/facilitator.mjs &
PENNY_X402_PORT=4020 PENNY_X402_FACILITATOR_URL=http://localhost:4021 \
  node services/x402/src/server.mjs &

# the buyer is credential 1 of the same seed; refuse to run if it is the payee
PENNY_X402_PAYER=$PAYER PENNY_X402_PAYER_CREDENTIAL=1 \
  node services/x402/src/pay.mjs 'http://localhost:4020/guard/review?topic=acme-ltd' --json

node scripts/concordium/settle-evidence.mjs   # writes docs/x402-settlement-evidence.json
```

The provisioning script prints this block with the addresses it actually deployed,
so a fresh state directory never inherits a previous proof's sponsor.

### Recording a press that has already run

`node scripts/concordium/settle-evidence.mjs --record-press <key> <capture.json>` writes
one press record under that key at the top level of `docs/x402-settlement-evidence.json`
and re-reads the chain for it. It never pays, so the press is recorded whenever it
actually happened. The key must match `/^[a-z][A-Za-z]*Press$/` (`rehearsalPress`,
`filmingPress`), the recorder refuses a key that already records a transaction — a second
press goes under a new key, never over an old record — and it refuses to write anything
unless all of its checks hold.

The capture is the harness's own five lines (`card result:`, `card paid line:`,
`card settlement:`, `explorer:`, `payer outcome:`) plus `ranAt`, `checkout`, `base`,
`whyFix`, `exitCode`, and optional `what`/`stoodInFor` when a press needs to say in its own
words what it was. Because the record is built from that file and from chain state, a
press can be recorded after the fact: for a filmed press the five lines are on camera and
the receipt, the fee and the counterparty come from the node afterwards, so only the
provenance fields (`checkout`, `base`, `whyFix`) have to be written down from what the
screen shows. `rehearsalPress` was recorded exactly this way, from a capture assembled out
of the run's own log rather than written during it.

### The engine's side: two blocks, one contract

A press on a quote card moves CCD, and the payment itself is signed by the Node buyer
in `services/x402`. That makes the settings two layers, and both are real.

Both layers are here: `services/x402` carries the buyer and the seller, and the engine
wiring — `apps/engine/src/env.ts`, `apps/engine/src/x402/payer.ts` and the press route
that calls them — arrived with #28. The engine reads `X402_*` and spawns the child with
the `PENNY_` names; running the buyer by hand uses the `PENNY_` block further down.

That engine reads `X402_*`. Seven lines, and all three switches — `X402_PAY=1`,
`DRY_RUN=0`, `CONCORDIUM_NETWORK=testnet` — have to agree before a press can sign:

```bash
X402_PAY=1
DRY_RUN=0                          # the engine-wide switch: it stops simulating, not just x402
CONCORDIUM_NETWORK=testnet
X402_PAYER_SEED_PATH=$PWD/.concordium/seed.txt
X402_PAYER_CREDENTIAL=1
X402_PAYER_ACCOUNT=<the payer address from config/concordium-testnet-accounts.json>
X402_MAX_CCD=1
```

`X402_MAX_CCD` defaults to `0.05` CCD and Guard quotes `0.5` CCD, so the default
ceiling is below the price on purpose: nothing spends without a person raising the
ceiling to cover it, and a quote over it is refused before anything is signed. Boot
with `X402_PAY=1` and a missing setting is a startup failure naming the line to
change, not a stub that looks like it worked.

That engine then spawns `pay.mjs` and translates, passing only what the child needs
(it builds the child's environment from a single `PAYER_ENV` table so the two sides
cannot drift): the seed path becomes
`PENNY_CONCORDIUM_SEED`, the credential `PENNY_X402_PAYER_CREDENTIAL`, the account
`PENNY_X402_PAYER`, the network `PENNY_X402_NETWORK`, and — the one that matters —
the amount printed on the card you approved becomes `PENNY_X402_MAX_PER_PAYMENT`. The
child's ceiling is therefore the card, not the global one: a seller that raises its
price between the quote and the press cannot charge more than the card said.

Running the buyer by hand uses that same `PENNY_` contract, plus the sponsor for the
facilitator:

```bash
PENNY_CONCORDIUM_SEED=$PWD/.concordium/seed.txt
PENNY_X402_PAYER=<the payer address from config/concordium-testnet-accounts.json>
PENNY_X402_PAYER_CREDENTIAL=1
PENNY_X402_SPONSOR=<the sponsor address from the same file>
PENNY_X402_MAX_PER_PAYMENT=2000000
```

`provision-testnet.mjs accounts` prints both blocks with the addresses it deployed,
which is the copy to paste rather than one reconstructed from source at record time.

The facilitator's signer is the seed's credential 0, so `PENNY_X402_PAYER_CREDENTIAL`
must agree with the account named in `PENNY_X402_SPONSOR`; it refuses to start when
they differ, rather than sponsoring a transaction it cannot sign. The facilitator
also takes `PENNY_X402_SELLER_URL` when the resource it checks against is not the
default `http://localhost:4020/guard/review`.

`services/x402` is its own Node tree (`@x402/concordium` needs web-sdk 12, which
Bun cannot import), so its tests run under Node:

```bash
bun test services/x402/test/quote.test.mjs   # the quote comparison, no network
cd services/x402 && npm run test:node        # derived keys differ per credential
```

Both run in CI on every push, in the `x402-node` job, so neither is a check
someone has to remember. The credential-derivation test is the guard on the bug
above: it loads the real signer with `PENNY_X402_PAYER_CREDENTIAL=1` and asserts
it derives a different key from credential 0, so the argument-order mistake
cannot come back as a passing build.

### The facilitator sponsors only what the seller published

A facilitator that sponsors any well-formed sponsored transfer is a faucet with
extra steps: anyone could name Guard's account as payee, or a zero amount, and
have us pay the fee. So `/verify` and `/settle` both re-read the resource's unpaid
402 and compare the requirement the caller sent against the terms the resource is
publishing right now, and refuse anything else with HTTP 402 and
`requirement_not_issued`. The comparison covers only the fields that move money
(scheme, network, asset, amount, payee), so a caller cannot substitute a cheaper
or differently-directed transfer while keeping the rest of the quote intact.

That is checked two ways. `services/x402/test/quote.test.mjs` runs the comparison
without a network (`bun test services/x402/test/quote.test.mjs`). Against the live
pair on 28 Nov 2026, with the seller publishing `500000` atomic CCD to
`3ewJ…` on `ccd:4221…`, all three tampered requirements were refused on both
endpoints, and the published terms passed the check and were only then rejected
for a malformed payload:

| requirement sent to `/settle` and `/verify` | answer |
| --- | --- |
| `payTo` redirected to the payer `4Nmi…` | 402 `requirement_not_issued` |
| `amount` `500000` → `1` | 402 `requirement_not_issued` |
| network swapped to mainnet `ccd:9dd9…` | 402 `requirement_not_issued` |
| the exact published terms | passes, then fails on the junk payload |

The legitimate quote still settles through the hardened facilitator — tx
`d8213563390c2e3e98b05a524f1a54d59795a78db6087310a7b8fb8cbb97f84c` and
`1f4e705a1b9853471d6639a296deebc43494ec7918ce92cb37268d936792c3f4` — so the
refusal is a wall beside the door, not in place of it.

The facilitator fails closed: if the resource cannot be reached, it refuses rather
than sponsoring on trust (`published_terms_unavailable`).

`settle-evidence.mjs` exits non-zero unless every check holds: the payer debited by exactly the price, the payee credited by exactly the price, the payer's on-chain cost `0`, the sponsor's charge matching its balance change, the payer neither payee nor sponsor, settlement true, the refusal a 403, and the refusal moving nothing.

### Hosting it: one https host, two upstreams

Both halves have to be reachable from outside our machine for a judge to see the
402 and the 403 without us running anything. `docs/DEPLOY.md` is the runbook; this
is what the shape is and why.

One image serves the seller and the facilitator (`services/x402/Dockerfile`), and
one Caddy proxy puts both behind a single host: `/guard/review`, `/health` and
`/badge` to the seller, `/facilitator/*` to the facilitator with the prefix
stripped. Only the proxy publishes ports; neither Node process does.

The public URL is a setting because the seller cannot infer it. Behind the proxy
`@hono/node-server` sees `http://localhost:4020`, so the 402 would advertise an
address no buyer can open. `PENNY_X402_PUBLIC_URL` names the real one, and
`readPublicUrl` in `services/x402/src/quote.mjs` refuses a value that is not an
absolute https URL or that carries a query or fragment: the seller exits at boot
rather than quote a URL it cannot stand behind. For the same reason the
facilitator's `PENNY_X402_SELLER_URL` is the public address in the hosted pair,
not the compose service name.

That URL is what the check script reads back. Against the local proxy with the
public URL set it named `https://x402.example.dev/guard/review` in both `/health`
and the 402, and the accepting terms matched health field for field. Set
`PENNY_X402_PUBLIC_URL` on the host and run
`node scripts/check-x402-public.mjs https://x402.example.dev` from anywhere that
can reach it.

The hosted pair sets it to `https://penny-x402-seller.fly.dev`, and that is what
its 402 names today.

The facilitator enforces a fee bound the seller's price does not imply, and
publishes it on `/health`: `maxEnergyPerSettlement` (default 2000 NRG, ≈16.9 CCD
at the recorded rate) and a window budget of 20,000 NRG/hour (≈169 CCD/hour). The
unit is energy, so refusing an over-budget settlement never needs a CCD rate; the
CCD figures are derived from the one recorded settle and are a ceiling, not a
measurement (see "What is still narrower than a reader might assume").

What was not proven from this machine: the facilitator booting (it needs the
sponsor seed and testnet gRPC, neither reachable here) and therefore anything
behind `/verify` and `/settle` on the public host. The seller half, the proxy
routing and the 403 were proven against the real image; `docs/DEPLOY.md` splits
proven from unproven line by line.

### In the conversation: `quote_agent_service`

Penny can read a peer agent's price during a conversation. `apps/engine/src/brain/x402.ts` does the real 402 handshake and stops there, so the tool is `risk: 'read'` and safe on any turn. It is gated by `X402_QUOTE` (default `off`) with `X402_SERVICE_URL`, and offered to Penny only.

Against the running seller it returns the price, the payee, the network, and what the service does — enough for Penny to say "Guard charges 0.5 CCD for that" without anything being spent.

The wire format was not what the docs suggest, and mocking it would have hidden that. `@x402/concordium` puts the amount at the top level of each entry as `amount`, not in `price`, and describes the resource in a **top-level** `resource` object rather than per entry:

```json
{ "x402Version": 2, "error": "Payment required",
  "resource": { "url": "...", "description": "Guard reviews a plan...", "mimeType": "application/json" },
  "accepts": [{ "scheme": "exact", "network": "ccd:4221...", "amount": "500000",
                "asset": "CCD", "payTo": "3ewJ...", "maxTimeoutSeconds": 300,
                "extra": { "feePayer": "3ewJ..." } }] }
```

The parser accepts `amount`, `price` (string or `{amount, asset}`), and the older `maxAmountRequired`, so it reads both this server and other x402 servers. The two tests that matter were written from captured real output, and both caught bugs: the first live run returned "I couldn't read that agent's price" until the shape was corrected.

The tool stops at the price on purpose: it is `risk: 'read'` and never signs. Paying starts from the
quote card it draws — a press on that card is what moves money, and it spawns the same buyer child
described above. The closing note in `brain/x402.ts` keeps the design point that outlives
the presses: a spend goes through a card a person presses, never through a tool call the
model can make.


