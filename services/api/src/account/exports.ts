// Export routes (spec CL-09, data-model.md 2.5) [US-010] [FR-020] [FR-021] [FR-022] [NFR-010] [NFR-011] [NFR-014]:
//   POST /v1/me/exports, GET /v1/me/exports, GET /v1/me/exports/{exportId}, GET /v1/me/exports/{exportId}/download.
// Every key is built from the caller's `sub`: a foreign or unknown id is simply absent (404). Exports stay
// available in limited mode (`allowPendingAcceptances`, CL-02). The archive is built by `export-worker.ts`.
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  ExportIdSchema,
  type ExportDownload,
  type ExportJob,
} from '@truffe-pet-health/shared/api/account';
import { ACCOUNT_CONSTANTS } from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  ATTR,
  SK_PREFIX,
  gsi2,
  TTL_SECONDS,
  isExpired,
  keys,
  ttlFrom,
} from '@truffe-pet-health/shared/model/keys';
import { z } from 'zod';
import { s3PresignGet } from './export-s3.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ExportExpiredError, ExportNotReadyError, NotFoundError } from '../platform/errors.ts';
import { errorResponse, json, ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import { ulid } from 'ulid';

const PENDING_TTL_SECONDS = 8 * 86_400;

/** Event of the async invoke of `export-worker` (validated by the worker). */
export interface ExportWorkerEvent {
  sub: string;
  exportId: string;
}

export type InvokeWorker = (event: ExportWorkerEvent) => Promise<void>;
export interface PresignInput {
  bucket: 'exports';
  key: string;
  /** `truffe-export-<yyyy-mm-dd>.zip`, sent as `ResponseContentDisposition: attachment`. */
  filename: string;
  expiresInSeconds: number;
}
export type PresignGet = (input: PresignInput) => Promise<string>;

export interface ExportDeps {
  now: () => Date;
  newId: (at: Date) => string;
  invokeWorker: InvokeWorker;
  presignGet: PresignGet;
}

let lambdaClient: LambdaClient | undefined;

/** Default: `InvocationType: Event` (async, 2 retries and the SQS on-failure destination are configured in CDK). */
const defaultInvokeWorker: InvokeWorker = async (event) => {
  const FunctionName = process.env.EXPORT_WORKER_FUNCTION_NAME;
  if (!FunctionName) throw new Error('Missing environment variable EXPORT_WORKER_FUNCTION_NAME');
  lambdaClient ??= new LambdaClient({});
  await lambdaClient.send(
    new InvokeCommand({
      FunctionName,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify(event)),
    }),
  );
};

const defaults: ExportDeps = {
  now: () => new Date(),
  newId: (at) => ulid(at.getTime()),
  invokeWorker: defaultInvokeWorker,
  presignGet: s3PresignGet,
};
let overrides: Partial<ExportDeps> = {};

/** Tests only. */
export const setExportDeps = (deps: Partial<ExportDeps>): void => {
  overrides = deps;
};
const dep = (): ExportDeps => ({ ...defaults, ...overrides });

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : 'UnknownError';

interface DataExportItem {
  SK: string;
  status: ExportJob['status'];
  requestedAt: string;
  readyAt?: string | null;
  availableUntil?: string | null;
  s3Key?: string;
  sizeBytes?: number | null;
  expiresAt?: number;
}

const exportIdOf = (item: { SK: string }): string => item.SK.slice(SK_PREFIX.dataExport.length);

/** Projects the stored item on the contract (`ExportJob`): null and internal attributes are dropped. */
export const toExportJob = (item: DataExportItem): ExportJob => ({
  exportId: exportIdOf(item),
  status: item.status,
  requestedAt: item.requestedAt,
  ...(item.readyAt ? { readyAt: item.readyAt } : {}),
  ...(item.availableUntil ? { availableUntil: item.availableUntil } : {}),
  ...(typeof item.sizeBytes === 'number' ? { sizeBytes: item.sizeBytes } : {}),
});

const readExport = async (sub: string, exportId: string): Promise<DataExportItem> => {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.dataExport(sub, exportId),
      ConsistentRead: true,
    }),
  );
  const item = out.Item as DataExportItem | undefined;
  // TTL deletion is lazy: an expired item is absent.
  if (item === undefined || isExpired(item.expiresAt, dep().now())) throw new NotFoundError();
  return item;
};

/**
 * `error.Item` of a ConditionalCheckFailedException is in DynamoDB wire format (`{ lastRequestedAt: { S } }`), not
 * unmarshalled by the DocumentClient. Accepts both shapes; returns null when absent or unparseable.
 */
