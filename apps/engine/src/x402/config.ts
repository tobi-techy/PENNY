/**
 * The boot check for paying a peer agent's price.
 *
 * `X402_PAY=1` is the one setting that lets a press on a quote card move CCD
 * without a signed action, so it is refused unless the whole build is set up for
 * it: a live build (`DRY_RUN=0`), the testnet the payer signs on, a seed file that
 * exists, a credential the payer script can actually use, and a ceiling at or
 * above the price the seller publishes. Every message names the line to change.
 *
 * A seller that cannot be reached is not a boot problem: the press fails closed
 * on its own, and a host that has not started the seller yet still boots.
 */
import { statSync } from 'node:fs';
import { atomicToCcd, ccdToAtomic } from '../brain/x402.ts';

/** The settings this check reads. Kept structural so a test needs no env file. */
export type PayBootEnv = {
  DRY_RUN: string;
  CONCORDIUM_NETWORK: string;
  X402_SERVICE_URL: string;
  X402_PAYER_SEED_PATH?: string;
  X402_PAYER_CREDENTIAL: string;
  X402_PAYER_ACCOUNT?: string;
  X402_MAX_CCD: string;
  X402_PAY_SCRIPT: string;
};

export type PayBootDeps = {
  /** Resolve a path the way the engine does, so a repo-relative setting is a file. */
  resolve: (path: string) => string;
  /** Whether a raw variable was set at all, so a default never passes for intent. */
  present: (key: string) => boolean;
  /** Injected for tests; it answers with the seller's 402 quote. */
  quote?: (url: string) => Promise<SellerQuote>;
};

export type SellerQuote = {
  status: number;
  /** `PAYMENT-REQUIRED`, the header x402 v2 carries the requirements in. */
  paymentRequired: string | null;
  body: string;
};

const PROBE_MS = 4_000;

/**
 * Fetches the seller's quote. It may throw, which `ask` below swallows: a seller
 * that is down is not our problem, and a host that has not started it yet boots.
 */
async function probe(url: string): Promise<SellerQuote> {
  const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });
  return {
    status: res.status,
    paymentRequired: res.headers.get('PAYMENT-REQUIRED') ?? res.headers.get('payment-required'),
    body: await res.text(),
  };
}

/** The payment requirements in a 402: the header first, then the body. */
function requirementsOf(quote: SellerQuote): Record<string, unknown> | null {
  const fromJson = (text: string): Record<string, unknown> | null => {
    try {
      const v: unknown = JSON.parse(text);
      if (!v || typeof v !== 'object') return null;
      const o = v as Record<string, unknown>;
      const first = Array.isArray(o.accepts) ? o.accepts[0] : o.paymentRequirements;
      return (first && typeof first === 'object' ? (first as Record<string, unknown>) : o) ?? null;
    } catch {
      return null;
    }
  };
  if (quote.paymentRequired) {
    // Base64 is what x402 v2 puts in the header; raw JSON is what a hand-written
    // seller sends. Both decode to the same object.
    let decoded: string | null = null;
    try {
      decoded = Buffer.from(quote.paymentRequired, 'base64').toString('utf8');
    } catch {
      decoded = null;
    }
    const fromHeader = decoded ? fromJson(decoded) : null;
    if (fromHeader) return fromHeader;
  }
  // Only a 402 carries requirements. A 200 is the resource itself, and its body
  // may hold an `amount` or a `price` field for its own reasons: reading those as
  // a payment would refuse the boot over a service that charges nothing.
  return quote.status === 402 ? fromJson(quote.body) : null;
}

/** The per-payment price, atomic. The seller uses `price.amount`; older ones `amount`. */
function priceAtomic(requirements: Record<string, unknown> | null): string | null {
  if (!requirements) return null;
  const price = requirements.price;
  const candidates = [
    requirements.amount,
    price && typeof price === 'object' ? (price as Record<string, unknown>).amount : price,
    requirements.maxAmountRequired,
    requirements.maxAmountPerPayment,
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c) && c > 0) return String(c);
    if (typeof c === 'string' && /^\d+$/.test(c.trim()) && c.trim() !== '0') return c.trim();
  }
  return null;
}

