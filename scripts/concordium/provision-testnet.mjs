#!/usr/bin/env node
// Provision the three Concordium testnet accounts the x402 flow needs, and
// optionally the buyer agent token that spends from one of them.
//
// Why these accounts exist: x402's `exact` scheme requires the sponsor to be
// neither the payer nor the payee, so a single-account testnet setup cannot
// settle anything. This script produces three accounts from ONE verified
// identity, which is all that is needed:
//
//   credential 0  sponsor   the facilitator's fee payer (never sends the transfer)
//   credential 1  payer     the agent that pays, and owns the buyer agent token
//   credential 2  control   same funds, no agent token, used to prove the badge gate refuses
//
// State lives in CONCORDIUM_STATE_DIR (default: a directory in the system temp
// dir), never in the repo: seeds and identity objects stay out of git. Only
// public facts — addresses, credential numbers, transaction hashes, balances,
// chain id — are written to config/concordium-testnet-accounts.json.
//
// Re-running reuses whatever the state directory already holds. It does not
// mint a second identity and does not redeploy an existing credential.
//
//   CONCORDIUM_STATE_DIR=~/.capy/work/x402-state \
//     node scripts/concordium/provision-testnet.mjs accounts
//
//   CONCORDIUM_STATE_DIR=~/.capy/work/x402-state \
//     node scripts/concordium/provision-testnet.mjs buyer
//
// Runs on Node, not Bun: @concordium/web-sdk advertises a `bun` export
// condition that points at TypeScript source Bun cannot resolve.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sdk from '@concordium/web-sdk';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
/** Atomic microCCD as an exact CCD string: Number(x) / 1e6 rounds the last digit. */
const ccd = (atomic) => {
  const value = BigInt(atomic);
  const frac = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${value / 1_000_000n}.${frac}` : `${value / 1_000_000n}`;
};
const ACCOUNTS_FILE = join(REPO, 'config/concordium-testnet-accounts.json');

// Must be set before register.mjs is imported: it reads the variable when it
// first touches the filesystem, and a relative default would land in the repo.
if (!process.env.CONCORDIUM_STATE_DIR) {
  process.env.CONCORDIUM_STATE_DIR = join(tmpdir(), 'penny-concordium-testnet');
}
const STATE_DIR = resolve(process.env.CONCORDIUM_STATE_DIR);
if (STATE_DIR === REPO || STATE_DIR.startsWith(`${REPO}/`)) {
  throw new Error(
    `CONCORDIUM_STATE_DIR resolves inside the repo (${STATE_DIR}); key material must not live there`,
  );
}

const {
  accountFor,
  balance,
  checkBadge,
  client,
  deployCredential,
  deployExtraCredential,
  fundAddress,
  issueIdentity,
  loadSeed,
  loadState,
  log,
  pinAgent,
  readChain,
  registerAgent,
  saveSeed,
  saveState,
} = await import('./register.mjs');

const ROLES = [
  {
    role: 'sponsor',
    credential: 0,
    purpose: 'facilitator fee payer; sponsors the transfer it verifies',
  },
  { role: 'payer', credential: 1, purpose: 'the agent that pays; owns the buyer agent token' },
  {
    role: 'control',
    credential: 2,
    purpose: 'funded but no agent token; proves the badge gate refuses',
  },
];

const BUYER_SLUG = process.env.CONCORDIUM_BUYER_SLUG ?? 'buyer';
const BUYER_NAME = process.env.CONCORDIUM_BUYER_NAME ?? 'Penny Testnet Buyer';
const CARD_BASE_URL =
  process.env.CONCORDIUM_CARD_BASE_URL ??
  'https://raw.githubusercontent.com/tobi-techy/penny/droid/add-concordium';

function readAccountsFile() {
  if (!existsSync(ACCOUNTS_FILE)) return null;
  return JSON.parse(readFileSync(ACCOUNTS_FILE, 'utf8'));
}

function writeAccountsFile(accounts) {
  const bytes = `${JSON.stringify(accounts, null, 2)}\n`;
  // Guard against ever writing key material into a committed file.
  if (/seed|privateKey|idObject|codeUri/i.test(bytes)) {
    throw new Error('refusing to write account facts: the payload mentions key material');
  }
  mkdirSync(dirname(ACCOUNTS_FILE), { recursive: true });
  writeFileSync(ACCOUNTS_FILE, bytes);
  log('wrote', ACCOUNTS_FILE);
}

function explorer(hash) {
  return `https://ccdexplorer.io/testnet/transaction/${hash}`;
}

function accountExplorer(address) {
  return `https://ccdexplorer.io/testnet/account/${address}`;
}

