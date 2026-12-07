# Deploying the x402 pair

Guard's seller and Penny's facilitator need a stable https address a judge can
open without our machine. This is the runbook for the two containers that give
them one, the public-exposure review that made the shape defensible, and what is
still unproven.

The engine is not part of this deploy. It already runs at
`https://penny-tobi-omotade-2cd167ac.atlasflow.dev`; it only needs three settings
pointed at the pair once the pair is up.

## What runs

| container | command | reaches the internet as | reads |
| --- | --- | --- | --- |
| `seller` | `node src/server.mjs` | `https://<host>/guard/review`, `/health`, `/badge` | `config/` only; no key material |
| `facilitator` | `node src/facilitator.mjs` | `https://<host>/facilitator/*` | `config/` and one mounted seed |
| `proxy` | `caddy run` | `:80`, `:443` | `deploy/Caddyfile` |

One image serves both Node processes (`services/x402/Dockerfile`): they share
every dependency and the same registry config, and differ only in entry point.
Only the proxy publishes a host port, so neither Node process is reachable except
through it.

```mermaid
flowchart LR
  buyer["buying agent"] -->|https| proxy["caddy :443"]
  proxy -->|"/guard/review, /health, /badge"| seller["seller :4020"]
  proxy -->|"/facilitator/*"| fac["facilitator :4021"]
  seller -->|"reads the published 402"| fac
  fac -->|"reads the published 402"| seller
  seller -.->|"payTo, badge"| registry["CIS-8004 registry"]
  fac -.->|"sponsor signature, submit"| chain["Concordium testnet"]
```

The seller and the facilitator sit beside each other, not inside the engine.
`services/x402` is a Node tree outside the Bun workspace with its own
`node_modules` pinned to `@concordium/web-sdk` v12, while the repository root pins
9.2.0 for the registration scripts; mounting the seller inside the engine would
force one of those pins to break. See `services/x402/src/shared.mjs`.

## The one credential

The facilitator signs the sponsored transfer as the sponsor account, so it needs
that account's seed. It is the only secret this deploy takes, and the only thing
it cannot start without.

- **What it is**: the testnet identity seed file the provisioning stage writes as
  `.concordium/seed.txt` (`bun run concordium:setup`), the seed whose credential 0
  is the sponsor `3YYM…`.
- **Exactly where it goes**: copy it to the host path
  `/home/<you>/penny/deploy/secrets/concordium-seed.txt` — the checkout's
  `deploy/secrets/`, which is gitignored and never in a commit — set the file to
  `0600` and owned by the user that runs compose, and set exactly this line in
  `deploy/.env`:

  ```
  PENNY_X402_SEED_FILE=secrets/concordium-seed.txt
  ```

  The value is relative, and compose resolves it against `deploy/`, so it is the
  file above. The container reads it read-only at
  `/run/secrets/concordium-seed.txt`; it is not in this repository and not in the
  image. An absolute host path works the same way if you keep the seed elsewhere.
- **What it must not be**: a seed pasted into an env value, a commit, a PR body or
  a log line. Name the credential, never the key material (CREW.md). No example in
  this repository contains a seed, only the variable name and the path.

**The facilitator cannot boot without it.** Without the seed it exits at boot with
`no Concordium seed; set PENNY_CONCORDIUM_SEED or run the account stage`, before it
serves anything. That is the whole failure mode: the seller still quotes (and its
`/health` still publishes `payTo`), and every `/verify` and `/settle` fails closed.
After `up`, `docker compose --env-file deploy/.env -f deploy/compose.yaml logs
facilitator` shows the sponsor line instead of that error.

Everything else in `deploy/env.example` is public: addresses, credential numbers,
the price, the fee bound.

## Runbook

On the host that will serve the pair:

```bash
git clone git@github.com:tobi-techy/penny.git && cd penny
cp deploy/env.example deploy/.env          # then edit the two host values
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
docker compose --env-file deploy/.env -f deploy/compose.yaml ps
```

Before the proxy can get a certificate, two things must be true:

1. `PENNY_X402_HOST` resolves to this host (`dig +short x402.example.dev`).
   Caddy issues the certificate on first request, so the host must resolve before
   anything will answer on https.
