// What the services' log lines are allowed to contain.
//
//   node --test test/log.mjs
//
// The services print text other parties wrote: an error from a facilitator, a
// seller's published terms, a payment header that would not decode. Two properties
// keep that from leaking a credential: every field goes through pino with the
// engine's redaction paths, and a caught error arrives as an `err` field instead of
// being pasted into a message this process builds.
//
// The file is deliberately not named *.test.mjs, for the reason payee-gate.mjs is
// not: this tree has its own Node install, so the repo-root `bun test` must not
// collect it. CI runs it through `npm run test:node`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../src/log.mjs';

function capture() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(chunk.toString());
      done();
    },
  });
  return {
    ...createLogger(stream),
    lines: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

test('a field on a redaction path never reaches the line', () => {
  const out = capture();
  out.log({ authorization: 'Bearer abc', token: 'tok_1', amount: '500000' }, 'quote issued');

  const [line] = out.lines();
  assert.equal(line.authorization, '[redacted]');
  assert.equal(line.token, '[redacted]');
  assert.equal(line.amount, '500000');
  assert.equal(line.msg, 'quote issued');
  assert.equal(line.svc, 'penny-x402');
});

test('a third-party failure is a field, not text this process assembled', () => {
  const out = capture();
  out.logFailure('settle failed', new Error('settle rejected for 500000 atomic CCD'));

  const [line] = out.lines();
  assert.equal(line.level, 50);
  assert.equal(line.msg, 'settle failed');
  assert.equal(line.err.type, 'Error');
  assert.equal(line.err.message, 'settle rejected for 500000 atomic CCD');
});

test('no service module interpolates a caught error into a log line', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../src');
  for (const file of ['facilitator.mjs', 'server.mjs', 'payee-gate.mjs', 'pay.mjs']) {
    const source = readFileSync(join(dir, file), 'utf8');
    assert.equal(
      /(?<!\w)log\([^)]*\.message/.test(source),
      false,
      `${file} builds a log line out of an error message instead of passing the error`,
    );
  }
});

test('shared.mjs stays free of the logger, so pure modules load without pino', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../src');
  const shared = readFileSync(join(dir, 'shared.mjs'), 'utf8');
  // `services/x402` is not a root workspace, so the root `bun test` runs on a tree
  // without these packages installed. A module the tests import for its badge and
  // network helpers must not reach for pino through a re-export.
  assert.equal(/from '\.\/log\.mjs'/.test(shared), false);
});
