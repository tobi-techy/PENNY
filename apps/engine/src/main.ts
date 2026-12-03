import { isAbsolute, join } from 'node:path';
import { chainAdapterFromEnv, OneClickClient, PriceFeed, toBaseUnits } from '@penny/chain';
import { ConcordiumClient } from '@penny/concordium';
import { AGE_MIN } from '@penny/shared';
import type { LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createEngine, type Engine } from './app.ts';
import { AttestationService } from './brain/attestation.ts';
import { FakeEmbedder } from './brain/memory.ts';
import { NearAiEmbedder, nearAiModels } from './brain/model.ts';
import type { MarketPort } from './brain/registry.ts';
import { createRegistry, FakeMarket } from './brain/tools.ts';
import { LangfuseTracer, noopTracer } from './brain/tracing.ts';
import { ccdToAtomic, quoteService } from './brain/x402.ts';
import { renderCardPng } from './cards/render.ts';
import { ComposioConnector } from './connectors/composio.ts';
import { createPgliteDb, createPostgresDb, migratePostgres } from './db/client.ts';
import { loadEnv } from './env.ts';
import { createLogger } from './lib/logger.ts';
import type { FundingPort } from './market/funding.ts';
import { IntentsInvest } from './market/intents.ts';
import { IntentsFunding } from './market/intents-funding.ts';
import { FakeInvest, type InvestPort } from './market/invest.ts';
import { RealMarket } from './market/real-market.ts';
import { type ChainPort, FakeChain } from './ports/chain.ts';
import { DemoChain } from './ports/demo-chain.ts';
import { DemoAwareMessaging, DemoMessaging } from './ports/demo-messaging.ts';
import { FakeMessaging, type MessagingPort } from './ports/messaging.ts';
import { RealChain } from './ports/real-chain.ts';
import { SpectrumMessaging } from './ports/spectrum.ts';
import { DemoRepo } from './repo/demo.ts';
import { AgeVerifier } from './x402/age.ts';
import { payBootProblems } from './x402/config.ts';
import { X402Payer } from './x402/payer.ts';

const env = loadEnv();
const log = createLogger(env.LOG_LEVEL);

// Mainnet gate (deploy checklist): testnet E2E must have passed, live relay
// must be explicitly on, the RPC must be a mainnet endpoint, and the relayer
// key must be present. Anything missing fails closed at boot.
if (env.PENNY_ENV === 'mainnet') {
  const problems: string[] = [];
  if (env.PENNY_TESTNET_E2E_OK !== '1') problems.push('PENNY_TESTNET_E2E_OK is not 1');
  if (env.DRY_RUN !== '0') problems.push('DRY_RUN is not 0');
  if (!env.NEAR_RELAYER_PRIVATE_KEY) problems.push('NEAR_RELAYER_PRIVATE_KEY missing');
  if (!env.NEAR_RPC_URL || env.NEAR_RPC_URL.includes('testnet'))
    problems.push('NEAR_RPC_URL is not a mainnet endpoint');
  if (!env.APP_ATTEST_APP_ID)
    problems.push('APP_ATTEST_APP_ID missing (App Attest would be unverified)');
  if (problems.length) {
    log.fatal({ problems }, 'mainnet boot refused');
    process.exit(1);
  }
}

// Postgres migrations are explicit (a boot that migrates can race a rolling deploy),
// so a container host that has no release step opts in with MIGRATE_ON_BOOT=1.
if (env.MIGRATE_ON_BOOT === '1' && env.DATABASE_URL) {
  log.warn('running pending migrations before boot');
  await migratePostgres(env.DATABASE_URL);
}

const dbh = env.DATABASE_URL ? await createPostgresDb(env.DATABASE_URL) : await createPgliteDb();

