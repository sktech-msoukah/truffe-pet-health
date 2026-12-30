// AI import hooks of 007 [US-044] [US-047] [US-049] [FR-047] [FR-123] [FR-126] [FR-144]: TanStack Query v5 queries and
// mutations over the request functions of `api.ts`. Presigned URLs live in memory only (query cache, `gcTime` 4 min).
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../api/client.ts';
import { dashboardKeys } from '../../api/dashboard.ts';
import { documentKeys } from '../../api/documents.ts';
import { recordKeys } from '../../api/records.ts';
import { reminderKeys } from '../../api/reminders.ts';
import { rabiesKeys } from '../../rules/api.ts';
import {
  PAGE_URL_STALE_TIME_MS,
  PROPOSAL_DEBOUNCE_MS,
  acceptRemaining,
  confirmImport,
  createImport,
  decideReminderProposal,
  discardImport,
  fetchImport,
  fetchImportReview,
  fetchImports,
  fetchPageUrls,
  fetchReminderProposals,
  importKeys,
  importPollDelay,
  isImportSettled,
  IMPORT_POLL_STOP_MS,
  mergeProposalPatch,
  patchImport,
  patchProposal,
  retryImport,
  submitImport,
  uploadImportFiles,
  type ConfirmOptions,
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
  type UploadImportFilesOptions,
} from './api.ts';
import { readOnlyReasonOf } from './reviewHelpers.ts';

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

function cacheImport(queryClient: QueryClient, view: ImportView): void {
  queryClient.setQueryData(importKeys.detail(view.importId), view);
  void queryClient.invalidateQueries({ queryKey: importKeys.listAll });
  void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
}

