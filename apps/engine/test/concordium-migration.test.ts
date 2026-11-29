import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const repo = join(import.meta.dir, '../../..');

/**
 * The commands from the bash block that tells a host how to move the cards to a
 * new domain, in order and without comments. A block that re-pins a card but
 * exports the config before the pin records it publishes stale hashes.
 */
function recipe(markdown: string): string[] {
  const block = [...markdown.matchAll(/```bash\n([\s\S]*?)```/g)]
    .map((m) => m[1])
    .find((body) => body?.includes('register.mjs pin'));
  if (!block) throw new Error('no host-migration block found');
  return block
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

function expectInOrder(steps: string[]): void {
  const at = (needle: string) => {
    const index = steps.findIndex((line) => line.includes(needle));
    expect(index, `${needle} is part of the recipe`).toBeGreaterThanOrEqual(0);
    return index;
  };
  // The pin is what records the anchored URL and hash, so nothing may read the
  // exported config before it.
  expect(at('build-cards.mjs')).toBeLessThan(at('register.mjs pin'));
  expect(at('register.mjs pin')).toBeLessThan(at('export-config.mjs'));
  expect(at('export-config.mjs')).toBeLessThan(at('bun run concordium:export'));
  expect(at('bun run concordium:export')).toBeLessThan(at('vercel --yes --prod'));
  // The proof is the run's evidence, so it comes after the deploy and after the
  // pins: it re-reads the chain for the anchored hashes and the host for the bytes.
  expect(steps.at(-1)).toBe('node scripts/concordium/verify.mjs');
}

describe('the host-migration recipe', () => {
  test('the prose recipe re-pins, exports, deploys, then refreshes the proof', async () => {
    expectInOrder(recipe(await readFile(join(repo, 'CONCORDIUM_PROOF.md'), 'utf8')));
  });

  test('the generated recipe carries the same steps in the same order', async () => {
    const source = await readFile(join(repo, 'scripts/concordium/verify.mjs'), 'utf8');
    // The template escapes its own fence, so unescape before reading it as markdown.
    expectInOrder(recipe(source.replaceAll('\\`', '`')));
  });
});
