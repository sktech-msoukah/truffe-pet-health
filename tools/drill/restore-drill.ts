/**
 * Restore drill (011 T043, LA-07, CL-21, NFR-007). DEV ONLY.
 *
 * DynamoDB: CreateBackup of the dev main table -> RestoreTableFromBackup into a temporary
 * table (PAY_PER_REQUEST) -> compare item counts and sampled item checksums -> delete the
 * restored table and the backup (always, in `finally`).
 * S3: put / delete / restore one test object under `drill/` in the dev documents bucket,
 * then remove every version of it (always, in `finally`).
 *
 * Only hashes are printed. No item value is ever logged.
 * Usage: npx tsx tools/drill/restore-drill.ts --confirm [--region eu-west-1]
 */
import { createHash } from 'node:crypto';

import {
  CreateBackupCommand,
  DeleteBackupCommand,
  DeleteTableCommand,
  DescribeBackupCommand,
  DescribeTableCommand,
  DynamoDBClient,
  RestoreTableFromBackupCommand,
  ScanCommand,
  type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

export const EXPECTED_ACCOUNT = '704031302855';
export const EXPECTED_REGION = 'eu-west-1';
export const SOURCE_TABLE = 'truffe-pet-health-dev-main';
export const DOCUMENTS_BUCKET = `truffe-pet-health-dev-documents-${EXPECTED_ACCOUNT}`;
export const MAX_WAIT_MS = 30 * 60 * 1000;
export const SAMPLE_SIZE = 12;

export class GuardError extends Error {}

/** Refuses anything that is not the dev main table, the dev bucket, or a dev drill table. */
export function assertDevName(name: string, what: string): void {
  if (!name.includes('-dev-')) throw new GuardError(`${what} "${name}" does not contain "-dev-"`);
  if (name.includes('-prod-')) throw new GuardError(`${what} "${name}" is a prod resource`);
}

export function drillTableName(now: Date): string {
  const ts = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `truffe-pet-health-dev-restore-drill-${ts}`;
}

export function assertGuards(opts: {
  confirm: boolean;
  region: string;
  table: string;
  bucket: string;
  target: string;
}): void {
  if (!opts.confirm) throw new GuardError('refused: pass --confirm to run the drill');
  if (opts.region !== EXPECTED_REGION) throw new GuardError(`region must be ${EXPECTED_REGION}`);
  if (opts.table !== SOURCE_TABLE) throw new GuardError(`source table must be ${SOURCE_TABLE}`);
  assertDevName(opts.table, 'table');
  assertDevName(opts.bucket, 'bucket');
  assertDevName(opts.target, 'target table');
  if (!opts.target.includes('-dev-restore-drill-'))
    throw new GuardError('target must be a dev restore-drill table');
}

export function hashItem(item: Record<string, AttributeValue>): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon);
    if (v instanceof Uint8Array) return { B: Buffer.from(v).toString('base64') };
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => [k, canon(x)]),
      );
    }
    return v;
  };
  return createHash('sha256')
    .update(JSON.stringify(canon(item)))
    .digest('hex');
}

