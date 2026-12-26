// Documents vault data layer of 006 [US-042] [US-043] [FR-114] [FR-115] [FR-116] [FR-117] [FR-118] [FR-120]:
// TanStack Query hooks for every document route of the contract.
// - Upload (CL-04): the manifest goes to `POST /v1/documents/uploads` (one `Idempotency-Key` per submission), then each
//   file is posted to S3 with an `XMLHttpRequest` (per-file progress). Presigned URLs live in memory only (no storage).
// - Polling (CL-04): `GET /v1/documents?ids=` every 2 s, every 5 s after 30 s, stop after 3 minutes. An id missing from
//   the answer stays pending (006 R-06).
// - View and download URLs: `staleTime` 4 min (they expire after 300 s); `refreshDocumentUrls` after an S3 403.
// - Edits carry `If-Match` (document `version`); a delete of a `deleting` document omits it (resume, CL-11).
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  DocumentPageSchema,
  DocumentViewSchema,
  DownloadUrlSchema,
  RecordDocumentLinkSchema,
  StorageUsageSchema,
  UploadResponseSchema,
  ViewerUrlsSchema,
  type DocumentListItem,
  type DocumentPage,
  type DocumentPatchSchema,
  type DocumentView,
  type DownloadUrl,
  type PresignedPost,
  type RecordDocumentLink,
  type StorageUsage,
  type UploadRequestSchema,
  type UploadResponse,
  type ViewerUrls,
} from '@truffe-pet-health/shared/api/documents';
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
import { useEffect, useMemo, useRef, useState } from 'react';
import { type z } from 'zod';
import { ApiClientError, apiRequest } from './client.ts';
import { dashboardKeys } from './dashboard.ts';
import { recordErrorState, recordKeys } from './records.ts';

export { newIdempotencyKey, useIdempotencyKey } from './reminders.ts';
export { recordErrorState as documentErrorState } from './records.ts';

export type UploadBody = z.input<typeof UploadRequestSchema>;
export type DocumentPatchBody = z.input<typeof DocumentPatchSchema>;
export type {
  DocumentListItem,
  DocumentPage,
  DocumentView,
  DownloadUrl,
  PresignedPost,
  RecordDocumentLink,
  StorageUsage,
  UploadResponse,
  ViewerUrls,
};

/** Filters of the vault list; they live in the URL of the page. */
export interface DocumentFilters {
  petId?: string;
  types?: readonly string[];
  /** Page size (1 to 100, server default 50). */
  limit?: number;
}

/** Presigned URLs expire after 300 s: refetch after 4 minutes (CL-07). */
export const URL_STALE_TIME_MS = 4 * 60_000;
/** CL-04 polling: 2 s for the first 30 s, then 5 s, stop after 3 minutes. */
export const POLL_FAST_MS = 2_000;
export const POLL_SLOW_MS = 5_000;
export const POLL_FAST_WINDOW_MS = 30_000;
export const POLL_STOP_MS = 180_000;
/** `GET /v1/documents?ids=` accepts at most 10 ids. */
export const POLL_IDS_MAX = 10;

export const documentKeys = {
  all: ['documents'] as const,
  listAll: ['documents', 'list'] as const,
  list: (filters: DocumentFilters) =>
    [
      'documents',
      'list',
      filters.petId ?? null,
      filters.types ? [...filters.types] : null,
      filters.limit ?? null,
    ] as const,
  byIds: (ids: readonly string[]) => ['documents', 'ids', [...ids]] as const,
  detail: (docId: string) => ['documents', 'detail', docId] as const,
  view: (docId: string) => ['documents', 'view', docId] as const,
  download: (docId: string) => ['documents', 'download', docId] as const,
  usage: ['documents', 'usage'] as const,
};

const docPath = (docId: string): string => `/v1/documents/${encodeURIComponent(docId)}`;
const linkPath = (petId: string, recordId: string, docId: string): string =>
  `/v1/pets/${encodeURIComponent(petId)}/records/${encodeURIComponent(recordId)}/documents/${encodeURIComponent(docId)}`;

/** Statuses that no longer change by themselves (the polling stops on them). */
export function isSettledStatus(status: DocumentListItem['status']): boolean {
  return status !== 'pending_upload' && status !== 'processing';
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

function invalidateAfterWrite(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: documentKeys.listAll });
  void queryClient.invalidateQueries({ queryKey: documentKeys.usage });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Vault list, newest first, page by page through the signed `nextCursor`. */