/** The smallest whole CCD at or above an atomic amount, as the ceiling to suggest. */
function ceilingFor(atomic: string): string {
  return ((BigInt(atomic) + 999_999n) / 1_000_000n).toString();
}

/**
 * Every reason `X402_PAY=1` cannot be honoured on this build, in the order a
 * person would read them. Empty means the press can spend.
 */
export async function payBootProblems(e: PayBootEnv, d: PayBootDeps): Promise<string[]> {
  const problems: string[] = [];

  if (e.DRY_RUN !== '0') {
    problems.push(
      `DRY_RUN is ${e.DRY_RUN}, so a press could not spend: set DRY_RUN=0 to let it pay`,
    );
  }
  if (e.CONCORDIUM_NETWORK !== 'testnet') {
    problems.push(
      `CONCORDIUM_NETWORK is ${e.CONCORDIUM_NETWORK}, and the payer only signs on testnet: set CONCORDIUM_NETWORK=testnet`,
    );
  }
  if (!e.X402_PAYER_SEED_PATH) {
    problems.push('X402_PAYER_SEED_PATH is unset, so there is no key to pay with');
  } else {
    const seed = d.resolve(e.X402_PAYER_SEED_PATH);
    if (!isFile(seed)) {
      problems.push(
        `X402_PAYER_SEED_PATH is ${e.X402_PAYER_SEED_PATH}, and there is no file there`,
      );
    }
  }
  if (!isFile(d.resolve(e.X402_PAY_SCRIPT))) {
    problems.push(`X402_PAY_SCRIPT is ${e.X402_PAY_SCRIPT}, and there is no file there`);
  }

  // The payer script derives its key from the credential index it is handed, so
  // any index is payable. Credential 0 is the seed's own account; a credential
  // above it is a key on a separately funded account, and that account has to be
  // named with it, or the child signs for an account nobody funded.
  const hasAccount = d.present('X402_PAYER_ACCOUNT');
  if (hasAccount && !d.present('X402_PAYER_CREDENTIAL')) {
    problems.push(
      'X402_PAYER_ACCOUNT is set without X402_PAYER_CREDENTIAL, so nothing names which key on that account pays',
    );
  }
  if (e.X402_PAYER_CREDENTIAL !== '0' && !hasAccount) {
    problems.push(
      `X402_PAYER_CREDENTIAL is ${e.X402_PAYER_CREDENTIAL}, a key on a funded account of its own, and X402_PAYER_ACCOUNT is unset, so nothing names the account it signs for`,
    );
  }

  const ceiling = ccdToAtomic(e.X402_MAX_CCD);
  if (ceiling === null) {
    problems.push(`X402_MAX_CCD is ${e.X402_MAX_CCD}, which is not an amount of CCD`);
  } else if (BigInt(ceiling) === 0n) {
    problems.push('X402_MAX_CCD is 0, so the press could never pay anything');
  } else {
    const quote = await ask(e.X402_SERVICE_URL, d.quote ?? probe);
    const price = quote ? priceAtomic(requirementsOf(quote)) : null;
    if (price && BigInt(price) > BigInt(ceiling)) {
      problems.push(
        `X402_MAX_CCD is ${e.X402_MAX_CCD} but ${e.X402_SERVICE_URL} charges ${atomicToCcd(price)} CCD: set X402_MAX_CCD=${ceilingFor(price)}`,
      );
    }
  }

  return problems;
}

/** The seller's quote, or null when the seller could not be reached. */
async function ask(
  url: string,
  quote: (url: string) => Promise<SellerQuote>,
): Promise<SellerQuote | null> {
  try {
    return await quote(url);
  } catch {
    return null;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