export interface Deps {
  ddb: DynamoDBClient;
  s3: S3Client;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

export interface DrillResult {
  ok: boolean;
  timingsMs: Record<string, number>;
  counts: { source: number; restored: number };
  samples: { key: string; sourceHash: string; restoredHash: string; match: boolean }[];
  s3: { deleteRestore: boolean; versionRestore: boolean };
  cleanup: { tableDeleted: boolean; backupDeleted: boolean; s3Cleaned: boolean };
  errors: string[];
}

async function waitFor(
  deps: Deps,
  what: string,
  check: () => Promise<boolean>,
  intervalMs = 10_000,
): Promise<number> {
  const start = deps.now();
  for (;;) {
    if (await check()) return deps.now() - start;
    if (deps.now() - start >= MAX_WAIT_MS) throw new Error(`timeout (30 min) waiting for ${what}`);
    await deps.sleep(intervalMs);
  }
}

async function scanAll(deps: Deps, table: string, keysOnly: boolean) {
  const out: Record<string, AttributeValue>[] = [];
  let count = 0;
  let key: Record<string, AttributeValue> | undefined;
  do {
    const r = await deps.ddb.send(
      new ScanCommand({
        TableName: table,
        ConsistentRead: true,
        ...(keysOnly
          ? { ProjectionExpression: '#p, #s', ExpressionAttributeNames: { '#p': 'PK', '#s': 'SK' } }
          : {}),
        ...(key ? { ExclusiveStartKey: key } : {}),
      }),
    );
    count += r.Count ?? 0;
    if (keysOnly) out.push(...(r.Items ?? []));
    key = r.LastEvaluatedKey;
  } while (key);
  return { count, items: out };
}

const keyId = (k: Record<string, AttributeValue>) => `${k['PK']?.S ?? ''}|${k['SK']?.S ?? ''}`;
const safeLabel = (k: Record<string, AttributeValue>) => {
  // Key family only (prefix before '#'), never the identifier part.
  const fam = (k['PK']?.S ?? '?').split('#')[0];
  return `${fam}#…/${(k['SK']?.S ?? '?').split('#')[0]}`;
};

/** PROFILE and META first (CL-21), then an evenly spread fill up to SAMPLE_SIZE. */
export function pickSample(
  keys: Record<string, AttributeValue>[],
): Record<string, AttributeValue>[] {
  const sorted = [...keys].sort((a, b) => (keyId(a) < keyId(b) ? -1 : 1));
  const picked: Record<string, AttributeValue>[] = [];
  for (const sk of ['PROFILE', 'META']) {
    const f = sorted.find((k) => k['SK']?.S === sk && !picked.includes(k));
    if (f) picked.push(f);
  }
  const rest = sorted.filter((k) => !picked.includes(k));
  const need = Math.min(SAMPLE_SIZE - picked.length, rest.length);
  for (let i = 0; i < need; i++) picked.push(rest[Math.floor((i * rest.length) / need)]!);
  return picked;
}

async function s3Drill(deps: Deps, key: string, r: DrillResult): Promise<void> {
  const bucket = DOCUMENTS_BUCKET;
  const body = async (versionId?: string) => {
    const g = await deps.s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(versionId ? { VersionId: versionId } : {}),
      }),
    );
    return (await g.Body?.transformToString()) ?? '';
  };
  const v1 = await deps.s3.send(
    new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'drill-v1', ContentType: 'text/plain' }),
  );
  if (!v1.VersionId) throw new Error('documents bucket is not versioned');
  // delete -> delete marker -> remove marker -> object back
  const del = await deps.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  if (!del.DeleteMarker || !del.VersionId) throw new Error('delete did not create a delete marker');
  await deps.s3.send(
    new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: del.VersionId }),
  );
  r.s3.deleteRestore = (await body()) === 'drill-v1';
  // overwrite, then copy the noncurrent version over the current one
  await deps.s3.send(
    new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'drill-v2', ContentType: 'text/plain' }),
  );
  await deps.s3.send(
    new CopyObjectCommand({
      Bucket: bucket,
      Key: key,
      CopySource: `${bucket}/${key}?versionId=${v1.VersionId}`,
    }),
  );
  r.s3.versionRestore = (await body()) === 'drill-v1';
}

async function s3Cleanup(deps: Deps, key: string): Promise<boolean> {
  if (!key.startsWith('drill/')) throw new GuardError('s3 key must be under drill/');
  const l = await deps.s3.send(
    new ListObjectVersionsCommand({ Bucket: DOCUMENTS_BUCKET, Prefix: key }),
  );
  const all = [...(l.Versions ?? []), ...(l.DeleteMarkers ?? [])].filter((v) => v.Key === key);
  for (const v of all) {
    await deps.s3.send(
      new DeleteObjectCommand({ Bucket: DOCUMENTS_BUCKET, Key: key, VersionId: v.VersionId! }),
    );
  }
  const after = await deps.s3.send(
    new ListObjectVersionsCommand({ Bucket: DOCUMENTS_BUCKET, Prefix: key }),
  );
  return ![...(after.Versions ?? []), ...(after.DeleteMarkers ?? [])].some((v) => v.Key === key);
}

