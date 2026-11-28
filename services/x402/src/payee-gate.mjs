// The buyer's payee gate, and why it wraps fetch rather than checking a quote.
//
// A payment takes two round trips: one that gets the 402 and its requirements, and
// one that carries the signed payment. They are separate requests, so a seller can
// quote one payTo and then ask for another — and the signature follows the second.
// Checking the first quote's payee would therefore guard a different address than
// the one the key signs for.
//
// So the check lives on the fetch the payment scheme uses: every 402 that passes
// through is verified against the registry before the scheme is allowed to see it,
// which makes "the payee I verified" and "the payee I signed for" the same quote by
// construction. A rotation between the two legs is caught on the second leg, before
// signing, rather than discovered after a transfer.

import { decodePaymentRequiredHeader } from '@x402/core/http';
import { NETWORK } from './shared.mjs';

/** The address a 402 asks to be paid at, or null when it names none. */
export function payToOf(header) {
  if (!header) return null;
  let required;
  try {
    required = decodePaymentRequiredHeader(header);
  } catch {
    return null;
  }
  const requirement = required?.accepts?.[0] ?? required?.paymentRequirements;
  return requirement?.payTo ?? null;
}

/** A refusal the caller prints as a reason, carrying the read that produced it. */
export class PayeeRefused extends Error {
  constructor(message, badge) {
    super(message);
    this.name = 'PayeeRefused';
    this.badge = badge;
  }
}

/**
 * Wrap a fetch so no 402 reaches the payment scheme until its payee is verified.
 *
 * `readBadge` is injected so a test can drive the gate without a registry. The
 * returned fetch passes non-402 responses straight through: after a successful
 * payment the retry answers 200 and nothing is re-read.
 */
export function gatedFetch(inner, readBadge, { network = NETWORK } = {}) {
  return async (input, init) => {
    const response = await inner(input, init);
    if (response.status !== 402) return response;
    const payTo = payToOf(response.headers.get('PAYMENT-REQUIRED'));
    if (!payTo) {
      throw new PayeeRefused(
        'payee_missing: the 402 named no payTo, so there is no address to verify or pay',
        null,
      );
    }
    const badge = await readBadge({ account: payTo });
    if (badge.state !== 'valid') {
      throw new PayeeRefused(
        `payee_unbadged: ${payTo} is not a badged Concordium agent on ${network} (state: ${badge.state}, reason: ${badge.why})`,
        badge,
      );
    }
    return response;
  };
}
