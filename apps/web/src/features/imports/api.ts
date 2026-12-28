// AI import data layer of 007, request functions and pure helpers [US-044] [US-047] [US-049] [FR-047] [FR-123] [FR-126]
// [FR-144]. The hooks live in `hooks.ts`.
// - Upload (CL-04): `POST /v1/imports` (one `Idempotency-Key`), then each file goes to S3 with an `XMLHttpRequest`
//   (per-file progress), then `POST .../submit`. Presigned URLs live in memory only (no browser storage).
// - Polling (CL-04): every 3 s for the first minute, then every 10 s, stop after 10 minutes.
// - Page URLs (CL-17): `staleTime` 4 min (they expire after 300 s), refetched after an S3 403.
// - Edits carry `If-Match` (import or proposal `version`). A 503 with `Retry-After` is resumed, bounded.
// - Confirm (CL-23): the server stops after about 7 s and answers 202; the client posts again (a new key each time:
//   a same-key replay would return the stored 202) until 200, at most 20 posts, 1 s apart.
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  ConfirmResultSchema,
  ImportCreateResponseSchema,
  ImportPageSchema,
  ImportReviewSchema,
  ImportViewSchema,
  PageUrlsSchema,
  ProposalViewSchema,
  ReminderProposalListSchema,
  ReminderProposalViewSchema,
  type ConfirmRequest,
  type ConfirmResult,
  type ImportCreate,
  type ImportCreateResponse,
  type ImportPage,
  type ImportPatch,
  type ImportReview,
  type ImportUploadForm,
  type ImportView,
  type PageUrls,
  type ProposalPatch,
  type ProposalView,
  type ReminderProposalDecision,
  type ReminderProposalList,
  type ReminderProposalView,
} from '@truffe-pet-health/shared/api/imports';
import { ApiClientError, apiRequest } from '../../api/client.ts';
import { postToPresigned } from '../../api/documents.ts';
import { newIdempotencyKey } from '../../api/reminders.ts';

export { newIdempotencyKey, useIdempotencyKey } from '../../api/reminders.ts';
export { recordErrorState as importErrorState } from '../../api/records.ts';
export { S3UploadError } from '../../api/documents.ts';
export type {
  ConfirmRequest,
  ConfirmResult,
  ImportCreate,
  ImportCreateResponse,
  ImportPage,
  ImportPatch,
  ImportReview,
  ImportUploadForm,
  ImportView,
  PageUrls,
  ProposalPatch,
  ProposalView,
  ReminderProposalDecision,
  ReminderProposalList,
  ReminderProposalView,
};

/** CL-04 polling: 3 s for the first minute, then 10 s, stop after 10 minutes ("You can leave", FR-126). */
export const IMPORT_POLL_FAST_MS = 3_000;
export const IMPORT_POLL_SLOW_MS = 10_000;
export const IMPORT_POLL_FAST_WINDOW_MS = 60_000;
export const IMPORT_POLL_STOP_MS = 600_000;
/** Page image URLs expire after 300 s: refetch after 4 minutes (CL-17). */
export const PAGE_URL_STALE_TIME_MS = 4 * 60_000;
/** Autosave of a proposal edit (CL-19). */
export const PROPOSAL_DEBOUNCE_MS = 800;
/** Confirm re-post loop (CL-23). */
export const CONFIRM_MAX_POSTS = 20;
export const CONFIRM_INTERVAL_MS = 1_000;
/** Automatic resumes of a call answered 503 + Retry-After, and the longest single wait honoured. */
export const RETRY_AFTER_MAX_RETRIES = 3;
const RETRY_AFTER_MAX_WAIT_S = 30;
/** Files posted to S3 at the same time. */
export const UPLOAD_CONCURRENCY = 3;

export const importKeys = {
  all: ['imports'] as const,
  listAll: ['imports', 'list'] as const,
  list: (limit?: number) => ['imports', 'list', limit ?? null] as const,
  detail: (importId: string) => ['imports', 'detail', importId] as const,
  review: (importId: string) => ['imports', 'review', importId] as const,
  pages: (importId: string, fileId: string) => ['imports', 'pages', importId, fileId] as const,
  pagesAll: (importId: string) => ['imports', 'pages', importId] as const,
  reminders: (importId: string) => ['imports', 'reminders', importId] as const,
};

const importPath = (importId: string): string => `/v1/imports/${encodeURIComponent(importId)}`;

/** Statuses that no longer change by themselves (the polling stops on them). */
export function isImportSettled(status: ImportView['status']): boolean {
  return (
    status !== 'draft' && status !== 'queued' && status !== 'processing' && status !== 'confirming'
  );
}

/** Refetch delay of the CL-04 schedule for a polling that started `elapsedMs` ago; `false` = stop. */
export function importPollDelay(elapsedMs: number): number | false {
  if (elapsedMs >= IMPORT_POLL_STOP_MS) return false;
  return elapsedMs < IMPORT_POLL_FAST_WINDOW_MS ? IMPORT_POLL_FAST_MS : IMPORT_POLL_SLOW_MS;
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('aborted', 'AbortError'));
      },
      { once: true },
    );
  });

