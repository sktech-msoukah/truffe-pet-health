// Export worker (spec CL-09, data-model.md section 4) [US-010] [FR-020] [FR-021] [NFR-019] [NFR-029]:
// async-invoked by `POST /v1/me/exports` (2 retries, SQS on-failure destination). Failure throws so Lambda retries;
// the daily job marks a stuck `pending` export `failed`. Correlation id = exportId. No PII in logs.
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createHash } from 'node:crypto';
import { PassThrough, type Readable } from 'node:stream';
import { ExportIdSchema } from '@truffe-pet-health/shared/api/account';
import {
  EXPORT_ARCHIVE_SCHEMA_VERSION,
  EXPORT_STRIPPED_ATTRIBUTES,
  ExportArchiveSchema,
  type ExportArchive,
} from '@truffe-pet-health/shared/account/export-archive';
import { ACCOUNT_CONSTANTS } from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  ATTR,
  keys,
  ttlFrom,
  type EntityType,
  type Lang,
} from '@truffe-pet-health/shared/model/keys';
import { z } from 'zod';
import { cognitoClient } from '../identity/cognito.ts';
import { getMailer, type Mailer } from '../identity/mail/mailer.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { writeNotification } from '../notifications/write.ts';
import { emailDateTime } from './email-date.ts';
import { s3OpenFile, s3ZipWriter } from './export-s3.ts';
import { exportPlan, type ExportPlanEntry } from './registry.ts';

export const ExportWorkerEventSchema = z.strictObject({ sub: z.guid(), exportId: ExportIdSchema });
export type ExportWorkerEvent = z.infer<typeof ExportWorkerEventSchema>;
export type ExportWorkerOutcome = 'ready' | 'cancelled' | 'skipped';

/** Read budget of the walk (data-model 3, item 002-D). */
export const RCU_PER_SECOND = 5;
export const THROTTLE_RETRIES = 5;

/** Entities that are folded into `account`, `preferences` and `consents` instead of `entities`. */
const FOLDED_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(['UserProfile', 'ConsentRecord']);
const PREFERENCE_KEYS = ['displayName', 'language', 'timeZone', 'homeCountry', 'notify'] as const;

export interface ZipEntry {
  /** Path inside the archive. */
  name: string;
  data: Buffer | Readable;
}
export interface ZipTarget {
  bucket: 'exports';
  key: string;
}
/**
 * Streams the entries into a ZIP uploaded to `target`. MUST fully consume each entry before pulling the next
 * (the worker computes SHA-256 while a file streams and writes `data.json` last). Returns the object size.
 */
export type ZipWriter = (
  target: ZipTarget,
  entries: AsyncIterable<ZipEntry>,
) => Promise<{ sizeBytes: number }>;
export type OpenFile = (bucket: 'documents' | 'exports', key: string) => Promise<Readable>;

export interface ExportWorkerDeps {
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  zipWriter?: ZipWriter;
  openFile?: OpenFile;
  mailer?: Pick<Mailer, 'send'>;
  userPoolId?: () => string;
  appBaseUrl?: () => string;
}

type Item = Record<string, unknown>;

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : 'UnknownError';
const isConditionFailed = (error: unknown): boolean =>
  errorName(error) === 'ConditionalCheckFailedException';
const THROTTLE_ERRORS = new Set([
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
]);

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

export const README_TEXT = `Truffe - export of your data / export de vos données

FR
Cette archive contient les données de votre compte Truffe (article 20 du RGPD).
- data.json : votre compte, vos préférences, vos consentements et vos données (animaux, soins, rappels, voyages, notifications, ...).
- files/ : vos fichiers (photos, documents) avec leur empreinte SHA-256 listée dans data.json.
Les identifiants techniques internes ne sont pas inclus. L’archive reste disponible 7 jours dans l’application.

EN
This archive contains the data of your Truffe account (GDPR article 20).
- data.json: your account, preferences, consents and data (pets, health records, reminders, trips, notifications, ...).
- files/: your files (photos, documents); their SHA-256 hashes are listed in data.json.
Internal technical identifiers are not included. The archive stays available for 7 days in the app.
`;

