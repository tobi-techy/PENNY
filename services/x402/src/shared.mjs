// Shared configuration for the Penny x402 service.
//
// Runs on Node, not Bun: @concordium/web-sdk v12 (pulled in by @x402/concordium)
// is not importable under Bun, same constraint as scripts/concordium/*.mjs.
//
// The service sits outside the Bun workspace on purpose. The repo pins web-sdk
// 9.2.0 for the registration scripts and @x402/concordium requires ^12, so this
// tree carries its own node_modules rather than forcing a breaking bump.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Bun's `import.meta.dir` is not available here; this tree runs on Node.
const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '../../..');

export const NETWORK = process.env.PENNY_X402_NETWORK ?? 'testnet';

/** CAIP-2 ids; these must match what the registry and the x402 package use. */
export const CAIP2 = {
  testnet: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
  mainnet: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb',
};

export const GRPC = {
  testnet: 'grpc.testnet.concordium.com:20000',
  mainnet: 'grpc.mainnet.concordium.software:20000',
};

/** The public registry config: owner account, agents, badges, card pins. */
export function readRegistryConfig() {
  const path = join(REPO, 'config/concordium-agents.json');
  if (!existsSync(path)) throw new Error(`missing ${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * The public facts about the testnet accounts, written by
 * scripts/concordium/provision-testnet.mjs. No key material: addresses,
 * credential numbers, transaction hashes.
 */
export function readTestnetAccounts() {
  const path = join(REPO, 'config/concordium-testnet-accounts.json');
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Which credential of the identity this process signs with.
 *
 * Explicit on purpose. One identity can hold several credentials, and each is a
 * separate account, so a hardcoded 0 silently makes every role the same account
 * — which is exactly the state in which x402's sponsor-must-not-be-payer rule
 * can never be satisfied. The engine passes this name to the payer it spawns,
 * so the printed provisioning recipe and the signer read the same variable.
 */
function readCredential() {
  if (process.env.PENNY_CONCORDIUM_CREDENTIAL !== undefined) {
    throw new Error(
      'PENNY_CONCORDIUM_CREDENTIAL is retired: set PENNY_X402_PAYER_CREDENTIAL instead. ' +
        'Falling back to credential 0 would sign as a different account than the one named.',
    );
  }
  const raw = process.env.PENNY_X402_PAYER_CREDENTIAL ?? '0';
  if (!/^\d+$/.test(raw)) {
    throw new Error(`PENNY_X402_PAYER_CREDENTIAL must be a credential index, got "${raw}"`);
  }
  return Number(raw);
}

export const CREDENTIAL = readCredential();

/**
 * The account a credential controls.
 *
 * Credential 0's address is the owner account the registry config names. After
 * that the address is not derivable from the seed alone (it needs the identity
 * object), so it comes from the public account facts. PENNY_X402_PAYER overrides
 * either, which is how a run points at a payer we did not provision.
 *
 * `allowOverride: false` is for the one caller that needs an answer about the
 * credential itself rather than about the payer: the facilitator's sponsor check.
 * An override is the payer's own claim about which account it signs with, so
 * letting it answer there would let whoever sets the variable name any sponsor as
 * the account this credential controls.
 */
export function accountForCredential(credential = CREDENTIAL, { allowOverride = true } = {}) {
  const override = allowOverride ? process.env.PENNY_X402_PAYER : undefined;
  if (credential === CREDENTIAL && override) {
    return { address: override, source: 'PENNY_X402_PAYER' };
  }
  const accounts = readTestnetAccounts();
  const entry = Object.values(accounts?.accounts ?? {}).find(
    (a) => Number(a.credential) === credential,
  );
  if (entry?.address)
    return { address: entry.address, source: 'config/concordium-testnet-accounts.json' };
  if (credential === 0) {
    return { address: readRegistryConfig().ownerAccount, source: 'config/concordium-agents.json' };
  }
  throw new Error(
    `credential ${credential} has no known account; ` +
      (allowOverride
        ? 'set PENNY_X402_PAYER or run the provisioning script'
        : 'run the provisioning script for this credential'),
  );
}

/**
 * The signing key for CREDENTIAL, derived from the gitignored seed.
 *
 * getAccountSigningKey takes (identityProviderIndex, identityIndex,
 * credentialCounter). Passing the credential number in the identity-index slot
 * derives a key that does not match the deployed credential.
 *
 * Testnet only. Nothing here is ever logged: callers that need the key pass it
 * straight into a signer and never into a message.
 */
export function loadSigner() {
  const seedPath = process.env.PENNY_CONCORDIUM_SEED ?? join(REPO, '.concordium/seed.txt');
  if (!existsSync(seedPath)) {
    throw new Error('no Concordium seed; set PENNY_CONCORDIUM_SEED or run the account stage');
  }
  const seed = readFileSync(seedPath, 'utf8').trim();
  return import('@concordium/web-sdk').then((sdk) => {
    const wallet = sdk.ConcordiumHdWallet.fromHex(seed, 'Testnet');
    const keyHex = wallet.getAccountSigningKey(0, 0, CREDENTIAL).toString('hex');
    return { signer: sdk.buildBasicAccountSigner(keyHex), sdk, credential: CREDENTIAL };
  });
}

export { log, logFailure } from './log.mjs';
