// AV scan handler [PLT-05] [PFR-009] [PFR-012] [NFR-012] [NFR-029] (ADR-0009 §3-5, data-model §2.1).
// SQS (batch size 1, `reportBatchItemFailures`) → S3 `ObjectCreated` notification → skip objects that
// already carry `scan-status` → definitions on disk (throws when missing: no tag, retried) → clamd
// INSTREAM of the S3 body → tags `scan-status`/`scan-engine`/`scan-db` → `ScanCompleted` → metrics.
// A clamd `ERROR` or any other failure leaves the object untagged and reports the message as failed
// (SQS retry, then DLQ). Object keys are never logged in clear (`keyHash` only).
import { Readable } from 'node:stream';
import { setTimeout as sleepFor } from 'node:timers/promises';
import type { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { Metrics } from '@aws-lambda-powertools/metrics';
import { AV_MAX_OBJECT_BYTES, SELFTEST_PREFIX } from '@truffe-pet-health/shared/events/av-metrics';
import {
  DOCUMENTS_BUCKET_PATTERN,
  SCANNED_KEY_PATTERN,
  ScanStatus,
  isEncryptedSignature,
  type ScanCompletedDetail,
} from '@truffe-pet-health/shared/events/scan-completed';
import type { Context, SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import { z } from 'zod';
import {
  clamd as defaultClamd,
  verdictToScanStatus,
  type ClamdClient,
  type ClamdVerdict,
} from './clamd-client.ts';
import { eventBridge as defaultEventBridge, s3 as defaultS3 } from './clients.ts';
import {
  dbVersionOf,
  definitions as defaultDefinitions,
  definitionsAgeHours,
  type DefinitionsStore,
} from './definitions.ts';
import { AvErrorCode, AvScannerError, InvalidScanEventError } from './errors.ts';
import { publishScanCompleted } from './events.ts';
import { logger, objectLogRef } from './logger.ts';
import {
  flushMetrics,
  metrics as defaultMetrics,
  recordDefinitionsAge,
  recordScan,
} from './metrics.ts';
import { readScanTags, writeScanTags, type ObjectRef } from './tags.ts';

/** S3 sends this once when the notification configuration is created: nothing to scan. */
export const S3_TEST_EVENT = 's3:TestEvent';

const S3TestEventSchema = z.object({ Event: z.literal(S3_TEST_EVENT) });

const S3NotificationSchema = z.object({
  Records: z
    .array(
      z.object({
        eventName: z.string(),
        responseElements: z.object({ 'x-amz-request-id': z.string().optional() }).optional(),
        s3: z.object({
          bucket: z.object({ name: z.string().min(1) }),
          object: z.object({
            key: z.string().min(1),
            versionId: z.string().min(1).optional(),
          }),
        }),
      }),
    )
    .min(1),
});

type S3NotificationRecord = z.infer<typeof S3NotificationSchema>['Records'][number];

export interface ScanHandlerDeps {
  readonly clamd: Pick<ClamdClient, 'start' | 'reload' | 'version' | 'scan'>;
  readonly definitions: Pick<DefinitionsStore, 'ensure'>;
  readonly s3: S3Client;
  readonly eventBridge: EventBridgeClient;
  readonly metrics: Metrics;
  /** `APP_ENV` (`dev` | `prod`), read per invocation. */
  readonly env: () => string | undefined;
  readonly now: () => number;
  /** Delay between two `VERSION` polls after a reload (tests inject a no-op). */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** After a RELOAD, `VERSION` is polled for at most 60 x 500 ms = 30 s (CR-18). */
export const RELOAD_POLL_INTERVAL_MS = 500;
export const RELOAD_POLL_ATTEMPTS = 60;

export type ScanOutcome =
  | {
      readonly outcome: 'ignored';
      readonly reason: 'test-event' | 'not-object-created' | 'out-of-scope';
    }
  | { readonly outcome: 'skipped' }
  | { readonly outcome: 'scanned'; readonly status: ScanStatus };

export type ScanHandler = (event: SQSEvent, context?: Context) => Promise<SQSBatchResponse>;

/** S3 notification keys are URL-encoded with `+` for spaces. */
export function decodeS3Key(key: string): string {
  return decodeURIComponent(key.replaceAll('+', ' '));
}

/** Body of one SQS message: an S3 test event, or the records of an S3 notification. */
export function parseS3Message(body: string): 'test-event' | S3NotificationRecord[] {
  let json: unknown;
  try {
    json = JSON.parse(body) as unknown;
  } catch {
    throw new InvalidScanEventError(['(body)']);
  }
  if (S3TestEventSchema.safeParse(json).success) return 'test-event';
  const parsed = S3NotificationSchema.safeParse(json);
  if (!parsed.success) {
    throw new InvalidScanEventError([
      ...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(root)')),
    ]);
  }
  return parsed.data.Records;
}

function errorFields(error: unknown): Record<string, string> {
  if (error instanceof AvScannerError) return { errorName: error.name, errorCode: error.code };
  if (error instanceof Error) return { errorName: error.name };
  return { errorName: 'unknown' };
}

export function createScanHandler(deps: ScanHandlerDeps): ScanHandler {
  let clamdStarted = false;

  async function scanObject(ref: ObjectRef, env: string): Promise<ScanOutcome> {
    // Spread: Powertools wants a plain attributes object (the interface has no index signature).
    const logRef = { ...objectLogRef(ref) };
    if (!SCANNED_KEY_PATTERN.test(ref.key)) {
      logger.warn('AV scan ignored: key outside the scanned prefixes', logRef);
      return { outcome: 'ignored', reason: 'out-of-scope' };
    }
    // The detail must name a documents bucket of this env (CF-1): fail before tagging anything.
    if (DOCUMENTS_BUCKET_PATTERN.exec(ref.bucket)?.[1] !== env) {
      throw new InvalidScanEventError(['bucket']);
    }

    const existing = await readScanTags(ref, deps.s3);
    if (existing.hasScanStatus) {
      logger.info('AV scan skipped: object already has scan-status', logRef);
      return { outcome: 'skipped' };
    }

    // Throws DefinitionsMissingError when no set exists yet: no tag, the message is retried.
    const state = await deps.definitions.ensure();
    const wasStarted = clamdStarted;
    await deps.clamd.start();
    clamdStarted = true;
    const reloaded = state.changed && wasStarted;
    if (reloaded) await deps.clamd.reload();
    recordDefinitionsAge(definitionsAgeHours(state.manifest, deps.now()), deps.metrics);
    const expectedDb = dbVersionOf(state.manifest);
    let version = await deps.clamd.version();
    // RELOAD answers at once and reloads asynchronously: wait until VERSION names the new database.
    let attempts = 0;
    while (reloaded && version.dbVersion !== expectedDb && attempts < RELOAD_POLL_ATTEMPTS) {
      attempts += 1;
      await (deps.sleep ?? sleepFor)(RELOAD_POLL_INTERVAL_MS);
      version = await deps.clamd.version();
    }
    if (reloaded && version.dbVersion !== expectedDb) {
      // Tag what clamd actually loaded, not what the manifest announces (N-03).
      logger.warn('AV scan: clamd still reports another database after RELOAD', {
        expectedDbVersion: expectedDb,
        clamdDbVersion: version.dbVersion ?? 'unknown',
        attempts,
      });
    }
    const engine = version.engine;
    const dbVersion = version.dbVersion ?? expectedDb;

    const startedAt = deps.now();
    const object = await deps.s3.send(
      new GetObjectCommand({
        Bucket: ref.bucket,
        Key: ref.key,
        ...(ref.versionId === undefined ? {} : { VersionId: ref.versionId }),
      }),
    );
    const body = object.Body;
    if (!(body instanceof Readable)) throw new Error('unexpected S3 body type');
    let verdict: ClamdVerdict;
    try {
      if ((object.ContentLength ?? 0) > AV_MAX_OBJECT_BYTES) {
        // clamd would answer `size limit exceeded` on every retry: tag `error`, no redelivery (CR-03).
        verdict = { result: 'FOUND', signature: 'Heuristics.Limits.ExceededObjectSize' };
        logger.warn('AV scan skipped: object above the clamd size limit', {
          ...logRef,
          errorCode: AvErrorCode.OBJECT_TOO_LARGE,
          contentLength: object.ContentLength,
        });
      } else {
        // Throws ClamdError on `ERROR`, timeout or socket failure: no tag, the message is retried.
        verdict = await deps.clamd.scan(body);
      }
    } finally {
      // Releases the keep-alive HTTP socket when clamd stopped reading early (no-op once consumed).
      body.destroy();
    }
    const status = verdictToScanStatus(verdict);

    await writeScanTags(ref, { status, engine, dbVersion }, existing.tagSet, deps.s3);

    const detail: ScanCompletedDetail = {
      env: env as ScanCompletedDetail['env'],
      bucket: ref.bucket,
      key: ref.key,
      ...(ref.versionId === undefined ? {} : { versionId: ref.versionId }),
      status,
      ...(verdict.result === 'FOUND' ? { signature: verdict.signature } : {}),
      engine,
      dbVersion,
      scannedAt: new Date(deps.now()).toISOString(),
    };
    await publishScanCompleted(detail, deps.eventBridge);
    // Self-test objects must not trip the infected alarm: separate metric, same log line (CR-04).
    // R-17: an encrypted file (password-protected PDF) is rejected but is not an infection: no metric at all (owner cost
    // rule: no new custom metric), so it never counts toward `av-infected-detected`. The warn log below keeps it visible.
    if (!(verdict.result === 'FOUND' && isEncryptedSignature(verdict.signature))) {
      recordScan(status, deps.now() - startedAt, deps.metrics, ref.key.startsWith(SELFTEST_PREFIX));
    }

    const summary = {
      ...logRef,
      status,
      ...(verdict.result === 'FOUND' ? { signature: verdict.signature } : {}),
      engine,
      dbVersion,
    };
    if (status === ScanStatus.CLEAN) logger.info('AV scan completed', summary);
    else logger.warn('AV scan completed', summary);
    return { outcome: 'scanned', status };
  }

  async function processRecord(record: SQSRecord): Promise<ScanOutcome[]> {
    const parsed = parseS3Message(record.body);
    if (parsed === 'test-event') {
      logger.info('AV scan ignored: S3 test event');
      return [{ outcome: 'ignored', reason: 'test-event' }];
    }
    const env = deps.env() ?? '';
    const outcomes: ScanOutcome[] = [];
    for (const s3Record of parsed) {
      // Correlation id of the background job = S3 request id of the upload (NFR-029).
      logger.setCorrelationId(s3Record.responseElements?.['x-amz-request-id'] ?? record.messageId);
      if (!s3Record.eventName.startsWith('ObjectCreated:')) {
        logger.info('AV scan ignored: not an ObjectCreated event', {
          eventName: s3Record.eventName,
        });
        outcomes.push({ outcome: 'ignored', reason: 'not-object-created' });
        continue;
      }
      const { versionId } = s3Record.s3.object;
      outcomes.push(
        await scanObject(
          {
            bucket: s3Record.s3.bucket.name,
            key: decodeS3Key(s3Record.s3.object.key),
            ...(versionId === undefined ? {} : { versionId }),
          },
          env,
        ),
      );
    }
    return outcomes;
  }

  return async (event, context) => {
    if (context !== undefined) logger.addContext(context);
    const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];
    try {
      for (const record of event.Records) {
        logger.resetKeys();
        logger.setCorrelationId(record.messageId);
        try {
          await processRecord(record);
        } catch (error) {
          logger.error('AV scan failed, message will be retried', {
            messageId: record.messageId,
            receiveCount: record.attributes.ApproximateReceiveCount,
            ...errorFields(error),
          });
          batchItemFailures.push({ itemIdentifier: record.messageId });
        }
      }
    } finally {
      logger.resetKeys();
      flushMetrics(deps.metrics);
    }
    return { batchItemFailures };
  };
}

/** Lambda entry point of the scanner image (`scan-handler.handler`). */
export const handler: ScanHandler = createScanHandler({
  clamd: defaultClamd,
  definitions: defaultDefinitions,
  s3: defaultS3,
  eventBridge: defaultEventBridge,
  metrics: defaultMetrics,
  env: () => process.env.APP_ENV,
  now: Date.now,
});