export function useDocuments(
  filters: DocumentFilters = {},
  options: { enabled?: boolean } = {},
): UseInfiniteQueryResult<InfiniteData<DocumentPage, string | undefined>> {
  return useInfiniteQuery({
    queryKey: documentKeys.list(filters),
    initialPageParam: undefined as string | undefined,
    enabled: options.enabled ?? true,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams();
      if (filters.petId) query.set('petId', filters.petId);
      if (filters.types && filters.types.length > 0) query.set('types', filters.types.join(','));
      if (filters.limit) query.set('limit', String(filters.limit));
      if (pageParam) query.set('cursor', pageParam);
      const qs = query.toString();
      return apiRequest(`/v1/documents${qs ? `?${qs}` : ''}`, {
        schema: DocumentPageSchema,
        signal,
      });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Refetch delay of the CL-04 schedule for a polling that started `elapsedMs` ago; `false` = stop. */
export function pollDelay(elapsedMs: number): number | false {
  if (elapsedMs >= POLL_STOP_MS) return false;
  return elapsedMs < POLL_FAST_WINDOW_MS ? POLL_FAST_MS : POLL_SLOW_MS;
}

export interface DocumentPolling {
  /** Last known item per requested id (absent while the server has not listed it: stays pending, R-06). */
  byId: ReadonlyMap<string, DocumentListItem>;
  /** Ids still `pending_upload`, `processing` or not listed yet. */
  pendingIds: readonly string[];
  /** True once every id is settled (`available`, `rejected` or `deleting`). */
  done: boolean;
  /** True when the 3-minute stop was reached with ids still pending: show "Still checking". */
  timedOut: boolean;
  /** `done` or `timedOut`: the host can act on what is `available` (MINOR-6). */
  ended: boolean;
  isError: boolean;
}

/**
 * Polls `?ids=` (≤ 10) after an upload (CL-04). `enabled` false (or no id) makes no request. The 3-minute budget starts
 * when the polling is enabled for this set of ids. An id absent from the answer stays pending (R-06).
 */
export function useDocumentPolling(ids: readonly string[], enabled = true): DocumentPolling {
  const list = useMemo(() => ids.slice(0, POLL_IDS_MAX), [ids]);
  const idsKey = list.join(',');
  const active = enabled && list.length > 0;
  const startedAt = useRef<number>(0);
  // Key of the id set whose 3-minute budget ran out (a new set starts a new budget).
  const [timedOutKey, setTimedOutKey] = useState<string | null>(null);
  useEffect(() => {
    startedAt.current = Date.now();
    if (!active) return undefined;
    const timer = setTimeout(() => {
      setTimedOutKey(idsKey);
    }, POLL_STOP_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [idsKey, active]);

  const query = useQuery({
    queryKey: documentKeys.byIds(list),
    enabled: active,
    // Always fresh: this is a status poll.
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) =>
      apiRequest(`/v1/documents?ids=${encodeURIComponent(list.join(','))}`, {
        schema: DocumentPageSchema,
        signal,
      }),
    refetchInterval: (q) => {
      const items = q.state.data?.items ?? [];
      const byId = new Map(items.map((i) => [i.docId, i]));
      if (
        list.every((id) => {
          const item = byId.get(id);
          return item !== undefined && isSettledStatus(item.status);
        })
      )
        return false;
      return pollDelay(Date.now() - startedAt.current);
    },
  });

  const byId = useMemo(
    () => new Map((query.data?.items ?? []).map((i): [string, DocumentListItem] => [i.docId, i])),
    [query.data],
  );
  const pendingIds = list.filter((id) => {
    const item = byId.get(id);
    return item === undefined || !isSettledStatus(item.status);
  });
  const done = active && pendingIds.length === 0;
  const timedOut = timedOutKey === idsKey && pendingIds.length > 0;
  return {
    byId,
    pendingIds,
    done,
    timedOut,
    ended: done || (active && timedOut),
    isError: query.isError,
  };
}

/** One document with its linked records. */
export function useDocument(docId: string | undefined): UseQueryResult<DocumentView> {
  return useQuery({
    queryKey: documentKeys.detail(docId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(docPath(docId ?? ''), { schema: DocumentViewSchema, signal }),
    enabled: docId !== undefined,
  });
}

/** Storage used and quota (FR-120). */
export function useStorageUsage(): UseQueryResult<StorageUsage> {
  return useQuery({
    queryKey: documentKeys.usage,
    queryFn: ({ signal }) =>
      apiRequest('/v1/documents/usage', { schema: StorageUsageSchema, signal }),
  });
}

/** Page image URLs of the viewer. Short-lived: kept in memory only, `staleTime` 4 min. */
export function useViewerUrls(
  docId: string | undefined,
  options: { enabled?: boolean } = {},
): UseQueryResult<ViewerUrls> {
  return useQuery({
    queryKey: documentKeys.view(docId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(`${docPath(docId ?? '')}/view`, { schema: ViewerUrlsSchema, signal }),
    enabled: docId !== undefined && (options.enabled ?? true),
    staleTime: URL_STALE_TIME_MS,
    gcTime: URL_STALE_TIME_MS,
  });
}

/** Download URL of the original. Pass `enabled: false` and call `refetch()` on click. */
export function useDownloadUrl(
  docId: string | undefined,
  options: { enabled?: boolean } = {},
): UseQueryResult<DownloadUrl> {
  return useQuery({
    queryKey: documentKeys.download(docId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(`${docPath(docId ?? '')}/download`, { schema: DownloadUrlSchema, signal }),
    enabled: docId !== undefined && (options.enabled ?? true),
    staleTime: URL_STALE_TIME_MS,
    gcTime: URL_STALE_TIME_MS,
  });
}

/** Call when S3 answers 403 on a page or download URL (expired): refetches both. */
export function refreshDocumentUrls(queryClient: QueryClient, docId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: documentKeys.view(docId) }),
    queryClient.invalidateQueries({ queryKey: documentKeys.download(docId) }),
  ]).then(() => undefined);
}

/** Hook form of `refreshDocumentUrls`. */
export function useRefreshDocumentUrls(): (docId: string) => Promise<void> {
  const queryClient = useQueryClient();
  return (docId) => refreshDocumentUrls(queryClient, docId);
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

/** Asks for one presigned POST per file; one `Idempotency-Key` per submission (reused on retry). */
export function useRequestUploads(): UseMutationResult<
  UploadResponse,
  Error,
  { body: UploadBody; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) =>
      apiRequest('/v1/documents/uploads', {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
        schema: UploadResponseSchema,
      }),
    onSuccess: () => {
      invalidateAfterWrite(queryClient);
    },
  });
}

/** Failure of the S3 post: `status` 0 = network error or abort. The message is never shown (i18n by `kind`). */
export class S3UploadError extends Error {
  readonly kind: 'network' | 'aborted' | 'rejected';
  readonly status: number;
  constructor(kind: S3UploadError['kind'], status: number) {
    super(`s3-upload-${kind}`);
    this.name = 'S3UploadError';
    this.kind = kind;
    this.status = status;
  }
}

/**
 * Posts `file` to S3 with the presigned form (fields first, `file` last, as S3 requires). Uses `XMLHttpRequest` for
 * upload progress. No credential, no cookie. `onProgress` gets 0..1.
 */
export function postToPresigned(
  upload: PresignedPost,
  file: Blob,
  options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
    form.append('file', file);
    xhr.open('POST', upload.url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) options.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        options.onProgress?.(1);
        resolve();
      } else reject(new S3UploadError('rejected', xhr.status));
    };
    xhr.onerror = () => {
      reject(new S3UploadError('network', 0));
    };
    xhr.onabort = () => {
      reject(new S3UploadError('aborted', 0));
    };
    if (options.signal) {
      if (options.signal.aborted) {
        reject(new S3UploadError('aborted', 0));
        return;
      }
      options.signal.addEventListener(
        'abort',
        () => {
          xhr.abort();
        },
        { once: true },
      );
    }
    xhr.send(form);
  });
}

