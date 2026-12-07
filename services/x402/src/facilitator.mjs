#!/usr/bin/env node
// Penny's own x402 facilitator for Concordium.
//
// The facilitator is the piece that makes agent payments possible without the
// paying agent holding CCD for fees: it verifies the sender-signed sponsored
// transfer against x402's nine rules, adds its own sponsor signature, submits,
// and waits for finalisation.
//
// Sponsoring is a fee paid by us, so the terms it sponsors are not the caller's
// to choose. x402's contract carries `paymentRequirements` in the request body,
// which would otherwise let anyone post a transfer to their own address and have
// this process pay for it. So every /verify and /settle is checked first against
// the terms the seller publishes on its unpaid 402 (PENNY_X402_SELLER_URL), and a
// requirement that differs in scheme, network, asset, amount or payTo is refused
// without touching the chain. See src/quote.mjs.
//
// We run it ourselves rather than depending on someone else's endpoint. The
// independent testnet facilitator referenced in x402 discussion answered 404 on
// /, /health and /supported when checked, so it is not something to build on.
//
// Exposes the standard x402 facilitator contract:
//   GET  /supported
//   POST /verify   { x402Version, paymentPayload, paymentRequirements }
//   POST /settle   { x402Version, paymentPayload, paymentRequirements }

import { serve } from '@hono/node-server';
import {
  CONCORDIUM_TESTNET_CAIP2,
  parseGrpcUrl,
  toConcordiumFacilitatorSigner,
} from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/facilitator';
import { x402Facilitator } from '@x402/core/facilitator';
import { Hono } from 'hono';
import { createEnergyBudget, readFeePolicy, sponsorFeeGate } from './fee-cap.mjs';
import { log, logFailure } from './log.mjs';
import { fetchPublished, matchIssued } from './quote.mjs';
import {
  accountForCredential,
  CAIP2,
  grpcEndpoint,
  loadSigner,
  NETWORK,
  readRegistryConfig,
} from './shared.mjs';

const PORT = Number(process.env.PENNY_X402_FACILITATOR_PORT ?? 4021);

// The paid resource whose published 402 is the source of truth for the terms we
// sponsor. Same default the buyer and seller use.
const PAID_RESOURCE = process.env.PENNY_X402_SELLER_URL ?? 'http://localhost:4020/guard/review';

const config = readRegistryConfig();

// What we will pay to sponsor one settlement, and how much of it one window may
// spend. The declared energy in the caller's transaction is theirs to choose, so
// it is bounded here before anything signs.
const feePolicy = readFeePolicy();
const feeBudget = createEnergyBudget(feePolicy);
const sponsor = process.env.PENNY_X402_SPONSOR ?? config.ownerAccount;
const network = NETWORK === 'mainnet' ? CAIP2.mainnet : CONCORDIUM_TESTNET_CAIP2;

// allowOverride: false — this process signs as its sponsor, not as the payer, so
// an inherited PENNY_X402_PAYER must not decide which account it is checked against.
const { signer: accountSigner, credential } = await loadSigner({ allowOverride: false });

// The facilitator sponsors with the credential this process signs with, so a
// mismatch here would submit an unsigned transfer and fail after the payer had
// already committed to it. Fail at startup instead.
//
// No PENNY_X402_PAYER override: that variable is the payer's own claim about which
// account it signs with, and this check exists to prove what *this* credential
// controls. With the override in this path, anyone who could set it could name an
// arbitrary sponsor and pass.
const controlled = accountForCredential(credential, { allowOverride: false }).address;
if (controlled !== sponsor) {
  throw new Error(
    `sponsor ${sponsor} is not the account credential ${credential} controls (${controlled}); ` +
      'set PENNY_X402_PAYER_CREDENTIAL to the credential that owns the sponsor account',
  );
}
const [host, port] = parseGrpcUrl(grpcEndpoint());

// The sponsor is the owner account. It pays network fees, never the transfer
// itself, and only for transfers whose recipient, amount, asset and expiry all
// match the requirements the resource server published.
const facilitatorSigner = toConcordiumFacilitatorSigner(sponsor, accountSigner, {
  host,
  port,
  useTls: true,
  network,
});

const scheme = new ExactConcordiumScheme({ signer: facilitatorSigner });

const facilitator = new x402Facilitator().register([network], scheme);

