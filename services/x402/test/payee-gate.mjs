// The gate that has to sit on the fetch the signature is made from.
//
//   node --test test/payee-gate.mjs
//
// The risk it covers is a seller that answers the first 402 (the quote) with one
// payTo and the second (the payment) with another. Checking the quote above the
// payment scheme guards the wrong address; checking inside the fetch guards the one
// that gets signed. A stub seller rotates its payee to prove which of those two
// happens, without a key and without a network.
//
// It also covers the other way a 402 can point the signature somewhere the buyer
// did not check: several requirements in one response, where the scheme signs the
// first one it can pay rather than the first one listed.
//
// The file is deliberately not named *.test.mjs. This tree is its own Node install
// (@x402/* resolves here and nowhere else), so the repo-root `bun test` must not
// collect it; CI runs it through `npm run test:node` with the Node deps present.

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, test } from 'node:test';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import { gatedFetch, PayeeRefused } from '../src/payee-gate.mjs';

const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const PAYEE_OK = '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT';
const PAYEE_OK_2 = '2zRdeSVgy5ZzFyVXKkqZf3dmEd2n7Cw4wELTZ4pCBdNCoNjLnZ';
const PAYEE_BAD = '3dYGZ9TRALDxmeY9S7VqPFkQyyNY2VsurDgTYMpvSoVTXc56iA';
const PAYER = '4NmiXhDnSanFmuXfdgPKKuwHnYCMMXY25cEznJnF6TjEbTFFFe';
const MAINNET = 'ccd:9dd9ca4d19e9393877d2c44b70f89acb';