2. Ports 80 and 443 are free and reachable from the internet; 80 is used for the
   ACME challenge and the http→https redirect.

The two addresses in `deploy/.env` must agree with each other and with the host:

```
PENNY_X402_HOST=x402.example.dev
PENNY_X402_PUBLIC_URL=https://x402.example.dev/guard/review
```

`PENNY_X402_PUBLIC_URL` is not cosmetic. The seller advertises a resource URL in
its 402, and behind a proxy `@hono/node-server` cannot see `X-Forwarded-Proto`, so
without the setting the quote names the proxy's upstream —
`http://localhost:4020/guard/review`, an address no buyer outside the host can
open. `readPublicUrl` refuses a value that is not an absolute https URL, or that
carries a query or a fragment, and the seller fails at boot rather than quote it.

## Verify the deploy

From anywhere that can reach the host — no checkout, no dependencies:

```bash
node scripts/check-x402-public.mjs https://x402.example.dev
```

It checks the seller's `/health` (200, a payTo, an atomic price), that health and
the 402 name the public resource rather than the upstream, that the unpaid request
is refused with a 402 whose `amount`, `payTo`, `asset` and `network` match health,
that Guard itself carries a valid badge, that a payload naming the unbadged control
account (credential 2) is refused with `403 verified_badge_required` and no
`PAYMENT-RESPONSE` header, and that the facilitator publishes the kind it settles
and the fee bound it enforces. Exit code 0 only when all of it holds.

Run here against the seller and a stand-in facilitator (the real one cannot boot
without the seed), it passes six of the seven checks. The seventh, the
facilitator's fee bound, is the one the finished facilitator answers on `/health`.

Then point the engine at it:

```
CONCORDIUM_VERIFY=on
X402_QUOTE=on
X402_SERVICE_URL=https://x402.example.dev/guard/review
```

`CONCORDIUM_VERIFY=on` lets Penny read a peer agent's badge; `X402_QUOTE=on` lets
it ask the hosted seller its price during a conversation. Neither spends anything;
the press that pays is a separate, person-pressed control (`X402_PAY`).

## Public exposure review

The pair is a paid resource and a fee sponsor on a public host, which is a wider
door than anything else in Penny. What is reachable and what stops abuse:

- **Unpaid requests cost us nothing.** `GET /guard/review` without a
  `PAYMENT-SIGNATURE` returns the 402 quote and no work happens. The quote is the
  free first leg of x402.
- **No badge, no sale, no fee.** A payload naming an account the registry does not
  badge is refused with `403 verified_badge_required` before the facilitator is
  asked to verify anything, so an unbadged caller never reaches the signature
  path.
- **The facilitator sponsors only what the seller published.** Every `/verify` and
  `/settle` re-reads the seller's unpaid 402 and compares scheme, network, asset,
  amount and payee; anything else is `402 requirement_not_issued`. An unreachable
  seller refuses (`published_terms_unavailable`) instead of sponsoring on trust.
- **The fee is bounded before anything signs.** `PENNY_X402_MAX_FEE_ENERGY`
  (default 2000 NRG) caps one settlement and `PENNY_X402_FEE_BUDGET_ENERGY`
  (default 20000 NRG per `PENNY_X402_FEE_WINDOW_MS`, default one hour) caps the
  window, so the worst case is bounded griefing — an attacker who pays the 0.5 CCD
  price repeatedly makes the sponsor burn its window budget and earns nothing
  back, so the bound is the sponsor's fee spend, not zero cost.
  `settle-evidence.json` records the magnitudes this rests on
  (`sponsorCost` 5,373,126–5,492,570 microCCD per settlement, `senderCost` 0).
- **Bodies are capped at 64KB at the proxy** before anything parses a payment
  payload (413 above it), and neither container has a writable root filesystem,
  extra capabilities, or a host port.
- **No key material in the seller.** `payTo` is read from the registry
  (`agentWallet`, 60s TTL) or pinned with `PENNY_X402_PAY_TO`; the seller never
  holds a seed. Only the facilitator mounts one, read-only.