async function stageAccounts() {
  log('state dir', STATE_DIR);
  const state = loadState();

  let seed = loadSeed();
  if (!seed) {
    seed = Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString('hex');
    saveSeed(seed);
    log('generated a seed in the state dir (testnet only, never committed)');
  } else {
    log('reusing the existing seed');
  }

  const wallet = sdk.ConcordiumHdWallet.fromHex(seed, 'Testnet');

  if (state.idObject) {
    log('reusing the existing identity');
  } else {
    log('issuing a testnet identity');
    state.idObject = await issueIdentity(state, seed);
    saveState(state);
    log('identity issued');
  }

  if (state.address) {
    log('reusing sponsor account', state.address);
  } else {
    log('deploying credential 0 (sponsor)');
    await deployCredential(state, seed, wallet.getAccountSigningKey(0, 0, 0).toString('hex'));
  }

  for (const { role, credential } of ROLES.slice(1)) {
    state.extra ??= {};
    if (state.extra[credential]?.address) {
      log(`reusing ${role} account`, state.extra[credential].address);
      continue;
    }
    log(`deploying credential ${credential} (${role})`);
    const signingKey = wallet.getAccountSigningKey(0, 0, credential).toString('hex');
    await deployExtraCredential(state, seed, signingKey, credential);
  }

  await readChain(state);

  const accounts = {
    network: 'testnet',
    chainId: `ccd:${state.chainId}`,
    generatedAt: new Date().toISOString(),
    note: 'Public facts only: addresses, credential numbers and transaction hashes. Key material stays outside the repo, in CONCORDIUM_STATE_DIR. Regenerate with: CONCORDIUM_STATE_DIR=<dir> node scripts/concordium/provision-testnet.mjs accounts',
    identity: {
      ipIdentity: 0,
      issuanceStart: 'https://id-service.testnet.concordium.com/api/v1/identity',
      credentials: ROLES.length,
    },
    // Every account below comes from the same verified identity, so every one of
    // them is backed by the same Verified by Concordium badge subject.
    accounts: {},
  };

  for (const { role, credential, purpose } of ROLES) {
    const address = credential === 0 ? state.address : state.extra[credential].address;
    const credentialTx = credential === 0 ? state.credTx : state.extra[credential].credTx;
    const funded = await fundAddress(address);
    const entry = {
      role,
      purpose,
      credential,
      address,
      credentialTx,
      credentialExplorer: explorer(credentialTx),
      accountExplorer: accountExplorer(address),
      balanceAtomic: String(await balance(address)),
      faucetFundedAt: new Date().toISOString(),
    };
    if (BigInt(entry.balanceAtomic) < funded) {
      throw new Error(`${role} balance readback does not match the faucet result`);
    }
    accounts.accounts[role] = entry;
    log(role, address, `${ccd(entry.balanceAtomic)} CCD`);
  }

  const previous = readAccountsFile();
  if (previous?.buyerAgent) accounts.buyerAgent = previous.buyerAgent;
  writeAccountsFile(accounts);

  const seedPath = join(STATE_DIR, 'seed.txt');
  log('');
  log('use these with the x402 service:');
  log(`  PENNY_CONCORDIUM_SEED=${seedPath}`);
  log(`  PENNY_X402_SPONSOR=${accounts.accounts.sponsor.address}`);
  log(`  PENNY_X402_PAYER=${accounts.accounts.payer.address} PENNY_X402_PAYER_CREDENTIAL=1`);
  log(
    `  unbadged control: PENNY_X402_PAYER=${accounts.accounts.control.address} PENNY_X402_PAYER_CREDENTIAL=2`,
  );
  log('');
  log('the engine on penn-3-trust-surface (#28), not this branch, reads these, and');
  log('needs all three switches to agree before a press can pay:');
  log('  X402_PAY=1');
  log(
    '  DRY_RUN=0                          # the engine-wide switch: it stops simulating, not just x402',
  );
  log('  CONCORDIUM_NETWORK=testnet');
  log(`  X402_PAYER_SEED_PATH=${seedPath}`);
  log('  X402_PAYER_CREDENTIAL=1            # the payer is credential 1 of this seed');
  log(`  X402_PAYER_ACCOUNT=${accounts.accounts.payer.address}`);
  log('  X402_MAX_CCD=1                     # Guard quotes 0.5 CCD; the ceiling must cover it');
  log('');
  log('that engine spawns pay.mjs with the same values in PENNY_ form, and the');
  log('approved card amount as the child cap. The child lives here, so to run the');
  log('buyer by hand on this branch, set the PENNY_ block yourself:');
  log(`  PENNY_CONCORDIUM_SEED=${seedPath}`);
  log(`  PENNY_X402_PAYER=${accounts.accounts.payer.address}`);
  log('  PENNY_X402_PAYER_CREDENTIAL=1');
  log(`  PENNY_X402_SPONSOR=${accounts.accounts.sponsor.address}`);
  log('  PENNY_X402_MAX_PER_PAYMENT=2000000 # Guard quotes 500000, so the cap admits it');
  return accounts;
}