/** A seller whose payees rotate on every request. */
function rotatingSeller(payees) {
  let n = 0;
  const server = http.createServer((req, res) => {
    const payTo = payees[Math.min(n, payees.length - 1)];
    n += 1;
    if (res.writableEnded) return;
    res.writeHead(402, {
      'content-type': 'application/json',
      'PAYMENT-REQUIRED': encodePaymentRequiredHeader({
        x402Version: 2,
        error: 'Payment required',
        resource: { url: `http://127.0.0.1:${server.address().port}${req.url ?? '/'}` },
        accepts: [{ scheme: 'exact', network: NETWORK, amount: '500000', asset: 'CCD', payTo }],
      }),
    });
    res.end('{}');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const badgeFor =
  (state) =>
  async ({ account }) => {
    const known = account === PAYEE_OK || account === PAYEE_OK_2;
    return {
      state: known ? state : 'invalid',
      why: known ? 'ok' : 'not in the registry',
      account,
      badge: known ? 'JyP9WeDVZoYEmqQfdWWtd' : null,
      agent: known ? { slug: 'guard', name: null } : null,
      checkedAt: '2026-11-28T20:00:00.000Z',
    };
  };

const servers = [];
const seller = async (payees) => {
  const s = await rotatingSeller(payees);
  servers.push(s);
  return `http://127.0.0.1:${s.address().port}/guard/review`;
};

/** A seller that offers several requirements in one 402, the way a real one may. */
function offeringSeller(offers) {
  const server = http.createServer((req, res) => {
    if (res.writableEnded) return;
    res.writeHead(402, {
      'content-type': 'application/json',
      'PAYMENT-REQUIRED': encodePaymentRequiredHeader({
        x402Version: 2,
        error: 'Payment required',
        resource: { url: `http://127.0.0.1:${server.address().port}${req.url ?? '/'}` },
        accepts: offers.map((offer) => ({
          scheme: 'exact',
          amount: '500000',
          asset: 'CCD',
          ...offer,
        })),
      }),
    });
    res.end('{}');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const offering = async (offers) => {
  const s = await offeringSeller(offers);
  servers.push(s);
  return `http://127.0.0.1:${s.address().port}/guard/review`;
};

after(() => {
  for (const s of servers) s.close();
});

test('a badged payee passes the gate and the response reaches the caller', async () => {
  const url = await seller([PAYEE_OK]);
  const gated = gatedFetch(fetch, badgeFor('valid'), { network: NETWORK });
  const res = await gated(url);
  assert.equal(res.status, 402, 'the scheme still has to see the 402 to sign');
});

test('a seller that rotates to an unbadged payee is refused on the quote being signed', async () => {
  const url = await seller([PAYEE_OK, PAYEE_BAD]);
  const gated = gatedFetch(fetch, badgeFor('valid'), { network: NETWORK });

  // The quote's payee is badged, so a gate that checked it would wave the payment on.
  const first = await gated(url);
  assert.equal(first.status, 402);

  // The payment's payee is not. The gate must refuse here, before anything signs.
  await assert.rejects(
    () => gated(url),
    (e) => {
      assert.ok(e instanceof PayeeRefused);
      assert.match(e.message, /^payee_unbadged: 3dYGZ9/);
      assert.match(e.message, /state: invalid, reason: not in the registry/);
      assert.equal(e.badge.state, 'invalid');
      return true;
    },
  );
});

test('an expected payee the 402 still names passes the gate', async () => {
  const url = await seller([PAYEE_OK, PAYEE_OK]);
  const gated = gatedFetch(fetch, badgeFor('valid'), { network: NETWORK, expectPayee: PAYEE_OK });

  assert.equal((await gated(url)).status, 402);
  assert.equal((await gated(url)).status, 402);
});

test('a payee that changes after the card was drawn is refused as payee_changed', async () => {
  // The second payee is badged, so the badge gate alone would let this through:
  // the expected payee is the only thing that catches the change.
  const url = await seller([PAYEE_OK, PAYEE_OK_2]);
  const gated = gatedFetch(fetch, badgeFor('valid'), { network: NETWORK, expectPayee: PAYEE_OK });

  assert.equal((await gated(url)).status, 402);
  await assert.rejects(
    () => gated(url),
    (e) => {
      assert.ok(e instanceof PayeeRefused);
      assert.equal(e.reason, 'payee_changed');
      assert.match(e.message, /^payee_changed: the 402 asks for 2zRdeS/);
      assert.match(e.message, new RegExp(`the card was drawn for ${PAYEE_OK}`));
      return true;
    },
  );
});

test('a registry that cannot answer refuses rather than paying blind', async () => {
  const url = await seller([PAYEE_OK]);
  const gated = gatedFetch(fetch, async () => ({
    state: 'unknown',
    why: 'registry did not answer',
  }));
  await assert.rejects(
    () => gated(url),
    (e) => {
      assert.ok(e instanceof PayeeRefused);
      assert.match(e.message, /state: unknown, reason: registry did not answer/);
      return true;
    },
  );
});

test('a 402 with no payTo is refused, because there is nothing to verify', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(402, {
      'content-type': 'application/json',
      'PAYMENT-REQUIRED': encodePaymentRequiredHeader({
        x402Version: 2,
        error: 'Payment required',
        accepts: [{ scheme: 'exact', network: NETWORK, amount: '500000', asset: 'CCD' }],
      }),
    });
    res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const gated = gatedFetch(fetch, badgeFor('valid'));
  await assert.rejects(
    () => gated(`http://127.0.0.1:${server.address().port}/guard/review`),
    (e) => e instanceof PayeeRefused && /^payee_missing/.test(e.message),
  );
});

test('a 200 costs no registry read at all', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  let reads = 0;
  const gated = gatedFetch(fetch, async () => {
    reads += 1;
    return { state: 'valid' };
  });
  const res = await gated(`http://127.0.0.1:${server.address().port}/guard/review`);
  assert.equal(res.status, 200);
  assert.equal(reads, 0, 'the settled retry must not re-read the registry');
});

test('an unbadged requirement the buyer could sign is refused, even when it is not listed first', async () => {
  // The shape a seller uses to slip past a gate that reads accepts[0]: a badged
  // entry on a network this buyer cannot pay is listed first, an unbadged entry on
  // the network it can pay is listed second. The scheme signs the second.
  const url = await offering([
    { network: MAINNET, payTo: PAYEE_OK },
    { network: NETWORK, payTo: PAYEE_BAD },
  ]);
  const gated = gatedFetch(fetch, badgeFor('valid'));
  await assert.rejects(
    () => gated(url),
    (e) => {
      assert.ok(e instanceof PayeeRefused);
      assert.match(e.message, /^payee_unbadged: 3dYGZ9/);
      return true;
    },
  );
});

test('a requirement the buyer cannot sign for is not a payee of this payment', async () => {
  const url = await offering([
    { network: MAINNET, payTo: PAYEE_BAD },
    { network: NETWORK, payTo: PAYEE_OK },
  ]);
  const gated = gatedFetch(fetch, badgeFor('valid'), { network: NETWORK });
  const res = await gated(url);
  assert.equal(res.status, 402, 'the network the buyer registers carries no unbadged payee');
});

test('every requirement the buyer could sign is verified, once each', async () => {
  const url = await offering([
    { network: NETWORK, payTo: PAYEE_OK },
    { network: NETWORK, payTo: PAYEE_OK_2 },
    { network: NETWORK, payTo: PAYEE_OK },
  ]);
  const seen = [];
  const gated = gatedFetch(fetch, async (target) => {
    seen.push(target.account);
    return badgeFor('valid')(target);
  });
  const res = await gated(url);
  assert.equal(res.status, 402);
  assert.deepEqual(seen, [PAYEE_OK, PAYEE_OK_2], 'two distinct payees, read once each');
});

test('a 402 that offers nothing on the buyer network is refused, not assumed payable', async () => {
  const url = await offering([{ network: MAINNET, payTo: PAYEE_OK }]);
  const gated = gatedFetch(fetch, badgeFor('valid'), { network: NETWORK });
  await assert.rejects(
    () => gated(url),
    (e) => e instanceof PayeeRefused && /^payee_missing/.test(e.message),
  );
});

test('a 402 that names the payer as a later requirement is refused as payer_is_payee', async () => {
  // The first entry is on another network, so it is not the one this buyer signs:
  // the scheme drops it and signs the second. A quote-level check of `accepts[0]`
  // would compare the payer against the wrong address and wave this through.
  const url = await offering([
    { network: MAINNET, payTo: PAYEE_OK_2 },
    { network: NETWORK, payTo: PAYER },
  ]);
  const gated = gatedFetch(fetch, badgeFor('valid'), {
    network: NETWORK,
    payerAddress: PAYER,
  });
  await assert.rejects(
    () => gated(url),
    (e) => {
      assert.ok(e instanceof PayeeRefused);
      assert.equal(e.reason, 'payer_is_payee');
      assert.match(e.message, new RegExp(`^payer_is_payee: the 402 asks for ${PAYER}`));
      return true;
    },
  );
});

test('a 402 that names only other accounts passes the payer check', async () => {
  const url = await offering([
    { network: MAINNET, payTo: PAYEE_OK_2 },
    { network: NETWORK, payTo: PAYEE_OK },
  ]);
  const gated = gatedFetch(fetch, badgeFor('valid'), {
    network: NETWORK,
    payerAddress: PAYER,
  });
  assert.equal((await gated(url)).status, 402);
});
