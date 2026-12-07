#!/usr/bin/env node
// Guard's paid endpoint: the seller half of Penny's Concordium agent payment.
//
// Three things happen on one request, and each is load-bearing:
//
//  1. `payTo` is not a constant. It is read from Guard's on-chain CIS-8004
//     `agentWallet`, so the registry is the source of truth for where an agent
//     gets paid. Repoint the registry entry and this follows, on a 60s TTL rather
//     than only at boot; a registry we cannot read fails the quote instead of
//     substituting an address.
//  2. An agent without a valid Verified by Concordium badge is refused before
//     any payment is processed. The seller asks the registry whether the buyer's
//     agent is registered and badged there — no credential is read — which is the
//     reverse of the usual direction of trust.
//  3. Settlement goes through our own facilitator, which sponsors the network
//     fee, so the buyer needs CCD for the price but never for gas.

import { serve } from '@hono/node-server';
import { CONCORDIUM_TESTNET_CAIP2 } from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import { decodePaymentSignatureHeader, HTTPFacilitatorClient } from '@x402/core/http';
import { paymentMiddlewareFromConfig } from '@x402/hono';
import { Hono } from 'hono';
import { log, logFailure } from './log.mjs';
import { readPublicUrl } from './quote.mjs';
import { mcpTool, readBadge } from './registry.mjs';
import { CAIP2, NETWORK, readRegistryConfig } from './shared.mjs';

const PORT = Number(process.env.PENNY_X402_PORT ?? 4020);
const FACILITATOR_URL = process.env.PENNY_X402_FACILITATOR_URL ?? 'http://localhost:4021';
const network = NETWORK === 'mainnet' ? CAIP2.mainnet : CONCORDIUM_TESTNET_CAIP2;

// The address a buyer across the proxy can open. Behind one, `getUrl()` is the
// proxy's upstream, so the published 402 has to name the public URL itself.
const PUBLIC_URL = readPublicUrl();

const config = readRegistryConfig();
const GUARD = config.agents.find((a) => a.slug === 'guard');
if (!GUARD) throw new Error('guard is not in the registry config');

/** Price in atomic units: 0.5 CCD. */
const PRICE = process.env.PENNY_X402_PRICE ?? '500000';

/** How long one registry payTo read is reused before the next quote re-reads it. */
const PAY_TO_TTL_MS = Number(process.env.PENNY_X402_PAY_TO_TTL_MS ?? 60_000);

let payToRead;

/**
 * Where Guard gets paid: the `agentWallet` in Guard's CIS-8004 registry entry.
 *
 * x402 resolves a functional `payTo` on every quote, so this re-reads on a short
 * TTL and a repointed registry entry is followed within it instead of only at
 * boot. There is no fallback address: one the registry did not publish is one we
 * cannot account for, so an unreadable registry refuses the quote rather than
 * quietly sending money to the owner account. PENNY_X402_PAY_TO is the deliberate
 * way to pin an address.
 */
async function payTo() {
  const override = process.env.PENNY_X402_PAY_TO;
  if (override) return override;
  if (payToRead && Date.now() - payToRead.at < PAY_TO_TTL_MS) return payToRead.address;
  let wallet;
  try {
    const agent = await mcpTool('agent_of', { network: NETWORK, token_id: GUARD.tokenId });
    wallet = agent?.agent_wallet ?? agent?.agentWallet;
  } catch (e) {
    throw new Error(
      `registry read failed (${e.message}); refusing to quote a payment without a published payTo — ` +
        'set PENNY_X402_PAY_TO to quote an address you have chosen',
    );
  }
  if (!wallet) {
    throw new Error(
      `Guard (token ${GUARD.tokenId}) records no agentWallet in the registry; ` +
        'set PENNY_X402_PAY_TO to quote an address you have chosen',
    );
  }
  if (wallet !== payToRead?.address) {
    log(`payTo from CIS-8004 agentWallet (token ${GUARD.tokenId}):`, wallet);
  }
  payToRead = { address: wallet, at: Date.now() };
  return wallet;
}

/**
 * Is the agent paying us registered and badged in the Concordium agent registry?
 *
 * Same reader as the buyer's payee check, so both sides of a payment agree about
 * what a valid badge is. Fails closed: if the registry cannot answer, we do not
 * take money we cannot account for.
 */
async function payerHasBadge(payer) {
  const badge = await readBadge({ account: payer });
  log(
    `badge gate: ${payer} -> ${badge.valid ? 'verified' : 'NO BADGE'} (${badge.subject.agents ?? 0} agents)`,
  );
  return {
    ok: badge.valid,
    detail: {
      valid: badge.subject.validAgents ?? 0,
      agents: badge.subject.agents ?? 0,
      checkedAt: badge.checkedAt,
      ...(badge.error ? { error: badge.error } : {}),
    },
  };
}