let messaging: MessagingPort;
if (env.SPECTRUM_PROJECT_ID && env.SPECTRUM_PROJECT_SECRET && env.IMESSAGE_TEAM_ID) {
  messaging = new SpectrumMessaging({
    projectId: env.SPECTRUM_PROJECT_ID,
    projectSecret: env.SPECTRUM_PROJECT_SECRET,
    appName: env.IMESSAGE_APP_NAME,
    extensionBundleId: env.IMESSAGE_EXTENSION_BUNDLE_ID,
    teamId: env.IMESSAGE_TEAM_ID,
  });
} else {
  const fake = new FakeMessaging();
  const origText = fake.sendText.bind(fake);
  fake.sendText = async (s, t) => {
    log.debug(
      { to: s.userHandle.slice(-4), chars: t.length },
      `[fake imessage] ${t.slice(0, 200)}`,
    );
    await origText(s, t);
  };
  messaging = fake;
}

// /demo: one engine serves both. Demo spaces (`demo;<session>`) are written to the
// browser thread; every real iMessage space is untouched.
if (env.PENNY_DEMO === '1') {
  messaging = new DemoAwareMessaging(messaging, new DemoMessaging(new DemoRepo(dbh.db)));
}

const offline = (): LanguageModel =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        { type: 'text', text: "i'm running without a brain (no NEARAI_API_KEY). set it in .env." },
      ],
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    }),
  }) as unknown as LanguageModel;

const nearCfg = env.NEARAI_API_KEY
  ? {
      baseURL: env.NEARAI_BASE_URL,
      apiKey: env.NEARAI_API_KEY,
      model: env.NEARAI_MODEL,
      routerModel: env.NEARAI_ROUTER_MODEL,
      embeddingModel: env.NEARAI_EMBEDDING_MODEL,
    }
  : null;

// NEAR AI TEE attestation (docs/TEE.md). Off by default: nothing below changes.
const privacy =
  env.NEARAI_ATTESTATION === 'off'
    ? undefined
    : new AttestationService({
        mode: env.NEARAI_ATTESTATION,
        baseURL: env.NEARAI_BASE_URL,
        ...(env.NEARAI_API_KEY ? { apiKey: env.NEARAI_API_KEY } : {}),
        model: env.NEARAI_MODEL,
        ttlMs: env.NEARAI_ATTESTATION_TTL_SEC * 1000,
        log,
      });

let engineRef: Engine | null = null;
const relayerMaxDepositYocto = toBaseUnits(env.PENNY_RELAYER_MAX_DEPOSIT_NEAR, 24);
/** The enrolled device key for an account: what the delegate action must be signed by. */
const resolveDeviceKey = async (signerId: string): Promise<string | null> => {
  if (!engineRef) return null;
  const user = await engineRef.repos.users.byAccountId(signerId);
  if (!user) return null;
  const device = await engineRef.repos.users.activeDevice(user.id);
  return device?.publicKey ?? null;
};
let chain: ChainPort;
let market: MarketPort;
let invest: InvestPort | undefined;
let funding: FundingPort | undefined;
let chainNetwork: 'mainnet' | 'testnet' = 'mainnet';
if (env.NEAR_RPC_URL) {
  const adapter = chainAdapterFromEnv(process.env, {
    resolveDeviceKey,
    relayerHardCeilingYocto: relayerMaxDepositYocto,
    // The quote cache lives in memory; after a redeploy, rebuild it from the row
    // the firm quote wrote, so an open card can still build its actions.
    loadInvestQuote: async (quoteId) =>
      engineRef ? engineRef.repos.investQuotes.validated(quoteId) : null,
  });
  chain = new RealChain(adapter);
  chainNetwork = adapter.mode.network === 'testnet' ? 'testnet' : 'mainnet';
  // prices: 1Click token list (short timeout), CoinGecko fallback, 60 s cache
  const prices = new PriceFeed({
    oneClick: new OneClickClient({
      ...(env.ONECLICK_API_KEY ? { apiKey: env.ONECLICK_API_KEY } : {}),
      ...(env.ONECLICK_JWT ? { jwt: env.ONECLICK_JWT } : {}),
      timeoutMs: 5_000,
    }),
  });
  market = new RealMarket(adapter, prices);
  // 1Click has no testnet and quotes mainnet USDC: Invest runs only against a mainnet RPC.
  if (adapter.mode.network === 'mainnet') {
    invest = new IntentsInvest({
      adapter,
      slippageBps: env.INVEST_SLIPPAGE_BPS,
      // Late-bound: the engine (and its repos) exist only after createEngine.
      quotes: {
        save: (q, v) => (engineRef ? engineRef.repos.investQuotes.save(q, v) : Promise.resolve()),
        get: (id) => (engineRef ? engineRef.repos.investQuotes.get(id) : Promise.resolve(null)),
      },
    });
    // Top-ups from other chains: 1Click quotes mainnet assets only.
    funding = new IntentsFunding({ adapter });
  } else {
    log.info('invest off: NEAR_RPC_URL is testnet and 1Click is mainnet-only');
    log.info('funding off: NEAR_RPC_URL is testnet and 1Click is mainnet-only');
  }
} else {
  const fake = new FakeChain();
  chain = fake;
  market = new FakeMarket();
  invest = new FakeInvest(undefined, (quoteId, dep) => fake.investDeposits.set(quoteId, dep));
}