/** Mutation form of `postToPresigned` (one call per file). */
export function usePostToPresigned(): UseMutationResult<
  void,
  Error,
  {
    upload: PresignedPost;
    file: Blob;
    onProgress?: (fraction: number) => void;
    signal?: AbortSignal;
  }
> {
  return useMutation({
    mutationFn: ({ upload, file, onProgress, signal }) =>
      postToPresigned(upload, file, {
        ...(onProgress ? { onProgress } : {}),
        ...(signal ? { signal } : {}),
      }),
  });
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** Edit with optimistic locking (409 carries `details.current`, see `documentErrorState`). */
export function useUpdateDocument(): UseMutationResult<
  DocumentView,
  Error,
  { docId: string; version: number; patch: DocumentPatchBody }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ docId, version, patch }) =>
      apiRequest(docPath(docId), {
        method: 'PATCH',
        body: patch,
        headers: { 'if-match': etagOf(version) },
        schema: DocumentViewSchema,
      }),
    onSuccess: (doc) => {
      queryClient.setQueryData(documentKeys.detail(doc.docId), doc);
      invalidateAfterWrite(queryClient);
      void queryClient.invalidateQueries({ queryKey: recordKeys.all });
    },
    onError: (error, vars) => {
      const kind = recordErrorState(error).kind;
      if (kind === 'version_conflict' || kind === 'read_only') {
        void queryClient.invalidateQueries({ queryKey: documentKeys.detail(vars.docId) });
        invalidateAfterWrite(queryClient);
      }
    },
  });
}

