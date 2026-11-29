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
  /** The payee the card named, when it named one. A mismatch is never reported as settled. */
  payTo?: string;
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

/**
 * The env contract for a payment, in one place: every name this build reads to
 * make a press payable, the name the child receives it as, what the engine
 * assumes when it is unset, and what the person sees instead of a payment when
 * it is missing or wrong.
 *
 * Two sets of names are easy to confuse, so they are stated together: the engine
 * reads `X402_*` (plus `DRY_RUN` and `CONCORDIUM_NETWORK`), and the Node child in
 * `services/x402` reads `PENNY_X402_*` (plus `PENNY_CONCORDIUM_SEED`). Nothing
 * `PENNY_X402_*` is read on this side, and nothing `X402_*` is read on the child's.
 * `test/x402-payer.test.ts` holds both halves: every name handed across the
 * boundary is one of these rows, and every row is a setting the engine's schema
 * actually accepts.
 */
export type PayerSetting = {
  /** The name an operator sets on the engine. */
  setting: string;
  /** The name the child receives it as, or null when it never crosses the boundary. */
  child: string | null;
  /** What this build assumes when the name is unset. */
  whenUnset: string;
  /** What a press shows instead of paying when it is missing or wrong. */
  whenWrong: string;
};

export const PAYER_ENV: readonly PayerSetting[] = [
  {
    setting: 'X402_PAY',
    child: null,
    whenUnset: '0',
    whenWrong: 'paying another agent needs X402_PAY=1 on this build',
  },
  {
    setting: 'DRY_RUN',
    child: null,
    whenUnset: '1',
    whenWrong: 'paying another agent needs DRY_RUN=0 on this build',
  },
  {
    setting: 'CONCORDIUM_NETWORK',
    child: 'PENNY_X402_NETWORK',
    whenUnset: 'testnet',
    whenWrong: 'paying another agent runs on testnet only, and this build is on mainnet',
  },
  {
    setting: 'X402_PAYER_SEED_PATH',
    child: 'PENNY_CONCORDIUM_SEED',
    whenUnset: 'nothing: no seed, so no payment',
    whenWrong: 'paying another agent needs X402_PAYER_SEED_PATH set, at a file that exists',
  },
  {
    setting: 'X402_PAYER_ACCOUNT',
    child: 'PENNY_X402_PAYER',
    whenUnset: 'absent, so the child pays from the registry owner account',
    whenWrong:
      'this name is checked in the child against the key the credential derives, and a mismatch is refused before signing, naming the account, and the credential that controls it when one of the first eight credentials on the seed does',
  },
  {
    setting: 'X402_PAYER_CREDENTIAL',
    child: 'PENNY_X402_PAYER_CREDENTIAL',
    whenUnset: '0',
    whenWrong:
      'paying another agent needs X402_PAYER_CREDENTIAL set to a credential index the seed can sign for',
  },
  {
    setting: 'X402_MAX_CCD',
    child: 'PENNY_X402_MAX_PER_PAYMENT',
    whenUnset: '0.05',
    whenWrong: 'paying another agent needs X402_MAX_CCD set to a positive amount',
  },
  {
    setting: 'X402_PAY_SCRIPT',
    child: null,
    whenUnset: 'services/x402/src/pay.mjs',
    whenWrong: 'paying another agent needs the payer script at X402_PAY_SCRIPT, which is not there',
  },
];

/**
 * Names the engine sets on one press rather than reading from its own env: the
 * payee this press is allowed to settle to. Not an operator setting, so it is
 * absent from `PAYER_ENV`; it is declared here so the boundary stays closed.
 */
export const PRESS_ENV = ['PENNY_X402_EXPECT_PAYEE'] as const;