const concordium =
  env.CONCORDIUM_VERIFY === 'on'
    ? new ConcordiumClient({
        baseUrl: env.CONCORDIUM_MCP_URL,
        network: env.CONCORDIUM_NETWORK,
      })
    : undefined;

// Price checks for the quote card. The ceiling rides along so the card can say
// what this build will send before anyone presses it, not only when it refuses.
const x402MaxAtomic = ccdToAtomic(env.X402_MAX_CCD);
const x402 =
  env.X402_QUOTE === 'on'
    ? {
        quote: (url: string) => quoteService(url),
        serviceUrl: env.X402_SERVICE_URL,
        ...(x402MaxAtomic ? { ceilingAtomic: x402MaxAtomic } : {}),
      }
    : undefined;

// Paying happens in Node (`services/x402`), spawned only by the approve press on
// a quote card. The payer is built in every mode and refuses to run unless this
// build may spend at all: X402_PAY=1, DRY_RUN=0 and a testnet network. A missing
// setting reaches the person as one sentence, and nothing is spent.
const repoRoot = join(import.meta.dir, '..', '..', '..');
const inRepo = (p: string): string => (isAbsolute(p) ? p : join(repoRoot, p));

// X402_PAY=1 is what lets a card press move CCD, so a build that has it set is
// checked before it serves anything: same pattern as the mainnet gate above.
// Every problem names the line to change, and a seller that is down is not one.
if (env.X402_PAY === '1') {
  const problems = await payBootProblems(env, {
    resolve: inRepo,
    present: (key) => (process.env[key] ?? '') !== '',
  });
  if (problems.length) {
    log.fatal({ problems }, 'x402 pay boot refused');
    process.exit(1);
  }
}

const payer = new X402Payer({
  scriptPath: inRepo(env.X402_PAY_SCRIPT),
  ...(env.X402_PAYER_SEED_PATH ? { seedPath: inRepo(env.X402_PAYER_SEED_PATH) } : {}),
  credential: env.X402_PAYER_CREDENTIAL,
  maxAtomic: x402MaxAtomic ?? '0',
  ...(env.X402_PAYER_ACCOUNT ? { payerAccount: env.X402_PAYER_ACCOUNT } : {}),
  network: env.CONCORDIUM_NETWORK,
  dryRun: env.DRY_RUN,
  live: env.X402_PAY,
  env: process.env,
  cwd: repoRoot,
  log,
});
const x402Pay = (input: { url: string; amountAtomic: string; payTo?: string }) => payer.pay(input);

// The age verifier is its own child: it needs no seed, only the network and the
// age, so it is built whether or not this build can pay. Paying is what needs
// both, and the payment gate is where they meet.
const ageVerify = new AgeVerifier({
  scriptPath: inRepo(env.AGE_VERIFY_SCRIPT),
  network: env.CONCORDIUM_NETWORK,
  minAge: AGE_MIN,
  env: process.env,
  cwd: repoRoot,
  log,
});

// /demo: demo accounts are never created on chain, so the decorator answers the
// "is this key on this account" read from enrollment and refuses to broadcast.
// Production accounts pass straight through to the real adapter.
if (env.PENNY_DEMO === '1') {
  chain = new DemoChain({
    inner: chain,
    isDemoAccount: async (accountId) =>
      (await engineRef?.repos.users.isDemoAccount(accountId)) ?? false,
    resolveDeviceKey,
  });
}

