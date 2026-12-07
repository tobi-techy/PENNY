/**
 * The verifying half of the age gate, across a process boundary.
 *
 * The engine runs on Bun and cannot import `@concordium/web-sdk` 12, so the
 * cryptography happens in `services/x402` on Node. This module hands the child a
 * presentation and reads back one line: whether the proof verified, for which
 * account, and over what range. It never derives a credential, never touches a
 * seed, and never decides a birth date: `dob` stays in the range statement the
 * verifier echoed, and the engine compares that range against the bound it minted
 * the challenge under.
 *
 * A child that was killed, exited without a line, or said it could not read the
 * chain checks nothing. Every one of those paths is a refusal here, because the
 * gate in `x402/plan.ts` passes a payment only on `ok: true`.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Logger } from '../lib/logger.ts';
import { INHERITED_ENV, parsePayerJson, type SpawnFn } from './payer.ts';

/** What one verification came to. Only `ok: true` moves the gate. */
export type AgeProofOutcome =
  | {
      ok: true;
      did: string;
      credId: string;
      account: string;
      /** The range the verifier echoed, YYYYMMDD. Lower is this build's floor, upper its bound. */
      range: { lower: string; upper: string };
      minAge: number;
      network: 'testnet' | 'mainnet';
    }
  | { ok: false; reason: string };

/** The child's name for the network it must verify on, shared with the payer. */
export const AGE_CHILD_NETWORK = 'PENNY_X402_NETWORK';
/** The child's name for the age the statement is computed for. */
export const AGE_CHILD_MIN = 'PENNY_AGE_MIN';

export type AgeVerifierDeps = {
  /** `services/x402/src/age-verify.mjs`, absolute. */
  scriptPath: string;
  network: string;
  /** The age the bound is computed for. AGE_MIN, read from config rather than guessed here. */
  minAge: number;
  /** The engine's env, so the child inherits only what it needs. */
  env: Record<string, string | undefined>;
  log: Logger;
  nodeBin?: string;
  cwd?: string;
  timeoutMs?: number;
  spawn?: SpawnFn;
};

/**
 * What the child gets: the network, the age, and nothing of ours. No seed path is
 * set on this spawn, because verifying a proof needs no key.
 */
export function ageChildEnv(
  d: Pick<AgeVerifierDeps, 'network' | 'minAge' | 'env'>,
): Record<string, string> {
  const childEnv: Record<string, string> = {
    [AGE_CHILD_NETWORK]: d.network,
    [AGE_CHILD_MIN]: String(d.minAge),
  };
  for (const key of INHERITED_ENV) {
    const v = d.env[key];
    if (v !== undefined) childEnv[key] = v;
  }
  return childEnv;
}

const TIMEOUT_MS = 120_000;
/** Caps on child output, so a chatty failure cannot fill memory. */
const OUTPUT_CAP = 200_000;

const DID_CRED = /^did:ccd:(testnet|mainnet):cred:([0-9a-f]{96})$/;

/** The payer's spawn type, plus the stdin a request goes in on. */
type SpawnedWithStdin = ReturnType<SpawnFn> & {
  stdin?: { end: (chunk: string) => void } | null;
};
const DAY = /^\d{8}$/;

/** The child's own sentence from stderr, when it died with one. */
function complaintOf(stderr: string): string | null {
  const lines = stderr
    .split('\n')
    .map((raw) => raw.trim())
    .filter((line) => line && !line.startsWith('at ') && !/^\^+$/.test(line));
  const line =
    lines.find((l) => /^\w*Error(?: \[[A-Z0-9_]+\])?:/.test(l)) ??
    lines.find((l) => !/^file:\/\/\S+:\d+(?::\d+)?$/.test(l));
  if (!line) return null;
  return line
    .replace(/^\w*Error(?: \[[A-Z0-9_]+\])?:\s*/, '')
    .trim()
    .slice(0, 300);
}

function tail(text: string, max = 300): string {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  return (line ?? '').slice(0, max);
}

/** The generic sentence every refusal shares: the cause stays in the log. */
export const AGE_NOT_VERIFIED = 'the proof did not verify';

export class AgeVerifier {
  constructor(private readonly d: AgeVerifierDeps) {}

  /** The network this verifier checks on, for the challenge response. */
  get network(): string {
    return this.d.network;
  }

  /** The one sentence to show when this verifier cannot run, or null when it can. */
  missing(): string | null {
    if (this.d.network !== 'testnet') {
      // The proof is only ever checked here against testnet commitments; a build
      // that names mainnet has no fixture and no budget to read it.
      return 'proving your age runs on testnet only, and this build is on mainnet';
    }
    if (!Number.isInteger(this.d.minAge) || this.d.minAge <= 0) {
      return 'proving your age needs a positive AGE_MIN on this build';
    }
    if (!existsSync(this.d.scriptPath)) {
      return 'proving your age needs the verifier script from services/x402, which is not there';
    }
    return null;
  }