/** Automatic resumes of a delete answered 503 + Retry-After (MINOR-5), and the longest single wait honoured. */
export const DELETE_MAX_RETRIES = 3;
const DELETE_MAX_WAIT_S = 30;

/**
 * Delete (CL-11). Resumable: pass `version` for a first attempt, omit it when the document is already `deleting`
 * (the retry then sends no `If-Match`).
 */
export function useDeleteDocument(): UseMutationResult<
  void,
  Error,
  { docId: string; version?: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ docId, version }) => {
      // First attempt carries If-Match; a 503 with Retry-After means the delete stopped on its budget and is resumable
      // (D9, 006-N): resend without If-Match, at most DELETE_MAX_RETRIES times, honouring the header.
      let attempt = 0;
      for (;;) {
        try {
          await apiRequest<void>(docPath(docId), {
            method: 'DELETE',
            ...(version === undefined || attempt > 0
              ? {}
              : { headers: { 'if-match': etagOf(version) } }),
          });
          return;
        } catch (error) {
          const wait =
            error instanceof ApiClientError && error.status === 503
              ? error.retryAfterSeconds
              : undefined;
          if (wait === undefined || attempt >= DELETE_MAX_RETRIES) throw error;
          attempt += 1;
          await new Promise<void>((resolve) =>
            setTimeout(resolve, Math.min(wait, DELETE_MAX_WAIT_S) * 1000),
          );
        }
      }
    },
    onSuccess: (_void, vars) => {
      queryClient.removeQueries({ queryKey: documentKeys.detail(vars.docId) });
      queryClient.removeQueries({ queryKey: documentKeys.view(vars.docId) });
      queryClient.removeQueries({ queryKey: documentKeys.download(vars.docId) });
      invalidateAfterWrite(queryClient);
      void queryClient.invalidateQueries({ queryKey: recordKeys.all });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
    },
    onError: (_e, vars) => {
      // A 503/409 in the middle of the delete leaves it `deleting`: show the real state.
      void queryClient.invalidateQueries({ queryKey: documentKeys.detail(vars.docId) });
      invalidateAfterWrite(queryClient);
    },
  });
}

function afterLinkChange(
  queryClient: QueryClient,
  petId: string,
  recordId: string,
  docId: string,
): void {
  void queryClient.invalidateQueries({ queryKey: recordKeys.detail(petId, recordId) });
  void queryClient.invalidateQueries({ queryKey: documentKeys.detail(docId) });
  invalidateAfterWrite(queryClient);
}

export interface LinkVars {
  petId: string;
  recordId: string;
  docId: string;
}

/** Idempotent; may add the pet to the document's pets (CL-10), hence the document refetch. */
export function useLinkDocument(): UseMutationResult<RecordDocumentLink, Error, LinkVars> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, recordId, docId }) =>
      apiRequest(linkPath(petId, recordId, docId), {
        method: 'PUT',
        schema: RecordDocumentLinkSchema,
      }),
    onSuccess: (_link, v) => {
      afterLinkChange(queryClient, v.petId, v.recordId, v.docId);
    },
  });
}

/** Idempotent (204 also when no link existed). */
export function useUnlinkDocument(): UseMutationResult<void, Error, LinkVars> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, recordId, docId }) =>
      apiRequest<void>(linkPath(petId, recordId, docId), { method: 'DELETE' }),
    onSuccess: (_void, v) => {
      afterLinkChange(queryClient, v.petId, v.recordId, v.docId);
    },
  });
}
