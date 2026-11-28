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

/**
 * What happened to one payment. `unknown` is its own answer on purpose: a child
 * that was killed, exited without a settlement line, or reported no settlement
 * header may still have moved money, and a card that says "paid nothing" about a
 * timed-out payment would be a lie the person could act on.
 */
export type PayOutcome =
  | {
      status: 'settled';
      price: string;
      payee: string | null;
      txHash: string;
      explorerUrl: string | null;
    }
  | { status: 'refused'; reason: string }
  | { status: 'unknown'; reason: string };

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
  /** DRY_RUN as configured. Paying needs it off: a simulated build must not sign. */
  dryRun: string;
  /** X402_PAY as configured. Paying is opt-in, not implied by a ceiling being set. */
  live: string;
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

export type Reported = {
  /** What the payer said about settlement, when it said anything at all. */
  settled: 'yes' | 'no' | 'unknown';
  txHash: string | null;
  explorerUrl: string | null;
  price: string | null;
  payee: string | null;
  reason: string | null;
};

/** Strip the `[12:34:56] ` prefix `shared.mjs` puts on each log line. */
function body(line: string): string {
  return line.replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, '');
}

const NONE_URL = '(none)';

/**
 * Read the human lines the payer prints today:
 *
 *   settled: yes tx <hash>
 *   explorer: https://…
 *   reason: <facilitator reason>
 *   no settlement header
 *
 * Returns null when the child printed none of them, which is the signal that the
 * run said nothing about money either way.
 */
export function settlementOfText(stdout: string): Reported | null {
  const lines = stdout
    .split('\n')
    .map((l) => body(l.trim()))
    .filter(Boolean);
  let settled: 'yes' | 'no' | 'unknown' | null = null;
  let txHash: string | null = null;
  let explorerUrl: string | null = null;
  let reason: string | null = null;

  for (const line of lines) {
    const s = /^settled:\s*(yes|no)\b(?:\s*tx\s+(\S+))?/i.exec(line);
    if (s) {
      settled = s[1]?.toLowerCase() === 'yes' ? 'yes' : 'no';
      if (s[2] && s[2] !== NONE_URL) txHash = s[2];
      continue;
    }
    if (/^no settlement header/i.test(line)) {
      settled = settled ?? 'unknown';
      continue;
    }
    const e = /^explorer:\s*(\S+)/i.exec(line);
    if (e?.[1] && e[1] !== NONE_URL) {
      explorerUrl = e[1];
      continue;
    }
    const r = /^reason:\s*(.+)$/i.exec(line);
    if (r?.[1]) reason = r[1].trim();
  }

  if (!settled) return null;
  return { settled, txHash, explorerUrl, price: null, payee: null, reason };
}

