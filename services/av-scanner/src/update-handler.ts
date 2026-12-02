// ClamAV definitions updater [PLT-05] [PFR-010] [NFR-012] [NFR-029] (ADR-0009 §2, data-model §2.3).
// Runs every 6 hours (EventBridge Scheduler) and once after each deployment (triggers.Trigger):
//   1. sync the current `db/*` set of the definitions bucket into `/tmp/clamav` (warm containers
//      keep the files whose S3 ETag and local SHA-256 did not change);
//   2. run `freshclam` once (incremental CDIFF updates), with a timeout, through `spawn` (no shell);
//   3. upload the files freshclam changed or created, THEN write `manifest.json` (scanners re-sync on
//      a manifest ETag change, so a manifest never points to files that are not uploaded yet);
//   4. publish `DefinitionsAgeHours` from the build time of the daily database.
// A freshclam error or timeout fails the invocation (Lambda `Errors` + `DefinitionsUpdateErrors`)
// and leaves the bucket untouched: the last good set is never deleted or overwritten.
//
// Build time source: the 512-byte CVD/CLD header of `daily.cld|cvd`, read in-process, rather than
// `sigtool --info`. The header is the fixed, documented `ClamAV-VDB:` format sigtool itself prints
// from; its `stime` field is a UTC epoch (no locale or time-zone parsing); freshclam rewrites it
// when it applies CDIFFs to `daily.cld`; reading 512 bytes avoids one more child process and the
// full-file verification sigtool performs, and the code is testable on any OS without ClamAV.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { Metrics } from '@aws-lambda-powertools/metrics';
import type { Context } from 'aws-lambda';
import { s3 as defaultS3 } from './clients.ts';
import {
  DB_PREFIX,
  DefinitionsManifestSchema,
  MANIFEST_KEY,
  REQUIRED_DATABASES,
  type DefinitionsManifest,
} from './definitions.ts';
import {
  AvErrorCode,
  DefinitionsInvalidError,
  DefinitionsMissingError,
  FreshclamError,
} from './errors.ts';
import { logger } from './logger.ts';
import { downloadAtomic, isNotFound, listPrefix, safeJson } from './s3-files.ts';
import {
  flushMetrics,
  metrics as defaultMetrics,
  recordDefinitionsAge,
  recordDefinitionsUpdateError,
} from './metrics.ts';

/** Files the updater keeps in sync with `db/` (PFR-010: `.cvd/.cld/.cdiff`). */
export const UPDATER_FILE_PATTERN = /^[A-Za-z0-9_-]+\.(cvd|cld|cdiff)$/;
export const CVD_HEADER_LENGTH = 512;
export const DEFAULT_FRESHCLAM_TIMEOUT_MS = 240_000;
export const VERSION_TIMEOUT_MS = 15_000;
/** Time kept after freshclam for the uploads and the manifest (function timeout 300 s). */
export const UPLOAD_MARGIN_MS = 45_000;
export const MIN_FRESHCLAM_TIMEOUT_MS = 10_000;
/** freshclam exit codes that mean success: 0 updated, 1 already up to date. */
export const FRESHCLAM_OK_EXIT_CODES: readonly number[] = [0, 1];
/**
 * A definitions set refreshed less than this long ago is not refreshed again: every deploy re-runs
 * the updater from a new Lambda IP, and frequent freshclam calls risk ClamAV CDN rate limiting (CR-09).
 */
export const MIN_REFRESH_INTERVAL_MS = 3_600_000;
const OUTPUT_TAIL_BYTES = 4096;

export interface FreshclamCommand {
  /** Executable, `freshclam` on the image PATH. */
  readonly command: string;
  /** Arguments placed before the freshclam arguments (tests run a fake script through node). */
  readonly prefixArgs?: readonly string[];
}

export interface UpdaterOptions {
  readonly s3: S3Client;
  readonly bucket: string;
  readonly dbDir: string;
  readonly configFile: string;
  readonly freshclam: FreshclamCommand;
  readonly timeoutMs: number;
  readonly versionTimeoutMs?: number;
  /** Skip freshclam when the manifest is younger than this (default one hour). */
  readonly minRefreshIntervalMs?: number;
  readonly metrics?: Metrics;
  readonly now?: () => number;
}

