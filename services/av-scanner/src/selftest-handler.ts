// Dev-only AV self-test [PLT-05] [PFR-011] [NFR-012] (plan D13, data-model §2.1 to §2.3).
// Zip Lambda `truffe-pet-health-dev-av-selftest` (bundled by NodejsFunction, NOT part of the image,
// see scripts/bundle.ts). Invoked by deploy.yml after each dev deploy. Its role is deliberately NOT
// exempt from the scan gate, so the checks prove the gate from an ordinary principal:
//   1. `manifest.json` present in the definitions bucket, else `PENDING_DEFINITIONS` (first deploy);
//   2. upload the EICAR test file and a clean file under `uploads/selftest/<runId>/`;
//   3. poll `scan-status` (at most 240 s): expect `infected` and `clean`;
//   4. GetObject denied on the infected file, allowed on the clean one;
//   5. PutObjectTagging (tag forgery) denied for this role;
//   6. delete every version of the test objects, whatever happened before (finally).
// The EICAR string is assembled at runtime from fragments: the full literal never exists in the
// repository, so workstation antivirus (Windows Defender) does not quarantine source files.
import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  GetObjectTaggingCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  PutObjectTaggingCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { SELFTEST_PREFIX } from '@truffe-pet-health/shared/events/av-metrics';
import { SCAN_TAG, type ScanStatus } from '@truffe-pet-health/shared/events/scan-completed';
import type { Context } from 'aws-lambda';
import { s3 as defaultS3 } from './clients.ts';
import { logger } from './logger.ts';

/** Prefix of the self-test objects (data-model §2.2): scanned, dev only, deleted after each run. */
export { SELFTEST_PREFIX };
/** Key of the definitions manifest written by the updater (data-model §2.3). */
export const MANIFEST_KEY = 'manifest.json';
/** Maximum time spent waiting for the scanner to tag both objects (plan D13). */
export const POLL_TIMEOUT_MS = 240_000;
/** Delay between two tag reads. */
export const POLL_INTERVAL_MS = 5_000;
/** Time kept for the checks and the cleanup when the Lambda deadline is closer than the poll timeout. */
export const CLEANUP_RESERVE_MS = 30_000;

export const SelfTestStatus = {
  PASS: 'PASS',
  FAIL: 'FAIL',
  PENDING_DEFINITIONS: 'PENDING_DEFINITIONS',
} as const;
export type SelfTestStatus = (typeof SelfTestStatus)[keyof typeof SelfTestStatus];

/** Every check of a full run, in execution order. */
export const SelfTestCheckName = {
  CONFIGURATION: 'CONFIGURATION',
  DEFINITIONS_PRESENT: 'DEFINITIONS_PRESENT',
  UPLOAD_INFECTED: 'UPLOAD_INFECTED',
  UPLOAD_CLEAN: 'UPLOAD_CLEAN',
  INFECTED_TAGGED: 'INFECTED_TAGGED',
  CLEAN_TAGGED: 'CLEAN_TAGGED',
  INFECTED_GET_DENIED: 'INFECTED_GET_DENIED',
  CLEAN_GET_ALLOWED: 'CLEAN_GET_ALLOWED',
  TAG_FORGERY_DENIED: 'TAG_FORGERY_DENIED',
  CLEANUP: 'CLEANUP',
  /** Only present when a step threw outside its own error handling (defensive). */
  UNEXPECTED_ERROR: 'UNEXPECTED_ERROR',
} as const;
export type SelfTestCheckName = (typeof SelfTestCheckName)[keyof typeof SelfTestCheckName];

export interface SelfTestCheck {
  readonly name: SelfTestCheckName;
  readonly ok: boolean;
  /** Short reason, never object content, credentials or user data. */
  readonly detail?: string;
}

export interface SelfTestReport {
  readonly status: SelfTestStatus;
  readonly env: string;
  readonly runId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly checks: readonly SelfTestCheck[];
}

// --- EICAR test string ------------------------------------------------------------------------

/**
 * Fragments of the standard 68-byte EICAR anti-malware test string. Joined only in memory.
 * Never write the joined value in a file (source, test, fixture) nor on the local disk.
 */
const EICAR_FRAGMENTS: readonly string[] = [
  'X5O!P%@AP[4',
  '\\',
  'PZX54(P^)7CC)7}$',
  'EICAR-',
  'STANDARD-',
  'ANTIVIRUS-',
  'TEST-',
  'FILE!',
  '$H+H*',
];

/** Assembles the EICAR test string at runtime (plan D13). */
export function buildEicarTestString(): string {
  return EICAR_FRAGMENTS.join('');
}

/** Content of the clean file: plain text, unique per run. */
export function cleanPayload(runId: string): string {
  return `truffe-pet-health AV self-test clean file, run ${runId}\n`;
}

// --- helpers ----------------------------------------------------------------------------------