const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });

const routes = {
  'GET /guard/review': {
    accepts: {
      scheme: 'exact',
      network,
      payTo,
      price: { amount: PRICE, asset: 'CCD' },
    },
    description: 'Guard reviews a plan, a contract, or a counterparty and returns a risk note.',
    mimeType: 'application/json',
    ...(PUBLIC_URL ? { resource: PUBLIC_URL } : {}),
  },
};

const app = new Hono();

const paywall = paymentMiddlewareFromConfig(routes, facilitatorClient, [
  { network, server: new ExactConcordiumScheme() },
]);

// Refuse unverified buyers before the payment is processed, so an agent with no
// badge is turned away without being charged.
const gate = async (c, next) => {
  const header = c.req.header('PAYMENT-SIGNATURE') ?? c.req.header('X-PAYMENT');
  if (!header) {
    // First leg: the 402 quote is free, and it is how a buyer learns the price.
    await next();
    return;
  }
  let payer;
  try {
    const payment = decodePaymentSignatureHeader(header);
    payer = payment?.payload?.sender ?? payment?.payload?.signedTransaction?.header?.sender;
  } catch (e) {
    logFailure('could not read the paying account', e);
    return c.json({ error: 'unreadable_payment' }, 400);
  }
  if (!payer) return c.json({ error: 'no_payer' }, 400);
  const gateResult = await payerHasBadge(payer);
  if (!gateResult.ok) {
    return c.json(
      {
        error: 'verified_badge_required',
        message:
          'This agent only sells to agents registered with a valid Verified by Concordium badge in the Concordium agent registry, so a registered, badged agent stands behind the buyer.',
        payer,
        how: 'https://agent-registry.concordium.com/',
        detail: gateResult.detail,
      },
      403,
    );
  }
  c.set('payer', payer);
  await next();
};

app.get('/guard/review', gate, paywall, async (c) => {
  const topic = c.req.query('topic') ?? 'unspecified counterparty';
  return c.json({
    reviewer: 'Guard',
    tokenId: GUARD.tokenId,
    badge: GUARD.badge,
    subject: topic,
    verdict: 'caution',
    notes: [
      `Reviewed "${topic}" against the crew's standing policy.`,
      'This is a demonstration review, not financial or legal advice.',
    ],
    paidBy: c.get('payer') ?? null,
    settledIn: 'CCD on Concordium testnet',
    registry: 'https://agent-registry-mcp.concordium.com',
  });
});

app.get('/health', async (c) => {
  try {
    return c.json({
      ok: true,
      payTo: await payTo(),
      network,
      price: PRICE,
      facilitator: FACILITATOR_URL,
      // Null means the quote names whatever URL the request arrived on, which is
      // right on a direct connection and wrong behind a TLS proxy.
      publicUrl: PUBLIC_URL,
    });
  } catch (e) {
    return c.json(
      { ok: false, error: e.message, network, price: PRICE, facilitator: FACILITATOR_URL },
      503,
    );
  }
});

// The payee-side badge read: the buyer's question ("is the agent I am about to pay
// registered and badged, and is its recorded wallet the address it quoted?") gets
// the same envelope the seller's own gate uses, read fresh on each call.
app.get('/badge', async (c) => {
  const badge = await readBadge({ tokenId: GUARD.tokenId });
  try {
    return c.json({ ...badge, payTo: await payTo() });
  } catch (e) {
    return c.json({ ...badge, payTo: null, payToError: e.message });
  }
});

const bootPayTo = await payTo();

serve({ fetch: app.fetch, port: PORT }, () => {
  log(`seller on http://localhost:${PORT}`);
  log(`payTo ${bootPayTo}, price ${PRICE} (atomic CCD), network ${network}`);
  readBadge({ tokenId: GUARD.tokenId }).then((badge) =>
    log(
      badge.valid
        ? `payee badge: ${badge.subject.badge} valid, wallet ${badge.subject.wallet ?? 'unknown'} (read ${badge.checkedAt})`
        : `payee badge: NOT VALID (${badge.error ?? (badge.issues.join('; ') || 'registry says no')}) — buyers should refuse this seller`,
    ),
  );
  log(`facilitator ${FACILITATOR_URL}`);
  log(
    PUBLIC_URL
      ? `quotes name ${PUBLIC_URL}`
      : 'quotes name the request URL (no PENNY_X402_PUBLIC_URL)',
  );
});