export interface UpdateResult {
  readonly manifest: DefinitionsManifest;
  /** Files uploaded to `db/` (sorted). */
  readonly uploaded: readonly string[];
  /** Superseded files removed from `db/` after the manifest was written. */
  readonly deleted: readonly string[];
  readonly manifestWritten: boolean;
  /** `null` when freshclam was skipped because the set is recent. */
  readonly freshclamExitCode: number | null;
  readonly skipped?: 'recent';
}

export interface CvdHeader {
  readonly version: number;
  readonly builtAt: Date;
}

interface ProcessResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface CachedFile {
  readonly etag: string;
  readonly sha256: string;
}

/** What this execution environment last downloaded or uploaded (warm containers skip those). */
const cache = new Map<string, CachedFile>();

/** For tests: forget the warm-container cache. */
export function resetUpdaterCache(): void {
  cache.clear();
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `28 Nov 2026 07-23 -0500` (build-time field of the header), used when `stime` is unusable. */
function parseBuildTime(value: string): Date | undefined {
  const match = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2})-(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(
    value.trim(),
  );
  if (match === null) return undefined;
  const [, day, mon, year, hh, mm, sign, oh, om] = match as unknown as string[];
  const month = MONTHS.indexOf(mon ?? '');
  if (month < 0) return undefined;
  const offsetMin = (Number(oh) * 60 + Number(om)) * (sign === '-' ? -1 : 1);
  const utc =
    Date.UTC(Number(year), month, Number(day), Number(hh), Number(mm)) - offsetMin * 60_000;
  return new Date(utc);
}

/**
 * Parses a CVD/CLD header:
 * `ClamAV-VDB:<build time>:<version>:<sigs>:<f-level>:<md5>:<dsig>:<builder>:<stime>`.
 */
export function parseCvdHeader(header: string): CvdHeader {
  const fields = header.replace(/[\s\0]+$/, '').split(':');
  if (fields[0] !== 'ClamAV-VDB' || fields.length < 9)
    throw new DefinitionsInvalidError('not a ClamAV database header');
  const version = Number(fields[2]);
  if (!Number.isSafeInteger(version) || version < 0)
    throw new DefinitionsInvalidError('invalid database version in header');
  const stime = Number(fields[8]);
  const builtAt =
    Number.isSafeInteger(stime) && stime > 0
      ? new Date(stime * 1000)
      : parseBuildTime(fields[1] ?? '');
  if (builtAt === undefined || Number.isNaN(builtAt.getTime()))
    throw new DefinitionsInvalidError('invalid build time in header');
  return { version, builtAt };
}

/** Reads the first 512 bytes of a `.cvd` / `.cld` file. */
export async function readCvdHeader(file: string): Promise<CvdHeader> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(CVD_HEADER_LENGTH);
    const { bytesRead } = await handle.read(buffer, 0, CVD_HEADER_LENGTH, 0);
    return parseCvdHeader(buffer.subarray(0, bytesRead).toString('latin1'));
  } finally {
    await handle.close();
  }
}

/** `ClamAV 1.5.5/27480/Thu Nov 27 ...` or `ClamAV 1.5.5` → `1.5.5`. */
export function parseEngineVersion(output: string): string {
  const match = /ClamAV\s+(\d+(?:\.\d+)*[^\s/]*)/.exec(output);
  if (match?.[1] === undefined)
    throw new FreshclamError(
      AvErrorCode.FRESHCLAM_FAILED,
      'cannot read the engine version from freshclam --version',
      0,
    );
  return match[1];
}

function tail(text: string): string {
  return text.length > OUTPUT_TAIL_BYTES ? text.slice(-OUTPUT_TAIL_BYTES) : text;
}