/** Read the payer's report, tolerating the field names it might use. */
export function settlementOf(json: Record<string, unknown>): Reported {
  const amount = pickString(json, ['amountAtomic', 'price', 'amount', 'amount_atomic']);
  const price = amount && /^\d+$/.test(amount) ? atomicToCcd(amount) : amount;
  const txHash = pickString(json, ['transaction', 'transactionHash', 'txHash', 'tx', 'hash']);
  const yes = json.settled === true || json.success === true;
  const no = json.settled === false || json.success === false || json.errorReason !== undefined;
  return {
    settled: txHash || yes ? 'yes' : no ? 'no' : 'unknown',
    txHash,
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

  /**
   * The sentence to show when this build is not allowed to spend at all, or null
   * when it is. Signing a real transfer is a property of the build, not of a
   * single press, so it is checked before anything else.
   */
  readonlyRefusal(): string | null {
    if (this.d.live !== '1') return 'paying another agent needs X402_PAY=1 on this build';
    if (this.d.dryRun !== '0') return 'paying another agent needs DRY_RUN=0 on this build';
    if (this.d.network !== 'testnet') {
      return 'paying another agent runs on testnet only, and this build is on mainnet';
    }
    return null;
  }

  /** The one sentence to show when this payer cannot run, or null when it can. */
  missing(): string | null {
    const refusal = this.readonlyRefusal();
    if (refusal) return refusal;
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
    if (missing) return { status: 'refused', reason: missing };

    if (!/^https?:\/\//.test(input.url)) {
      return { status: 'refused', reason: 'that is not a web address i can pay' };
    }
    const ceiling = BigInt(this.d.maxAtomic);
    const approved = /^\d+$/.test(input.amountAtomic) ? BigInt(input.amountAtomic) : null;
    if (approved !== null && approved > ceiling) {
      return {
        status: 'refused',
        reason: `that costs ${atomicToCcd(input.amountAtomic)} CCD, over the ${atomicToCcd(ceiling.toString())} CCD ceiling`,
      };
    }
    // The child's own spend control is the amount the person saw on the card, not
    // the global ceiling: the card is the authorisation, so a price that changes
    // between quote and pay cannot cost more than the approve press agreed to.
    const cap = approved !== null && approved > 0n ? input.amountAtomic : this.d.maxAtomic;

    const childEnv: Record<string, string> = {
      PENNY_CONCORDIUM_SEED: this.d.seedPath ?? '',
      PENNY_X402_NETWORK: this.d.network,
      PENNY_X402_MAX_PER_PAYMENT: cap,
      PENNY_X402_PAYER_CREDENTIAL: this.d.credential,
    };
    if (this.d.payerAccount) childEnv.PENNY_X402_PAYER = this.d.payerAccount;
    for (const key of ['PATH', 'HOME', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS']) {
      const v = this.d.env[key];
      if (v !== undefined) childEnv[key] = v;
    }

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
    }).catch((e: unknown) => {
      this.d.log.warn({ err: (e as Error).name }, 'x402 payer failed to start');
      return null;
    });

    if (!run) return { status: 'refused', reason: "the payer wouldn't start" };

    const tailText = tail(run.stderr) || tail(run.stdout);
    if (run.timedOut) {
      // The child may have signed before it was killed. Nothing here can tell.
      this.d.log.warn({ seconds: timeoutMs / 1000 }, 'x402 payer timed out');
      return {
        status: 'unknown',
        reason: 'the payer took too long and was stopped before it reported back',
      };
    }

    // The human lines first: they are what the payer prints today. The JSON line
    // is the contract it is growing into, so it is the fallback rather than the
    // requirement. Either way the reason, when one exists, comes from the payer
    // and not from the last line of noise.
    const json = parsePayerJson(run.stdout);
    const fromJson = json ? settlementOf(json) : null;
    const text = settlementOfText(run.stdout);
    const report = text ?? fromJson;
    const detail = report?.reason ?? fromJson?.reason ?? tailText;

    if (!report) {
      this.d.log.info({ code: run.code, settled: 'none' }, 'x402 payer reported nothing');
      return {
        status: 'unknown',
        reason: detail || `the payer stopped without a settlement (exit ${run.code ?? 'unknown'})`,
      };
    }

    if (report.settled === 'no') {
      this.d.log.info({ code: run.code }, 'x402 payment was refused');
      return {
        status: 'refused',
        reason:
          report.reason ?? (detail || `the payer was refused (exit ${run.code ?? 'unknown'})`),
      };
    }

    if (!report.txHash) {
      // "settled: yes" with no hash, or no settlement header at all: never green.
      this.d.log.warn({ code: run.code, settled: report.settled }, 'x402 payer gave no receipt');
      const said =
        report.settled === 'yes'
          ? 'the payer said it settled but named no receipt'
          : 'the payer reported no settlement and no refusal';
      const why = report.reason ?? fromJson?.reason;
      return { status: 'unknown', reason: why ? `${said}: ${why}` : said };
    }

    this.d.log.info({ txLength: report.txHash.length }, 'x402 settled');
    return {
      status: 'settled',
      price: report.price ?? atomicToCcd(input.amountAtomic),
      payee: report.payee,
      txHash: report.txHash,
      explorerUrl: report.explorerUrl,
    };
  }
}
