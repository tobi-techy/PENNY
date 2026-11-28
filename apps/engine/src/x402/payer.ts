/**
 * The paying half of x402, across a process boundary.
 *
 * The engine runs on Bun and cannot import `@concordium/web-sdk` 12, so signing
 * and broadcasting happen in `services/x402`, which runs on Node. This module
 * spawns it and reads what it reports. It never signs, never sees the seed, and
 * never makes up a hash: a settlement is only reported when the payer handed one
 * back.
 *
 * Its only caller is the approve press on a quote card. Nothing here is wired
 * into a model-callable tool, and `test/x402-payer.test.ts` holds that line.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { atomicToCcd } from '../brain/x402.ts';
import type { Logger } from '../lib/logger.ts';

export type PayOutcome =
  | { ok: true; price: string; payee: string | null; txHash: string; explorerUrl: string | null }
  | { ok: false; reason: string };

/** What the approve press calls. Never exposed to the model. */
export type PayAgent = (input: {
  userId: string;
  url: string;
  amountAtomic: string;
}) => Promise<PayOutcome>;

type Spawned = {
  stdout?: { on: (event: 'data', cb: (chunk: unknown) => void) => void } | null;
  stderr?: { on: (event: 'data', cb: (chunk: unknown) => void) => void } | null;
  on: (event: string, cb: (...args: never[]) => void) => void;
  kill: (signal?: string) => void;
};

export type SpawnFn = (
  command: string,
  args: string[],
  options: { env: Record<string, string>; cwd?: string },
) => Spawned;

export type PayerDeps = {
  /** `services/x402/src/pay.mjs`, absolute. */
  scriptPath: string;
  /** Seed phrase file handed to the child as PENNY_CONCORDIUM_SEED. Read there, never here. */
  seedPath?: string;
  /** Credential index on the payer account. */
  credential: string;
  /** Per-payment ceiling, atomic CCD. */
  maxAtomic: string;
  /** Payer account, when it is not the registry owner. */
  payerAccount?: string;
  network: string;
  /** The engine's env, so the child inherits only what it needs. */
  env: Record<string, string | undefined>;
  log: Logger;
  nodeBin?: string;
  cwd?: string;
  timeoutMs?: number;
  spawn?: SpawnFn;
};

const TIMEOUT_MS = 120_000;
/** Caps on child output, so a chatty failure cannot fill memory. */
const OUTPUT_CAP = 200_000;

function tail(text: string, max = 300): string {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  return (line ?? '').slice(0, max);
}

function pickString(o: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const v = o[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

/** The last line of stdout that is one JSON object. */
export function parsePayerJson(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? '';
    if (!line.startsWith('{')) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      // not the JSON line; keep looking
    }
  }
  return null;
}

export type Settlement = {
  settled: boolean;
  txHash: string | null;
  explorerUrl: string | null;
  price: string | null;
  payee: string | null;
  reason: string | null;
};

/** Read the payer's report, tolerating the field names it might use. */
export function settlementOf(json: Record<string, unknown>): Settlement {
  const amount = pickString(json, ['amountAtomic', 'price', 'amount', 'amount_atomic']);
  const price = amount && /^\d+$/.test(amount) ? atomicToCcd(amount) : amount;
  return {
    settled: json.settled === true || json.success === true,
    txHash: pickString(json, ['transaction', 'transactionHash', 'txHash', 'tx', 'hash']),
    explorerUrl: pickString(json, ['explorerUrl', 'explorer', 'explorer_url', 'receiptUrl']),
    price,
    payee: pickString(json, ['payee', 'payTo', 'pay_to']),
    reason: pickString(json, ['errorReason', 'reason', 'error', 'detail', 'message']),
  };
}

/**
 * Pays one x402 price. Fails closed: if the payer is not configured it says
 * exactly which setting is missing, in one sentence, and spends nothing.
 */
export class X402Payer {
  constructor(private readonly d: PayerDeps) {}