function cacheProposal(queryClient: QueryClient, importId: string, proposal: ProposalView): void {
  queryClient.setQueryData<ImportReview>(importKeys.review(importId), (review) =>
    review
      ? {
          ...review,
          proposals: review.proposals.map((p) =>
            p.proposalId === proposal.proposalId ? proposal : p,
          ),
        }
      : review,
  );
  // The summary (undecided, flags, canConfirm) is computed by the server.
  void queryClient.invalidateQueries({ queryKey: importKeys.review(importId) });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Imports of the account, newest first, page by page through the signed `nextCursor` (FR-137). */
export function useImports(
  options: { limit?: number; enabled?: boolean } = {},
): UseInfiniteQueryResult<InfiniteData<ImportPage, string | undefined>> {
  return useInfiniteQuery({
    queryKey: importKeys.list(options.limit),
    initialPageParam: undefined as string | undefined,
    enabled: options.enabled ?? true,
    queryFn: ({ pageParam, signal }) =>
      fetchImports({
        ...(options.limit ? { limit: options.limit } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
        signal,
      }),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** One import, no polling. */
export function useImport(importId: string | undefined): UseQueryResult<ImportView> {
  return useQuery({
    queryKey: importKeys.detail(importId ?? ''),
    queryFn: ({ signal }) => fetchImport(importId ?? '', signal),
    enabled: importId !== undefined,
  });
}

export interface ImportPolling {
  query: UseQueryResult<ImportView>;
  /** True once the 10-minute budget ran out on an import still being processed: show "You can leave" (FR-126). */
  timedOut: boolean;
}

/**
 * Polls one import (CL-04): 3 s for the first minute, then 10 s, stop after 10 minutes. The polling also stops on a
 * settled status (`ready_for_review`, `partially_completed`, `failed`, `confirmed`).
 */
export function useImportPolling(importId: string | undefined, enabled = true): ImportPolling {
  const active = enabled && importId !== undefined;
  const startedAt = useRef<number>(0);
  const [timedOutId, setTimedOutId] = useState<string | null>(null);
  useEffect(() => {
    startedAt.current = Date.now();
    if (!active || importId === undefined) return undefined;
    const timer = setTimeout(() => {
      setTimedOutId(importId);
    }, IMPORT_POLL_STOP_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [importId, active]);

  const query = useQuery({
    queryKey: importKeys.detail(importId ?? ''),
    queryFn: ({ signal }) => fetchImport(importId ?? '', signal),
    enabled: active,
    staleTime: 0,
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      if (status !== undefined && isImportSettled(status)) return false;
      return importPollDelay(Date.now() - startedAt.current);
    },
  });
  const status = query.data?.status;
  const timedOut = timedOutId === importId && status !== undefined && !isImportSettled(status);
  return { query, timedOut };
}

/** Review of one import: pages, proposals and summary (FR-136). */
export function useImportReview(
  importId: string | undefined,
  options: { enabled?: boolean } = {},
): UseQueryResult<ImportReview> {
  return useQuery({
    queryKey: importKeys.review(importId ?? ''),
    queryFn: ({ signal }) => fetchImportReview(importId ?? '', signal),
    enabled: importId !== undefined && (options.enabled ?? true),
  });
}

/** Page image URLs of one file. Short-lived: memory only, `staleTime` 4 min (they expire after 300 s). */
export function useFilePageUrls(
  importId: string | undefined,
  fileId: string | undefined,
  options: { enabled?: boolean } = {},
): UseQueryResult<PageUrls> {
  return useQuery({
    queryKey: importKeys.pages(importId ?? '', fileId ?? ''),
    queryFn: ({ signal }) => fetchPageUrls(importId ?? '', fileId ?? '', signal),
    enabled: importId !== undefined && fileId !== undefined && (options.enabled ?? true),
    staleTime: PAGE_URL_STALE_TIME_MS,
    gcTime: PAGE_URL_STALE_TIME_MS,
  });
}

/** Call when S3 answers 403 on a page image (expired URL): refetches the URLs of the file. */
export function refreshImportPageUrls(
  queryClient: QueryClient,
  importId: string,
  fileId: string,
): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: importKeys.pages(importId, fileId) });
}

/** Hook form of `refreshImportPageUrls`. */
export function useRefreshImportPageUrls(): (importId: string, fileId: string) => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(
    (importId, fileId) => refreshImportPageUrls(queryClient, importId, fileId),
    [queryClient],
  );
}

/** Reminder proposals derived from the confirmed records (FR-146). */
export function useReminderProposals(
  importId: string | undefined,
  options: { enabled?: boolean } = {},
): UseQueryResult<ReminderProposalList> {
  return useQuery({
    queryKey: importKeys.reminders(importId ?? ''),
    queryFn: ({ signal }) => fetchReminderProposals(importId ?? '', signal),
    enabled: importId !== undefined && (options.enabled ?? true),
  });
}

// ---------------------------------------------------------------------------
// Import writes
// ---------------------------------------------------------------------------

/** Creates a draft and asks for one presigned POST per file (`Idempotency-Key` reused on retry). */
export function useCreateImport(): UseMutationResult<
  ImportCreateResponse,
  Error,
  { body: ImportCreate; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) => createImport(body, idempotencyKey),
    onSuccess: (response) => {
      cacheImport(queryClient, response.import);
    },
  });
}

/** Posts the files to S3 (per-file progress); resolves with the files whose post failed. */
export function useUploadImportFiles(): UseMutationResult<
  { failed: { fileId: string; error: Error }[] },
  Error,
  { uploads: readonly ImportUploadForm[]; files: readonly Blob[] } & UploadImportFilesOptions
> {
  return useMutation({
    mutationFn: ({ uploads, files, ...options }) => uploadImportFiles(uploads, files, options),
  });
}

/** `draft` to `queued` (200 also when already submitted). */
export function useSubmitImport(): UseMutationResult<
  ImportView,
  Error,
  { importId: string; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, idempotencyKey }) => submitImport(importId, idempotencyKey),
    onSuccess: (view) => {
      cacheImport(queryClient, view);
    },
  });
}