/** Runs a process without a shell; kills it (SIGKILL) after `timeoutMs`. */
export function runProcess(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(command, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(
        new FreshclamError(
          AvErrorCode.FRESHCLAM_TIMEOUT,
          `freshclam did not finish within ${String(timeoutMs)} ms`,
          null,
        ),
      );
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout = tail(stdout + chunk);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = tail(stderr + chunk);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new FreshclamError(AvErrorCode.FRESHCLAM_FAILED, 'freshclam could not be started', null, {
          cause: error,
        }),
      );
    });
    child.on('close', (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, stdout, stderr });
    });
  });
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function localFiles(dbDir: string): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const name of (await readdir(dbDir)).sort()) {
    if (UPDATER_FILE_PATTERN.test(name)) hashes.set(name, await sha256Of(path.join(dbDir, name)));
  }
  return hashes;
}

/** `daily.cld` or `daily.cvd` (the higher version when both exist). */
async function readDailyHeader(dbDir: string, names: Iterable<string>): Promise<CvdHeader> {
  let best: CvdHeader | undefined;
  for (const name of names) {
    if (name !== 'daily.cld' && name !== 'daily.cvd') continue;
    const header = await readCvdHeader(path.join(dbDir, name));
    if (best === undefined || header.version > best.version) best = header;
  }
  if (best === undefined) throw new DefinitionsMissingError('database daily is absent');
  return best;
}

/** `daily.cvd` ↔ `daily.cld`. */
function twinOf(name: string): string | undefined {
  if (name.endsWith('.cvd')) return `${name.slice(0, -4)}.cld`;
  if (name.endsWith('.cld')) return `${name.slice(0, -4)}.cvd`;
  return undefined;
}

class DefinitionsUpdater {
  private readonly metrics: Metrics;
  private readonly now: () => number;

  constructor(private readonly options: UpdaterOptions) {
    this.metrics = options.metrics ?? defaultMetrics;
    this.now = options.now ?? Date.now;
  }

  async run(): Promise<UpdateResult> {
    const { dbDir } = this.options;
    const remote = await this.listRemote();
    const remoteManifest = await this.readManifest();
    if (remoteManifest !== undefined && this.isRecent(remoteManifest, remote)) {
      this.recordAge({ version: remoteManifest.daily, builtAt: new Date(remoteManifest.builtAt) });
      logger.info('AV definitions update skipped: recent', {
        skipped: 'recent',
        daily: remoteManifest.daily,
        updatedAt: remoteManifest.updatedAt,
      });
      return {
        manifest: remoteManifest,
        uploaded: [],
        deleted: [],
        manifestWritten: false,
        freshclamExitCode: null,
        skipped: 'recent',
      };
    }
    await this.syncDown(remote);
    const before = await localFiles(dbDir);
    const previousDaily = await readDailyHeader(dbDir, before.keys()).catch(() => undefined);

    let exitCode: number;
    let after: Map<string, string>;
    let daily: CvdHeader;
    let engine: string;
    try {
      exitCode = await this.freshclam();
      after = await localFiles(dbDir);
      for (const required of REQUIRED_DATABASES) {
        if (!after.has(`${required}.cvd`) && !after.has(`${required}.cld`))
          throw new DefinitionsMissingError(`database ${required} is absent after freshclam`);
      }
      daily = await readDailyHeader(dbDir, after.keys());
      engine = await this.engineVersion();
    } catch (error) {
      recordDefinitionsUpdateError(this.metrics);
      if (previousDaily !== undefined) this.recordAge(previousDaily);
      logger.error('AV definitions update failed, the last good set is kept', {
        errorName: error instanceof Error ? error.name : 'unknown',
        errorCode: (error as { code?: string } | undefined)?.code,
        exitCode: error instanceof FreshclamError ? error.exitCode : undefined,
        previousDaily: previousDaily?.version,
      });
      throw error;
    }

    const changed = [...after]
      .filter(([name, sha]) => before.get(name) !== sha || !remote.has(name))
      .map(([name]) => name);
    const removed = [...before.keys()].filter((name) => !after.has(name));
    for (const name of changed) await this.upload(name, after.get(name) ?? '');

    const manifest: DefinitionsManifest = {
      version: engine,
      daily: daily.version,
      builtAt: daily.builtAt.toISOString(),
      updatedAt: new Date(this.now()).toISOString(),
    };
    const manifestWritten =
      changed.length > 0 ||
      removed.length > 0 ||
      remoteManifest?.daily !== manifest.daily ||
      remoteManifest.version !== manifest.version;
    if (manifestWritten) await this.writeManifest(manifest);

    // Only after the manifest: drop remote files the new set superseded (daily.cvd → daily.cld,
    // applied .cdiff). A database without a replacement is never deleted.
    const deleted: string[] = [];
    for (const name of removed) {
      const twin = twinOf(name);
      const superseded = name.endsWith('.cdiff') || (twin !== undefined && after.has(twin));
      if (!superseded || !remote.has(name)) continue;
      await this.options.s3.send(
        new DeleteObjectCommand({ Bucket: this.options.bucket, Key: `${DB_PREFIX}${name}` }),
      );
      cache.delete(name);
      deleted.push(name);
    }

    this.recordAge(daily);
    logger.info('AV definitions update finished', {
      daily: manifest.daily,
      engine: manifest.version,
      builtAt: manifest.builtAt,
      uploaded: changed,
      deleted,
      manifestWritten,
      freshclamExitCode: exitCode,
    });
    return {
      manifest: manifestWritten ? manifest : { ...manifest, updatedAt: remoteManifest.updatedAt },
      uploaded: changed,
      deleted,
      manifestWritten,
      freshclamExitCode: exitCode,
    };
  }