// Reject-and-log rather than silently swallow: a verified-but-unsettled payment
// is the one failure mode that costs a caller money without giving them service.
facilitator.onAfterSettle(async ({ result }) => {
  log('settled', result.transaction ?? '(no hash)', result.payer ?? '');
});
facilitator.onSettleFailure(async ({ error }) => {
  logFailure('settle failed', error);
});
facilitator.onAfterVerify(async ({ result }) => {
  if (!result.isValid) log('verify rejected:', result.invalidReason ?? 'unspecified');
});

const app = new Hono();

app.get('/supported', (c) => c.json(facilitator.getSupported()));

app.get('/health', (c) =>
  c.json({
    ok: true,
    sponsor,
    network,
    grpc: `${host}:${port}`,
    kinds: facilitator.getSupported().kinds,
    fees: {
      maxEnergyPerSettlement: String(feePolicy.maxEnergy),
      budgetEnergy: String(feeBudget.budgetEnergy),
      windowMs: feeBudget.windowMs,
      spentEnergy: String(feeBudget.spent()),
      resetsAt: feeBudget.resetsAt() === null ? null : new Date(feeBudget.resetsAt()).toISOString(),
    },
  }),
);

/**
 * Is this requirement one the seller actually issued?
 *
 * Unreachable seller means no sponsorship: a facilitator that falls back to the
 * caller's numbers when it cannot read the published ones is back to sponsoring
 * anything. The checked object is the same shape for both routes, the route only
 * picks the response envelope.
 */
async function checkIssued(body) {
  let accepts;
  try {
    accepts = await fetchPublished(PAID_RESOURCE);
  } catch (e) {
    logFailure('cannot read published terms, refusing to sponsor', e);
    return { ok: false, reason: 'published_terms_unavailable', published: [] };
  }
  const match = matchIssued(body.paymentRequirements, accepts);
  if (!match.ok) {
    log(
      'refused:',
      match.reason,
      'submitted',
      match.submitted ?? '(incomplete)',
      'published',
      match.published.join(' '),
    );
  }
  return match;
}

app.post('/verify', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body?.paymentPayload || !body?.paymentRequirements) {
    return c.json({ isValid: false, invalidReason: 'malformed_request' }, 400);
  }
  const issued = await checkIssued(body);
  if (!issued.ok) {
    return c.json(
      { isValid: false, invalidReason: issued.reason, published: issued.published },
      402,
    );
  }
  // Verify signs nothing, but a payload this facilitator would refuse to sponsor
  // should not come back valid: that is the verified-but-unsettled shape that costs
  // a caller money without giving them service.
  const fee = sponsorFeeGate(body.paymentPayload, { policy: feePolicy, budget: feeBudget });
  if (!fee.ok) {
    return c.json(
      { isValid: false, invalidReason: fee.errorReason, message: fee.message },
      fee.status,
    );
  }
  try {
    return c.json(await facilitator.verify(body.paymentPayload, body.paymentRequirements));
  } catch (e) {
    logFailure('verify threw', e);
    return c.json({ isValid: false, invalidReason: 'facilitator_error', error: e.message }, 500);
  }
});

app.post('/settle', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body?.paymentPayload || !body?.paymentRequirements) {
    return c.json({ success: false, errorReason: 'malformed_request' }, 400);
  }
  const issued = await checkIssued(body);
  if (!issued.ok) {
    return c.json({ success: false, errorReason: issued.reason, published: issued.published }, 402);
  }
  const fee = sponsorFeeGate(body.paymentPayload, { policy: feePolicy, budget: feeBudget });
  if (!fee.ok) {
    log(
      { errorReason: fee.errorReason, declaredEnergy: fee.energy, status: fee.status },
      'refused to sponsor',
    );
    return c.json(
      { success: false, errorReason: fee.errorReason, message: fee.message },
      fee.status,
    );
  }
  try {
    const result = await facilitator.settle(body.paymentPayload, body.paymentRequirements);
    // Only a settle that actually went through is charged against the window: a
    // failure moved nothing, so counting it would shrink the budget for spending
    // that never happened.
    if (result?.success) feeBudget.record(fee.energy);
    return c.json(result);
  } catch (e) {
    logFailure('settle threw', e);
    return c.json({ success: false, errorReason: 'facilitator_error', error: e.message }, 500);
  }
});

serve({ fetch: app.fetch, port: PORT }, () => {
  log(`facilitator on http://localhost:${PORT}`);
  log(`sponsor ${sponsor}, network ${network}`);
  log(`sponsors only what this resource publishes: ${PAID_RESOURCE}`);
  for (const kind of facilitator.getSupported().kinds) {
    log('supports', kind.scheme, kind.network, JSON.stringify(kind.extra ?? {}));
  }
});
