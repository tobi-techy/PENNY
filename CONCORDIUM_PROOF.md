# Concordium registration proof

Network: testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`)
Owner account: `3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT`
Contracts: CIS-8004 `<12802,0>`, CIS-8 `<12801,0>`
Checked: 2026-11-16T12:50:19.071Z (badges, card hashes, binding); 2026-11-28 (x402 settlement)

## Badges

| Agent | Token | Badge | Verified | Card hash | Owner | Verification block | Pin evidence | Register | Pin |
|---|---|---|---|---|---|---|---|---|---|
| Penny | 1169 | `JyP9Wd81dn3JwiAs6agks` | yes | yes | yes | yes | yes | [register](https://ccdexplorer.io/testnet/transaction/6336cd403b406d1f2026d75bb619a5f167cbd1345318d4c64dc3d879c222b38b) | [pin](https://ccdexplorer.io/testnet/transaction/3d52e2e26098cef61dd818892bf182cfb842a4a3b6e7f8c3668b5fbf7f6a06e4) |
| Guard | 1170 | `JyP9WeDVZoYEmqQfdWWtd` | yes | yes | yes | yes | yes | [register](https://ccdexplorer.io/testnet/transaction/c48114d5e1cc4b378ecd7eb38b4c8de997c8f16ccfa3d9aa69054b0080c6d634) | [pin](https://ccdexplorer.io/testnet/transaction/6d91db5cad09a03de2a2da90506dcf9f797597d5105ec7694eab9799ca4a45af) |
| Invest | 1171 | `JyP9WfJyVq3AbxeVcM9Sp` | yes | yes | yes | yes | yes | [register](https://ccdexplorer.io/testnet/transaction/4c8578f65e304502c79d08567d4706f008378520205212acccf5da8c1573f6f7) | [pin](https://ccdexplorer.io/testnet/transaction/276456886bc419defe58d7ec7ba899d35d3c3b4b3be394ac61989a0e6b889db2) |
| Mail | 1172 | `JyP9WgQTRrY6S5tFdiQi3` | yes | yes | yes | yes | yes | [register](https://ccdexplorer.io/testnet/transaction/b9b681a54ace7250183ebe752bab15be6114a381ae785f9b5e418c22481426eb) | [pin](https://ccdexplorer.io/testnet/transaction/c917db85fae9b4da692cb1571944f425141e67012dc1c1eed5f13600bda50c97) |

## Card hashes

| Agent | Card URL | SHA-256 | Served bytes match |
|---|---|---|---|
| Penny | https://penny-passport.vercel.app/agents/penny/agent-card.json | `3484d6ce155fac839e27dceaf9ff6e98f6df71ec6af5b1f1c2131dc245f25e44` | yes |
| Guard | https://penny-passport.vercel.app/agents/guard/agent-card.json | `8414adfb9dc5c6e71e55f284a9690ac09e60e87160ee76522221cf32c2e41ffb` | yes |
| Invest | https://penny-passport.vercel.app/agents/invest/agent-card.json | `526367d2c3d51e52cdf6540acd8cc640780c3bd97fc4607aceb8e1cef1ea3497` | yes |
| Mail | https://penny-passport.vercel.app/agents/mail/agent-card.json | `2832e329e65a1dbb584fd7792205cd70968e7d49f41d1218b6987430bc2f1dbe` | yes |

## Cross-chain binding (CIS-8)

CIS-8 records a proven link between this Concordium account and an external key.
Penny binds its NEAR operator key, so the agent is findable by the address it
already uses on the other chain, and a counterparty can resolve that address to
this agent without trusting a website.

Binding: `Active` in `near:testnet`
([binding](https://ccdexplorer.io/testnet/transaction/aece7c753e9f3ce20cadd88940f6d19cc89ba802bba57a36c0f8946638e1580d))

| Agent | Namespace | Also answers to | Resolves to token | Matches |
|---|---|---|---|---|
| Penny | `near:testnet` | penny-tobi.testnet | 1169 | yes |

`owner_of_key` must name the owner account above, and `agent_by_external_reference`
must return the agent's own token id. Both are read back from the contracts, so
the binding is proven rather than described.

## x402 settlement (agent payments)

Checked 28 Nov 2026. A paying agent settled a real CCD payment against the badge-gated
seller, and an identical call from an unbadged account was refused. Every number below
was read over gRPC before and after each request; the captured run is
`docs/x402-settlement-evidence.json`.

The three accounts x402's `exact` scheme needs are three credentials of one identity, so
the sponsor, the payer and the unbadged control are genuinely distinct accounts:

| Role | Credential | Account | Deployed |
|---|---|---|---|
| Sponsor (fee payer) | 0 | `3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9` | [b063677c](https://ccdexplorer.io/testnet/transaction/b063677c79c7d344c5b896ca640818401b4272e2f75f0fd1e2aac49da5b971cd) |
| Payer | 1 | `4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe` | [dd1588be](https://ccdexplorer.io/testnet/transaction/dd1588bec5ed63971d7b909aeeeab85ab749abed13cf9ddbb74f3b0799ab34fd) |
| Unbadged control | 2 | `3dYGZ9TRALDxmeY9S7VqPFkQyyNY2VsurDgTYMpvSoVTXc56iA` | [aaf9a3df](https://ccdexplorer.io/testnet/transaction/aaf9a3df4b3a98c64f2fa513acbc35cefc7091a0ade6043b6cedd6ac95c79127) |

The payer owns a fifth registered agent, the buyer, which exists to pay rather than to be
paid:

| Agent | Token | Badge | Card SHA-256 | Register | Pin |
|---|---|---|---|---|---|
| Buyer | 1560 | `JyP9ULhEh2TBwC1YG3JdN` | `e606b1250d994e6b86e2c427f744d67de6240f8ba0a204b0c09f27c6a2f705fa` | [register](https://ccdexplorer.io/testnet/transaction/045a531139728416851e956637b33d52f69d43c526fbb9acaad33a1b3bea7136) | [pin](https://ccdexplorer.io/testnet/transaction/1e864c83617dc6cf5ef90744771ba28927ba2e72f40863d6a22095d59671f7c5) |

### The settlement

`GET /guard/review?topic=acme-ltd` quoted 500,000 atomic CCD, the payer signed a sponsored
transfer to Guard's registry wallet, the facilitator verified and sponsored it, and the
seller answered **200** after finalisation:

[`d46d701a`](https://ccdexplorer.io/testnet/transaction/d46d701a352034c9ce6c0c094357b313ac185a605d694b8bb50130876508f837)

| Account | Before | After | Change |
|---|---|---|---|
| Payer (credential 1) | 19962185591 | 19961685591 | −500000 |
| Guard's registry wallet `3ewJGpdgo6…` | 19779914010 | 19780414010 | +500000 |
| Sponsor (credential 0) | 19973124820 | 19967751694 | −5373126 |
| Unbadged control (credential 2) | 20000000000 | 20000000000 | 0 |

The transaction's finalized summary puts the sender's cost at `0` and charges the sponsor
`5373126` atomic CCD — the same figure as the sponsor's balance change to the atomic
unit. The payer paid the price and nothing else; the sponsor paid the fee and nothing
else.

### The refusal

The same URL at the same price, called by credential 2 — same identity, funded, no agent
token — returned **403** `{"error":"verified_badge_required"}` with no settlement header
and no transaction. All four balances were unchanged afterwards, so the refusal cost
nothing.

Together: the seller takes money from a verified agent and turns away an unverified one,
and both outcomes can be checked on chain rather than taken on trust.

Two limits, stated plainly. The payer and the sponsor are two accounts of one identity,
so this is not two parties paying one another. And `payTo` is the registry's `agentWallet`
as recorded, which today is Guard's owner account; the state behind this proof holds no
key for it, so the CCD that landed there cannot be moved by us.

## Verify it yourself

```bash
# Replace <badge> with any badge above.
curl -s "https://agent-registry-mcp.concordium.com/v1/check-badge/<badge>?network=testnet" | jq .
```

Every check above is computed from the registry MCP response and the served card bytes. The script does not trust the cards or the owner's local state.

The **Pin evidence** column is an independent cross-check of the `pinTx` recorded in
`config/concordium-agents.json`: the script pulls the registry's own `URIUpdated`
event log for each token and asserts that the recorded transaction really is the
latest one, that the URI it carried is the configured `cardUrl`, and that the
SHA-256 it anchored is the configured `cardSha256`. A recorded hash can therefore
never drift from chain unnoticed.

## Hosting

Cards and passport pages are served from the permanent static host
`https://penny-passport.vercel.app` (source: `apps/engine/public-static`,
regenerated with `bun run concordium:export`). The card URL is part of the
hashed, on-chain-pinned bytes, so a host change requires rebuilding the cards
with the new `CONCORDIUM_CARD_BASE_URL`, re-pin, and redeploy:

```bash
CONCORDIUM_CARD_BASE_URL=https://penny-passport.vercel.app \
  node scripts/concordium/build-cards.mjs penny guard invest mail
bun run concordium:export
cd apps/engine/public-static && vercel --yes --prod
node scripts/concordium/register.mjs pin penny https://penny-passport.vercel.app/agents/penny/agent-card.json
# repeat pin for guard, invest, and mail
```