  private isRecent(manifest: DefinitionsManifest, remote: Map<string, string>): boolean {
    const age = this.now() - Date.parse(manifest.updatedAt);
    const complete = REQUIRED_DATABASES.every(
      (name) => remote.has(`${name}.cvd`) || remote.has(`${name}.cld`),
    );
    return (
      complete && age >= 0 && age < (this.options.minRefreshIntervalMs ?? MIN_REFRESH_INTERVAL_MS)
    );
  }

  private recordAge(daily: CvdHeader): void {
    recordDefinitionsAge((this.now() - daily.builtAt.getTime()) / 3_600_000, this.metrics);
  }

  private async listRemote(): Promise<Map<string, string>> {
    const files = await listPrefix(
      this.options.s3,
      this.options.bucket,
      DB_PREFIX,
      UPDATER_FILE_PATTERN,
    );
    return new Map([...files].map(([name, etag]) => [name, etag ?? '']));
  }

  /** The current manifest, or `undefined` when absent or invalid (it is then rewritten). */
  private async readManifest(): Promise<DefinitionsManifest | undefined> {
    try {
      const object = await this.options.s3.send(
        new GetObjectCommand({ Bucket: this.options.bucket, Key: MANIFEST_KEY }),
      );
      const parsed = DefinitionsManifestSchema.safeParse(
        safeJson((await object.Body?.transformToString('utf8')) ?? ''),
      );
      return parsed.success ? parsed.data : undefined;
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  /** Makes `dbDir` mirror `db/` (stale local files removed, changed ones downloaded). */
  private async syncDown(remote: Map<string, string>): Promise<void> {
    const { dbDir } = this.options;
    await mkdir(dbDir, { recursive: true });
    const local = new Set(await readdir(dbDir));
    for (const name of local) {
      if (name.endsWith('.part') || (UPDATER_FILE_PATTERN.test(name) && !remote.has(name)))
        await rm(path.join(dbDir, name), { force: true });
    }
    for (const [name, etag] of remote) {
      const file = path.join(dbDir, name);
      const cached = cache.get(name);
      if (local.has(name) && cached?.etag === etag && cached.sha256 === (await sha256Of(file)))
        continue;
      await this.download(`${DB_PREFIX}${name}`, file);
      cache.set(name, { etag, sha256: await sha256Of(file) });
    }
  }

  private download(key: string, file: string): Promise<void> {
    return downloadAtomic(this.options.s3, this.options.bucket, key, file);
  }

  private async freshclam(): Promise<number> {
    const { freshclam, configFile, dbDir, timeoutMs } = this.options;
    const started = this.now();
    const result = await runProcess(
      freshclam.command,
      [
        ...(freshclam.prefixArgs ?? []),
        `--config-file=${configFile}`,
        `--datadir=${dbDir}`,
        '--stdout',
      ],
      timeoutMs,
    );
    logger.info('freshclam finished', {
      exitCode: result.exitCode,
      durationMs: this.now() - started,
      output: result.stdout,
    });
    if (result.exitCode === null || !FRESHCLAM_OK_EXIT_CODES.includes(result.exitCode)) {
      logger.warn('freshclam stderr', { output: result.stderr });
      throw new FreshclamError(
        AvErrorCode.FRESHCLAM_FAILED,
        `freshclam exited with code ${String(result.exitCode)}`,
        result.exitCode,
      );
    }
    return result.exitCode;
  }

  private async engineVersion(): Promise<string> {
    const { freshclam } = this.options;
    const result = await runProcess(
      freshclam.command,
      [...(freshclam.prefixArgs ?? []), '--version'],
      this.options.versionTimeoutMs ?? VERSION_TIMEOUT_MS,
    );
    if (result.exitCode !== 0)
      throw new FreshclamError(
        AvErrorCode.FRESHCLAM_FAILED,
        `freshclam --version exited with code ${String(result.exitCode)}`,
        result.exitCode,
      );
    return parseEngineVersion(result.stdout);
  }

  private async upload(name: string, sha256: string): Promise<void> {
    const file = path.join(this.options.dbDir, name);
    const { size } = await stat(file);
    const output = await this.options.s3.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: `${DB_PREFIX}${name}`,
        Body: createReadStream(file),
        ContentLength: size,
        ContentType: 'application/octet-stream',
      }),
    );
    cache.set(name, { etag: output.ETag ?? '', sha256 });
  }

  private async writeManifest(manifest: DefinitionsManifest): Promise<void> {
    await this.options.s3.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: MANIFEST_KEY,
        Body: JSON.stringify(manifest),
        ContentType: 'application/json',
        CacheControl: 'no-cache',
      }),
    );
  }
}

