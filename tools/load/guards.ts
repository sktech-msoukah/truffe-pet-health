/**
 * Guards and argument validation of the load runner (011 T044, CL-22). Pure, no I/O: unit-tested in guards.test.ts.
 * Hard caps are constants here, not options: a flag can lower them, never raise them.
 */

export class GuardError extends Error {}

export const EXPECTED_REGION = 'eu-west-1';
export const DEV_TABLE = 'truffe-pet-health-dev-main';
/** Hard cap of client concurrency (account Lambda limit 10, shared with prod). */
export const MAX_CONCURRENCY = 4;
/** Hard cap of the whole run (warm-up + measure), seconds. Cleanup and import polling come on top (bounded). */
export const MAX_TOTAL_SECONDS = 15 * 60;
export const MAX_RATE_RPS = 5;
export const MAX_TIMEOUT_MS = 30_000;
export const MAX_IMPORTS = 3;
export const MAX_UPLOADS = 20;
/** Hard bound of every wait for an import or a document to settle. */
export const MAX_SETTLE_MS = 5 * 60_000;

export interface LoadOptions {
  readonly env: string;
  readonly rate: number;
  readonly durationSec: number;
  readonly warmupSec: number;
  readonly concurrency: number;
  readonly timeoutMs: number;
  readonly writeShare: number;
  readonly imports: number;
  readonly uploads: number;
  readonly outDir: string;
  readonly profile: string | undefined;
  readonly dryRun: boolean;
  readonly allowSignup: boolean;
}

export const DEFAULTS = {
  rate: 4,
  durationSec: 600,
  warmupSec: 120,
  concurrency: 4,
  timeoutMs: 15_000,
  writeShare: 0.3,
  imports: 3,
  uploads: 20,
  outDir: '.tmp/load',
} as const;

function num(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new GuardError(`--${name} must be a number (got "${raw}")`);
  return n;
}

/** Validates the flags (already split by parseArgs) and applies the hard caps. Throws GuardError. */
export function parseOptions(values: Record<string, string | boolean | undefined>): LoadOptions {
  const str = (k: string): string | undefined =>
    typeof values[k] === 'string' ? values[k] : undefined;
  const env = str('env');
  if (env !== 'dev')
    throw new GuardError('refused: pass --env dev (the load test only runs on dev)');
  const o: LoadOptions = {
    env,
    rate: num(str('rate'), DEFAULTS.rate, 'rate'),
    durationSec: num(str('duration'), DEFAULTS.durationSec, 'duration'),
    warmupSec: num(str('warmup'), DEFAULTS.warmupSec, 'warmup'),
    concurrency: num(str('concurrency'), DEFAULTS.concurrency, 'concurrency'),
    timeoutMs: num(str('timeout-ms'), DEFAULTS.timeoutMs, 'timeout-ms'),
    writeShare: num(str('write-share'), DEFAULTS.writeShare, 'write-share'),
    imports: num(str('imports'), DEFAULTS.imports, 'imports'),
    uploads: num(str('uploads'), DEFAULTS.uploads, 'uploads'),
    outDir: str('out') ?? DEFAULTS.outDir,
    profile: str('profile'),
    dryRun: values['dry-run'] === true,
    allowSignup: values['allow-signup'] === true,
  };
  if (o.concurrency < 1 || o.concurrency > MAX_CONCURRENCY || !Number.isInteger(o.concurrency))
    throw new GuardError(
      `--concurrency must be an integer from 1 to ${MAX_CONCURRENCY} (hard cap)`,
    );
  if (o.rate <= 0 || o.rate > MAX_RATE_RPS)
    throw new GuardError(`--rate must be in (0, ${MAX_RATE_RPS}] requests per second`);
  if (o.durationSec < 10 || o.warmupSec < 0 || o.durationSec + o.warmupSec > MAX_TOTAL_SECONDS)
    throw new GuardError(
      `--duration (>= 10) + --warmup must not exceed ${MAX_TOTAL_SECONDS} s (hard max)`,
    );
  if (o.timeoutMs < 1_000 || o.timeoutMs > MAX_TIMEOUT_MS)
    throw new GuardError(`--timeout-ms must be in [1000, ${MAX_TIMEOUT_MS}]`);
  if (o.writeShare < 0 || o.writeShare > 0.5)
    throw new GuardError('--write-share must be in [0, 0.5]');
  if (!Number.isInteger(o.imports) || o.imports < 0 || o.imports > MAX_IMPORTS)
    throw new GuardError(`--imports must be an integer in [0, ${MAX_IMPORTS}]`);
  if (!Number.isInteger(o.uploads) || o.uploads < 0 || o.uploads > MAX_UPLOADS)
    throw new GuardError(`--uploads must be an integer in [0, ${MAX_UPLOADS}]`);
  if (/^(\/|[A-Za-z]:|\.\.)/.test(o.outDir) || o.outDir.includes('..'))
    throw new GuardError('--out must be a relative path inside the repository (default .tmp/load)');
  return o;
}

export interface TargetInfo {
  /** SMOKE_API_URL. */
  readonly apiUrl: string;
  readonly region: string;
  /** `env` and `apiBaseUrl` of `<SMOKE_WEB_URL>/config.json`. */
  readonly configEnv: string | undefined;
  readonly configApiBaseUrl: string | undefined;
  /** Table name resolved by the acceptance harness (truffe-pet-health-<env>-main). */
  readonly tableName: string;
}

/**
 * The API Gateway URL has no stack name, so the dev guard is: the web runtime config says env `dev`, advertises exactly
 * this API URL, the table resolved by the harness is the dev main table, the host is a regional execute-api host in
 * eu-west-1, and nothing carries `prod`.
 */
export function assertDevTarget(t: TargetInfo): void {
  if (t.region !== EXPECTED_REGION) throw new GuardError(`region must be ${EXPECTED_REGION}`);
  let url: URL;
  try {
    url = new URL(t.apiUrl);
  } catch {
    throw new GuardError('SMOKE_API_URL is not a valid URL');
  }
  if (url.protocol !== 'https:') throw new GuardError('the API URL must be https');
  if (!/^[a-z0-9]+\.execute-api\.eu-west-1\.amazonaws\.com$/.test(url.hostname))
    throw new GuardError('the API URL is not an eu-west-1 API Gateway endpoint');
  if (/prod/i.test(t.apiUrl) || /prod/i.test(t.tableName))
    throw new GuardError('refused: a prod resource name appears in the target');
  if (t.tableName !== DEV_TABLE || !t.tableName.includes('-dev-'))
    throw new GuardError(`refused: the resolved table is "${t.tableName}", not ${DEV_TABLE}`);
  if (t.configEnv !== 'dev')
    throw new GuardError(
      `refused: <SMOKE_WEB_URL>/config.json says env "${t.configEnv ?? 'none'}"`,
    );
  const strip = (u: string): string => u.replace(/\/+$/, '');
  if (t.configApiBaseUrl === undefined || strip(t.configApiBaseUrl) !== strip(t.apiUrl))
    throw new GuardError('refused: SMOKE_API_URL is not the API advertised by the dev config.json');
}
