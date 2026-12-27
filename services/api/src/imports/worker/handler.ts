// `import-worker` entry point (ADR-0019, D2 to D5) [US-044] [US-045] [US-046] [FR-126] [FR-127] [FR-128] [FR-133] [NFR-003]
// [NFR-008] [NFR-029]. Asynchronous invoke (`InvocationType: 'Event'`, retried by Lambda, `imports-failed` on failure).
// One run: claim (lease) -> pages not yet checkpointed, 3 at a time, each retried -> spend `ADD` -> either a continuation
// (fewer than 90 s left, at most 3) or finalise (aggregate, proposals, status, quota) -> notification. Never calls Bedrock
// from a test: the extractor is the registry's (`fake` in dev and tests, `amazon-bedrock` when pinned). Logs: ids,
// statuses, counts, tokens, costs and durations only (CL-32).
import type { Context } from 'aws-lambda';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { IMPORT_LIMITS } from '@truffe-pet-health/shared/imports/limits';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { logger } from '../../platform/logger.ts';
import { PROCESSORS, type PageExtractor, type Processor } from '../ai/extractor.ts';
import { registerBedrockExtractor } from '../ai/bedrock.ts';
import { getExtractor, registerExtractors } from '../ai/registry.ts';
import { monthOf } from '../ai/spend.ts';
import { claimImport, MAX_CONTINUATIONS, type ClaimedRun } from './claim.ts';
import {
  allowedModelsFromEnv,
  extractPages,
  pageConcurrencyFromEnv,
  planPages,
  s3PageReader,
  spendGuardFromEnv,
  totalPages,
  type ExtractDeps,
} from './extract.ts';
import { finaliseFailed, finaliseRun, type FinishSummary } from './finalise.ts';
import { notifyImportFinished, type NotifyDeps } from './notify.ts';
import { addSpend, queryPageResults, releaseForContinuation } from '../repository.ts';
import { invokeImportWorker } from '../trigger.ts';

// Explicit registrations at module load (the bundles are `sideEffects: false`, check-bundles asserts the marker
// `imports.extractors-registered`, the value `registerExtractors()` returns).
export const IMPORT_WORKER_MARKER: string = registerExtractors();
registerBedrockExtractor();

/** Files still `uploading` this long after submit are failed `upload_missing` (CL-04). */
export const UPLOAD_GRACE_MS = 10 * 60_000;

export interface WorkerDeps {
  now: () => Date;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Replaces the registry extractor (tests). */
  extractor?: PageExtractor;
  readPage?: ExtractDeps['readPage'];
  remainingMs?: () => number;
  notify?: NotifyDeps;
  env?: NodeJS.ProcessEnv;
}
let deps: WorkerDeps = { now: () => new Date() };
/** Tests only; call without an argument to restore the defaults. */
export const setWorkerDeps = (next?: Partial<WorkerDeps>): void => {
  deps = { now: () => new Date(), ...next };
};

export type WorkerResult =
  | { outcome: 'not_claimed'; reason: string }
  | { outcome: 'stopped'; reason: 'lost' | 'discarded' }
  | { outcome: 'continued'; continuation: number }
  | { outcome: 'finalised'; status: FinishSummary['outcome'] };

type LambdaContext = Pick<Partial<Context>, 'awsRequestId' | 'getRemainingTimeInMillis'>;

const isProcessor = (value: unknown): value is Processor =>
  typeof value === 'string' && (PROCESSORS as readonly string[]).includes(value);

/** Marks files still `uploading`/`checking` past the grace period as failed `upload_missing` (also in memory). */
async function failStaleUploads(run: ClaimedRun, now: Date): Promise<void> {
  const submitted = Date.parse(String(run.meta.submittedAt));
  if (!Number.isFinite(submitted) || now.getTime() - submitted < UPLOAD_GRACE_MS) return;
  for (const file of run.files) {
    if (file.status !== 'uploading' && file.status !== 'checking') continue;
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.importFile(run.importId, String(file.SK).replace(/^FILE#/, '')),
        UpdateExpression: 'SET #status = :failed, #reason = :reason',
        ConditionExpression: 'attribute_exists(PK) AND #status IN (:uploading, :checking)',
        ExpressionAttributeNames: { '#status': 'status', '#reason': 'reason' },
        ExpressionAttributeValues: {
          ':failed': 'failed',
          ':reason': 'upload_missing',
          ':uploading': 'uploading',
          ':checking': 'checking',
        },
      }),
    ).catch((error: unknown) => {
      if ((error as { name?: string }).name !== 'ConditionalCheckFailedException') throw error;
    });
    file.status = 'failed';
    file.reason = 'upload_missing';
  }
}

async function invokeContinuation(importId: string, continuation: number): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await invokeImportWorker({ importId, continuation });
      return true;
    } catch {
      if (attempt < 3) await (deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(200 * attempt);
    }
  }
  return false;
}

