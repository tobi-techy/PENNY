/**
 * The press, end to end, against testnet.
 *
 * Everything here is the shipping code: the real quote from a seller over HTTP,
 * the real registry read for the payee's badge, the real `X402Payer` spawning
 * `services/x402/src/pay.mjs`, a real transfer, and the real press route on the
 * card. The only thing that is not real is the message transport, which is this
 * suite's in-memory port. It is opt-in because it spends CCD:
 *
 *   PENNY_LIVE_PRESS=1 \
 *   X402_SERVICE_URL=http://127.0.0.1:4020/guard/review \
 *   X402_PAYER_SEED_PATH=.concordium/seed.txt \
 *   X402_PAYER_ACCOUNT=<funded payer> \
 *   X402_PAYER_CREDENTIAL=<the credential that account's key sits on> \
 *   X402_MAX_CCD=1 \
 *   bun test test/x402-live-press.test.ts
 *
 * Two registry URLs matter and they are different settings: the engine reads
 * `CONCORDIUM_MCP_URL` for the payee's badge at quote and press time, and the
 * payer child reads `PENNY_REGISTRY_MCP` for its own gate before it signs.
 *
 * It prints three lines on success — the card's result line, the settlement hash
 * and the amount — which is the evidence the run sheet quotes.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { ConcordiumClient } from '@penny/concordium';
import { ccdToAtomic, quoteService } from '../src/brain/x402.ts';
import { TrustSurface } from '../src/concordium/trust.ts';
import { sha256Hex } from '../src/lib/crypto.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { PayOutcome } from '../src/x402/payer.ts';
import { X402Payer } from '../src/x402/payer.ts';
import { enrolledUser, idemKey, makeEngine, type TestEngine, tokenFromUrl } from './helpers.ts';

const ROOT = join(import.meta.dir, '..', '..', '..');
const serviceUrl = process.env.X402_SERVICE_URL ?? '';
const seedPath = process.env.X402_PAYER_SEED_PATH ?? '';
const live = process.env.PENNY_LIVE_PRESS === '1' && serviceUrl !== '' && seedPath !== '';
const maxAtomic = ccdToAtomic(process.env.X402_MAX_CCD ?? '1') ?? '1000000';

let t: TestEngine;
let u: Awaited<ReturnType<typeof enrolledUser>>;
let lastOutcome: PayOutcome | null = null;
let client: ConcordiumClient;

beforeAll(async () => {
  if (!live) return;
  const payer = new X402Payer({
    scriptPath: join(ROOT, 'services', 'x402', 'src', 'pay.mjs'),
    seedPath,
    credential: process.env.X402_PAYER_CREDENTIAL ?? '0',
    maxAtomic,
    ...(process.env.X402_PAYER_ACCOUNT ? { payerAccount: process.env.X402_PAYER_ACCOUNT } : {}),
    network: 'testnet',
    dryRun: '0',
    live: '1',
    env: process.env,
    log: createLogger('silent'),
  });
  client = new ConcordiumClient({
    baseUrl: process.env.CONCORDIUM_MCP_URL ?? 'https://agent-registry-mcp.concordium.com',
    network: 'testnet',
  });
  t = await makeEngine({
    extra: {
      sleep: async () => {},
      x402Pay: async (input) => {
        lastOutcome = await payer.pay(input);
        return lastOutcome;
      },
      concordium: client,
      x402PayCeilingAtomic: maxAtomic,
    },
  });
  u = await enrolledUser(t);
}, 120_000);

afterAll(async () => {
  if (live) await t?.db.close();
});

const press = (token: string, buttonId: string) =>
  t.engine.app.request(`/v1/cards/by-token/${token}/press`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idemKey() },
    body: JSON.stringify({ buttonId }),
  });

async function cardOf(token: string) {
  const row = await t.engine.repos.cards.byTokenHash(sha256Hex(token));
  if (!row) throw new Error('no card stored for that token');
  return row;
}

describe.skipIf(!live)('a press on a quote card settles on testnet', () => {
  test('the press pays, and the card carries the hash the chain has', async () => {
    const surface = new TrustSurface({
      sender: t.engine.services.cards,
      publicBaseUrl: 'https://penny.test',
      passport: {
        configPath: join(ROOT, 'config', 'concordium-agents.json'),
        agentsDir: join(ROOT, 'agents'),
        log: { warn: () => {} },
      },
      concordium: client,
      x402: {
        serviceUrl,
        quote: (url: string) => quoteService(url),
        ceilingAtomic: maxAtomic,
      },
      log: createLogger('silent'),
      now: () => new Date(),
    });

    await surface.answer(u.userId, u.space, { kind: 'quote' });
    const token = tokenFromUrl(t.messaging.cards.at(-1)?.card.url ?? '');
    expect(token).toBeTruthy();
    const drawn = await cardOf(token);
    expect(drawn.buttons.map((b) => b.id)).toContain('pay_agent');
    // The ceiling the press is capped at is on the card, not left to be guessed.
    expect(drawn.lines.map((l) => l.label)).toContain('Most I can send');

    const res = await press(token, 'pay_agent');
    expect(res.status).toBe(200);

    const row = await cardOf(token);
    const settlement = row.lines.find((l) => l.label === 'Settlement')?.value ?? '';
    const paid = row.lines.find((l) => l.label === 'Paid')?.value ?? '';

    console.log(`card result: ${row.title} | ${row.statusLine ?? ''}`);
    console.log(`card lines: ${JSON.stringify(row.lines.map((l) => `${l.label}: ${l.value}`))}`);
    console.log(`card paid line: ${paid}`);
    console.log(`card settlement: ${settlement}`);
    console.log(`explorer: ${row.receiptUrl ?? '(none)'}`);
    console.log(`payer outcome: ${JSON.stringify(lastOutcome)}`);

    expect(row.state).toBe('done');
    expect(settlement).toMatch(/^[0-9a-f]{64}$/);
    expect(lastOutcome?.status).toBe('settled');
  }, 240_000);
});