export async function runDrill(
  deps: Deps,
  opts: { confirm: boolean; region: string },
): Promise<DrillResult> {
  const startedAt = new Date(deps.now());
  const target = drillTableName(startedAt);
  assertGuards({
    confirm: opts.confirm,
    region: opts.region,
    table: SOURCE_TABLE,
    bucket: DOCUMENTS_BUCKET,
    target,
  });
  const s3Key = `drill/restore-drill-${target.split('-').pop()}.txt`;

  const r: DrillResult = {
    ok: false,
    timingsMs: {},
    counts: { source: 0, restored: 0 },
    samples: [],
    s3: { deleteRestore: false, versionRestore: false },
    cleanup: { tableDeleted: false, backupDeleted: false, s3Cleaned: false },
    errors: [],
  };
  let backupArn: string | undefined;
  let tableCreated = false;
  const t = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    const s = deps.now();
    try {
      return await fn();
    } finally {
      r.timingsMs[label] = deps.now() - s;
      deps.log(`${label}: ${r.timingsMs[label]} ms`);
    }
  };

  try {
    const src = await deps.ddb.send(new DescribeTableCommand({ TableName: SOURCE_TABLE }));
    const arn = src.Table?.TableArn ?? '';
    if (!arn.includes(`:${EXPECTED_REGION}:${EXPECTED_ACCOUNT}:table/${SOURCE_TABLE}`)) {
      throw new GuardError('source table ARN is not in the expected account/region');
    }

    await t('createBackup', async () => {
      const b = await deps.ddb.send(
        new CreateBackupCommand({
          TableName: SOURCE_TABLE,
          BackupName: `${SOURCE_TABLE}-restore-drill-${target.split('-').pop()}`,
        }),
      );
      backupArn = b.BackupDetails?.BackupArn;
      if (!backupArn) throw new Error('no backup ARN returned');
      await waitFor(deps, 'backup AVAILABLE', async () => {
        const d = await deps.ddb.send(new DescribeBackupCommand({ BackupArn: backupArn! }));
        return d.BackupDescription?.BackupDetails?.BackupStatus === 'AVAILABLE';
      });
    });
    const backupAvailableAt = deps.now();

    await t('restoreToActive', async () => {
      tableCreated = true;
      await deps.ddb.send(
        new RestoreTableFromBackupCommand({
          TargetTableName: target,
          BackupArn: backupArn!,
          BillingModeOverride: 'PAY_PER_REQUEST',
        }),
      );
      await waitFor(deps, 'restored table ACTIVE', async () => {
        const d = await deps.ddb.send(new DescribeTableCommand({ TableName: target }));
        return d.Table?.TableStatus === 'ACTIVE';
      });
    });
    r.timingsMs['backupToActive'] = deps.now() - backupAvailableAt;

    await t('compare', async () => {
      const [s, d] = await Promise.all([
        scanAll(deps, SOURCE_TABLE, true),
        scanAll(deps, target, true),
      ]);
      r.counts = { source: s.count, restored: d.count };
      const { GetItemCommand } = await import('@aws-sdk/client-dynamodb');
      for (const k of pickSample(s.items)) {
        const key = { PK: k['PK']!, SK: k['SK']! };
        const [a, b] = await Promise.all([
          deps.ddb.send(
            new GetItemCommand({ TableName: SOURCE_TABLE, Key: key, ConsistentRead: true }),
          ),
          deps.ddb.send(new GetItemCommand({ TableName: target, Key: key, ConsistentRead: true })),
        ]);
        const sh = a.Item ? hashItem(a.Item) : 'absent';
        const rh = b.Item ? hashItem(b.Item) : 'absent';
        r.samples.push({
          key: safeLabel(k),
          sourceHash: sh.slice(0, 16),
          restoredHash: rh.slice(0, 16),
          match: sh === rh && sh !== 'absent',
        });
      }
    });

    await t('s3Drill', () => s3Drill(deps, s3Key, r));

    // the source may take writes while the drill runs (live dev): count drift is reported, not fatal
    r.ok =
      r.samples.length > 0 &&
      r.samples.every((x) => x.match) &&
      r.s3.deleteRestore &&
      r.s3.versionRestore;
  } catch (e) {
    r.errors.push(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  } finally {
    // Cleanup runs in every case. Each step is independent.
    await t('cleanup', async () => {
      if (tableCreated) {
        try {
          assertDevName(target, 'cleanup table');
          await deps.ddb.send(new DeleteTableCommand({ TableName: target }));
          await waitFor(deps, 'restored table deleted', async () => {
            try {
              await deps.ddb.send(new DescribeTableCommand({ TableName: target }));
              return false;
            } catch (e) {
              return (e as Error).name === 'ResourceNotFoundException';
            }
          });
          r.cleanup.tableDeleted = true;
        } catch (e) {
          r.errors.push(`cleanup table: ${(e as Error).message}`);
        }
      } else r.cleanup.tableDeleted = true;
      if (backupArn) {
        try {
          await deps.ddb.send(new DeleteBackupCommand({ BackupArn: backupArn }));
          r.cleanup.backupDeleted = true;
        } catch (e) {
          r.errors.push(`cleanup backup: ${(e as Error).message}`);
        }
      } else r.cleanup.backupDeleted = true;
      try {
        r.cleanup.s3Cleaned = await s3Cleanup(deps, s3Key);
      } catch (e) {
        r.errors.push(`cleanup s3: ${(e as Error).message}`);
      }
    });
  }
  if (!r.cleanup.tableDeleted || !r.cleanup.backupDeleted || !r.cleanup.s3Cleaned) r.ok = false;
  return r;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const confirm = args.includes('--confirm');
  const ri = args.indexOf('--region');
  const region = ri >= 0 ? (args[ri + 1] ?? '') : EXPECTED_REGION;
  const deps: Deps = {
    ddb: new DynamoDBClient({ region }),
    s3: new S3Client({ region }),
    now: () => Date.now(),
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    log: (l) => console.log(l),
  };
  try {
    const r = await runDrill(deps, { confirm, region });
    console.log(JSON.stringify(r, null, 2));
    process.exitCode = r.ok ? 0 : 1;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}

if (process.argv[1] && /restore-drill\.ts$/.test(process.argv[1].replace(/\\/g, '/'))) void main();
