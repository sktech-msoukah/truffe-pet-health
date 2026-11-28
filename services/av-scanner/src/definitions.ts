// ClamAV definitions cache of the scanner [PLT-05] [PFR-009] [PFR-010] (ADR-0009 §2, data-model §2.3).
// Cold start: `manifest.json` + `db/*.cvd|*.cld` of the definitions bucket are copied to `/tmp/clamav`.
// Warm: `manifest.json` is re-checked (HEAD, ETag) at most every 30 minutes; only changed files are
// downloaded. A failed refresh keeps the last good set (never fails a scan that could run).
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  type S3Client,
} from '@aws-sdk/client-s3';
import { z } from 'zod';
import { s3 } from './clients.ts';
import { DefinitionsMissingError } from './errors.ts';
import { logger } from './logger.ts';

export const MANIFEST_KEY = 'manifest.json';
export const DB_PREFIX = 'db/';
export const MANIFEST_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** Files clamd loads (`.cdiff` are only used by freshclam in the updater). */
export const DB_FILE_PATTERN = /^[A-Za-z0-9_-]+\.(cvd|cld)$/;
/** Databases without which clamd must not scan. */
export const REQUIRED_DATABASES = ['main', 'daily'] as const;

/** `manifest.json` written by the updater (T031) and read by the scanner and the self-test. */
export const DefinitionsManifestSchema = z.object({
  version: z.string().min(1),
  daily: z.number().int().nonnegative(),
  builtAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export type DefinitionsManifest = z.infer<typeof DefinitionsManifestSchema>;

export interface DefinitionsState {
  readonly manifest: DefinitionsManifest;
  /** True when files on disk changed since the previous call: the caller must RELOAD clamd. */
  readonly changed: boolean;
}

export interface DefinitionsStoreOptions {
  readonly s3: S3Client;
  readonly bucket: string;
  readonly dbDir: string;
  readonly checkIntervalMs?: number;
  readonly now?: () => number;
}

interface Loaded {
  manifest: DefinitionsManifest;
  manifestEtag: string | undefined;
  files: Map<string, string | undefined>;
  checkedAt: number;
}

/** `daily-<n>` (tag `scan-db`, event `dbVersion`). */
export function dbVersionOf(manifest: DefinitionsManifest): string {
  return `daily-${String(manifest.daily)}`;
}

/** Age of the daily database build, for `DefinitionsAgeHours`. */
export function definitionsAgeHours(
  manifest: DefinitionsManifest,
  nowMs: number = Date.now(),
): number {
  return Math.max(0, (nowMs - Date.parse(manifest.builtAt)) / 3_600_000);
}

function isNotFound(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | undefined;
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

export class DefinitionsStore {
  private loaded: Loaded | undefined;
  private inFlight: Promise<DefinitionsState> | undefined;
  private readonly checkIntervalMs: number;
  private readonly now: () => number;

  constructor(private readonly options: DefinitionsStoreOptions) {
    this.checkIntervalMs = options.checkIntervalMs ?? MANIFEST_CHECK_INTERVAL_MS;
    this.now = options.now ?? Date.now;
  }

  /** The current set, if any was loaded by this container. */
  get current(): DefinitionsManifest | undefined {
    return this.loaded?.manifest;
  }

  /**
   * Makes sure a definitions set is on disk. Throws `DefinitionsMissingError` when none was ever
   * loaded and the bucket has none yet (the message is retried, never tagged).
   */
  ensure(): Promise<DefinitionsState> {
    this.inFlight ??= this.doEnsure().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async doEnsure(): Promise<DefinitionsState> {
    const loaded = this.loaded;
    if (loaded === undefined) return this.sync(undefined);
    if (this.now() - loaded.checkedAt < this.checkIntervalMs)
      return { manifest: loaded.manifest, changed: false };
    try {
      const head = await this.options.s3.send(
        new HeadObjectCommand({ Bucket: this.options.bucket, Key: MANIFEST_KEY }),
      );
      if (head.ETag !== undefined && head.ETag === loaded.manifestEtag) {
        loaded.checkedAt = this.now();
        return { manifest: loaded.manifest, changed: false };
      }
      return await this.sync(loaded);
    } catch (error) {
      // Keep scanning with the last good set; the next check is in one interval.
      loaded.checkedAt = this.now();
      logger.warn('AV definitions refresh failed, keeping the current set', {
        errorName: error instanceof Error ? error.name : 'unknown',
        daily: loaded.manifest.daily,
      });
      return { manifest: loaded.manifest, changed: false };
    }
  }

  private async sync(previous: Loaded | undefined): Promise<DefinitionsState> {
    const { s3, bucket, dbDir } = this.options;
    let manifestBody: string;
    let manifestEtag: string | undefined;
    try {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: MANIFEST_KEY }));
      manifestBody = (await object.Body?.transformToString('utf8')) ?? '';
      manifestEtag = object.ETag;
    } catch (error) {
      if (isNotFound(error))
        throw new DefinitionsMissingError('manifest.json is absent', { cause: error });
      throw error;
    }
    const manifest = DefinitionsManifestSchema.safeParse(safeJson(manifestBody));
    if (!manifest.success) throw new DefinitionsMissingError('manifest.json is invalid');

    const remote = await this.listDatabases();
    const names = [...remote.keys()];
    for (const required of REQUIRED_DATABASES) {
      if (!names.some((name) => name.startsWith(`${required}.`))) {
        throw new DefinitionsMissingError(`database ${required} is absent`);
      }
    }

    await mkdir(dbDir, { recursive: true });
    const local = new Set(await readdir(dbDir));
    let changed = previous === undefined;
    for (const [name, etag] of remote) {
      if (local.has(name) && previous?.files.get(name) === etag && etag !== undefined) continue;
      await this.download(`${DB_PREFIX}${name}`, path.join(dbDir, name));
      changed = true;
    }
    // Databases removed from the bucket (e.g. daily.cvd replaced by daily.cld) must not stay loaded.
    for (const name of local) {
      if (DB_FILE_PATTERN.test(name) && !remote.has(name)) {
        await rm(path.join(dbDir, name), { force: true });
        changed = true;
      }
    }

    this.loaded = { manifest: manifest.data, manifestEtag, files: remote, checkedAt: this.now() };
    logger.info('AV definitions ready', {
      daily: manifest.data.daily,
      engine: manifest.data.version,
      changed,
    });
    return { manifest: manifest.data, changed };
  }

  private async listDatabases(): Promise<Map<string, string | undefined>> {
    const files = new Map<string, string | undefined>();
    let token: string | undefined;
    do {
      const page: ListObjectsV2CommandOutput = await this.options.s3.send(
        new ListObjectsV2Command({
          Bucket: this.options.bucket,
          Prefix: DB_PREFIX,
          ...(token === undefined ? {} : { ContinuationToken: token }),
        }),
      );
      for (const object of page.Contents ?? []) {
        const name = object.Key?.slice(DB_PREFIX.length) ?? '';
        if (DB_FILE_PATTERN.test(name)) files.set(name, object.ETag);
      }
      token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
    } while (token !== undefined);
    return files;
  }

  /** Streams one database to `<file>.part`, then renames it (clamd never sees a partial file). */
  private async download(key: string, file: string): Promise<void> {
    const object = await this.options.s3.send(
      new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
    );
    if (!(object.Body instanceof Readable)) throw new Error(`unexpected body type for ${key}`);
    const partial = `${file}.part`;
    try {
      await pipeline(object.Body, createWriteStream(partial));
      await rename(partial, file);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Container-wide definitions store. `AV_DEFINITIONS_BUCKET` is set by the CDK construct (T036). */
export const definitions: DefinitionsStore = new DefinitionsStore({
  s3,
  bucket: process.env.AV_DEFINITIONS_BUCKET ?? '',
  dbDir: process.env.CLAMAV_DB_DIR ?? '/tmp/clamav',
});
