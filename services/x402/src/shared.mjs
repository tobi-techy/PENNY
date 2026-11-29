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

/**
 * The `host:port` this process reads the chain from.
 *
 * PENNY_X402_GRPC comes first so a run can point at its own node; the defaults are
 * only what happens when nobody did. Both callers that read accounts (this tree's
 * ownership check and the facilitator) go through here, because a validation read
 * against a node the run did not configure fails for a reason that has nothing to
 * do with the credential.
 */
export function grpcEndpoint(network = NETWORK) {
  // A blank setting is a shell or env-file slip, not a request to read nothing.
  const configured = process.env.PENNY_X402_GRPC?.trim() || GRPC[network];
  if (!configured) throw new Error(`no gRPC endpoint for network "${network}"`);
  return configured.replace(/^https?:\/\//, '');
}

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
 * Exit code for a credential that does not own the account it was told to sign as.
 */
export const PAYER_ACCOUNT_MISMATCH_EXIT = 4;

/** How many credentials of the identity to try when the named one does not fit. */
const CREDENTIAL_SCAN = 8;

export class PayerAccountMismatch extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'PayerAccountMismatch';
    this.detail = detail;
    this.exitCode = PAYER_ACCOUNT_MISMATCH_EXIT;
  }
}

/**
 * Every Ed25519 key an account accepts on chain, with the credential index each
 * belongs to.
 *
 * This is the only thing that binds a key to an address: the seed says which key
 * each credential derives, and the chain says which account accepts it. The public
 * account facts record the credential-to-address mapping the provisioning run
 * *intended*, which is exactly what a wrong PENNY_X402_PAYER contradicts.
 */
export async function accountKeysOnChain(address, { network = NETWORK } = {}) {
  const [host, port] = grpcEndpoint(network).split(':');
  const sdk = await import('@concordium/web-sdk');
  const client = new sdk.ConcordiumGRPCWebClient(`https://${host}`, Number(port) || 20000, {
    timeout: 15000,
  });
  try {
    const info = await client.getAccountInfo(sdk.AccountAddress.fromBase58(address));
    const entries =
      typeof info.accountCredentials.entries === 'function'
        ? [...info.accountCredentials.entries()]
        : Object.entries(info.accountCredentials);
    return entries.map(([index, cred]) => ({
      credential: Number(index),
      verifyKeys: Object.values(cred.value.contents.credentialPublicKeys.keys).map(
        (k) => k.verifyKey,
      ),
    }));
  } finally {
    client.close?.();
  }
}

/**
 * Refuse unless the seed's credential derives a key the named account accepts.
 *
 * An account and a credential that disagree used to sign with the wrong key and die
 * at verify, mid-press, as `invalid signature` — after the payer had committed to
 * the transfer. So the check runs before any signer is built, and its message names
 * both addresses and the index that would have worked.
 */
export function assertCredentialOwns({
  address,
  credential,
  publicKeyAt,
  keysByCredential,
  namedBy = 'PENNY_X402_PAYER',
}) {
  const publicKey = publicKeyAt(credential);
  if (keysByCredential.some((c) => c.verifyKeys.includes(publicKey))) {
    return { credential, address };
  }
  const owners = [];
  for (let i = 0; i < CREDENTIAL_SCAN; i += 1) {
    if (i !== credential) {
      const candidate = publicKeyAt(i);
      if (keysByCredential.some((c) => c.verifyKeys.includes(candidate))) owners.push(i);
    }
  }
  // Where this credential really signs, ignoring the claim being checked.
  let signsAs = null;
  try {
    signsAs = accountForCredential(credential, { allowOverride: false });
  } catch {
    signsAs = null;
  }
  const controls = owners.length
    ? `credential ${owners.join(' or ')} of this seed does`
    : 'no credential of this seed does';
  const instead =
    signsAs && signsAs.address !== address
      ? ` credential ${credential} signs as ${signsAs.address} (${signsAs.source}).`
      : '';
  // The engine stores only the first 120 characters of this reason on the approval
  // card, and the card is where a person meets this. So the first clause carries the
  // address, the index and the setting that fixes it, and everything a shell reader
  // needs follows.
  const first = owners.length
    ? `credential ${credential} does not control ${address} — set X402_PAYER_CREDENTIAL=${owners[0]}.`
    : `credential ${credential} does not control ${address} — no credential of this seed does.`;
  const second = owners.length
    ? ` Running this service directly, the same setting is PENNY_X402_PAYER_CREDENTIAL=${owners[0]}.`
    : ' PENNY_X402_PAYER_CREDENTIAL picks a credential; it cannot create one.';
  throw new PayerAccountMismatch(
    `${first} ${namedBy} names that account; ${controls}${instead} Nothing was signed.${second}`,
    { address, credential, owners, signsAs: signsAs?.address ?? null },
  );
}