  /** The one sentence to show when this payer cannot run, or null when it can. */
  missing(): string | null {
    if (!this.d.seedPath) return 'paying another agent needs X402_PAYER_SEED_PATH set';
    if (!existsSync(this.d.seedPath)) {
      return 'paying another agent needs a seed file at X402_PAYER_SEED_PATH, which is not there';
    }
    if (!existsSync(this.d.scriptPath)) {
      return 'paying another agent needs the payer script at X402_PAY_SCRIPT, which is not there';
    }
    if (!/^\d+$/.test(this.d.maxAtomic) || BigInt(this.d.maxAtomic) <= 0n) {
      return 'paying another agent needs X402_MAX_CCD set to a positive amount';
    }
    return null;
  }

  async pay(input: { url: string; amountAtomic: string }): Promise<PayOutcome> {
    const missing = this.missing();
    if (missing) return { ok: false, reason: missing };

    if (!/^https?:\/\//.test(input.url)) {
      return { ok: false, reason: 'that is not a web address i can pay' };
    }
    const ceiling = BigInt(this.d.maxAtomic);
    if (/^\d+$/.test(input.amountAtomic) && BigInt(input.amountAtomic) > ceiling) {
      return {
        ok: false,
        reason: `that costs ${atomicToCcd(input.amountAtomic)} CCD, over the ${atomicToCcd(ceiling.toString())} CCD ceiling`,
      };
    }

    const childEnv: Record<string, string> = {
      PENNY_CONCORDIUM_SEED: this.d.seedPath ?? '',
      PENNY_X402_NETWORK: this.d.network,
      PENNY_X402_MAX_PER_PAYMENT: this.d.maxAtomic,
      PENNY_X402_PAYER_CREDENTIAL: this.d.credential,
    };
    if (this.d.payerAccount) childEnv.PENNY_X402_PAYER = this.d.payerAccount;
    for (const key of ['PATH', 'HOME', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS']) {
      const v = this.d.env[key];
      if (v !== undefined) childEnv[key] = v;
    }

    const spawnFn = this.d.spawn ?? (spawn as unknown as SpawnFn);
    const timeoutMs = this.d.timeoutMs ?? TIMEOUT_MS;

    const run = await new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>(
      (resolve, reject) => {
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let child: Spawned;
        try {
          child = spawnFn(this.d.nodeBin ?? 'node', [this.d.scriptPath, input.url, '--json'], {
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
          reject(e instanceof Error ? e : new Error('payer failed to start'));
        });
        child.on('close', ((code: number | null) => {
          clearTimeout(timer);
          resolve({ code, stdout, stderr, timedOut });
        }) as never);
      },
    ).catch((e: unknown) => {
      this.d.log.warn({ err: (e as Error).name }, 'x402 payer failed to start');
      return null;
    });

    if (!run) return { ok: false, reason: "the payer wouldn't start" };
    if (run.timedOut) {
      this.d.log.warn({ seconds: timeoutMs / 1000 }, 'x402 payer timed out');
      return { ok: false, reason: 'the payer took too long and was stopped' };
    }

    const json = parsePayerJson(run.stdout);
    const report = json ? settlementOf(json) : null;
    const detail = report?.reason ?? (tail(run.stderr) || tail(run.stdout));

    if (!report?.settled) {
      this.d.log.info({ code: run.code, settled: false }, 'x402 payment did not settle');
      return {
        ok: false,
        reason: report?.reason ?? (detail || `the payer stopped (exit ${run.code ?? 'unknown'})`),
      };
    }
    if (!report.txHash) {
      // Never report a settlement we cannot point at.
      this.d.log.warn({ code: run.code }, 'x402 payer said settled but gave no tx');
      return { ok: false, reason: 'the payer said it settled but named no receipt' };
    }

    this.d.log.info({ txLength: report.txHash.length }, 'x402 settled');
    return {
      ok: true,
      price: report.price ?? atomicToCcd(input.amountAtomic),
      payee: report.payee,
      txHash: report.txHash,
      explorerUrl: report.explorerUrl,
    };
  }
}