/** One updater run: sync, freshclam, upload changed files, then the manifest. */
export function updateDefinitions(options: UpdaterOptions): Promise<UpdateResult> {
  return new DefinitionsUpdater(options).run();
}

/** freshclam timeout: `FRESHCLAM_TIMEOUT_MS` (default 240 s), capped by the remaining time. */
export function freshclamTimeoutMs(env: NodeJS.ProcessEnv, context?: Context): number {
  const configured = Number(env.FRESHCLAM_TIMEOUT_MS);
  const base =
    Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_FRESHCLAM_TIMEOUT_MS;
  const remaining = context?.getRemainingTimeInMillis();
  const capped = remaining === undefined ? base : Math.min(base, remaining - UPLOAD_MARGIN_MS);
  return Math.max(MIN_FRESHCLAM_TIMEOUT_MS, capped);
}

/** Options of the Lambda function (env vars from the Dockerfile and the CDK construct, T036). */
export function optionsFromEnv(env: NodeJS.ProcessEnv, context?: Context): UpdaterOptions {
  const bucket = env.AV_DEFINITIONS_BUCKET ?? '';
  if (bucket === '') throw new Error('AV_DEFINITIONS_BUCKET is not set');
  return {
    s3: defaultS3,
    bucket,
    dbDir: env.CLAMAV_DB_DIR ?? '/tmp/clamav',
    configFile: env.FRESHCLAM_CONFIG_FILE ?? '/var/task/config/freshclam.conf',
    freshclam: { command: env.FRESHCLAM_BIN ?? 'freshclam' },
    timeoutMs: freshclamTimeoutMs(env, context),
  };
}

/** Lambda entry point (image command `update-handler.handler`). */
export const handler = async (_event: unknown, context?: Context): Promise<UpdateResult> => {
  if (context !== undefined) logger.addContext(context);
  logger.appendKeys({ correlationId: context?.awsRequestId ?? randomUUID() });
  try {
    return await updateDefinitions(optionsFromEnv(process.env, context));
  } finally {
    flushMetrics();
  }
};