/** Runs `call`; a 503 with a valid `Retry-After` is resumed (bounded), any other error is thrown. */
export async function withRetryAfter<T>(call: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      const wait =
        error instanceof ApiClientError && error.status === 503
          ? error.retryAfterSeconds
          : undefined;
      if (wait === undefined || attempt >= RETRY_AFTER_MAX_RETRIES) throw error;
      await sleep(Math.min(wait, RETRY_AFTER_MAX_WAIT_S) * 1000, signal);
    }
  }
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export function fetchImports(
  options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
): Promise<ImportPage> {
  const query = new URLSearchParams();
  if (options.limit) query.set('limit', String(options.limit));
  if (options.cursor) query.set('cursor', options.cursor);
  const qs = query.toString();
  return apiRequest(`/v1/imports${qs ? `?${qs}` : ''}`, {
    schema: ImportPageSchema,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export function fetchImport(importId: string, signal?: AbortSignal): Promise<ImportView> {
  return apiRequest(importPath(importId), {
    schema: ImportViewSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchImportReview(importId: string, signal?: AbortSignal): Promise<ImportReview> {
  return apiRequest(`${importPath(importId)}/review`, {
    schema: ImportReviewSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchPageUrls(
  importId: string,
  fileId: string,
  signal?: AbortSignal,
): Promise<PageUrls> {
  return apiRequest(`${importPath(importId)}/files/${encodeURIComponent(fileId)}/pages`, {
    schema: PageUrlsSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchReminderProposals(
  importId: string,
  signal?: AbortSignal,
): Promise<ReminderProposalList> {
  return apiRequest(`${importPath(importId)}/reminder-proposals`, {
    schema: ReminderProposalListSchema,
    ...(signal ? { signal } : {}),
  });
}

/** One `Idempotency-Key` per submission (reused on a retry of the same request). 200 = replay, 201 = created. */
export function createImport(
  body: ImportCreate,
  idempotencyKey: string,
): Promise<ImportCreateResponse> {
  return withRetryAfter(() =>
    apiRequest('/v1/imports', {
      method: 'POST',
      body,
      headers: { 'idempotency-key': idempotencyKey },
      schema: ImportCreateResponseSchema,
    }),
  );
}

export function submitImport(importId: string, idempotencyKey: string): Promise<ImportView> {
  return withRetryAfter(() =>
    apiRequest(`${importPath(importId)}/submit`, {
      method: 'POST',
      headers: { 'idempotency-key': idempotencyKey },
      schema: ImportViewSchema,
    }),
  );
}

export function retryImport(importId: string, idempotencyKey: string): Promise<ImportView> {
  return withRetryAfter(() =>
    apiRequest(`${importPath(importId)}/retry`, {
      method: 'POST',
      headers: { 'idempotency-key': idempotencyKey },
      schema: ImportViewSchema,
    }),
  );
}

export function patchImport(
  importId: string,
  version: number,
  patch: ImportPatch,
): Promise<ImportView> {
  return apiRequest(importPath(importId), {
    method: 'PATCH',
    body: patch,
    headers: { 'if-match': etagOf(version) },
    schema: ImportViewSchema,
  });
}

export function discardImport(importId: string, version: number): Promise<void> {
  return withRetryAfter(() =>
    apiRequest<void>(importPath(importId), {
      method: 'DELETE',
      headers: { 'if-match': etagOf(version) },
    }),
  );
}

export function patchProposal(
  importId: string,
  proposalId: string,
  version: number,
  patch: ProposalPatch,
): Promise<ProposalView> {
  return apiRequest(`${importPath(importId)}/proposals/${encodeURIComponent(proposalId)}`, {
    method: 'PATCH',
    body: patch,
    headers: { 'if-match': etagOf(version) },
    schema: ProposalViewSchema,
  });
}

/** `If-Match` is the import version. */
export function acceptRemaining(importId: string, version: number): Promise<ImportReview> {
  return apiRequest(`${importPath(importId)}/accept-remaining`, {
    method: 'POST',
    headers: { 'if-match': etagOf(version) },
    schema: ImportReviewSchema,
  });
}

export function decideReminderProposal(
  importId: string,
  reminderProposalId: string,
  body: ReminderProposalDecision,
): Promise<ReminderProposalView> {
  return apiRequest(
    `${importPath(importId)}/reminder-proposals/${encodeURIComponent(reminderProposalId)}`,
    { method: 'POST', body, schema: ReminderProposalViewSchema },
  );
}

// ---------------------------------------------------------------------------
// Upload to S3 (per-file progress, never any storage)
// ---------------------------------------------------------------------------

export interface UploadImportFilesOptions {
  /** `fraction` is 0..1 for the file `fileId`. */
  onProgress?: (fileId: string, fraction: number) => void;
  signal?: AbortSignal;
  /** Called as each file ends: `error` is set when its post failed (the others keep going). */
  onFileDone?: (fileId: string, error?: Error) => void;
}

/**
 * Posts each file with its presigned form, at most `UPLOAD_CONCURRENCY` at a time. `files[i]` goes with the form of
 * `index` i. Resolves with the ids of the files whose post failed (never rejects for one failed file).
 */
export async function uploadImportFiles(
  uploads: readonly ImportUploadForm[],
  files: readonly Blob[],
  options: UploadImportFilesOptions = {},
): Promise<{ failed: { fileId: string; error: Error }[] }> {
  const failed: { fileId: string; error: Error }[] = [];
  const queue = uploads.filter((u) => files[u.index] !== undefined);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < queue.length) {
      const form = queue[next++];
      const file = form ? files[form.index] : undefined;
      if (!form || !file) continue;
      try {
        await postToPresigned(form.upload, file, {
          onProgress: (fraction) => options.onProgress?.(form.fileId, fraction),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        options.onFileDone?.(form.fileId);
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error('upload');
        failed.push({ fileId: form.fileId, error });
        options.onFileDone?.(form.fileId, error);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(UPLOAD_CONCURRENCY, queue.length) }, () => worker()),
  );
  return { failed };
}

// ---------------------------------------------------------------------------
// Confirm loop (CL-23)
// ---------------------------------------------------------------------------

/** Raised when the confirm is still `confirming` after `CONFIRM_MAX_POSTS` posts: the status screen takes over. */
export class ConfirmStillRunningError extends Error {
  readonly progress?: ConfirmResult['progress'];
  constructor(progress?: ConfirmResult['progress']) {
    super('confirm-still-running');
    this.name = 'ConfirmStillRunningError';
    if (progress) this.progress = progress;
  }
}

export interface ConfirmOptions {
  onProgress?: (result: ConfirmResult) => void;
  signal?: AbortSignal;
  /** Test seam: wait between two posts (default `CONFIRM_INTERVAL_MS`). */
  intervalMs?: number;
}

/**
 * Posts the confirm until the server answers `confirmed` (200). Each post carries a new `Idempotency-Key`: a replay of
 * the same key would return the stored 202. Stops after `CONFIRM_MAX_POSTS` posts with `ConfirmStillRunningError`.
 */
export async function confirmImport(
  importId: string,
  body: ConfirmRequest,
  options: ConfirmOptions = {},
): Promise<ConfirmResult> {
  let last: ConfirmResult | undefined;
  for (let post = 1; post <= CONFIRM_MAX_POSTS; post += 1) {
    last = await withRetryAfter(
      () =>
        apiRequest(`${importPath(importId)}/confirm`, {
          method: 'POST',
          body,
          headers: { 'idempotency-key': newIdempotencyKey() },
          schema: ConfirmResultSchema,
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      options.signal,
    );
    options.onProgress?.(last);
    if (last.status === 'confirmed') return last;
    if (post < CONFIRM_MAX_POSTS)
      await sleep(options.intervalMs ?? CONFIRM_INTERVAL_MS, options.signal);
  }
  throw new ConfirmStillRunningError(last?.progress);
}

// ---------------------------------------------------------------------------
// Proposal patches
// ---------------------------------------------------------------------------

const union = (a?: readonly string[], b?: readonly string[]): string[] | undefined =>
  a || b ? [...new Set([...(a ?? []), ...(b ?? [])])] : undefined;

/**
 * Merges two patches of the same proposal into one (the second wins on conflicts): used by the 800 ms autosave so
 * that one request carries every edit of the burst. An id acknowledged then un-acknowledged (or the reverse) keeps the
 * last action.
 */
export function mergeProposalPatch(first: ProposalPatch, second: ProposalPatch): ProposalPatch {
  const ack = new Set(first.acknowledge);
  const unack = new Set(first.unacknowledge);
  for (const f of second.acknowledge ?? []) {
    ack.add(f);
    unack.delete(f);
  }
  for (const f of second.unacknowledge ?? []) {
    unack.add(f);
    ack.delete(f);
  }
  const merged: ProposalPatch = {};
  if (ack.size > 0) merged.acknowledge = [...ack];
  if (unack.size > 0) merged.unacknowledge = [...unack];
  if (first.edits || second.edits) merged.edits = { ...first.edits, ...second.edits };
  const useDoc = union(first.useDocumentValue, second.useDocumentValue);
  if (useDoc) merged.useDocumentValue = useDoc;
  const decision = second.decision ?? first.decision;
  if (decision) merged.decision = decision;
  const duplicateAction = second.duplicateAction ?? first.duplicateAction;
  if (duplicateAction) merged.duplicateAction = duplicateAction;
  if (first.vetContact || second.vetContact) {
    merged.vetContact = { ...first.vetContact, ...second.vetContact };
  }
  return merged;
}

// 008: allowance data layer (see `allowance.ts`).
export {
  allowanceBlock,
  allowanceFromLimitError,
  allowanceKeys,
  applyAllowanceError,
  fetchImportAllowance,
  useImportAllowance,
} from './allowance.ts';
