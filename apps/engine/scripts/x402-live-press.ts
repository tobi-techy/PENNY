/**
 * The press, end to end, against testnet.
 *
 * This is a script, not a test, for the reason `AGENT.md` gives: a `bun test` run
 * must never be able to move money. Everything below is the shipping code — the
 * real quote from a seller over HTTP, the real registry read for the payee's
 * badge, the real `X402Payer` spawning `services/x402/src/pay.mjs`, a real
 * transfer, and the real press route on the card.
 *
 * What is not real is everything `makeEngine` in `test/helpers.ts` fakes: the
 * database is in-memory PGlite instead of Postgres (`createPgliteDb`), the
 * message transport is the engine's in-memory `FakeMessaging` port instead of
 * Spectrum, the chain is `FakeChain`, the invest rail is `FakeInvest`, the market
 * feed is `FakeMarket`, the embedder is `FakeEmbedder`, and the language model is
 * a scripted `MockLanguageModelV4` from `scriptedModel` — which is why this
 * script calls the press route directly rather than asking the model to choose
 * it. None of those fakes sit on the money path: the quote, the badge read, the
 * press, and the transfer are shipping code.
 *
 *   PENNY_LIVE_PRESS=1 \
 *   X402_SERVICE_URL=http://127.0.0.1:4020/guard/review \
 *   X402_PAYER_SEED_PATH=.concordium/seed.txt \
 *   X402_PAYER_ACCOUNT=<funded payer> \
 *   X402_PAYER_CREDENTIAL=<the credential that account's key sits on> \
 *   X402_MAX_CCD=1 \
 *   bun run scripts/x402-live-press.ts
 *
 * Two registry URLs matter and they are different settings: the engine reads
 * `CONCORDIUM_MCP_URL` for the payee's badge at quote and press time, and the
 * payer child reads `PENNY_REGISTRY_MCP` for its own gate before it signs.
 *
 * It prints five lines on success — the card's result line, the paid line, the
 * settlement hash, the explorer link and the payer's own outcome — which is the
 * evidence the run sheet quotes. Any failure exits non-zero after printing the
 * card and the payer outcome anyway, so a refused press is readable.
 */
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { ConcordiumClient } from '@penny/concordium';
import { ccdToAtomic, quoteService } from '../src/brain/x402.ts';
import { TrustSurface } from '../src/concordium/trust.ts';
import { sha256Hex } from '../src/lib/crypto.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { PayOutcome } from '../src/x402/payer.ts';
import { X402Payer } from '../src/x402/payer.ts';
import { enrolledUser, idemKey, makeEngine, tokenFromUrl } from '../test/helpers.ts';

const ROOT = join(import.meta.dir, '..', '..', '..');
const log = createLogger('silent');

async function main() {
  if (process.env.PENNY_LIVE_PRESS !== '1') {
    console.error('set PENNY_LIVE_PRESS=1 to run this: it spends testnet CCD');
    process.exit(2);
  }
  const serviceUrl = process.env.X402_SERVICE_URL ?? '';
  const seedPath = process.env.X402_PAYER_SEED_PATH ?? '';
  if (serviceUrl === '' || seedPath === '') {
    console.error('set X402_SERVICE_URL and X402_PAYER_SEED_PATH to run this');
    process.exit(2);
  }
  const maxAtomic = ccdToAtomic(process.env.X402_MAX_CCD ?? '1') ?? '1000000';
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
    log,
  });
  const client = new ConcordiumClient({
    baseUrl: process.env.CONCORDIUM_MCP_URL ?? 'https://agent-registry-mcp.concordium.com',
    network: 'testnet',
  });
  let lastOutcome: PayOutcome | null = null;
  const t = await makeEngine({
    extra: {
      sleep: async () => {},
      x402Pay: async (input) => {
        lastOutcome = await payer.pay(input);
        return lastOutcome;
      },
      concordium: client,
      x402PayCeilingAtomic: maxAtomic,
      // The press asks the seller again which account it wants paid before the
      // payer starts, exactly as it does in a real build.
      x402: { serviceUrl, quote: (url: string) => quoteService(url) },
    },
  });
  try {
    const u = await enrolledUser(t);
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
      log,
      now: () => new Date(),
    });

    await surface.answer(u.userId, u.space, { kind: 'quote' });
    const token = tokenFromUrl(t.messaging.cards.at(-1)?.card.url ?? '');
    assert.ok(token, 'the quote drew no card to press');
    const cardOf = async (tk: string) => {
      const row = await t.engine.repos.cards.byTokenHash(sha256Hex(tk));
      assert.ok(row, 'no card stored for that token');
      return row;
    };
    const drawn = await cardOf(token);
    assert.ok(
      drawn.buttons.some((b) => b.id === 'pay_agent'),
      'the drawn card offers no pay button',
    );
    assert.ok(
      drawn.lines.some((l) => l.label === 'Most I can send'),
      'the card does not say the ceiling it is capped at',
    );

    const res = await t.engine.app.request(`/v1/cards/by-token/${token}/press`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idemKey() },
      body: JSON.stringify({ buttonId: 'pay_agent' }),
    });
    assert.equal(res.status, 200, `the press answered ${res.status}`);

    const row = await cardOf(token);
    const settlement = row.lines.find((l) => l.label === 'Settlement')?.value ?? '';
    const paid = row.lines.find((l) => l.label === 'Paid')?.value ?? '';
    console.log(`card result: ${row.title} | ${row.statusLine ?? ''}`);
    console.log(`card paid line: ${paid}`);
    console.log(`card settlement: ${settlement}`);
    console.log(`explorer: ${row.receiptUrl ?? '(none)'}`);
    console.log(`payer outcome: ${JSON.stringify(lastOutcome)}`);

    assert.equal(row.state, 'done', `the card ended ${row.state}, not done`);
    assert.match(settlement, /^[0-9a-f]{64}$/, 'the card carries no settlement hash');
    assert.equal(lastOutcome?.status, 'settled', 'the payer did not settle');
  } finally {
    await t.db.close();
  }
}

main().catch((e: unknown) => {
  console.error(`live press failed: ${(e as Error).message}`);
  process.exit(1);
});
