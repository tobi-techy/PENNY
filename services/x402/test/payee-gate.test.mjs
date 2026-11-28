// The gate that has to sit on the fetch the signature is made from.
//
//   node --test test/payee-gate.test.mjs
//
// The risk it covers is a seller that answers the first 402 (the quote) with one
// payTo and the second (the payment) with another. Checking the quote above the
// payment scheme guards the wrong address; checking inside the fetch guards the one
// that gets signed. A stub seller rotates its payee to prove which of those two
// happens, without a key and without a network.

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, test } from 'node:test';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import { gatedFetch, PayeeRefused } from '../src/payee-gate.mjs';

const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const PAYEE_OK = '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT';
const PAYEE_BAD = '3dYGZ9TRALDxmeY9S7VqPFkQyyNY2VsurDgTYMpvSoVTXc56iA';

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
  async ({ account }) => ({
    state: account === PAYEE_OK ? state : 'invalid',
    why: account === PAYEE_OK ? 'ok' : 'not in the registry',
    account,
    badge: account === PAYEE_OK ? 'JyP9WeDVZoYEmqQfdWWtd' : null,
    agent: account === PAYEE_OK ? { slug: 'guard', name: null } : null,
    checkedAt: '2026-11-28T20:00:00.000Z',
  });

const servers = [];
const seller = async (payees) => {
  const s = await rotatingSeller(payees);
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