/** Retry of a failed import, or of the failed files of a partially completed one (FR-133). */
export function useRetryImport(): UseMutationResult<
  ImportView,
  Error,
  { importId: string; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, idempotencyKey }) => retryImport(importId, idempotencyKey),
    onSuccess: (view) => {
      cacheImport(queryClient, view);
    },
  });
}

/** Group assignments and `keepOriginals`, with `If-Match` (import `version`). */
export function usePatchImport(): UseMutationResult<
  ImportView,
  Error,
  { importId: string; version: number; patch: ImportPatch }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, version, patch }) => patchImport(importId, version, patch),
    onSuccess: (view) => {
      cacheImport(queryClient, view);
      void queryClient.invalidateQueries({ queryKey: importKeys.review(view.importId) });
    },
    onError: (error, vars) => {
      if (error instanceof ApiClientError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: importKeys.detail(vars.importId) });
        void queryClient.invalidateQueries({ queryKey: importKeys.review(vars.importId) });
      }
    },
  });
}

/** Discards an unconfirmed import (`If-Match`). */
export function useDiscardImport(): UseMutationResult<
  void,
  Error,
  { importId: string; version: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, version }) => discardImport(importId, version),
    onSuccess: (_void, vars) => {
      queryClient.removeQueries({ queryKey: importKeys.detail(vars.importId) });
      queryClient.removeQueries({ queryKey: importKeys.review(vars.importId) });
      queryClient.removeQueries({ queryKey: importKeys.pagesAll(vars.importId) });
      void queryClient.invalidateQueries({ queryKey: importKeys.listAll });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
    },
  });
}

// ---------------------------------------------------------------------------
// Review writes
// ---------------------------------------------------------------------------

/** One immediate proposal patch (accept, reject, acknowledge...). Edits use `useProposalAutosave`. */
export function usePatchProposal(): UseMutationResult<
  ProposalView,
  Error,
  { importId: string; proposalId: string; version: number; patch: ProposalPatch }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, proposalId, version, patch }) =>
      patchProposal(importId, proposalId, version, patch),
    onSuccess: (proposal, vars) => {
      cacheProposal(queryClient, vars.importId, proposal);
    },
    onError: (error, vars) => {
      if (error instanceof ApiClientError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: importKeys.review(vars.importId) });
      }
    },
  });
}

/** Accepts every undecided proposal (FR-139); `version` is the import version. */
export function useAcceptRemaining(): UseMutationResult<
  ImportReview,
  Error,
  { importId: string; version: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, version }) => acceptRemaining(importId, version),
    onSuccess: (review) => {
      queryClient.setQueryData(importKeys.review(review.import.importId), review);
      queryClient.setQueryData(importKeys.detail(review.import.importId), review.import);
    },
    onError: (error, vars) => {
      if (error instanceof ApiClientError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: importKeys.review(vars.importId) });
      }
    },
  });
}

/** What the conflict dialog needs: my patch and the server proposal (when the 409 carried it). */
export interface ProposalConflict {
  proposalId: string;
  mine: ProposalPatch;
  current?: Record<string, unknown>;
}

export interface ProposalAutosave {
  /** Queues `patch` for the proposal; the burst is sent 800 ms after the last call (edits are merged). */
  save: (proposalId: string, version: number, patch: ProposalPatch) => void;
  /** Sends what is queued now (one proposal, or all) and resolves when the requests ended. */
  flush: (proposalId?: string) => Promise<void>;
  /** Proposals with a queued or running save. */
  saving: boolean;
  /** Last non-conflict failure (never shown with its message: map it with `importErrorState`). */
  error: { proposalId: string; error: unknown } | null;
  clearError: () => void;
  /** Set on `409 VERSION_CONFLICT`: render `ConflictDialog` with `mine` and `current`. */
  conflict: ProposalConflict | null;
  /** "Reload": drop my patch, refetch the review. */
  reloadConflict: () => void;
  /** "Overwrite": resend my patch on top of the current version. */
  overwriteConflict: () => Promise<void>;
}