/** The engine's own variables the child inherits, unchanged and unprefixed by us. */
export const INHERITED_ENV = ['PATH', 'HOME', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS'] as const;

function childName(setting: string): string {
  const entry = PAYER_ENV.find((e) => e.setting === setting);
  if (!entry?.child) throw new Error(`no child variable for ${setting}`);
  return entry.child;
}

/**
 * Exactly what the child gets. Built from `PAYER_ENV` rather than from literals,
 * so the published contract and the spawned environment cannot disagree. `cap` is
 * the amount on the card, which is what `X402_MAX_CCD` bounds and what the child
 * enforces.
 */
export function childEnvFor(
  d: Pick<PayerDeps, 'seedPath' | 'network' | 'credential' | 'payerAccount' | 'env'>,
  cap: string,
  expectPayee?: string,
): Record<string, string> {
  const childEnv: Record<string, string> = {
    [childName('X402_PAYER_SEED_PATH')]: d.seedPath ?? '',
    [childName('CONCORDIUM_NETWORK')]: d.network,
    [childName('X402_MAX_CCD')]: cap,
    [childName('X402_PAYER_CREDENTIAL')]: d.credential,
  };
  if (d.payerAccount) childEnv[childName('X402_PAYER_ACCOUNT')] = d.payerAccount;
  // The child refuses to sign when the 402's payTo differs from this one, so a
  // seller that moves its payee between the card and the press is stopped before
  // anything is signed rather than reported after it settled.
  if (expectPayee) childEnv[PRESS_ENV[0]] = expectPayee;
  for (const key of INHERITED_ENV) {
    const v = d.env[key];
    if (v !== undefined) childEnv[key] = v;
  }
  return childEnv;
}

const TIMEOUT_MS = 120_000;
/** Caps on child output, so a chatty failure cannot fill memory. */
const OUTPUT_CAP = 200_000;

/** An error's own line: `Error:`, `TypeError:`, or `Error [ERR_MODULE_NOT_FOUND]:`. */
const ERROR_LINE = /^\w*Error(?: \[[A-Z0-9_]+\])?:/;

function tail(text: string, max = 300): string {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  return (line ?? '').slice(0, max);
}

/**
 * Whether the child got as far as naming the account it would sign as. It prints
 * that line before it fetches anything, so a child that died without it never
 * reached the chain: no quote was asked for, nothing was signed. Those notes go
 * to stderr whenever the child runs in its `--json` mode, which is how the engine
 * always spawns it, so both streams have to be inspected.
 */
function namedPayer(text: string): boolean {
  for (const raw of text.split('\n')) {
    const line = STAMP.exec(raw.trim())?.[1]?.trim();
    if (line && /^(payer|paying as)\s+\S/.test(line)) return true;
  }
  return false;
}

/**
 * The child's own sentence from stderr. Node prints a `file:///…/pay.mjs:112` source
 * pointer and the offending line above an uncaught throw, and neither is the
 * reason, so the error line wins when there is one.
 */
function complaintOf(stderr: string): string | null {
  const lines = stderr
    .split('\n')
    .map((raw) => raw.trim())
    .filter((line) => line && !line.startsWith('at ') && !/^\^+$/.test(line));
  const line =
    lines.find((l) => ERROR_LINE.test(l)) ??
    lines.find((l) => !/^file:\/\/\S+:\d+(?::\d+)?$/.test(l));
  if (!line) return null;
  return line.replace(ERROR_LINE, '').trim().slice(0, 300);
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
  /** The atomic amount the payer says it sent, when it stamped one. */
  amountAtomic: string | null;
  reason: string | null;
};

/** The stamp `shared.mjs` puts on each line the payer itself writes. */
const STAMP = /^\[\d{2}:\d{2}:\d{2}\]\s*(.+)$/;

const NONE_URL = '(none)';

/** The child's exit code for a payee that moved between the quote and the press. */
const PAYEE_CHANGED_EXIT = 3;

/**
 * Read the human lines the payer prints today:
 *
 *   settled: yes tx <hash>
 *   explorer: https://…
 *   reason: <facilitator reason>
 *   no settlement header
 *   payee_unbadged: <account> is not a badged Concordium agent
 *
 * Only stamped lines count. Everything the payer prints goes through `log()`,
 * which prefixes `[HH:MM:SS]`; the resource body, which the seller writes, is
 * printed after the log without a stamp. So the report is the leading run of
 * stamped lines, and the body starts at the first line that carries no stamp.
 * Returns null when that run holds none of the lines above.
 */
export function settlementOfText(stdout: string): Reported | null {
  const stamped: string[] = [];
  for (const raw of stdout.split('\n')) {
    const m = STAMP.exec(raw.trim());
    if (!m?.[1]) {
      // The first unstamped line is where the body starts. Stop: a seller must
      // not be able to add a settlement the payer never printed.
      if (stamped.length) break;
      continue;
    }
    stamped.push(m[1].trim());
  }

  // The decision is the first one printed: a later line cannot overwrite it.
  const at = stamped.findIndex(
    (l) =>
      /^settled:\s*(yes|no)\b/i.test(l) ||
      /^no settlement header/i.test(l) ||
      /^payee_unbadged:/i.test(l),
  );
  if (at < 0) return null;
  const decision = stamped[at] ?? '';

  let settled: 'yes' | 'no' | 'unknown' = 'unknown';
  let txHash: string | null = null;
  let unbadgedReason: string | null = null;
  const said = /^settled:\s*(yes|no)\b(?:\s*tx\s+(\S+))?/i.exec(decision);
  const unbadged = /^payee_unbadged:\s*(.+)$/i.exec(decision);
  if (said) {
    settled = said[1]?.toLowerCase() === 'yes' ? 'yes' : 'no';
    if (said[2] && said[2] !== NONE_URL) txHash = said[2];
  } else if (unbadged?.[1]) {
    // The child's own payee gate: it refused to sign because the payee's badge
    // is not valid, which is a refusal with a reason, not an unreadable outcome.
    settled = 'no';
    unbadgedReason = unbadged[1].trim();
  }

  // Only the stamped lines, and only from the decision onwards. `payee` and
  // `amount` are what make a settlement checkable: they say which account was
  // paid and for how much, so the engine can hold the receipt to the card the
  // person pressed instead of taking "settled: yes" on trust. The child prints
  // them with `=`, a hand-run of the same code may print `:`, and unrelated
  // stamped lines (`receipt: …`, `paid … to …`) sit between them and the
  // decision, so every stamped line is read and the first of each key wins.
  let explorerUrl: string | null = null;
  let payee: string | null = null;
  let amountAtomic: string | null = null;
  let reason: string | null = unbadgedReason;
  for (const line of stamped.slice(at + 1)) {
    const e = /^explorer:\s*(\S+)/i.exec(line);
    if (e?.[1]) {
      if (e[1] !== NONE_URL && !explorerUrl) explorerUrl = e[1];
      continue;
    }
    const p = /^payee\s*[=:]\s*(\S+)/i.exec(line);
    if (p?.[1]) {
      if (p[1] !== NONE_URL && !payee) payee = p[1];
      continue;
    }
    const a = /^amount\s*[=:]\s*(\d+)/i.exec(line);
    if (a?.[1]) {
      if (!amountAtomic) amountAtomic = a[1];
      continue;
    }
    const r = /^reason:\s*(.+)$/i.exec(line);
    if (r?.[1] && !reason) reason = r[1].trim();
  }

  return {
    settled,
    txHash,
    explorerUrl,
    price: amountAtomic ? atomicToCcd(amountAtomic) : null,
    payee,
    amountAtomic,
    reason,
  };
}

/**
 * Read the payer's report, tolerating the field names it might use. The child
 * prints the quote it read before paying beside the receipt it read after, so the
 * two are told apart: once a receipt is reported, `payee` and `amountAtomic` are
 * what the chain moved and nothing else. A receipt with no transfer says nothing
 * moved readably, and the quote the child still carries is not a payment.
 */
export function settlementOf(json: Record<string, unknown>): Reported {
  const receipt = objectOf(json.receipt);
  const transfer = receipt ? objectOf(receipt.transfer) : null;
  const paid = receipt ? transfer : json;
  const amount = paid
    ? pickString(paid, receipt ? ['amount'] : ['amountAtomic', 'price', 'amount', 'amount_atomic'])
    : null;
  const atomic = amount && /^\d+$/.test(amount) ? amount : null;
  const price = atomic ? atomicToCcd(atomic) : amount;
  const txHash = pickString(json, ['transaction', 'transactionHash', 'txHash', 'tx', 'hash']);
  const yes = json.settled === true || json.success === true;
  const no = json.settled === false || json.success === false || json.errorReason !== undefined;
  return {
    settled: txHash || yes ? 'yes' : no ? 'no' : 'unknown',
    txHash,
    explorerUrl: pickString(json, ['explorerUrl', 'explorer', 'explorer_url', 'receiptUrl']),
    price,
    payee: paid ? pickString(paid, receipt ? ['to'] : ['payee', 'payTo', 'pay_to']) : null,
    amountAtomic: atomic,
    reason: pickString(json, ['errorReason', 'reason', 'error', 'detail', 'message']),
  };
}

/** A JSON object, or null for anything else the child might have printed there. */
function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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
    if (!/^\d+$/.test(this.d.credential)) {
      return `paying another agent needs X402_PAYER_CREDENTIAL set to a credential index, and "${this.d.credential}" is not one`;
    }
    if (!/^\d+$/.test(this.d.maxAtomic) || BigInt(this.d.maxAtomic) <= 0n) {
      return 'paying another agent needs X402_MAX_CCD set to a positive amount';
    }
    return null;
  }

  async pay(input: { url: string; amountAtomic: string; payTo?: string }): Promise<PayOutcome> {
    const missing = this.missing();
    if (missing) return { status: 'refused', reason: missing };

    if (!/^https?:\/\//.test(input.url)) {
      return { status: 'refused', reason: 'that is not a web address i can pay' };
    }
    // The amount is what the card named, and only that. A card with no amount, a
    // zero, or anything that is not whole atomic units is not a payment anyone
    // approved, so it never falls back to the global ceiling.
    if (!/^\d+$/.test(input.amountAtomic) || BigInt(input.amountAtomic) <= 0n) {
      return { status: 'refused', reason: 'the card did not name an amount to pay' };
    }
    const approved = BigInt(input.amountAtomic);
    const ceiling = BigInt(this.d.maxAtomic);
    if (approved > ceiling) {
      return {
        status: 'refused',
        reason: `that costs ${atomicToCcd(input.amountAtomic)} CCD, over the ${atomicToCcd(ceiling.toString())} CCD ceiling`,
      };
    }
    // The child's own spend control is the amount the person saw on the card, not
    // the global ceiling: the card is the authorisation, so a price that changes
    // between quote and pay cannot cost more than the approve press agreed to.
    const cap = input.amountAtomic;

    const childEnv = childEnvFor(this.d, cap, input.payTo);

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

    // The child's pre-signing payee refusal: it exits 3 having signed nothing,
    // which is a refusal with a reason and not an unreadable outcome.
    if (run.code === PAYEE_CHANGED_EXIT && !report?.txHash) {
      this.d.log.info({ code: run.code }, 'x402 payer refused a moved payee');
      return {
        status: 'refused',
        reason:
          report?.reason ??
          'the seller changed the account it asks to be paid at, so nothing was sent',
      };
    }

    if (!report) {
      // A child that died before naming the account it signs as never got as far
      // as a signature, so this is a refusal with its own reason. The usual one
      // is a credential whose account the seed cannot resolve.
      if (!namedPayer(run.stdout) && !namedPayer(run.stderr)) {
        this.d.log.info({ code: run.code }, 'x402 payer refused before it named a payer');
        return {
          status: 'refused',
          reason:
            complaintOf(run.stderr) ||
            detail ||
            `the payer stopped before it named the account it would sign as (exit ${run.code ?? 'unknown'})`,
        };
      }
      this.d.log.info({ code: run.code, settled: 'none' }, 'x402 payer reported nothing');
      return {
        status: 'unknown',
        reason: detail || `the payer stopped without a settlement (exit ${run.code ?? 'unknown'})`,
      };
    }

    if (report.settled === 'no') {
      if (report.txHash) {
        // Refused and a transaction in the same breath: money may have moved.
        this.d.log.warn({ code: run.code }, 'x402 refusal carried a transaction');
        return {
          status: 'unknown',
          reason:
            'the payer reported the payment as refused and also reported a transaction, so check the chain before paying again',
        };
      }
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

    // A settlement is only this payment when the receipt says the account and
    // the amount the card named. The payer prints both beside its decision, so a
    // report that omits them cannot be checked and is never called settled: that
    // "something moved, check the chain" is the honest answer, not a receipt.
    const payee = report.payee ?? fromJson?.payee ?? null;
    const amountAtomic = report.amountAtomic ?? fromJson?.amountAtomic ?? null;
    if (input.payTo) {
      if (!payee) {
        this.d.log.warn({ payeeReported: false }, 'x402 settled without naming a payee');
        return {
          status: 'unknown',
          reason:
            'the payer settled without saying which account it paid, so check the chain before paying again',
        };
      }
      if (payee !== input.payTo) {
        this.d.log.warn({ payeeDiffers: true }, 'x402 settled to a different payee');
        return {
          status: 'unknown',
          reason:
            'the payer settled to a different account than the card named, so check the chain',
        };
      }
    }
    if (amountAtomic && !/^\d+$/.test(amountAtomic)) {
      this.d.log.warn({ amountReadable: false }, 'x402 settled without a readable amount');
      return {
        status: 'unknown',
        reason: 'the payer reported an amount this build cannot read, so check the chain',
      };
    }
    if (amountAtomic && BigInt(amountAtomic) > approved) {
      this.d.log.warn({ overCap: true }, 'x402 settled for more than the card named');
      return {
        status: 'unknown',
        reason: `the payer reports paying ${atomicToCcd(amountAtomic)} CCD, more than the ${atomicToCcd(cap)} CCD the card named, so check the chain`,
      };
    }

    this.d.log.info({ txLength: report.txHash.length }, 'x402 settled');
    return {
      status: 'settled',
      price: report.price ?? atomicToCcd(input.amountAtomic),
      payee,
      txHash: report.txHash,
      explorerUrl: report.explorerUrl,
    };
  }
}
