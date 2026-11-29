import { describe, expect, test } from 'bun:test';
import type { ServiceQuote } from '../src/brain/x402.ts';
import { enrolledUser, makeEngine, scriptedModel } from './helpers.ts';

const SERVICE = 'https://guard.test/guard/review?topic=acme-ltd';

const QUOTE: ServiceQuote = {
  ok: true,
  status: 402,
  needsPayment: true,
  network: 'concordium-testnet',
  scheme: 'exact',
  payTo: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
  amountAtomic: '250000',
  amountCcd: '0.25',
  asset: 'CCD',
  description: 'one guarded review',
};

describe('quote_agent_service', () => {
  test('the crew ctx carries x402, so the tool asks the client instead of saying payments are off', async () => {
    const asked: string[] = [];
    const chat = scriptedModel([
      { tool: 'quote_agent_service', input: {} },
      { text: 'guard charges 0.25 CCD for a review.' },
    ]);
    const t = await makeEngine({
      chat,
      extra: {
        x402: {
          serviceUrl: SERVICE,
          quote: async (url: string) => {
            asked.push(url);
            return QUOTE;
          },
        },
      },
    });
    const u = await enrolledUser(t);

    const r = await t.engine.services.crew.handle(u.userId, u.space, 'what does guard charge?');

    expect(asked).toEqual([SERVICE]);
    expect(r.toolCalls).toContain('quote_agent_service');
    await t.db.close();
  }, 60_000);

  test('without an x402 client the tool stays on the off-branch and asks nobody', async () => {
    const asked: string[] = [];
    const chat = scriptedModel([
      { tool: 'quote_agent_service', input: {} },
      { text: 'agent payments are off.' },
    ]);
    const t = await makeEngine({ chat });
    const u = await enrolledUser(t);

    await t.engine.services.crew.handle(u.userId, u.space, 'what does guard charge?');

    expect(asked).toEqual([]);
    await t.db.close();
  }, 60_000);
});
