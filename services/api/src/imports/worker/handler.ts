// `import-worker` entry point (ADR-0019, D2 to D5) [US-044] [US-045] [US-046] [FR-126] [FR-127] [FR-128] [FR-133] [NFR-003]
// [NFR-008] [NFR-029]. Asynchronous invoke (`InvocationType: 'Event'`, retried by Lambda, `imports-failed` on failure).
// One run: claim (lease) -> pages not yet checkpointed, 3 at a time, each retried -> spend `ADD` -> either a continuation
// (fewer than 90 s left, at most 3) or finalise (aggregate, proposals, status, quota) -> notification. Never calls Bedrock
// from a test: the extractor is the registry's (`fake` in dev and tests, `amazon-bedrock` when pinned). Logs: ids,
// statuses, counts, tokens, costs and durations only (CL-32).
import type { Context } from 'aws-lambda';
import { IMPORT_LIMITS } from '@truffe-pet-health/shared/imports/limits';
import { logger } from '../../platform/logger.ts';
import { PROCESSORS, type PageExtractor, type Processor } from '../ai/extractor.ts';
import { registerBedrockExtractor } from '../ai/bedrock.ts';
import { getExtractor, registerExtractors } from '../ai/registry.ts';
import { readAiRuntimeConfig } from '../../ai-config/read.ts';
import { monthOf, recordSpend, recordSpendAndMark } from '../ai/spend.ts';
import { claimImport, MAX_CONTINUATIONS, WorkerEventSchema, type ClaimedRun } from './claim.ts';
import {
  allowedModelsFromEnv,
  ExtractRunFailure,
  extractPages,
  pageConcurrencyFromEnv,
  planPages,
  s3PageReader,
  spendGuardFromEnv,
  type ExtractDeps,
  type ExtractSummary,
} from './extract.ts';
import { exceedsPageLimit, finaliseFailed, finaliseRun, type FinishSummary } from './finalise.ts';
import { notifyImportFinished, type NotifyDeps } from './notify.ts';
import { queryPageResults, releaseForContinuation } from '../repository.ts';
import { invokeImportWorker } from '../trigger.ts';

// Explicit registrations at module load (the bundles are `sideEffects: false`, check-bundles asserts the marker
// `imports.extractors-registered`, the value `registerExtractors()` returns).
export const IMPORT_WORKER_MARKER: string = registerExtractors();
registerBedrockExtractor();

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

async function invokeContinuation(importId: string, continuation: number): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await invokeImportWorker({ importId, continuation });
      return true;
    } catch {
      if (attempt < 3)
        await (deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(200 * attempt);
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
  const spend = {
    month: monthOf(now.getTime()),
    modelId: String(run.meta.modelId),
    costMicroUsd: summary.costMicroUsd,
    pagesBilled: summary.billedPages,
  };
  let cap: number;
  try {
    cap = (await readAiRuntimeConfig({ consistent: false, cacheMs: 60_000 })).spendCapMicroUsd;
  } catch {
    // The spend write must not be lost: record it, skip the threshold markers.
    logger.error('ImportSpendCapUnreadable', { importId: run.importId });
    await recordSpend(spend, { now: () => now.getTime() });
    return;
  }
  await recordSpendAndMark(spend, cap, { now: () => now.getTime() });
}

async function finish(
  run: ClaimedRun,
  summary: FinishSummary,
  started: number,
): Promise<WorkerResult> {
  const now = deps.now();
  if (
    summary.outcome === 'ready_for_review' ||
    summary.outcome === 'partially_completed' ||
    summary.outcome === 'failed'
  ) {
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
  const parsedEvent = WorkerEventSchema.safeParse(event);
  const eventIds = parsedEvent.success
    ? { importId: parsedEvent.data.importId, continuation: parsedEvent.data.continuation }
    : {};
  try {
    const claim = await claimImport(event, requestId, deps.now());
    if (claim.outcome !== 'claimed') {
      logger.info('ImportWorkerSkipped', { ...eventIds, reason: claim.reason });
      return { outcome: 'not_claimed', reason: claim.reason };
    }
    const run = claim.run;
    logger.info('ImportWorkerStarted', { importId: run.importId, continuation: run.continuation });

    // R-12: the real page total across the prepared files is checked before any AI call.
    if (exceedsPageLimit(run)) {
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
        return finish(
          run,
          await finaliseFailed(run, 'all_files_failed', { now: deps.now }),
          started,
        );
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
    let summary: ExtractSummary;
    try {
      summary = await extractPages(run, plan, extractDeps);
    } catch (error) {
      if (!(error instanceof ExtractRunFailure)) throw error;
      // The pages billed before the failure are checkpointed `done` and will not be extracted again: record their spend now.
      await recordRunSpend(run, error.summary, deps.now()).catch(() => {
        logger.error('ImportSpendNotRecorded', { importId: run.importId });
      });
      throw error.cause;
    }
    await recordRunSpend(run, summary, deps.now());

    if (summary.stopped === 'lost' || summary.stopped === 'discarded') {
      logger.info('ImportWorkerStopped', { importId: run.importId, reason: summary.stopped });
      return { outcome: 'stopped', reason: summary.stopped };
    }
    if (summary.stopped === 'time' && run.continuation < MAX_CONTINUATIONS) {
      const next = run.continuation + 1;
      // Release the lease and bump the continuation BEFORE invoking, so a late retry of this run cannot claim (D4).
      if (
        !(await releaseForContinuation({
          importId: run.importId,
          requestId,
          nextContinuation: next,
          now: deps.now(),
        }))
      ) {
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
      ...eventIds,
      errorName: typeof e.name === 'string' ? e.name : 'Error',
      ...(typeof e.$metadata?.httpStatusCode === 'number' && {
        httpStatusCode: e.$metadata.httpStatusCode,
      }),
    });
    throw new Error('import worker failed');
  }
}