async function recordRunSpend(
  run: ClaimedRun,
  summary: { billedPages: number; costMicroUsd: number },
  now: Date,
): Promise<void> {
  if (summary.billedPages <= 0) return;
  await addSpend({
    month: monthOf(now.getTime()),
    modelId: String(run.meta.modelId),
    costMicroUsd: summary.costMicroUsd,
    pagesBilled: summary.billedPages,
    now,
  });
}

async function finish(run: ClaimedRun, summary: FinishSummary, started: number): Promise<WorkerResult> {
  const now = deps.now();
  if (summary.outcome === 'ready_for_review' || summary.outcome === 'partially_completed' || summary.outcome === 'failed') {
    await notifyImportFinished(
      {
        sub: run.sub,
        importId: run.importId,
        fileCount: Math.max(1, Math.min(run.files.length, IMPORT_LIMITS.maxFiles)),
        outcome: summary.outcome,
        reason: summary.reason,
        at: now,
      },
      deps.notify,
    );
  }
  logger.info('ImportFinished', {
    importId: run.importId,
    status: summary.outcome,
    ...(summary.reason !== undefined && { reason: summary.reason }),
    files: run.files.length,
    filesFailed: summary.filesFailed,
    pagesDone: summary.pagesDone,
    pagesFailed: summary.pagesFailed,
    proposals: summary.proposals,
    continuation: run.continuation,
    durationMs: Date.now() - started,
  });
  return { outcome: 'finalised', status: summary.outcome };
}

/** The Lambda handler. Errors that are not page failures are rethrown (neutral) so Lambda retries with the same request id. */
export async function handler(event: unknown, context?: LambdaContext): Promise<WorkerResult> {
  const started = Date.now();
  const env = deps.env ?? process.env;
  const requestId = context?.awsRequestId ?? crypto.randomUUID();
  const remainingMs = deps.remainingMs ?? (() => context?.getRemainingTimeInMillis?.() ?? 900_000);
  try {
    const claim = await claimImport(event, requestId, deps.now());
    if (claim.outcome !== 'claimed') {
      logger.info('ImportWorkerSkipped', { reason: claim.reason });
      return { outcome: 'not_claimed', reason: claim.reason };
    }
    const run = claim.run;
    logger.info('ImportWorkerStarted', { importId: run.importId, continuation: run.continuation });

    await failStaleUploads(run, deps.now());

    // R-12: the real page total across the prepared files is checked before any AI call.
    if (totalPages(run.files) > IMPORT_LIMITS.maxPagesTotal) {
      return finish(run, await finaliseFailed(run, 'too_many_pages', { now: deps.now }), started);
    }

    const processor = run.meta.processor;
    let extractor = deps.extractor;
    if (extractor === undefined) {
      try {
        if (!isProcessor(processor)) throw new Error('unknown processor');
        extractor = getExtractor(processor, env);
      } catch (error) {
        logger.error('ImportExtractorUnavailable', {
          importId: run.importId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        return finish(run, await finaliseFailed(run, 'all_files_failed', { now: deps.now }), started);
      }
    }

    const checkpoints = await queryPageResults(run.importId);
    const plan = planPages(run, checkpoints);
    const extractDeps: ExtractDeps = {
      extractor,
      readPage: deps.readPage ?? s3PageReader(),
      sleep: deps.sleep,
      random: deps.random,
      now: deps.now,
      remainingMs,
      allowedModels: allowedModelsFromEnv(env),
      spendGuardMicroUsd: spendGuardFromEnv(env),
      concurrency: pageConcurrencyFromEnv(env),
    };
    const summary = await extractPages(run, plan, extractDeps);
    await recordRunSpend(run, summary, deps.now());

    if (summary.stopped === 'lost' || summary.stopped === 'discarded') {
      logger.info('ImportWorkerStopped', { importId: run.importId, reason: summary.stopped });
      return { outcome: 'stopped', reason: summary.stopped };
    }
    if (summary.stopped === 'time' && run.continuation < MAX_CONTINUATIONS) {
      const next = run.continuation + 1;
      // Release the lease and bump the continuation BEFORE invoking, so a late retry of this run cannot claim (D4).
      if (!(await releaseForContinuation({ importId: run.importId, requestId, nextContinuation: next, now: deps.now() }))) {
        return { outcome: 'stopped', reason: 'lost' };
      }
      if (!(await invokeContinuation(run.importId, next))) {
        // The lease is released and the continuation counter moved on: the import goes stale (D20) and a retry recovers it.
        logger.error('ImportContinuationFailed', { importId: run.importId, continuation: next });
      } else {
        logger.info('ImportContinued', { importId: run.importId, continuation: next });
      }
      return { outcome: 'continued', continuation: next };
    }
    return finish(run, await finaliseRun(run, { now: deps.now }), started);
  } catch (error) {
    const e = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
    logger.error('ImportWorkerFailed', {
      errorName: typeof e.name === 'string' ? e.name : 'Error',
      ...(typeof e.$metadata?.httpStatusCode === 'number' && { httpStatusCode: e.$metadata.httpStatusCode }),
    });
    throw new Error('import worker failed');
  }
}

