import { describe, expect, test } from 'bun:test';
import { createServer } from 'node:http';
import {
  atomicAmount,
  exceedsCap,
  fetchPublished,
  matchIssued,
  publishedTerms,
  readPublicUrl,
  terms,
} from '../src/quote.mjs';

const PUBLISHED = {
  scheme: 'exact',
  network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
  asset: 'CCD',
  amount: '500000',
  payTo: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
  maxTimeoutSeconds: 120,
  extra: { sponsor: '3YYMAmbzDzT9MwjcUrB4SV1wDdRP9GWZPqYC6WfiwgTLFUcAv9' },
};

describe('terms', () => {
  test('compares only the fields that move money', () => {
    expect(terms({ ...PUBLISHED, extra: {} })).toBe(terms(PUBLISHED));
    expect(terms({ ...PUBLISHED, maxTimeoutSeconds: 999 })).toBe(terms(PUBLISHED));
  });

  test('is null when a money-moving field is missing', () => {
    expect(terms({ ...PUBLISHED, payTo: undefined })).toBeNull();
    expect(terms({ ...PUBLISHED, amount: '' })).toBeNull();
    expect(terms(null)).toBeNull();
  });
});

describe('matchIssued', () => {
  test('accepts the requirement the seller published', () => {
    const match = matchIssued(PUBLISHED, [PUBLISHED]);
    expect(match.ok).toBe(true);
  });

  test('accepts a match against any one of several published options', () => {
    const other = { ...PUBLISHED, network: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb' };
    expect(matchIssued(PUBLISHED, [other, PUBLISHED]).ok).toBe(true);
  });

  test('refuses a requirement pointed at a different payee', () => {
    const redirected = {
      ...PUBLISHED,
      payTo: '4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe',
    };
    const match = matchIssued(redirected, [PUBLISHED]);
    expect(match.ok).toBe(false);
    expect(match.reason).toBe('requirement_not_issued');
    expect(match.published).toEqual(publishedTerms([PUBLISHED]));
  });

  test('refuses a smaller amount, a different asset and a different network', () => {
    for (const tampered of [
      { ...PUBLISHED, amount: '1' },
      { ...PUBLISHED, asset: 'CCD-OTHER' },
      { ...PUBLISHED, network: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb' },
      { ...PUBLISHED, scheme: 'upto' },
    ]) {
      expect(matchIssued(tampered, [PUBLISHED]).ok).toBe(false);
    }
  });

  test('refuses when the seller published nothing', () => {
    expect(matchIssued(PUBLISHED, [])).toMatchObject({ ok: false, reason: 'no_published_terms' });
    expect(matchIssued(PUBLISHED, undefined)).toMatchObject({
      ok: false,
      reason: 'no_published_terms',
    });
  });

  test('refuses an incomplete requirement instead of filling it in', () => {
    expect(matchIssued({ scheme: 'exact' }, [PUBLISHED])).toMatchObject({
      ok: false,
      reason: 'requirement_incomplete',
    });
  });
});

describe('fetchPublished', () => {
  const serve = (status, body, headers = {}) =>
    new Promise((resolve) => {
      const server = createServer((_req, res) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(body));
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });

  const url = (server) => `http://127.0.0.1:${server.address().port}/guard/review`;

  test('returns the accepts of the unpaid 402', async () => {
    const server = await serve(402, { x402Version: 2, accepts: [PUBLISHED] });
    try {
      expect(await fetchPublished(url(server))).toEqual([PUBLISHED]);
    } finally {
      server.close();
    }
  });

  test('reads the terms from the payment-required header the transport uses', async () => {
    const header = Buffer.from(JSON.stringify({ x402Version: 2, accepts: [PUBLISHED] })).toString(
      'base64url',
    );
    const server = await serve(402, { error: 'Payment required' }, { 'payment-required': header });
    try {
      expect(await fetchPublished(url(server))).toEqual([PUBLISHED]);
    } finally {
      server.close();
    }
  });

  test('throws when the resource is not asking for payment', async () => {
    const server = await serve(200, { ok: true });
    try {
      await expect(fetchPublished(url(server))).rejects.toThrow('expected 402');
    } finally {
      server.close();
    }
  });

  test('throws when the 402 carries no accepts', async () => {
    const server = await serve(402, { x402Version: 2 });
    try {
      await expect(fetchPublished(url(server))).rejects.toThrow('no accepts');
    } finally {
      server.close();
    }
  });
});

describe('the buyer cap', () => {
  test('is inclusive: a quote exactly at the cap is payable', () => {
    expect(exceedsCap('2000000', '2000000')).toBe(false);
  });

  test('refuses one atomic unit over the cap', () => {
    expect(exceedsCap('2000001', '2000000')).toBe(true);
  });

  test('compares integers, not floats, past the range a double rounds', () => {
    expect(exceedsCap('2000001', '2000000')).toBe(true);
    expect(exceedsCap('9007199254740993', '9007199254740992')).toBe(true);
  });

  test('does not throw on a quote that is not an integer amount', () => {
    // "0.5" is 0.0000005 CCD written wrong; an object is a broken quote. Both
    // used to reach BigInt() and kill the process before any JSON was printed.
    for (const bad of ['0.5', 'abc', '', '  ', { amount: '1' }, '1e6', '-1']) {
      expect(() => exceedsCap(bad, '2000000')).not.toThrow();
      expect(atomicAmount(bad)).toBeNull();
    }
  });

  test('rejects a cap that is not an integer amount', () => {
    expect(atomicAmount('0.05')).toBeNull();
    expect(exceedsCap('500000', '0.05')).toBe(false);
  });
});

describe('readPublicUrl', () => {
  test('is null when the setting is absent or blank', () => {
    expect(readPublicUrl()).toBeNull();
    expect(readPublicUrl('')).toBeNull();
    expect(readPublicUrl('   ')).toBeNull();
  });

  test('passes an https resource through, trimmed', () => {
    expect(readPublicUrl('https://x402.example.dev/guard/review')).toBe(
      'https://x402.example.dev/guard/review',
    );
    expect(readPublicUrl('  https://x402.example.dev/guard/review  ')).toBe(
      'https://x402.example.dev/guard/review',
    );
  });

  test('refuses a value that is not an absolute https URL, naming the setting', () => {
    for (const bad of [
      'x402.example.dev/guard/review',
      '//x402.example.dev/guard/review',
      'http://x402.example.dev/guard/review',
      'https://x402.example.dev/guard/review?agent=1',
      'https://x402.example.dev/guard/review#frag',
    ]) {
      expect(() => readPublicUrl(bad)).toThrow(/PENNY_X402_PUBLIC_URL/);
    }
  });

  test('reads the setting from the environment when no argument is given', () => {
    const before = process.env.PENNY_X402_PUBLIC_URL;
    try {
      process.env.PENNY_X402_PUBLIC_URL = 'https://x402.example.dev/guard/review';
      expect(readPublicUrl()).toBe('https://x402.example.dev/guard/review');
      process.env.PENNY_X402_PUBLIC_URL = 'http://x402.example.dev/guard/review';
      expect(() => readPublicUrl()).toThrow(/PENNY_X402_PUBLIC_URL/);
    } finally {
      if (before === undefined) delete process.env.PENNY_X402_PUBLIC_URL;
      else process.env.PENNY_X402_PUBLIC_URL = before;
    }
  });
});