/**
 * Debounced autosave of proposal edits (CL-19, 800 ms). One request per proposal at a time, the version of the last
 * answer is used for the next one. `409 VERSION_CONFLICT` raises `conflict` for the `ConflictDialog`.
 */
export function useProposalAutosave(
  importId: string,
  options: { debounceMs?: number } = {},
): ProposalAutosave {
  const debounceMs = options.debounceMs ?? PROPOSAL_DEBOUNCE_MS;
  const queryClient = useQueryClient();
  const pending = useRef(new Map<string, { patch: ProposalPatch; version: number }>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const versions = useRef(new Map<string, number>());
  const chains = useRef(new Map<string, Promise<void>>());
  const running = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ProposalAutosave['error']>(null);
  const [conflict, setConflict] = useState<ProposalConflict | null>(null);
  const conflictVersion = useRef<number | undefined>(undefined);

  const updateSaving = useCallback((): void => {
    setSaving(running.current > 0 || pending.current.size > 0);
  }, []);

  const send = useCallback(
    (proposalId: string, patch: ProposalPatch, version: number): Promise<void> => {
      running.current += 1;
      updateSaving();
      const previous = chains.current.get(proposalId) ?? Promise.resolve();
      const run = previous.then(async () => {
        const known = versions.current.get(proposalId);
        const useVersion = known !== undefined && known > version ? known : version;
        try {
          const proposal = await patchProposal(importId, proposalId, useVersion, patch);
          versions.current.set(proposalId, proposal.version);
          cacheProposal(queryClient, importId, proposal);
        } catch (cause) {
          if (cause instanceof ApiClientError && cause.code === 'VERSION_CONFLICT') {
            const current = cause.details?.current;
            const currentRecord =
              current !== null && typeof current === 'object'
                ? (current as Record<string, unknown>)
                : undefined;
            conflictVersion.current =
              typeof currentRecord?.version === 'number' ? currentRecord.version : undefined;
            setConflict({
              proposalId,
              mine: patch,
              ...(currentRecord ? { current: currentRecord } : {}),
            });
            void queryClient.invalidateQueries({ queryKey: importKeys.review(importId) });
          } else {
            if (readOnlyReasonOf(cause) !== undefined) {
              void queryClient.invalidateQueries({ queryKey: importKeys.review(importId) });
            }
            setError({ proposalId, error: cause });
          }
        } finally {
          running.current -= 1;
          updateSaving();
        }
      });
      chains.current.set(proposalId, run);
      return run;
    },
    [importId, queryClient, updateSaving],
  );

  const flushOne = useCallback(
    (proposalId: string): Promise<void> => {
      const timer = timers.current.get(proposalId);
      if (timer !== undefined) clearTimeout(timer);
      timers.current.delete(proposalId);
      const queued = pending.current.get(proposalId);
      pending.current.delete(proposalId);
      if (!queued) return chains.current.get(proposalId) ?? Promise.resolve();
      return send(proposalId, queued.patch, queued.version);
    },
    [send],
  );

  const save = useCallback(
    (proposalId: string, version: number, patch: ProposalPatch): void => {
      const queued = pending.current.get(proposalId);
      pending.current.set(proposalId, {
        patch: queued ? mergeProposalPatch(queued.patch, patch) : patch,
        version: queued ? Math.max(queued.version, version) : version,
      });
      const timer = timers.current.get(proposalId);
      if (timer !== undefined) clearTimeout(timer);
      timers.current.set(
        proposalId,
        setTimeout(() => {
          void flushOne(proposalId);
        }, debounceMs),
      );
      updateSaving();
    },
    [debounceMs, flushOne, updateSaving],
  );

  const flush = useCallback(
    async (proposalId?: string): Promise<void> => {
      const ids = proposalId ? [proposalId] : [...pending.current.keys()];
      await Promise.all(ids.map((id) => flushOne(id)));
    },
    [flushOne],
  );

  // Leaving the screen sends what is queued (the answer only refreshes the cache).
  useEffect(() => {
    const queue = pending.current;
    return () => {
      for (const id of [...queue.keys()]) void flushOne(id);
    };
  }, [flushOne]);

  const reloadConflict = useCallback((): void => {
    setConflict(null);
    versions.current.clear();
    void queryClient.invalidateQueries({ queryKey: importKeys.review(importId) });
  }, [importId, queryClient]);

  const overwriteConflict = useCallback(async (): Promise<void> => {
    if (!conflict) return;
    let version = conflictVersion.current;
    if (version === undefined) {
      const review = await queryClient.fetchQuery({
        queryKey: importKeys.review(importId),
        queryFn: ({ signal }) => fetchImportReview(importId, signal),
        staleTime: 0,
      });
      version = review.proposals.find((p) => p.proposalId === conflict.proposalId)?.version;
    }
    setConflict(null);
    if (version === undefined) return;
    versions.current.set(conflict.proposalId, version);
    await send(conflict.proposalId, conflict.mine, version);
  }, [conflict, importId, queryClient, send]);

  return {
    save,
    flush,
    saving,
    error,
    clearError: () => {
      setError(null);
    },
    conflict,
    reloadConflict,
    overwriteConflict,
  };
}

// ---------------------------------------------------------------------------
// Confirm and reminder proposals
// ---------------------------------------------------------------------------

function invalidateAfterConfirm(queryClient: QueryClient, importId: string): void {
  queryClient.removeQueries({ queryKey: importKeys.pagesAll(importId) });
  void queryClient.invalidateQueries({ queryKey: importKeys.all });
  void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
  void queryClient.invalidateQueries({ queryKey: recordKeys.all });
  void queryClient.invalidateQueries({ queryKey: documentKeys.listAll });
  void queryClient.invalidateQueries({ queryKey: documentKeys.usage });
  void queryClient.invalidateQueries({ queryKey: reminderKeys.all });
  // Imported vaccinations and identification feed the rabies status (009, FR-157).
  void queryClient.invalidateQueries({ queryKey: rabiesKeys.all });
}

/**
 * Saves the accepted proposals (CL-23): re-posts while the server answers `confirming` (at most 20 posts, 1 s apart).
 * `ConfirmStillRunningError` after the last post: the status screen keeps polling the import.
 */
export function useConfirmImport(): UseMutationResult<
  ConfirmResult,
  Error,
  { importId: string; body: ConfirmRequest } & ConfirmOptions
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, body, ...options }) => confirmImport(importId, body, options),
    onSuccess: (_result, vars) => {
      invalidateAfterConfirm(queryClient, vars.importId);
    },
    onError: (_error, vars) => {
      // The import may be `confirming` or `confirmed` on the server whatever happened to this request.
      void queryClient.invalidateQueries({ queryKey: importKeys.detail(vars.importId) });
      void queryClient.invalidateQueries({ queryKey: importKeys.review(vars.importId) });
    },
  });
}

/** Accept (optionally edited) or decline one reminder proposal (FR-146, FR-147). */
export function useDecideReminderProposal(): UseMutationResult<
  ReminderProposalView,
  Error,
  { importId: string; reminderProposalId: string; body: ReminderProposalDecision }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ importId, reminderProposalId, body }) =>
      decideReminderProposal(importId, reminderProposalId, body),
    onSuccess: (proposal, vars) => {
      queryClient.setQueryData<ReminderProposalList>(importKeys.reminders(vars.importId), (list) =>
        list
          ? {
              ...list,
              items: list.items.map((p) =>
                p.reminderProposalId === proposal.reminderProposalId ? proposal : p,
              ),
            }
          : list,
      );
      void queryClient.invalidateQueries({ queryKey: reminderKeys.all });
      void queryClient.invalidateQueries({ queryKey: reminderKeys.calendarAll });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
    },
  });
}
