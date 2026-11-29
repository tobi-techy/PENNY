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
//
// A 402 can also offer several requirements. The scheme picks one from `accepts`
// after filtering to the scheme and network this buyer registered, so verifying
// `accepts[0]` would check an entry the signature may never touch. The gate
// therefore refuses unless every requirement the buyer could be asked to sign names
// a badged payee: which one the scheme chooses is not ours to predict.
//
// The payer's own address is checked the same way and for the same reason. A
// quote-level refusal only sees `accepts[0]`, and the scheme signs the first entry
// left after filtering to its scheme and network, so a 402 that names the payer as
// a later requirement would otherwise sign a transfer to itself.
//
// The same fetch is the one place an *expected* payee can be enforced. When the
// caller knows which address the card was drawn for, it passes it in
// (PENNY_X402_EXPECT_PAYEE); a 402 that names any other payee on this network is
// refused on the quote being signed, not after a transfer has gone to it. That
// address comes from the environment, so the guard is only as good as the caller:
// nothing in this repository sets it today, and a parent that draws a card without
// passing it gets the registry check alone.

import { decodePaymentRequiredHeader } from '@x402/core/http';
import { CAIP2, NETWORK } from './shared.mjs';

/**
 * Every payTo this buyer could be asked to sign, or an empty list when the 402
 * names none it could pay.
 *
 * Only entries on the buyer's network are candidates, because that is what the
 * scheme filters to. An entry that names no network at all is still treated as a
 * candidate: it cannot be ruled out, and refusing is cheaper than paying blind.
 */
export function payeesOf(header, { network = CAIP2[NETWORK] } = {}) {
  if (!header) return [];
  let required;
  try {
    required = decodePaymentRequiredHeader(header);
  } catch {
    return [];
  }
  const offered = Array.isArray(required?.accepts)
    ? required.accepts
    : [required?.paymentRequirements].filter(Boolean);
  const payable = offered.filter((a) => a?.network === undefined || a?.network === network);
  return [...new Set(payable.map((a) => a?.payTo).filter(Boolean))];
}

/**
 * A refusal the caller prints as a reason, carrying the read that produced it and
 * the reason on its own, so an exit code can be chosen without parsing the message.
 */
export class PayeeRefused extends Error {
  constructor(message, badge, reason) {
    super(message);
    this.name = 'PayeeRefused';
    this.badge = badge;
    this.reason = reason ?? message.split(':')[0];
  }
}

/**
 * Wrap a fetch so no 402 reaches the payment scheme until every payee it could sign
 * for is verified.
 *
 * `readBadge` is injected so a test can drive the gate without a registry. The
 * returned fetch passes non-402 responses straight through: after a successful
 * payment the retry answers 200 and nothing is re-read.
 */
export function gatedFetch(
  inner,
  readBadge,
  { network = CAIP2[NETWORK], expectPayee = null, payerAddress = null } = {},
) {
  return async (input, init) => {
    const response = await inner(input, init);
    if (response.status !== 402) return response;
    const payees = payeesOf(response.headers.get('PAYMENT-REQUIRED'), { network });
    if (payees.length === 0) {
      throw new PayeeRefused(
        `payee_missing: the 402 named no payTo on ${network}, so there is no address to verify or pay`,
        null,
        'payee_missing',
      );
    }
    if (payerAddress && payees.includes(payerAddress)) {
      throw new PayeeRefused(
        `payer_is_payee: the 402 asks for ${payerAddress} on ${network}, which is the account signing the payment, so this run would move no CCD`,
        null,
        'payer_is_payee',
      );
    }
    if (expectPayee && !payees.every((payTo) => payTo === expectPayee)) {
      throw new PayeeRefused(
        `payee_changed: the 402 asks for ${payees.join(', ')} on ${network}, the card was drawn for ${expectPayee}`,
        null,
        'payee_changed',
      );
    }
    for (const payTo of payees) {
      const badge = await readBadge({ account: payTo });
      if (badge.state !== 'valid') {
        throw new PayeeRefused(
          `payee_unbadged: ${payTo} is not a badged Concordium agent on ${network} (state: ${badge.state}, reason: ${badge.why})`,
          badge,
          'payee_unbadged',
        );
      }
    }
    return response;
  };
}