// The buyer agent: a real CIS-8004 token owned by the payer account, so the
// seller's badge check resolves an actual on-chain agent rather than an
// allowance granted to an address. The card has to be publicly fetchable before
// the token can be pinned to it, so this stage is deliberately re-runnable: it
// registers and builds the card, and only pins once the URL serves the bytes.
async function stageBuyer() {
  const state = loadState();
  const seed = loadSeed();
  if (!seed) throw new Error('no seed; run the accounts stage first');
  if (!state.extra?.[1]?.address) throw new Error('no payer account; run the accounts stage first');

  const { address, signer } = accountFor(state, seed, 1);
  const agent = await registerAgent(state, signer, BUYER_SLUG, address);
  const cardUrl = `${CARD_BASE_URL}/agents/${BUYER_SLUG}/agent-card.json`;
  const cardPath = join(REPO, 'agents', BUYER_SLUG, 'agent-card.json');

  // A card left in the repo by an earlier provisioning names the owner and token
  // of that run, so reusing it would pin this buyer to a token it does not hold.
  const existing = (() => {
    try {
      const card = JSON.parse(readFileSync(cardPath, 'utf8'));
      const params = card?.capabilities?.extensions?.[0]?.params;
      return {
        owner: params?.owner?.account?.split(':').pop() ?? null,
        agentId: card?.registrations?.[0]?.agentId ?? null,
      };
    } catch {
      return { owner: null, agentId: null };
    }
  })();
  const stale =
    existing.owner !== null &&
    (existing.owner !== address || String(existing.agentId) !== String(agent.tokenId));
  if (stale) {
    log(
      `rebuilding the card: it names owner ${existing.owner} as agent ${existing.agentId}, this run registered ${address} as agent ${agent.tokenId}`,
    );
  }

  if (!existsSync(cardPath) || stale) {
    log('building the card');
    await new Promise((done, fail) => {
      const child = spawn(process.execPath, [join(HERE, 'build-cards.mjs'), BUYER_SLUG], {
        env: {
          ...process.env,
          CONCORDIUM_STATE_DIR: STATE_DIR,
          CONCORDIUM_CARD_BASE_URL: CARD_BASE_URL,
          CONCORDIUM_CARD_OWNER: address,
        },
        stdio: 'inherit',
      });
      child.on('close', (code) =>
        code === 0 ? done() : fail(new Error(`build-cards exited ${code}`)),
      );
    });
  }

  const cardBytes = readFileSync(cardPath);
  const localSha = createHash('sha256').update(cardBytes).digest('hex');

  // build-cards already records the hash locally, so the pin itself is the fact
  // to test: a card can be built and never pinned, and then the chain has no URI.
  if (!(agent.pinTx && agent.cardSha === localSha && agent.cardUrl === cardUrl)) {
    const served = await fetch(cardUrl, { signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (!served?.ok) {
      log(`card is not published yet: ${cardUrl} -> ${served?.status ?? 'no response'}`);
      log(`commit and push ${cardPath} to the branch that URL names, then re-run this stage`);
      return null;
    }
    const servedSha = createHash('sha256')
      .update(Buffer.from(await served.arrayBuffer()))
      .digest('hex');
    if (servedSha !== localSha) {
      throw new Error(
        `published card bytes (${servedSha}) do not match the local card (${localSha})`,
      );
    }
    await pinAgent(state, signer, BUYER_SLUG, cardUrl, address);
  } else {
    log('reusing pinned card', cardUrl);
  }

  const check = await checkBadge(agent.badge);
  const valid = check.json?.badge_valid ?? check.json?.valid;
  log('badge check:', check.status, JSON.stringify(check.json ?? check.text).slice(0, 900));

  const accounts = readAccountsFile() ?? { accounts: {} };
  accounts.buyerAgent = {
    slug: BUYER_SLUG,
    name: BUYER_NAME,
    ownerRole: 'payer',
    ownerAccount: address,
    tokenId: agent.tokenId,
    tokenIdHex: agent.tokenIdHex,
    badge: agent.badge,
    cardUrl,
    cardSha256: agent.cardSha,
    registerTx: agent.registerTx,
    registerExplorer: explorer(agent.registerTx),
    pinTx: agent.pinTx,
    pinExplorer: agent.pinTx ? explorer(agent.pinTx) : null,
    badgeCheckUrl: `https://agent-registry-mcp.concordium.com/v1/check-badge/${agent.badge}?network=testnet`,
    badgeValid: valid === true,
    checkedAt: new Date().toISOString(),
  };
  writeAccountsFile(accounts);

  if (valid !== true) {
    throw new Error(
      `badge not valid (${JSON.stringify(check.json?.issues ?? check.json ?? check.text).slice(0, 400)}); the seller would refuse this buyer`,
    );
  }
  log('buyer agent', agent.tokenId, agent.badge, 'owned by', address);
  return accounts.buyerAgent;
}

const stage = process.argv[2] ?? 'accounts';

try {
  if (stage === 'accounts') await stageAccounts();
  else if (stage === 'buyer') await stageBuyer();
  else {
    console.error('usage: node scripts/concordium/provision-testnet.mjs accounts|buyer');
    process.exitCode = 1;
  }
} finally {
  if (client.shutdown) await client.shutdown().catch(() => {});
}