- **Nothing here is custodial.** The buyer signs its own transfer; the sponsor
  adds a fee signature and submits. No user key is held by the backend, and the
  Guard approval path is unchanged.

The CCD equivalents in the docs are derived from a single recorded settlement
(≈8,461.6 microCCD per NRG): a 2000 NRG settlement ceiling ≈ 16.9 CCD and a
20,000 NRG/hour window ≈ 169 CCD/hour. They are a ceiling on fee spend, not a
measured rate — the energy→CCD cross-check needs the chain, see below.

## What was proven here, and what was not

Proven on 3 Dec 2026 on a build machine, against the images built from this tree:

- The seller image serves `GET /health` → 200 with
  `payTo 3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`, `price 500000`; an
  unpaid `GET /guard/review` → 402 whose `resource.url` is
  `https://x402.example.dev/guard/review` and whose accepting terms match health;
  `/badge` → `valid: true` for token 1170 / badge `JyP9WeDVZoYEmqQfdWWtd`; and a
  payload naming the control account `3dYG…` → `403 verified_badge_required` with
  no `PAYMENT-RESPONSE` header.
- `deploy/Caddyfile` passes `caddy validate`, and with the same routes over plain
  http (TLS off for the local run only) the root reached the seller (`/health`
  200, `/guard/review` 402) while `/facilitator/*` reached the facilitator's port
  with the prefix stripped, and a 70KB body got 413.
- `docker compose config` resolves `deploy/compose.yaml` from `deploy/env.example`.

Not proven here, and why:

- **The facilitator booted.** The build machine holds no seed and the testnet gRPC
  node is unreachable from it (`SSL_ERROR_SYSCALL`), so the facilitator's
  `no Concordium seed` exit is the only facilitator behaviour exercised. The
  seller's 402 proof above used a stand-in that serves the real
  `/supported` kinds from the same packages and nothing else.
- **A settlement through the public host.** That needs the sponsor seed, a funded
  testnet account and the chain; the last recorded settlement and its refusal are
  in `docs/x402-settlement-evidence.json`.
- **The energy→CCD rate.** The recorded settle is 635 NRG for 5,373,126 microCCD,
  but the rate could not be cross-checked against the chain from here. The cap's
  unit is energy, and the refuse path needs no rate.
- **A certificate.** Automatic https needs the real host's DNS and ports 80/443;
  this machine cannot serve them.

## Rollback

```bash
docker compose --env-file deploy/.env -f deploy/compose.yaml down
```

Then turn `CONCORDIUM_VERIFY` and `X402_QUOTE` back to `off` and clear
`X402_SERVICE_URL` on the engine. `down` leaves the certificate volumes in place;
`down -v` removes them, which costs a fresh ACME issuance next start.

## When it does not work

| symptom | cause | fix |
| --- | --- | --- |
| facilitator exits, `no Concordium seed` | `PENNY_X402_SEED_FILE` is unset or names nothing the container can read | set it to an existing seed file; a relative path resolves against `deploy/` |
| facilitator exits, `sponsor … is not the account credential … controls` | `PENNY_X402_SPONSOR` and `PENNY_X402_PAYER_CREDENTIAL` disagree | name the credential of the seed that controls the sponsor |
| seller exits, `PENNY_X402_PUBLIC_URL must be an absolute https URL` | the value is not https, is relative, or carries a query or fragment | give the exact https resource URL |
| seller `/health` 503 | the registry read failed; there is no fallback payTo | retry, or pin `PENNY_X402_PAY_TO` deliberately |
| `/verify` 402 `requirement_not_issued` | the caller's terms differ from the seller's published ones | expected for tampering; check `X402_SERVICE_URL`'s host first if honest callers hit it |
| `/verify` 402 `published_terms_unavailable` | the facilitator cannot read the seller | check `PENNY_X402_SELLER_URL` and the compose network |
| `/verify` 402 `fee_budget_exhausted` | the window's sponsored energy is spent | wait for `resetsAt`, or raise the budget deliberately |
| the 402 names `http://localhost:4020/...` | `PENNY_X402_PUBLIC_URL` unset | set it and restart the seller |
| certificate never issues | DNS or ports 80/443 | point the A record at the host, free the ports |