export const lastRequestedAtOf = (item: unknown): number | null => {
  if (typeof item !== 'object' || item === null) return null;
  const raw = (item as { lastRequestedAt?: unknown }).lastRequestedAt;
  const value = typeof raw === 'object' && raw !== null ? (raw as { S?: unknown }).S : raw;
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

export type RequestExportResult =
  | { accepted: true; job: ExportJob }
  | { accepted: false; retryAt: string; retryAfterSeconds: number };

/** CL-09 steps 1-4: gate (conditional put), `EXPORT#` item, async worker invoke, audit. */
export async function requestExport(
  sub: string,
  correlationId: string | undefined,
): Promise<RequestExportResult> {
  const { now, newId, invokeWorker } = dep();
  const client = getDocClient();
  const TableName = mainTableName();
  const at = now();
  const nowIso = at.toISOString();
  const windowStart = new Date(
    at.getTime() - ACCOUNT_CONSTANTS.exportGateHours * 3_600_000,
  ).toISOString();

  try {
    await client.send(
      new PutCommand({
        TableName,
        Item: {
          ...keys.exportGate(sub),
          [ATTR.ENTITY_TYPE]: 'ExportGate',
          lastRequestedAt: nowIso,
          [ATTR.TTL]: ttlFrom(at, TTL_SECONDS.exportGate),
        },
        ConditionExpression: 'attribute_not_exists(PK) OR lastRequestedAt < :windowStart',
        ExpressionAttributeValues: { ':windowStart': windowStart },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (error) {
    if (errorName(error) !== 'ConditionalCheckFailedException') throw error;
    const parsed = lastRequestedAtOf((error as { Item?: unknown }).Item);
    const last = parsed ?? at.getTime();
    const retryAtMs = last + ACCOUNT_CONSTANTS.exportGateHours * 3_600_000;
    return {
      accepted: false,
      retryAt: new Date(retryAtMs).toISOString(),
      retryAfterSeconds: Math.max(1, Math.ceil((retryAtMs - at.getTime()) / 1000)),
    };
  }

  const exportId = newId(at);
  const releaseGate = async (): Promise<void> => {
    try {
      await client.send(new DeleteCommand({ TableName, Key: keys.exportGate(sub) }));
    } catch (releaseError) {
      logger.error('export gate release failed', { exportId, errorName: errorName(releaseError) });
    }
  };
  try {
    await client.send(
      new PutCommand({
        TableName,
        Item: {
          ...keys.dataExport(sub, exportId),
          ...gsi2.exportPending(nowIso, exportId),
          [ATTR.ENTITY_TYPE]: 'DataExport',
          status: 'pending',
          requestedAt: nowIso,
          availableUntil: null,
          [ATTR.TTL]: ttlFrom(at, PENDING_TTL_SECONDS),
          [ATTR.VERSION]: 1,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  } catch (error) {
    // No export item exists: the 24 h gate must not keep the user out (m5).
    logger.error('export item write failed', { exportId, errorName: errorName(error) });
    await releaseGate();
    throw error;
  }

  try {
    await invokeWorker({ sub, exportId });
  } catch (error) {
    // The request did not start: fail the item and release the gate so the user can retry (CL-09).
    logger.error('export worker invoke failed', { exportId, errorName: errorName(error) });
    // The gate release is independent of the item update (either may fail on its own).
    await Promise.allSettled([
      client.send(
        new UpdateCommand({
          TableName,
          Key: keys.dataExport(sub, exportId),
          UpdateExpression:
            'SET #status = :failed, failureCode = :code, #u = :now ADD #v :one REMOVE #g1, #g2',
          ConditionExpression: '#status = :pending',
          ExpressionAttributeNames: {
            '#status': 'status',
            '#u': ATTR.UPDATED_AT,
            '#v': ATTR.VERSION,
            '#g1': ATTR.GSI2PK,
            '#g2': ATTR.GSI2SK,
          },
          ExpressionAttributeValues: {
            ':failed': 'failed',
            ':pending': 'pending',
            ':code': 'invoke',
            ':now': nowIso,
            ':one': 1,
          },
        }),
      ),
      releaseGate(),
    ]);
    throw error;
  }

  await writeAudit({
    action: AuditAction.EXPORT_REQUESTED,
    actorId: sub,
    targetType: 'export',
    targetId: exportId,
    correlationId: correlationId ?? exportId,
  });
  return { accepted: true, job: { exportId, status: 'pending', requestedAt: nowIso } };
}

/** At most 7 exports, newest first (ULID order), expired items filtered. */
export async function listExports(sub: string): Promise<ExportJob[]> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :p)',
      ExpressionAttributeNames: { '#pk': ATTR.PK, '#sk': ATTR.SK },
      ExpressionAttributeValues: { ':pk': keys.exportGate(sub).PK, ':p': SK_PREFIX.dataExport },
      ScanIndexForward: false,
      Limit: ACCOUNT_CONSTANTS.exportListMax,
      ConsistentRead: true,
    }),
  );
  const now = dep().now();
  return ((out.Items ?? []) as DataExportItem[])
    .filter((item) => !isExpired(item.expiresAt, now))
    .map(toExportJob);
}

export async function getExport(sub: string, exportId: string): Promise<ExportJob> {
  return toExportJob(await readExport(sub, exportId));
}

/** `ready` and `now < availableUntil` only; clears `PROFILE.exportReady`, records `downloadedAt`, audits. */
export async function downloadExport(
  sub: string,
  exportId: string,
  correlationId: string | undefined,
): Promise<ExportDownload> {
  const item = await readExport(sub, exportId);
  if (item.status !== 'ready' || !item.s3Key || !item.availableUntil)
    throw new ExportNotReadyError();
  const { now, presignGet } = dep();
  const at = now();
  if (Date.parse(item.availableUntil) <= at.getTime()) throw new ExportExpiredError();

  if (!item.s3Key.startsWith(`exports/${sub}/`)) {
    logger.error('ExportKeyMismatch', { event: 'ExportKeyMismatch', exportId });
    throw new NotFoundError();
  }
  const expiresInSeconds = ACCOUNT_CONSTANTS.exportDownloadUrlSeconds;
  const url = await presignGet({
    bucket: 'exports',
    key: item.s3Key,
    filename: `truffe-export-${at.toISOString().slice(0, 10)}.zip`,
    expiresInSeconds,
  });

  const client = getDocClient();
  const TableName = mainTableName();
  const nowIso = at.toISOString();
  await client.send(
    new UpdateCommand({
      TableName,
      Key: keys.dataExport(sub, exportId),
      UpdateExpression: 'SET downloadedAt = :now, #u = :now',
      ExpressionAttributeNames: { '#u': ATTR.UPDATED_AT },
      ExpressionAttributeValues: { ':now': nowIso },
    }),
  );
  try {
    await client.send(
      new UpdateCommand({
        TableName,
        Key: keys.userProfile(sub),
        UpdateExpression: 'REMOVE exportReady',
        ConditionExpression: 'exportReady.exportId = :id',
        ExpressionAttributeValues: { ':id': exportId },
      }),
    );
  } catch (error) {
    // Another export is the "ready" one, or the notice is already cleared: nothing to do.
    if (errorName(error) !== 'ConditionalCheckFailedException') throw error;
  }
  await writeAudit({
    action: AuditAction.EXPORT_DOWNLOADED,
    actorId: sub,
    targetType: 'export',
    targetId: exportId,
    correlationId: correlationId ?? exportId,
  });
  return { url, expiresAt: new Date(at.getTime() + expiresInSeconds * 1000).toISOString() };
}

const ExportPathSchema = z.strictObject({ exportId: ExportIdSchema });
type ExportPath = z.infer<typeof ExportPathSchema>;

export const postExport = route(
  { allowPendingAcceptances: true },
  async ({ auth, correlationId }) => {
    const result = await requestExport(auth.sub, correlationId);
    if (result.accepted) return json(202, result.job, { correlationId });
    return errorResponse(
      429,
      {
        code: 'RATE_LIMITED',
        message: 'errors.exportLimit',
        details: { retryAfter: result.retryAfterSeconds, retryAt: result.retryAt },
      },
      { correlationId, headers: { 'retry-after': String(result.retryAfterSeconds) } },
    );
  },
);

export const getExports = route(
  { allowPendingAcceptances: true },
  async ({ auth, correlationId }) => ok({ items: await listExports(auth.sub) }, { correlationId }),
);

export const getExportById = route<ExportPath>(
  { allowPendingAcceptances: true, schemas: { path: ExportPathSchema } },
  async ({ auth, path, correlationId }) =>
    ok(await getExport(auth.sub, path.exportId), { correlationId }),
);

export const getExportDownload = route<ExportPath>(
  { allowPendingAcceptances: true, schemas: { path: ExportPathSchema } },
  async ({ auth, path, correlationId }) =>
    ok(await downloadExport(auth.sub, path.exportId, correlationId), { correlationId }),
);