const compareSetValues = (a: string | number, b: string | number): number =>
  typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));

/** Removes the internal attributes from an item (exported shape). */
export const stripInternal = (item: Item): Item => {
  const out: Item = {};
  const stripped: ReadonlySet<string> = new Set(EXPORT_STRIPPED_ATTRIBUTES);
  for (const [k, v] of Object.entries(item)) {
    if (stripped.has(k) || k.startsWith('GSI') || k.startsWith('LSI')) continue;
    // DynamoDB sets come back as JS Sets, which JSON.stringify writes as `{}` (DM-2): export sorted arrays.
    out[k] = v instanceof Set ? ([...v] as (string | number)[]).sort(compareSetValues) : v;
  }
  return out;
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Paced, throttle-retrying query over every page. */
async function queryAll(
  input: ConstructorParameters<typeof QueryCommand>[0],
  deps: Required<Pick<ExportWorkerDeps, 'sleep'>>,
): Promise<Item[]> {
  const client = getDocClient();
  const items: Item[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    let attempt = 0;
    for (;;) {
      try {
        const page = await client.send(
          new QueryCommand({
            ...input,
            ExclusiveStartKey: startKey,
            ReturnConsumedCapacity: 'TOTAL',
          }),
        );
        items.push(...((page.Items ?? []) as Item[]));
        startKey = page.LastEvaluatedKey;
        const consumed = page.ConsumedCapacity?.CapacityUnits ?? 0;
        if (startKey !== undefined && consumed > 0)
          await deps.sleep((consumed / RCU_PER_SECOND) * 1000);
        break;
      } catch (error) {
        if (!THROTTLE_ERRORS.has(errorName(error)) || attempt >= THROTTLE_RETRIES) throw error;
        attempt += 1;
        await deps.sleep(Math.min(200 * 2 ** attempt, 5000));
      }
    }
  } while (startKey !== undefined);
  return items;
}

const typeOf = (item: Item): EntityType | undefined =>
  item[ATTR.ENTITY_TYPE] as EntityType | undefined;

/** Registry walk (CL-09): user partition, then GSI1 -> pet and import partitions. `exported: true` only. */
export async function walkRegistry(
  sub: string,
  plan: readonly ExportPlanEntry[],
  deps: Required<Pick<ExportWorkerDeps, 'sleep'>>,
): Promise<Map<EntityType, Item[]>> {
  const TableName = mainTableName();
  const byType = new Map<EntityType, Item[]>(plan.map((p) => [p.entityType, []]));
  const location = new Map(plan.map((p) => [p.entityType, p.location]));
  const collect = (items: Item[], where: string): void => {
    for (const item of items) {
      const t = typeOf(item);
      if (t !== undefined && location.get(t) === where) byType.get(t)!.push(item);
    }
  };

  const userPk = keys.userProfile(sub).PK;
  collect(
    await queryAll(
      {
        TableName,
        KeyConditionExpression: '#pk = :pk',
        ExpressionAttributeNames: { '#pk': ATTR.PK },
        ExpressionAttributeValues: { ':pk': userPk },
        ConsistentRead: true,
      },
      deps,
    ),
    'user-partition',
  );

  const hits = await queryAll(
    {
      TableName,
      IndexName: 'GSI1',
      KeyConditionExpression: '#g = :pk',
      ExpressionAttributeNames: { '#g': ATTR.GSI1PK, '#pk': ATTR.PK },
      ExpressionAttributeValues: { ':pk': userPk },
      ProjectionExpression: '#pk',
    },
    deps,
  );
  const partitions = [...new Set(hits.map((h) => h[ATTR.PK] as string))];
  for (const [prefix, where] of [
    ['PET#', 'pet-partition'],
    ['IMPORT#', 'import-partition'],
  ] as const) {
    for (const partition of partitions.filter((p) => p.startsWith(prefix))) {
      const items = await queryAll(
        {
          TableName,
          KeyConditionExpression: '#pk = :pk',
          ExpressionAttributeNames: { '#pk': ATTR.PK },
          ExpressionAttributeValues: { ':pk': partition },
          ConsistentRead: true,
        },
        deps,
      );
      // 003 (CL-21): a pet whose deletion was requested is no longer part of the user's data.
      if (items.some((i) => typeOf(i) === 'Pet' && i.status === 'deleting')) continue;
      collect(items, where);
    }
  }
  return byType;
}

const consentsOf = (items: Item[]): ExportArchive['consents'] =>
  items.map((item) => {
    const [, docTypeFromSk] = String(item[ATTR.SK]).split('#');
    const out: Record<string, unknown> = {
      docType: item.docType ?? docTypeFromSk,
      seq: item.seq,
      acceptedAt: item.acceptedAt,
    };
    for (const k of ['versionLabel', 'lang', 'source']) if (item[k] !== undefined) out[k] = item[k];
    return out as ExportArchive['consents'][number];
  });

interface FileRef {
  entityType: string;
  id: string;
  path: string;
  bucket: 'documents' | 'exports';
  key: string;
}

/** Registered file sources (003 photos, 006 vault originals; none carries data in 002). */
const fileRefs = (plan: readonly ExportPlanEntry[], byType: Map<EntityType, Item[]>): FileRef[] => {
  const refs: FileRef[] = [];
  const seen = new Set<string>();
  for (const entry of plan) {
    if (entry.files === undefined) continue;
    for (const item of byType.get(entry.entityType) ?? []) {
      const key = item[entry.files.keyAttribute];
      if (typeof key !== 'string' || key === '') continue;
      const path = entry.files.archivePath(item);
      if (!path.startsWith('files/') || path.includes('..') || seen.has(path)) continue;
      seen.add(path);
      refs.push({
        entityType: entry.entityType,
        id:
          entry.location === 'pet-partition'
            ? String(item[ATTR.PK]).replace(/^PET#/, '')
            : (String(item[ATTR.SK]).split('#').pop() ?? ''),
        path,
        bucket: entry.files.bucket,
        key,
      });
    }
  }
  return refs;
};

/** Pass-through that hashes and counts the bytes of one file while it streams into the ZIP. */
const hashing = (
  source: Readable,
): { stream: Readable; result: () => { sizeBytes: number; sha256: string } } => {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const stream = new PassThrough();
  source.on('data', (chunk: Buffer) => {
    hash.update(chunk);
    sizeBytes += chunk.length;
  });
  source.on('error', (error) => stream.destroy(error));
  source.pipe(stream);
  return { stream, result: () => ({ sizeBytes, sha256: hash.digest('hex') }) };
};

async function readEmail(sub: string, userPoolId: string): Promise<string> {
  const out = await cognitoClient.send(
    new AdminGetUserCommand({ UserPoolId: userPoolId, Username: sub }),
  );
  return out.UserAttributes?.find((a) => a.Name === 'email')?.Value ?? '';
}

const cancelExport = async (sub: string, exportId: string, nowIso: string): Promise<void> => {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.dataExport(sub, exportId),
        UpdateExpression: 'SET #status = :cancelled, #u = :now ADD #v :one REMOVE #g1, #g2',
        ConditionExpression: '#status = :pending',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#u': ATTR.UPDATED_AT,
          '#v': ATTR.VERSION,
          '#g1': ATTR.GSI2PK,
          '#g2': ATTR.GSI2SK,
        },
        ExpressionAttributeValues: {
          ':cancelled': 'cancelled',
          ':pending': 'pending',
          ':now': nowIso,
          ':one': 1,
        },
      }),
    );
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
  }
};