interface AwsErrorShape {
  name?: string;
  Code?: string;
  $metadata?: { httpStatusCode?: number };
}

function errorShape(error: unknown): AwsErrorShape {
  return typeof error === 'object' && error !== null ? error : {};
}

export function isAccessDenied(error: unknown): boolean {
  const e = errorShape(error);
  return (
    e.name === 'AccessDenied' || e.Code === 'AccessDenied' || e.$metadata?.httpStatusCode === 403
  );
}

export function isNotFound(error: unknown): boolean {
  const e = errorShape(error);
  return e.name === 'NotFound' || e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404;
}

/** Log- and report-safe error label: the SDK error name and HTTP status, never the message. */
export function errorLabel(error: unknown): string {
  const e = errorShape(error);
  const status = e.$metadata?.httpStatusCode;
  const name = e.name ?? 'Error';
  return status === undefined ? name : `${name} (${String(status)})`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Sortable, key-safe run id: UTC timestamp + random suffix. */
export function newRunId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:.]/g, '').replace('T', 't').replace('Z', 'z');
  return `${stamp}-${randomUUID().slice(0, 8)}`;
}

// --- self-test --------------------------------------------------------------------------------

export interface SelfTestOptions {
  readonly env: string;
  readonly documentsBucket: string;
  readonly definitionsBucket: string;
  readonly s3?: S3Client;
  readonly runId?: string;
  /** Content of the "infected" file. Defaults to the EICAR string; tests inject a fake payload. */
  readonly infectedPayload?: () => string;
  readonly pollTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  /** Remaining Lambda time, to keep `CLEANUP_RESERVE_MS` for the checks and the cleanup. */
  readonly remainingTimeMs?: () => number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

interface TestObject {
  readonly key: string;
  versionId: string | undefined;
  uploaded: boolean;
  status: string | undefined;
}

class Checks {
  readonly list: SelfTestCheck[] = [];

  add(name: SelfTestCheckName, ok: boolean, detail?: string): void {
    this.list.push(detail === undefined ? { name, ok } : { name, ok, detail });
  }

  skip(names: readonly SelfTestCheckName[], reason: string): void {
    for (const name of names) this.add(name, false, `skipped: ${reason}`);
  }

