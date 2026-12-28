// Page extraction of the worker (ADR-0019, D3, D7, D8; data-model 007 sections 2.3 and 4.1 step 6) [US-044] [US-045]
// [FR-127] [FR-128] [FR-133] [NFR-003] [NFR-008] [NFR-029].
// The page queue is every page of every prepared file minus the `done` checkpoints. Pages run in-process with a small
// concurrency; each page is retried through `ai/retry.ts`, checkpointed as a `PAGE#` item and followed by a strongly
// consistent re-read of `META` (a discard or a takeover stops the run, and a discard deletes what was just written).
// Nothing here logs an extracted value, a label, a key or model output (CL-32): ids, outcomes, counts and tokens only.
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { PROMPT_VERSION } from '@truffe-pet-health/shared/imports/extraction';
import { documentS3Keys, s3Keys, ttl } from '@truffe-pet-health/shared/model/keys';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { logger } from '../../platform/logger.ts';
import { looksPersonal } from '../aggregate/scrub.ts';
import { documentsBucket, documentsS3 } from '../../documents/storage.ts';
import {
  ExtractorError,
  failureCodeOf,
  type ExtractPageInput,
  type ExtractorFailureCode,
  type PageExtractor,
  type TokenUsage,
} from '../ai/extractor.ts';
import { costForModel, type AllowedModel } from '../ai/pricing.ts';
import { retryExtraction } from '../ai/retry.ts';
import { isSpendGuardReached, monthOf } from '../ai/spend.ts';
import {
  batchDeleteByKeys,
  putPageResult,
  readRunState,
  recordProgress,
  runIsCurrent,
} from '../repository.ts';
import { AI_CONFIG_DEFAULT_MODEL_SETTINGS } from '@truffe-pet-health/shared/ai/config';
import type { ClaimedRun } from './claim.ts';

/**
 * A lane starts a new page only when at least this many milliseconds remain (D4, CR-007-05). The worst case of ONE page
 * is 4 attempts x the 60 s call abort (`IMPORT_TIMING.pageCallTimeoutMs`) + the 1 s, 4 s and 10 s backoffs (full jitter,
 * at most 15 s) = 255 s, with the SDK's own retries disabled (`maxAttempts: 1`, `ai/bedrock.ts`). 270 s keeps a page
 * that starts at the threshold inside the 900 s Lambda timeout, which leaves 630 s of extraction per run.
 */
export const CONTINUATION_THRESHOLD_MS = 270_000;
export const DEFAULT_PAGE_CONCURRENCY = 3;

const OUTCOME_DONE = 'done';
const OUTCOME_FAILED = 'failed';

export interface PagePlan {
  fileId: string;
  fileIndex: number;
  page: number;
  /** `FILE#.sourceSha256` (the key of the fake fixtures); empty for a vault source without one. */
  sourceSha256: string;
  /** S3 key of the WebP rendition sent to the model. */
  imageKey: string;
}

/** `PAGE#` sort key of a plan entry. */
export const pageSortKey = (p: Pick<PagePlan, 'fileId' | 'page'>): string =>
  `PAGE#${p.fileId}#${String(p.page).padStart(3, '0')}`;