const engine = createEngine({
  db: dbh.db,
  chain,
  messaging,
  models: nearCfg
    ? nearAiModels(
        nearCfg,
        privacy ? { fetch: privacy.recorder.fetch, headers: { 'x-no-aliasing': 'true' } } : {},
      )
    : { router: offline(), chat: offline() },
  ...(privacy ? { privacy } : {}),
  embedder: nearCfg ? new NearAiEmbedder(nearCfg) : new FakeEmbedder(),
  market,
  ...(concordium ? { concordium } : {}),
  ...(x402 ? { x402 } : {}),
  ...(x402MaxAtomic ? { x402Pay, x402PayCeilingAtomic: x402MaxAtomic } : {}),
  ageVerify,
  ...(invest ? { invest } : {}),
  ...(funding ? { funding } : {}),
  relayerMaxDepositYocto,
  registry: createRegistry(),
  ...(env.COMPOSIO_API_KEY
    ? {
        connectors: new ComposioConnector(env.COMPOSIO_API_KEY, {
          firewall: env.COMPOSIO_FIREWALL === '1',
        }),
      }
    : {}),
  ...(env.APP_ATTEST_APP_ID ? { attestAppId: env.APP_ATTEST_APP_ID } : {}),
  attestRequire: env.PENNY_ENV === 'mainnet',
  log,
  publicBaseUrl: env.PUBLIC_BASE_URL,
  timeZone: env.PENNY_TIMEZONE,
  chainNetwork,
  ...(env.PENNY_DEMO_BILLER_ACCOUNT ? { demoBillerAccount: env.PENNY_DEMO_BILLER_ACCOUNT } : {}),
  renderCardImage: (card) => renderCardPng(card, new Date()),
  ...(env.PENNY_PROVE_SECRET ? { proveSecret: env.PENNY_PROVE_SECRET } : {}),
  explorerBaseUrl:
    env.NEAR_NETWORK === 'testnet' ? 'https://testnet.nearblocks.io' : 'https://nearblocks.io',
  appAccountId: env.NEAR_APP_ACCOUNT_ID,
  ...(env.PENNY_DEMO === '1'
    ? {
        demo: {
          maxTurns: env.PENNY_DEMO_MAX_TURNS,
          sessionsPerHour: env.PENNY_DEMO_SESSIONS_PER_HOUR,
          ...(env.PENNY_GUARD_CONTRACT ? { guardContract: env.PENNY_GUARD_CONTRACT } : {}),
        },
      }
    : {}),
  ...(env.PENNY_ENV === 'mainnet'
    ? {
        mainnetMaxPerTxUsd: env.PENNY_MAINNET_MAX_PER_TX_USD,
        mainnetMaxDailyUsd: env.PENNY_MAINNET_MAX_DAILY_USD,
      }
    : {}),
  webhookSecret: env.SPECTRUM_WEBHOOK_SECRET,
  limits: {
    perIpPerMin: env.RATE_LIMIT_PER_IP_PER_MIN,
    perUserPerMin: env.RATE_LIMIT_PER_USER_PER_MIN,
    maxBodyBytes: env.MAX_BODY_BYTES,
  },
  tracer:
    env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY
      ? new LangfuseTracer(env.LANGFUSE_BASE_URL, env.LANGFUSE_PUBLIC_KEY, env.LANGFUSE_SECRET_KEY)
      : noopTracer,
});

engineRef = engine;
// Warm the attestation cache so the first money turn does not pay for it.
if (privacy) void privacy.status();
await engine.services.bots.seedBuiltIns(join(import.meta.dir, '..', '..', '..', 'souls'));
// Phase 1 scheduler: approval expiry, webhook/idempotency pruning, weekly reflection.
engine.services.scheduler.start(15_000);

log.info(
  {
    env: env.PENNY_ENV,
    dryRun: env.DRY_RUN,
    relayLive: env.relayLive,
    composio: Boolean(env.COMPOSIO_API_KEY),
    concordium: Boolean(concordium),
    teeAttestation: env.NEARAI_ATTESTATION,
    port: env.PORT,
  },
  'penny engine up',
);

export default { port: env.PORT, fetch: engine.app.fetch };
