// What a settlement cost, and who it cost.
//
// Concordium records the sponsor's charge beside the sender's, so the finalized
// summary is what turns "settled" into "the payer's cost was zero and this account
// paid the fee". One reader for that summary, because two readers drift: the payer
// prints it after paying and `scripts/concordium/verify.mjs` re-reads it when it
// regenerates CONCORDIUM_PROOF.md, and both must agree about the same bytes.
//
// This tree carries web-sdk 12, the version whose summary parses `sponsor`; the
// repo root pins 9.2.0 for the registration scripts, whose summary read silently
// omits the field. That is why this lives here and not under scripts/.

import { ConcordiumGRPCWebClient, TransactionHash } from '@concordium/web-sdk';

/** Trimmed to the facts a reader needs to check the payment; null when absent. */
export function receiptFromSummary(parsed) {
  const summary = parsed?.outcome?.summary;
  if (parsed?.status !== 'finalized' || !summary) return null;
  return {
    state: parsed.status,
    sender: summary.sender ?? null,
    senderCost: summary.cost != null ? String(summary.cost) : null,
    sponsor: summary.sponsor?.sponsor ?? null,
    sponsorCost: summary.sponsor?.cost != null ? String(summary.sponsor.cost) : null,
    energyCost: summary.energyCost?.value != null ? String(summary.energyCost.value) : null,
    transactionType: summary.transactionType ?? null,
    transfer: summary.transfer
      ? { amount: String(summary.transfer.amount), to: summary.transfer.to }
      : null,
  };
}

async function withClient(fn, endpoint) {
  const client = new ConcordiumGRPCWebClient(
    endpoint ?? process.env.PENNY_X402_GRPC ?? 'https://grpc.testnet.concordium.com',
    20000,
  );
  try {
    return await fn(client);
  } finally {
    if (client.shutdown) await client.shutdown().catch(() => {});
  }
}

/** One read of a block item's status, as plain JSON with no bigints. */
export async function readBlockItemStatus(transaction, { endpoint } = {}) {
  return withClient(async (client) => {
    const status = await client.getBlockItemStatus(TransactionHash.fromHexString(transaction));
    return JSON.parse(JSON.stringify(status, (_k, v) => (typeof v === 'bigint' ? String(v) : v)));
  }, endpoint);
}

/**
 * Poll a transaction until it is finalized, then return its receipt.
 *
 * The sponsor charge appears in the summary only once finalized, so waiting on
 * "finalized" is the condition, not a retry detail.
 */
export async function receiptOf(transaction, { endpoint, attempts = 6, delayMs = 3000 } = {}) {
  try {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const receipt = receiptFromSummary(await readBlockItemStatus(transaction, { endpoint }));
      if (receipt?.sponsor) return receipt;
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return { error: 'no finalized summary with a sponsor charge' };
  } catch (e) {
    return { error: e.message };
  }
}
