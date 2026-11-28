// Which terms the facilitator is willing to sponsor.
//
// x402's facilitator contract carries `paymentRequirements` in the request body,
// so whoever posts to /verify or /settle chooses `payTo` and `amount`. A
// facilitator that sponsors from those numbers will sponsor any transfer to any
// address, and it pays the network fee for each one. So before sponsoring
// anything, the facilitator reads the seller's own 402 and refuses a requirement
// whose money-moving fields differ from what the seller published.
//
// Kept dependency-free and pure apart from `fetchPublished`, so the comparison is
// testable without a chain, a signer or a server.

const MONEY_FIELDS = ['scheme', 'network', 'asset', 'amount', 'payTo'];

/**
 * The money-moving terms of one requirement as a comparable string, or null when
 * a field is missing or empty. `extra` and `maxTimeoutSeconds` are excluded on
 * purpose: schemes are free to put dynamic data in `extra`, and a timeout is not
 * a destination for money.
 */
export function terms(req) {
  if (!req || typeof req !== 'object') return null;
  const incomplete = MONEY_FIELDS.some((f) => typeof req[f] !== 'string' || req[f] === '');
  if (incomplete) return null;
  return MONEY_FIELDS.map((f) => req[f]).join('|');
}

export function publishedTerms(accepts) {
  const list = Array.isArray(accepts) ? accepts : [];
  return [...new Set(list.map(terms).filter(Boolean))];
}

/**
 * Compare a caller's requirement against the terms the seller published.
 *
 * Fails closed on every path: an unreadable requirement, an empty publication and
 * a publication that does not contain the caller's terms are all refusals.
 */
export function matchIssued(submitted, accepts) {
  const submittedTerms = terms(submitted);
  const published = publishedTerms(accepts);
  if (!submittedTerms) return { ok: false, reason: 'requirement_incomplete', published };
  if (published.length === 0) return { ok: false, reason: 'no_published_terms', published };
  if (!published.includes(submittedTerms)) {
    return { ok: false, reason: 'requirement_not_issued', published, submitted: submittedTerms };
  }
  return { ok: true, published, submitted: submittedTerms };
}

/**
 * The x402 HTTP transport publishes the terms in the `payment-required` header
 * rather than the body, so read the header first and fall back to the body for
 * any transport that puts them there.
 */
function acceptsOf(res, body) {
  const header = res.headers.get('payment-required');
  if (header) {
    const decoded = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    if (Array.isArray(decoded?.accepts)) return decoded.accepts;
  }
  return Array.isArray(body?.accepts) ? body.accepts : [];
}

/**
 * Fetch the seller's unpaid 402 and return what it accepts.
 *
 * Called per request rather than cached: the point is to compare against the
 * terms the seller publishes now, and a cached copy is a window where a stale
 * destination still gets sponsored.
 */
export async function fetchPublished(url, { timeoutMs = 5000 } = {}) {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status !== 402) throw new Error(`${url} -> HTTP ${res.status}, expected 402`);
  const body = await res.json().catch(() => null);
  const accepts = acceptsOf(res, body);
  if (accepts.length === 0) throw new Error(`${url} -> 402 with no accepts`);
  return accepts;
}

/**
 * The buyer's own ceiling, compared as integers. Amounts arrive as strings on
 * the wire and CCD has six decimals, so a float here would round a payment into
 * or out of the cap.
 */
export function exceedsCap(amountAtomic, capAtomic) {
  const amount = BigInt(String(amountAtomic ?? '').trim() || '0');
  return amount > BigInt(String(capAtomic).trim());
}