  /**
   * Check one presentation against the challenge this build minted and the bound
   * it minted that challenge under. `upper` is what the engine stored; the child
   * computes its own from `minAge` and its own clock, and a mismatch (a year
   * rollover between the two) is refused rather than reconciled.
   */
  async verify(input: {
    did: string;
    challenge: string;
    upper: string;
    presentation: unknown;
  }): Promise<AgeProofOutcome> {
    const missing = this.missing();
    if (missing) return { ok: false, reason: missing };

    const childEnv = ageChildEnv(this.d);
    const spawnFn = this.d.spawn ?? (spawn as unknown as SpawnFn);
    const timeoutMs = this.d.timeoutMs ?? TIMEOUT_MS;

    const run = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    }>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let child: SpawnedWithStdin;
      try {
        child = spawnFn(this.d.nodeBin ?? 'node', [this.d.scriptPath], {
          env: childEnv,
          ...(this.d.cwd ? { cwd: this.d.cwd } : {}),
        });
      } catch (e) {
        reject(e);
        return;
      }
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // already gone
        }
      }, timeoutMs);
      child.stdout?.on('data', (chunk) => {
        if (stdout.length < OUTPUT_CAP) stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        if (stderr.length < OUTPUT_CAP) stderr += String(chunk);
      });
      child.on('error', (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error('verifier failed to start'));
      });
      child.on('close', ((code: number | null) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut });
      }) as never);
      // The request goes in on stdin, so the presentation and the challenge never
      // appear in a process listing or in this build's argv.
      try {
        child.stdin?.end(
          JSON.stringify({
            network: this.d.network,
            minAge: this.d.minAge,
            challenge: input.challenge,
            upper: input.upper,
            presentation: input.presentation,
          }),
        );
      } catch {
        // The child reads nothing and exits; the refusal below covers it.
      }
    }).catch((e: unknown) => {
      this.d.log.warn({ err: (e as Error).name }, 'age verifier failed to start');
      return null;
    });

    if (!run) return { ok: false, reason: 'the age verifier would not start' };

    if (run.timedOut) {
      this.d.log.warn({ seconds: timeoutMs / 1000 }, 'age verifier timed out');
      return { ok: false, reason: 'checking the proof took too long and was stopped' };
    }

    const json = parsePayerJson(run.stdout);
    if (!json) {
      const said = complaintOf(run.stderr) || tail(run.stderr) || tail(run.stdout);
      this.d.log.info({ code: run.code, line: 'none' }, 'age verifier reported nothing');
      return {
        ok: false,
        reason:
          said || `the age verifier stopped without an answer (exit ${run.code ?? 'unknown'})`,
      };
    }

    if (json.ok !== true) {
      const why = typeof json.reason === 'string' && json.reason.trim() ? json.reason.trim() : null;
      this.d.log.info({ code: run.code, verified: 'no' }, 'age proof was refused');
      return { ok: false, reason: why || AGE_NOT_VERIFIED };
    }

    // Past this point the child claims a pass, so every part of the claim is held
    // to what this build minted: a DID it did not ask about, a range it did not
    // set, or a short answer is a refusal and not a verified age.
    const did = typeof json.did === 'string' ? json.did.trim() : '';
    const m = DID_CRED.exec(did);
    if (!m || did !== input.did) {
      this.d.log.warn({ didMatches: false }, 'age verifier answered for another credential');
      return { ok: false, reason: AGE_NOT_VERIFIED };
    }
    const account = typeof json.account === 'string' ? json.account.trim() : '';
    if (!account) {
      this.d.log.warn({ account: 'none' }, 'age verifier verified without naming an account');
      return { ok: false, reason: AGE_NOT_VERIFIED };
    }
    const range = json.range as { lower?: unknown; upper?: unknown } | undefined;
    const lower = typeof range?.lower === 'string' ? range.lower.trim() : '';
    const upper = typeof range?.upper === 'string' ? range.upper.trim() : '';
    if (!DAY.test(lower) || !DAY.test(upper) || upper !== input.upper) {
      this.d.log.warn(
        { boundMatches: upper === input.upper },
        'age verifier answered another bound',
      );
      return { ok: false, reason: AGE_NOT_VERIFIED };
    }
    if (json.minAge !== this.d.minAge) {
      this.d.log.warn({ ageMatches: false }, 'age verifier answered another age');
      return { ok: false, reason: AGE_NOT_VERIFIED };
    }
    if (json.network !== this.d.network) {
      this.d.log.warn({ networkMatches: false }, 'age verifier answered another network');
      return { ok: false, reason: AGE_NOT_VERIFIED };
    }

    this.d.log.info({ boundVerified: true, network: this.d.network }, 'age proof verified');
    return {
      ok: true,
      did,
      credId: m[2] as string,
      account,
      range: { lower, upper },
      minAge: this.d.minAge,
      network: this.d.network as 'testnet' | 'mainnet',
    };
  }
}
