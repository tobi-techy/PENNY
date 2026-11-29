#!/usr/bin/env node
// Export the public Concordium facts for the crew. No seeds, no keys.
// Reads .concordium/state.json (gitignored) and writes config/concordium-agents.json.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const STATE_FILE = join(process.cwd(), '.concordium', 'state.json');
const OUT_FILE = join(process.cwd(), 'config', 'concordium-agents.json');
const NAMES = { penny: 'Penny', guard: 'Guard', invest: 'Invest', mail: 'Mail' };
const ORDER = ['penny', 'guard', 'invest', 'mail'];

const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
const agents = ORDER.filter((slug) => state.agents?.[slug]?.badge).map((slug) => {
  const agent = state.agents[slug];
  const base = {
    slug,
    name: NAMES[slug],
    tokenId: agent.tokenId,
    badge: agent.badge,
    cardUrl: agent.cardUrl,
    cardSha256: agent.cardSha,
    registerTx: agent.registerTx,
    pinTx: agent.pinTx,
    explorer: {
      account: `https://ccdexplorer.io/testnet/account/${state.address}`,
      register: `https://ccdexplorer.io/testnet/transaction/${agent.registerTx}`,
      pin: `https://ccdexplorer.io/testnet/transaction/${agent.pinTx}`,
      verify: `https://agent-registry-mcp.concordium.com/v1/check-badge/${agent.badge}?network=testnet`,
    },
  };
  if (agent.externalReference) {
    // The NEAR account is the binding's own subject, so it is only carried over
    // when all three parts of the external key match: a same-namespace key that
    // is a different public key is a different binding.
    const sameBinding =
      state.cis8?.namespace === agent.externalReference.namespace &&
      state.cis8?.keyType === agent.externalReference.keyType &&
      state.cis8?.publicKeyHex === agent.externalReference.publicKeyHex;
    base.externalReference = {
      namespace: agent.externalReference.namespace,
      keyType: agent.externalReference.keyType,
      publicKeyHex: agent.externalReference.publicKeyHex,
      ...(sameBinding && state.cis8?.nearAccount ? { nearAccount: state.cis8.nearAccount } : {}),
      txHash: agent.externalReference.txHash,
      explorer: `https://ccdexplorer.io/testnet/transaction/${agent.externalReference.txHash}`,
    };
  }
  return base;
});

// Where the cards and passport pages are hosted is deployment state, not chain
// state: nothing in .concordium/state.json records it, so a rebuild that only knew
// the chain would drop the host this file already names and leave the card URLs
// pointing at nothing. Carry it over from the file being replaced.
const previous = existsSync(OUT_FILE) ? JSON.parse(readFileSync(OUT_FILE, 'utf8')) : null;

const config = {
  network: 'testnet',
  chainId: `ccd:${state.chainId}`,
  ownerAccount: state.address,
  ...(previous?.passport ? { passport: previous.passport } : {}),
  contracts: { cis8004: '12802.0', cis8: '12801.0' },
  ...(state.cis8
    ? {
        cis8Binding: {
          namespace: state.cis8.namespace,
          keyType: state.cis8.keyType,
          publicKeyHex: state.cis8.publicKeyHex,
          nearAccount: state.cis8.nearAccount,
          txHash: state.cis8.txHash,
          explorer: `https://ccdexplorer.io/testnet/transaction/${state.cis8.txHash}`,
        },
      }
    : {}),
  agents,
};

mkdirSync(join(process.cwd(), 'config'), { recursive: true });
writeFileSync(OUT_FILE, `${JSON.stringify(config, null, 2)}\n`);
console.log(`wrote ${OUT_FILE} (${agents.length} agents)`);