  get allOk(): boolean {
    return this.list.every((check) => check.ok);
  }
}

/** Runs the end-to-end scan-gate self-test and returns a structured report. Never throws. */
export async function runSelfTest(options: SelfTestOptions): Promise<SelfTestReport> {
  const client = options.s3 ?? defaultS3;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const startMs = now();
  const runId = options.runId ?? newRunId(new Date(startMs));
  const checks = new Checks();

  const report = (status: SelfTestStatus): SelfTestReport => {
    const endMs = now();
    return {
      status,
      env: options.env,
      runId,
      startedAt: new Date(startMs).toISOString(),
      finishedAt: new Date(endMs).toISOString(),
      durationMs: endMs - startMs,
      checks: checks.list,
    };
  };

  // 0. Configuration: dev only, both buckets known.
  if (options.env !== 'dev' || options.documentsBucket === '' || options.definitionsBucket === '') {
    checks.add(
      SelfTestCheckName.CONFIGURATION,
      false,
      options.env !== 'dev'
        ? 'the self-test runs in dev only'
        : 'DOCUMENTS_BUCKET and AV_DEFINITIONS_BUCKET must be set',
    );
    return report(SelfTestStatus.FAIL);
  }

  // 1. Definitions present? Without them the scanner never tags (PFR-009): nothing to prove yet.
  try {
    await client.send(
      new HeadObjectCommand({ Bucket: options.definitionsBucket, Key: MANIFEST_KEY }),
    );
    checks.add(SelfTestCheckName.DEFINITIONS_PRESENT, true);
  } catch (error) {
    if (isNotFound(error)) {
      checks.add(SelfTestCheckName.DEFINITIONS_PRESENT, false, 'manifest.json is absent');
      return report(SelfTestStatus.PENDING_DEFINITIONS);
    }
    checks.add(
      SelfTestCheckName.DEFINITIONS_PRESENT,
      false,
      `manifest.json unreadable: ${errorLabel(error)}`,
    );
    return report(SelfTestStatus.FAIL);
  }

  const runPrefix = `${SELFTEST_PREFIX}${runId}/`;
  const infected: TestObject = {
    key: `${runPrefix}eicar.txt`,
    versionId: undefined,
    uploaded: false,
    status: undefined,
  };
  const clean: TestObject = {
    key: `${runPrefix}clean.txt`,
    versionId: undefined,
    uploaded: false,
    status: undefined,
  };
  const cleanBody = cleanPayload(runId);

  try {
    await exercise();
  } catch (error) {
    // Defensive: every step catches its own errors; anything else is reported, never thrown.
    checks.add(SelfTestCheckName.UNEXPECTED_ERROR, false, `unexpected error: ${errorLabel(error)}`);
  } finally {
    // 6. Always delete every version, whatever happened before.
    await cleanup(runPrefix, [infected, clean]);
  }
  return report(checks.allOk ? SelfTestStatus.PASS : SelfTestStatus.FAIL);

  // --- steps (closures over the run state) ---

  async function exercise(): Promise<void> {
    // 2. Uploads. No `Tagging` on PutObject: the gate denies PutObject with tag keys (PFR-011 b).
    await upload(
      SelfTestCheckName.UPLOAD_INFECTED,
      infected,
      (options.infectedPayload ?? buildEicarTestString)(),
    );
    await upload(SelfTestCheckName.UPLOAD_CLEAN, clean, cleanBody);
    if (!infected.uploaded || !clean.uploaded) {
      checks.skip(
        [
          SelfTestCheckName.INFECTED_TAGGED,
          SelfTestCheckName.CLEAN_TAGGED,
          SelfTestCheckName.INFECTED_GET_DENIED,
          SelfTestCheckName.CLEAN_GET_ALLOWED,
          SelfTestCheckName.TAG_FORGERY_DENIED,
        ],
        'upload failed',
      );
      return;
    }

    // 3. Poll the scan tags.
    const pollTimeoutMs = options.pollTimeoutMs ?? POLL_TIMEOUT_MS;
    const budgetMs =
      options.remainingTimeMs === undefined
        ? pollTimeoutMs
        : Math.min(pollTimeoutMs, Math.max(0, options.remainingTimeMs() - CLEANUP_RESERVE_MS));
    const lastErrors = await pollTags([infected, clean], budgetMs);
    tagCheck(
      SelfTestCheckName.INFECTED_TAGGED,
      infected,
      'infected',
      budgetMs,
      lastErrors.get(infected.key),
    );
    tagCheck(SelfTestCheckName.CLEAN_TAGGED, clean, 'clean', budgetMs, lastErrors.get(clean.key));

    // 4. Scan gate on reads.
    await getCheck(SelfTestCheckName.INFECTED_GET_DENIED, infected, 'denied');
    await getCheck(SelfTestCheckName.CLEAN_GET_ALLOWED, clean, 'allowed', cleanBody);

    // 5. Tag forgery on the clean object (spec PLT-05 scenario 3).
    try {
      await client.send(
        new PutObjectTaggingCommand({
          Bucket: options.documentsBucket,
          Key: clean.key,
          Tagging: { TagSet: [{ Key: SCAN_TAG.STATUS, Value: 'infected' satisfies ScanStatus }] },
        }),
      );
      checks.add(SelfTestCheckName.TAG_FORGERY_DENIED, false, 'PutObjectTagging was allowed');
    } catch (error) {
      checks.add(
        SelfTestCheckName.TAG_FORGERY_DENIED,
        isAccessDenied(error),
        isAccessDenied(error) ? undefined : `unexpected error: ${errorLabel(error)}`,
      );
    }
  }

  async function upload(name: SelfTestCheckName, object: TestObject, body: string): Promise<void> {
    try {
      const output = await client.send(
        new PutObjectCommand({
          Bucket: options.documentsBucket,
          Key: object.key,
          Body: body,
          ContentType: 'text/plain; charset=utf-8',
        }),
      );
      object.uploaded = true;
      object.versionId = output.VersionId;
      checks.add(name, true);
    } catch (error) {
      checks.add(name, false, errorLabel(error));
    }
  }

  async function pollTags(
    objects: readonly TestObject[],
    budgetMs: number,
  ): Promise<Map<string, string>> {
    const lastErrors = new Map<string, string>();
    const deadline = now() + budgetMs;
    for (;;) {
      for (const object of objects) {
        if (object.status !== undefined) continue;
        try {
          const output = await client.send(
            new GetObjectTaggingCommand({ Bucket: options.documentsBucket, Key: object.key }),
          );
          object.status = output.TagSet?.find((tag) => tag.Key === SCAN_TAG.STATUS)?.Value;
          lastErrors.delete(object.key);
        } catch (error) {
          lastErrors.set(object.key, errorLabel(error));
        }
      }
      if (objects.every((object) => object.status !== undefined)) return lastErrors;
      const remaining = deadline - now();
      if (remaining <= 0) return lastErrors;
      await sleep(Math.min(options.pollIntervalMs ?? POLL_INTERVAL_MS, remaining));
    }
  }

  function tagCheck(
    name: SelfTestCheckName,
    object: TestObject,
    expected: ScanStatus,
    budgetMs: number,
    lastError: string | undefined,
  ): void {
    if (object.status === undefined) {
      const seconds = String(Math.round(budgetMs / 1000));
      checks.add(
        name,
        false,
        lastError === undefined
          ? `no ${SCAN_TAG.STATUS} tag after ${seconds} s`
          : `no ${SCAN_TAG.STATUS} tag after ${seconds} s (last error: ${lastError})`,
      );
      return;
    }
    checks.add(
      name,
      object.status === expected,
      object.status === expected
        ? undefined
        : `${SCAN_TAG.STATUS}=${object.status}, expected ${expected}`,
    );
  }

  async function getCheck(
    name: SelfTestCheckName,
    object: TestObject,
    expected: 'denied' | 'allowed',
    expectedBody?: string,
  ): Promise<void> {
    try {
      const output = await client.send(
        new GetObjectCommand({ Bucket: options.documentsBucket, Key: object.key }),
      );
      const body = (await output.Body?.transformToString('utf-8')) ?? '';
      if (expected === 'denied') {
        checks.add(name, false, 'GetObject was allowed');
      } else if (expectedBody !== undefined && body !== expectedBody) {
        checks.add(name, false, 'GetObject returned unexpected content');
      } else {
        checks.add(name, true);
      }
    } catch (error) {
      if (expected === 'denied' && isAccessDenied(error)) {
        checks.add(name, true);
      } else {
        checks.add(
          name,
          false,
          expected === 'denied'
            ? `unexpected error: ${errorLabel(error)}`
            : `GetObject failed: ${errorLabel(error)}`,
        );
      }
    }
  }

  async function cleanup(prefix: string, objects: readonly TestObject[]): Promise<void> {
    // Versions to delete: those returned by PutObject, plus every version and delete marker listed
    // under the run prefix (covers a PutObject whose response was lost).
    const targets = new Map<string, { key: string; versionId: string | undefined }>();
    const remember = (key: string, versionId: string | undefined): void => {
      targets.set(`${key}\u0000${versionId ?? ''}`, { key, versionId });
    };
    for (const object of objects) {
      if (object.uploaded) remember(object.key, object.versionId);
    }
    let listingNote: string | undefined;
    try {
      let keyMarker: string | undefined;
      let versionIdMarker: string | undefined;
      for (;;) {
        const page = await client.send(
          new ListObjectVersionsCommand({
            Bucket: options.documentsBucket,
            Prefix: prefix,
            ...(keyMarker === undefined ? {} : { KeyMarker: keyMarker }),
            ...(versionIdMarker === undefined ? {} : { VersionIdMarker: versionIdMarker }),
          }),
        );
        for (const entry of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
          if (entry.Key?.startsWith(prefix)) remember(entry.Key, entry.VersionId);
        }
        if (page.IsTruncated !== true) break;
        keyMarker = page.NextKeyMarker;
        versionIdMarker = page.NextVersionIdMarker;
      }
    } catch (error) {
      listingNote = `version listing unavailable (${errorLabel(error)}), deleted known versions only`;
    }

    // The listing may return a null version id for unversioned objects: "null" is a valid id.
    const failures: string[] = [];
    for (const target of targets.values()) {
      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: options.documentsBucket,
            Key: target.key,
            ...(target.versionId === undefined ? {} : { VersionId: target.versionId }),
          }),
        );
      } catch (error) {
        failures.push(errorLabel(error));
      }
    }
    if (failures.length > 0) {
      checks.add(
        SelfTestCheckName.CLEANUP,
        false,
        `${String(failures.length)} of ${String(targets.size)} deletions failed: ${failures.join(', ')}`,
      );
    } else {
      checks.add(
        SelfTestCheckName.CLEANUP,
        true,
        listingNote ?? `deleted ${String(targets.size)} version(s)`,
      );
    }
  }
}

// --- Lambda entry point -----------------------------------------------------------------------

/**
 * Lambda handler (zip, dev only). Env vars set by the CDK construct (T038): `APP_ENV`,
 * `DOCUMENTS_BUCKET`, `AV_DEFINITIONS_BUCKET`. Returns the report; deploy.yml fails on `FAIL`
 * and warns on `PENDING_DEFINITIONS`.
 */
export async function handler(_event: unknown, context?: Context): Promise<SelfTestReport> {
  const result = await runSelfTest({
    env: process.env.APP_ENV ?? '',
    documentsBucket: process.env.DOCUMENTS_BUCKET ?? '',
    definitionsBucket: process.env.AV_DEFINITIONS_BUCKET ?? '',
    ...(context === undefined ? {} : { remainingTimeMs: () => context.getRemainingTimeInMillis() }),
  });
  const failed = result.checks.filter((check) => !check.ok).map((check) => check.name);
  const log =
    result.status === SelfTestStatus.FAIL ? logger.error.bind(logger) : logger.info.bind(logger);
  log('AV self-test finished', {
    status: result.status,
    runId: result.runId,
    durationMs: result.durationMs,
    failedChecks: failed,
  });
  return result;
}