const fileIdOf = (file: PlainItem): string => String(file.SK).replace(/^FILE#/, '');

/** True for a file the worker may extract: prepared and not failed (a retried `all_pages_failed` file is eligible). */
export function isEligibleFile(file: PlainItem): boolean {
  if (typeof file.pages !== 'number' || file.pages < 1) return false;
  if (file.status === 'queued' || file.status === 'processing' || file.status === 'done')
    return true;
  return file.status === 'failed' && file.reason === 'all_pages_failed';
}

/** Real page total of the files the worker would extract (R-12: the 30-page limit is checked here). */
export const totalPages = (files: readonly PlainItem[]): number =>
  files.filter(isEligibleFile).reduce((n, f) => n + Number(f.pages), 0);

/**
 * The pages to extract: no checkpoint, or a `failed` checkpoint reset by a retry (`attempts = 0`). `done` pages and
 * pages that already failed in this attempt cycle are not extracted again.
 */
export function planPages(
  run: Pick<ClaimedRun, 'sub' | 'importId' | 'files'>,
  checkpoints: readonly PlainItem[],
): PagePlan[] {
  const bySk = new Map(checkpoints.map((c) => [String(c.SK), c]));
  const plan: PagePlan[] = [];
  for (const file of run.files) {
    if (!isEligibleFile(file)) continue;
    const fileId = fileIdOf(file);
    for (let page = 1; page <= Number(file.pages); page += 1) {
      const entry = { fileId, fileIndex: Number(file.index ?? 0), page };
      const checkpoint = bySk.get(pageSortKey(entry));
      if (checkpoint?.outcome === OUTCOME_DONE) continue;
      if (checkpoint?.outcome === OUTCOME_FAILED && Number(checkpoint.attempts ?? 0) > 0) continue;
      plan.push({
        ...entry,
        sourceSha256: typeof file.sourceSha256 === 'string' ? file.sourceSha256 : '',
        imageKey:
          file.source === 'vault'
            ? documentS3Keys.page(run.sub, String(file.docId), page)
            : s3Keys.importPage(run.sub, run.importId, fileId, page),
      });
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Stored page content (scrubbed with the aggregation's own `looksPersonal`, CL-10, SEC-007-04)
// ---------------------------------------------------------------------------

interface RawField {
  status?: unknown;
  value?: unknown;
}
interface RawItem {
  kind: string;
  fields: Record<string, RawField>;
}

/**
 * What a `PAGE#` item may hold: owner pages store no item at all (`ownerSectionIgnored`), email or phone looking values are
 * cleared. The stored items never carry owner or third-party personal data (SC-007-005).
 */
export function storedItems(
  section: string | undefined,
  items: readonly unknown[],
): { items: unknown[]; ownerSectionIgnored: boolean } {
  if (section === 'owner') return { items: [], ownerSectionIgnored: true };
  return {
    ownerSectionIgnored: false,
    items: (items as RawItem[]).map((item) => ({
      ...item,
      fields: Object.fromEntries(
        Object.entries(item.fields).map(([name, f]) => [
          name,
          f.status === 'found' &&
          typeof f.value === 'string' &&
          looksPersonal(name, f.value, item.kind)
            ? { status: 'not_found' }
            : f,
        ]),
      ),
    })),
  };
}

// ---------------------------------------------------------------------------
// One page
// ---------------------------------------------------------------------------

export interface ExtractDeps {
  extractor: PageExtractor;
  /** Bytes of a WebP rendition (S3 `GetObject`). */
  readPage: (key: string) => Promise<Uint8Array>;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  random?: (() => number) | undefined;
  now: () => Date;
  remainingMs: () => number;
  allowedModels: readonly AllowedModel[];
  /** `ai.spendGuardMicroUsd`; the guard applies to real model calls only. */
  spendGuardMicroUsd: number;
  concurrency: number;
}

export type PageOutcome =
  | { fileId: string; page: number; outcome: 'done'; billed: boolean; costMicroUsd: number }
  | {
      fileId: string;
      page: number;
      outcome: 'failed';
      failReason: ExtractorFailureCode;
    }
  // The page's retries were cut short by the abort of a failing lane: nothing is checkpointed, so the Lambda retry plans it
  // again (CR-007-18).
  | { fileId: string; page: number; outcome: 'aborted' };

const usageAttributes = (usage: TokenUsage, costMicroUsd: number): Record<string, number> => ({
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  cacheReadTokens: usage.cacheReadTokens ?? 0,
  ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
  costMicroUsd,
});

const checkpointExpiry = (meta: PlainItem): number =>
  Math.floor(Date.parse(String(meta.createdAt)) / 1000) + ttl.unconfirmedImport;

async function writeFailed(
  run: ClaimedRun,
  plan: PagePlan,
  reason: ExtractorFailureCode,
  attempts: number,
  at: Date,
): Promise<PageOutcome> {
  await putPageResult({
    importId: run.importId,
    fileId: plan.fileId,
    page: plan.page,
    attributes: {
      outcome: OUTCOME_FAILED,
      failReason: reason,
      // At least 1: `attempts = 0` is reserved for a failed checkpoint reset by a retry (CR-007-09), so a page that failed
      // before any model call (spend guard, unreadable image) is not planned again by every continuation.
      attempts: Math.max(1, attempts),
      modelId: run.meta.modelId,
      promptVersion: run.meta.promptVersion ?? PROMPT_VERSION,
      extractedAt: at.toISOString(),
      expiresAt: checkpointExpiry(run.meta),
    },
  });
  return { fileId: plan.fileId, page: plan.page, outcome: 'failed', failReason: reason };
}

/** `META.modelSettings` pinned at submit (008 CL-07); defaults 2,000 / 0 / 60 s when absent or invalid. */
export function pinnedSettings(meta: PlainItem): {
  maxOutputTokens: number;
  temperature: number;
  timeoutSeconds: number;
} {
  const raw = meta.modelSettings as Record<string, unknown> | undefined;
  const d = AI_CONFIG_DEFAULT_MODEL_SETTINGS;
  const pick = (k: 'maxOutputTokens' | 'temperature' | 'timeoutSeconds', min: number): number => {
    const v = raw?.[k];
    return typeof v === 'number' && Number.isFinite(v) && v >= min ? v : d[k];
  };
  return {
    maxOutputTokens: pick('maxOutputTokens', 1),
    temperature: pick('temperature', 0),
    timeoutSeconds: pick('timeoutSeconds', 1),
  };
}

/** Extracts and checkpoints one page. Never throws for a page-level failure (it is stored as a failed checkpoint). */
export async function extractOnePage(
  run: ClaimedRun,
  plan: PagePlan,
  deps: ExtractDeps,
  signal?: AbortSignal,
): Promise<PageOutcome> {
  const started = Date.now();
  const modelId = String(run.meta.modelId);
  const real = deps.extractor.processor !== 'fake';
  const settings = pinnedSettings(run.meta);
  const log = (outcome: string, attempts: number, extra: Record<string, unknown> = {}): void => {
    logger.info('ImportPageExtracted', {
      importId: run.importId,
      fileId: plan.fileId,
      page: plan.page,
      outcome,
      attempts,
      durationMs: Date.now() - started,
      ...extra,
    });
  };

  if (real && (await isSpendGuardReached(monthOf(deps.now().getTime()), deps.spendGuardMicroUsd))) {
    log('failed', 0, { failReason: 'ai_unavailable', guard: true });
    return writeFailed(run, plan, 'ai_unavailable', 0, deps.now());
  }

  let image: Uint8Array;
  try {
    image = await deps.readPage(plan.imageKey);
  } catch {
    log('failed', 0, { failReason: 'ai_unavailable', source: 'page_image' });
    return writeFailed(run, plan, 'ai_unavailable', 0, deps.now());
  }

  const input: ExtractPageInput = {
    image,
    mime: 'image/webp',
    pageRef: { sourceSha256: plan.sourceSha256, page: plan.page },
  };
  try {
    const { value, attempts } = await retryExtraction(
      () =>
        deps.extractor.extractPage(input, {
          modelId,
          timeoutMs: settings.timeoutSeconds * 1000,
          maxOutputTokens: settings.maxOutputTokens,
          temperature: settings.temperature,
          correlationId: run.requestId,
          importId: run.importId,
        }),
      {
        ...(deps.sleep !== undefined && { sleep: deps.sleep }),
        ...(deps.random !== undefined && { random: deps.random }),
        ...(signal !== undefined && { signal }),
      },
    );
    let costMicroUsd = 0;
    if (real) {
      try {
        costMicroUsd = costForModel(deps.allowedModels, modelId, value.usage);
      } catch {
        costMicroUsd = 0;
      }
    }
    const stored = storedItems(value.extraction.section, value.extraction.items);
    const result = await putPageResult({
      importId: run.importId,
      fileId: plan.fileId,
      page: plan.page,
      attributes: {
        outcome: OUTCOME_DONE,
        attempts,
        docType: value.extraction.docType,
        ...(value.extraction.section === undefined ? {} : { section: value.extraction.section }),
        items: stored.items,
        ...(stored.ownerSectionIgnored && { ownerSectionIgnored: true }),
        usage: usageAttributes(value.usage, costMicroUsd),
        modelId,
        promptVersion: run.meta.promptVersion ?? PROMPT_VERSION,
        extractedAt: deps.now().toISOString(),
        expiresAt: checkpointExpiry(run.meta),
      },
    });
    if (result.outcome === 'too_large') {
      log('failed', attempts, { failReason: 'ai_invalid_output', tooLarge: true });
      return writeFailed(run, plan, 'ai_invalid_output', attempts, deps.now());
    }
    log('done', attempts, {
      inputTokens: value.usage.inputTokens,
      outputTokens: value.usage.outputTokens,
      costMicroUsd,
    });
    return { fileId: plan.fileId, page: plan.page, outcome: 'done', billed: real, costMicroUsd };
  } catch (error) {
    if (!(error instanceof ExtractorError)) {
      // A storage or programming error is not a page failure: let the Lambda retry (same request id) take over.
      throw error;
    }
    if (error.cutShort) {
      log('aborted', error.attempts, { errorKind: error.kind });
      return { fileId: plan.fileId, page: plan.page, outcome: 'aborted' };
    }
    const reason = failureCodeOf(error.kind);
    log('failed', error.attempts, { failReason: reason, errorKind: error.kind });
    return writeFailed(run, plan, reason, error.attempts, deps.now());
  }
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

export type StopReason = 'done' | 'time' | 'lost' | 'discarded';

export interface ExtractSummary {
  stopped: StopReason;
  outcomes: PageOutcome[];
  /** Pages with a real model call that produced a result (billed, `fake` never). */
  billedPages: number;
  costMicroUsd: number;
}

/**
 * Thrown by `extractPages` when a lane fails for a reason that is not a page failure (a storage error). It carries what the
 * run had already done, so the handler can still record the spend of the pages that were billed (CR-007-04).
 */
export class ExtractRunFailure extends Error {
  override readonly cause: unknown;
  readonly summary: ExtractSummary;
  constructor(cause: unknown, summary: ExtractSummary) {
    super('extract run failed');
    this.name = 'ExtractRunFailure';
    this.cause = cause;
    this.summary = summary;
  }
}

/**
 * Runs the plan with `deps.concurrency` lanes. Each lane re-reads `META` before its first page and after each page write
 * (`runIsCurrent`): a run that lost the import stops, and when the import was discarded the page just written is deleted.
 * One `lastProgressAt` update per batch of `concurrency` pages. Stops with `time` when fewer than 90 s remain.
 */
export async function extractPages(
  run: ClaimedRun,
  plan: readonly PagePlan[],
  deps: ExtractDeps,
): Promise<ExtractSummary> {
  const outcomes: PageOutcome[] = [];
  let next = 0;
  let stopped: StopReason = 'done';
  let sinceProgress = 0;
  const rank: Record<StopReason, number> = { done: 0, time: 1, lost: 2, discarded: 3 };
  const stop = (reason: StopReason): void => {
    if (rank[reason] > rank[stopped]) stopped = reason;
  };
  // A lane that fails aborts the others: they finish their current call at most, never start a page or a retry (CR-007-04).
  const abort = new AbortController();
  let failure: { error: unknown } | undefined;

  async function lane(): Promise<void> {
    let checked = false;
    while (stopped === 'done' && !abort.signal.aborted) {
      if (deps.remainingMs() < CONTINUATION_THRESHOLD_MS && next < plan.length) {
        stop('time');
        return;
      }
      if (!checked) {
        checked = true;
        const state = await readRunState(run.importId);
        if (!runIsCurrent(state, run.requestId)) {
          stop(state.status === 'discarded' ? 'discarded' : 'lost');
          return;
        }
      }
      const index = next;
      next += 1;
      const entry = plan[index];
      if (entry === undefined) return;
      const outcome = await extractOnePage(run, entry, deps, abort.signal);
      if (outcome.outcome === 'aborted') return;
      outcomes.push(outcome);
      const state = await readRunState(run.importId);
      if (!runIsCurrent(state, run.requestId)) {
        if (state.status === 'discarded')
          await batchDeleteByKeys(run.importId, [pageSortKey(entry)]);
        stop(state.status === 'discarded' ? 'discarded' : 'lost');
        return;
      }
      sinceProgress += 1;
      if (sinceProgress >= deps.concurrency) {
        sinceProgress = 0;
        if (
          !(await recordProgress({
            importId: run.importId,
            requestId: run.requestId,
            now: deps.now(),
          }))
        ) {
          stop('lost');
          return;
        }
      }
    }
  }

  const guarded = async (): Promise<void> => {
    try {
      await lane();
    } catch (error) {
      failure ??= { error };
      abort.abort();
    }
  };
  const lanes = Math.max(1, Math.min(deps.concurrency, plan.length));
  await Promise.all(Array.from({ length: plan.length === 0 ? 0 : lanes }, () => guarded()));
  const done = outcomes.filter((o) => o.outcome === 'done');
  const summary: ExtractSummary = {
    stopped,
    outcomes,
    billedPages: done.filter((o) => o.billed).length,
    costMicroUsd: done.reduce((n, o) => n + o.costMicroUsd, 0),
  };
  if (failure !== undefined) throw new ExtractRunFailure(failure.error, summary);
  return summary;
}

// ---------------------------------------------------------------------------
// Page image reader and config
// ---------------------------------------------------------------------------

/** `GetObject` of a WebP rendition from the documents bucket. */
export const s3PageReader =
  (s3: Pick<S3Client, 'send'> = documentsS3()) =>
  async (key: string): Promise<Uint8Array> => {
    const out = await s3.send(new GetObjectCommand({ Bucket: documentsBucket(), Key: key }));
    if (out.Body === undefined) throw new Error('empty page object');
    return out.Body.transformToByteArray();
  };

/** `ai.allowedModels` as set on the worker by the CDK (`AI_ALLOWED_MODELS`, R-10). */
export function allowedModelsFromEnv(env: NodeJS.ProcessEnv = process.env): AllowedModel[] {
  const raw = env.AI_ALLOWED_MODELS;
  if (raw === undefined || raw === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AllowedModel[]) : [];
  } catch {
    return [];
  }
}

const positiveInt = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const pageConcurrencyFromEnv = (env: NodeJS.ProcessEnv = process.env): number =>
  Math.min(positiveInt(env.IMPORT_PAGE_CONCURRENCY, DEFAULT_PAGE_CONCURRENCY), 5);

/** `ai.spendGuardMicroUsd` (CD-3: 250,000 on dev). Without it the guard is the dev default. */
export const spendGuardFromEnv = (env: NodeJS.ProcessEnv = process.env): number =>
  positiveInt(env.AI_SPEND_GUARD_MICRO_USD, 250_000);