/**
 * The signing key for CREDENTIAL, derived from the gitignored seed.
 *
 * getAccountSigningKey takes (identityProviderIndex, identityIndex,
 * credentialCounter). Passing the credential number in the identity-index slot
 * derives a key that does not match the deployed credential.
 *
 * The credential and the account are checked against each other here, on chain,
 * before the signer exists: deriving a key says nothing about the account it
 * opens, and the engine's copy of this promise was the reason a wrong credential
 * looked like a bad signature instead of a bad setting.
 *
 * Testnet only. Nothing here is ever logged: callers that need the key pass it
 * straight into a signer and never into a message.
 *
 * `allowOverride` decides which account this credential is checked against. The
 * payer path takes PENNY_X402_PAYER at its word, because that is the account the
 * run asked to sign as and the check exists to contradict it. The facilitator is
 * the other case: its own sponsor is what it must match, and the payer's claim has
 * no business deciding whether a sponsor is valid, so it passes false.
 */
export async function loadSigner({
  readAccountKeys = accountKeysOnChain,
  allowOverride = true,
} = {}) {
  const seedPath = process.env.PENNY_CONCORDIUM_SEED ?? join(REPO, '.concordium/seed.txt');
  if (!existsSync(seedPath)) {
    throw new Error('no Concordium seed; set PENNY_CONCORDIUM_SEED or run the account stage');
  }
  const seed = readFileSync(seedPath, 'utf8').trim();
  const sdk = await import('@concordium/web-sdk');
  const wallet = sdk.ConcordiumHdWallet.fromHex(seed, 'Testnet');
  const publicKeyAt = (index) => wallet.getAccountPublicKey(0, 0, index).toString('hex');
  const account = accountForCredential(CREDENTIAL, { allowOverride });
  let keysByCredential;
  try {
    keysByCredential = await readAccountKeys(account.address);
  } catch (e) {
    throw new Error(
      `cannot check credential ${CREDENTIAL} against ${account.address}: the account could not be ` +
        `read from the chain (${e.message}); a press needs the chain anyway`,
    );
  }
  assertCredentialOwns({
    address: account.address,
    credential: CREDENTIAL,
    publicKeyAt,
    keysByCredential,
    namedBy: account.source,
  });
  const keyHex = wallet.getAccountSigningKey(0, 0, CREDENTIAL).toString('hex');
  return {
    signer: sdk.buildBasicAccountSigner(keyHex),
    sdk,
    credential: CREDENTIAL,
    account: account.address,
  };
}

/**
 * Wraps a web-sdk `AccountSigner` so a caller learns when a signature was asked for.
 *
 * `AccountSigner` is an object with a `sign` method, not a function: web-sdk calls
 * `signer.sign(signDigest(transaction))` when it signs, so a wrapper that is callable
 * but has no `sign` fails the payment with `signer.sign is not a function`, and the
 * `onSign` flag it was meant to set never fires.
 */
export function trackSigner(signer, onSign) {
  return {
    getSignatureCount: () => signer.getSignatureCount(),
    sign: async (digest) => {
      onSign();
      return signer.sign(digest);
    },
  };
}
