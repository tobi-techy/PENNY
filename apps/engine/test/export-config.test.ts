import { afterEach, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repo = join(import.meta.dir, '../../..');

/**
 * The state the provisioning script leaves behind, trimmed to what the export
 * reads. No key material: addresses, a card hash, two transaction hashes, and a
 * badge id that is public registry data (`gitleaks:allow`).
 */
const state = {
  chainId: '4221332d34e1694168c2a0c0b3fd0f27',
  address: '3ewJGpdgo6NcDt36tmhnakMv9YB1qBQNPQBAinEJy9T1dpujfT',
  agents: {
    penny: {
      tokenId: 1560,
      badge: 'JyP9WeDVZoYEmqQfdWWtd', // gitleaks:allow
      cardUrl: 'https://penny-passport.vercel.app/agents/penny/agent-card.json',
      cardSha: 'ab'.repeat(32),
      registerTx: 'register-tx-hash',
      pinTx: 'pin-tx-hash',
    },
  },
};

type Config = {
  ownerAccount: string;
  passport?: { baseUrl: string };
  agents: { slug: string; cardSha256: string }[];
};

const tmpDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** A working copy holding the chain state, and optionally a config already there. */
async function workspace(previous?: object): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'penny-config-'));
  tmpDirs.push(dir);
  await mkdir(join(dir, '.concordium'), { recursive: true });
  await writeFile(join(dir, '.concordium/state.json'), JSON.stringify(state));
  if (previous) {
    await mkdir(join(dir, 'config'), { recursive: true });
    await writeFile(join(dir, 'config/concordium-agents.json'), JSON.stringify(previous));
  }
  return dir;
}

async function exported(dir: string): Promise<Config> {
  await run('node', [join(repo, 'scripts/concordium/export-config.mjs')], { cwd: dir });
  return JSON.parse(await readFile(join(dir, 'config/concordium-agents.json'), 'utf8')) as Config;
}

describe('export-config', () => {
  test('rebuilds the chain facts from the provisioning state', async () => {
    const config = await exported(await workspace());
    expect(config.ownerAccount).toBe(state.address);
    expect(config.agents.map((a) => a.slug)).toEqual(['penny']);
    expect(config.agents[0]?.cardSha256).toBe(state.agents.penny.cardSha);
  });

  test('keeps the passport host, which the chain state does not carry', async () => {
    const passport = { baseUrl: 'https://penny-passport.vercel.app' };
    const config = await exported(await workspace({ passport }));
    // A rebuild writes the chain facts; the host the cards are served from is
    // deployment state, so dropping it would leave every card URL pointing nowhere.
    expect(config.passport).toEqual(passport);
  });

  test('does not invent a passport host when there is none to carry', async () => {
    const config = await exported(await workspace());
    expect(config.passport).toBeUndefined();
  });

  test('replaces the chain facts instead of keeping a stale copy', async () => {
    const config = await exported(
      await workspace({
        ownerAccount: 'stale',
        nearAccount: 'near-x',
        passport: { baseUrl: 'https://x' },
      }),
    );
    expect(config.ownerAccount).toBe(state.address);
    // The passport host is carried over; nothing else off the old file is.
    expect(config.passport).toEqual({ baseUrl: 'https://x' });
    expect(Object.keys(config)).not.toContain('nearAccount');
  });
});