export async function runExport(
  rawEvent: unknown,
  deps: ExportWorkerDeps = {},
): Promise<ExportWorkerOutcome> {
  const { sub, exportId } = ExportWorkerEventSchema.parse(rawEvent);
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? defaultSleep;
  const zipWriter = deps.zipWriter ?? s3ZipWriter;
  const openFile = deps.openFile ?? s3OpenFile;
  const client = getDocClient();
  const TableName = mainTableName();
  logger.appendKeys({ correlationId: exportId });

  const started = now();
  const startedIso = started.toISOString();
  const job = (
    await client.send(
      new GetCommand({ TableName, Key: keys.dataExport(sub, exportId), ConsistentRead: true }),
    )
  ).Item as { status?: string } | undefined;
  if (job?.status !== 'pending') {
    logger.info('export skipped', { exportId, status: job?.status ?? 'missing' });
    return 'skipped';
  }

  const profile = (
    await client.send(
      new GetCommand({ TableName, Key: keys.userProfile(sub), ConsistentRead: true }),
    )
  ).Item as Item | undefined;
  if (profile?.status !== 'active') {
    await cancelExport(sub, exportId, startedIso);
    logger.info('export cancelled: account not active', { exportId });
    return 'cancelled';
  }
  const language: Lang = profile.language === 'en' ? 'en' : 'fr';

  const plan = exportPlan();
  const byType = await walkRegistry(sub, plan, { sleep });
  const email = await readEmail(sub, (deps.userPoolId ?? (() => requireEnv('USER_POOL_ID')))());
  const refs = fileRefs(plan, byType);
  const files: ExportArchive['files'] = [];

  const entries = async function* (): AsyncGenerator<ZipEntry> {
    yield { name: 'README.txt', data: Buffer.from(README_TEXT, 'utf8') };
    for (const ref of refs) {
      let source: Readable;
      try {
        source = await openFile(ref.bucket, ref.key);
      } catch (error) {
        if (errorName(error) === 'NoSuchKey') {
          logger.warn('export file missing in storage, skipped', {
            entityType: ref.entityType,
            id: ref.id,
          });
          continue;
        }
        throw error;
      }
      const tap = hashing(source);
      yield { name: ref.path, data: tap.stream };
      files.push({ entityType: ref.entityType, id: ref.id, path: ref.path, ...tap.result() });
    }

    const entities: Record<string, Item[]> = {};
    for (const entry of plan) {
      if (FOLDED_TYPES.has(entry.entityType)) continue;
      // The storage key of a registered file is internal: the file travels under `files/` (CL-21).
      const fileKey = entry.files?.keyAttribute;
      entities[entry.entityType] = (byType.get(entry.entityType) ?? []).map((item) => {
        let out = stripInternal(item);
        // Metadata-only entities (007 `Import`, CL-33): keep the registered attributes, nothing else.
        const projection = entry.projection;
        if (projection !== undefined) {
          // CR-007-08: `PK` is internal and already stripped; the import id travels as `importId` (joins `origin.importId` of records).
          if (entry.entityType === 'Import' && typeof item.PK === 'string') {
            out = { ...out, importId: item.PK.replace(/^IMPORT#/, '') };
          }
          // 008 CL-24: the report id travels as `feedbackId`; `importRef` keeps `importId` and `field` only.
          if (entry.entityType === 'Feedback' && typeof item.SK === 'string') {
            out = { ...out, feedbackId: item.SK.replace(/^FEEDBACK#/, '') };
            const ref = out.importRef;
            if (typeof ref === 'object' && ref !== null) {
              const { importId, field } = ref as Item;
              out.importRef = {
                ...(importId !== undefined && { importId }),
                ...(field !== undefined && { field }),
              };
            }
          }
          out = Object.fromEntries(Object.entries(out).filter(([k]) => projection.includes(k)));
        }
        if (fileKey !== undefined) delete out[fileKey];
        return out;
      });
    }
    const preferences: Item = {};
    for (const k of PREFERENCE_KEYS) if (profile[k] !== undefined) preferences[k] = profile[k];
    const archive = ExportArchiveSchema.parse({
      schemaVersion: EXPORT_ARCHIVE_SCHEMA_VERSION,
      generatedAt: now().toISOString(),
      language,
      account: {
        userId: sub,
        email,
        createdAt: profile.createdAt,
        status: 'active',
        mfaEnabled: profile.mfaEnabled === true,
      },
      preferences,
      consents: consentsOf(byType.get('ConsentRecord') ?? []),
      entities,
      files,
    } satisfies Record<string, unknown>);
    yield { name: 'data.json', data: Buffer.from(JSON.stringify(archive, null, 2), 'utf8') };
  };

  const s3Key = `exports/${sub}/${exportId}.zip`;
  const { sizeBytes } = await zipWriter({ bucket: 'exports', key: s3Key }, entries());

  const readyAt = now();
  const readyIso = readyAt.toISOString();
  const available = new Date(
    readyAt.getTime() + ACCOUNT_CONSTANTS.exportAvailabilityDays * 86_400_000,
  );
  const availableUntil = available.toISOString();
  try {
    await client.send(
      new UpdateCommand({
        TableName,
        Key: keys.dataExport(sub, exportId),
        UpdateExpression:
          'SET #status = :ready, readyAt = :now, availableUntil = :until, sizeBytes = :size, s3Key = :key, #ttl = :ttl, #u = :now ADD #v :one REMOVE #g1, #g2',
        ConditionExpression: '#status = :pending',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#ttl': ATTR.TTL,
          '#u': ATTR.UPDATED_AT,
          '#v': ATTR.VERSION,
          '#g1': ATTR.GSI2PK,
          '#g2': ATTR.GSI2SK,
        },
        ExpressionAttributeValues: {
          ':ready': 'ready',
          ':pending': 'pending',
          ':now': readyIso,
          ':until': availableUntil,
          ':size': sizeBytes,
          ':key': s3Key,
          ':ttl': ttlFrom(available, 86_400),
          ':one': 1,
        },
      }),
    );
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
    // Cancelled by an account deletion while building: the object is removed by the purge / lifecycle.
    logger.info('export no longer pending, result discarded', { exportId });
    return 'cancelled';
  }

  try {
    await client.send(
      new UpdateCommand({
        TableName,
        Key: keys.userProfile(sub),
        UpdateExpression: 'SET exportReady = :ready',
        ConditionExpression: '#status = :active',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':ready': { exportId, availableUntil }, ':active': 'active' },
      }),
    );
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
  }

  // D12 / F-03: deterministic id from `readyAt` (written once by the conditional transition), counter in the same
  // transaction; a repeat is a no-op. The legacy 002 item (`NOTIF#<exportId>`, type `export-ready`) stays readable.
  await writeNotification({
    sub,
    type: 'export_ready',
    at: readyIso,
    dedupeKey: `export#${exportId}`,
    titleKey: 'notifications.export.ready',
    params: { exportId },
    link: `/app/settings/privacy?export=${exportId}`,
  });

  if (email !== '') {
    const base = (deps.appBaseUrl ?? (() => requireEnv('APP_BASE_URL')))();
    await (deps.mailer ?? getMailer()).send({
      to: email,
      template: 'exportReady',
      lang: language,
      params: {
        date: emailDateTime(available, language, profile.timeZone),
        url: `${base}/app/settings/privacy?export=${exportId}`,
      },
    });
  }

  await writeAudit(
    {
      action: AuditAction.EXPORT_READY,
      actorId: sub,
      targetType: 'export',
      targetId: exportId,
      correlationId: exportId,
    },
    { bestEffort: true },
  );
  logger.info('export ready', { exportId, sizeBytes, files: files.length });
  return 'ready';
}

/** Lambda entry point. Any error is rethrown so the async invoke retries (then the on-failure destination). */
export const handler = async (event: unknown): Promise<{ outcome: ExportWorkerOutcome }> => {
  try {
    return { outcome: await runExport(event) };
  } catch (error) {
    logger.error('export failed', { errorName: errorName(error) });
    throw error;
  }
};
