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
 * An atomic amount as an integer, or null when the value is not one.
 *
 * Amounts arrive as strings on the wire and CCD has six decimals, so a float
 * here would round a payment into or out of the cap. A seller that publishes
 * "0.5", a bare number in an object, or anything else non-integral has published
 * a broken quote: that is refused, never rounded.
 */
export function atomicAmount(value) {
  const text = String(value ?? '').trim();
  return /^\d+$/.test(text) ? BigInt(text) : null;
}

/** The buyer's own ceiling, compared as integers. Not comparable reads as not over. */
export function exceedsCap(amountAtomic, capAtomic) {
  const amount = atomicAmount(amountAtomic);
  const cap = atomicAmount(capAtomic);
  if (amount === null || cap === null) return false;
  return amount > cap;
}

/**
 * The https URL this resource is reachable at from outside, or null.
 *
 * The middleware advertises `routeConfig.resource || adapter.getUrl()`, and behind
 * a proxy that terminates TLS `adapter.getUrl()` is the proxy's upstream —
 * `http://localhost:4020/guard/review` — so a buyer on the far side of the proxy is
 * quoted a destination it cannot open. `@hono/node-server` does not read
 * `X-Forwarded-Proto`, so the public address has to be stated, and a value we cannot
 * parse fails at boot rather than quoting an http URL into a paid 402.
 */
export function readPublicUrl(raw = process.env.PENNY_X402_PUBLIC_URL) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const setting = 'PENNY_X402_PUBLIC_URL';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${setting} must be an absolute https URL, got "${text}"`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(
      `${setting} must be https, got "${text}": a 402 that names an http resource is one a buyer ` +
        'cannot verify it is paying over',
    );
  }
  if (url.search || url.hash) {
    throw new Error(
      `${setting} names the paid resource, so it carries no query or fragment: got "${text}"`,
    );
  }
  return text;
}
