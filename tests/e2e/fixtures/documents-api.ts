// Network mock of the 006 documents vault [US-042] [US-043] [FR-114] [FR-117] [FR-120]. The default answers are the
// empty ones (no document, 0 bytes used, no link), so every older spec keeps working. A spec that needs data installs
// its own `installDocumentsApi(page)` after sign-in (the later route wins) and fills `documents`, `usage`, `views`,
// or answers writes through `onWrite`. Install it AFTER the 003 pets overlay (it answers 404 to unknown sub-paths of
// `/v1/pets`, and the record-document links live there). Synthetic data only.
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN } from './mock-cognito.ts';

export interface DocumentsWrite {
  method: string;
  path: string;
  query: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface DocumentsWriteAnswer {
  status: number;
  /** Omit for 204. */
  body?: unknown;
}

export interface DocumentsApi {
  /** `DocumentListItem` by doc id (default: none, so the list is empty). */
  documents: Map<string, Record<string, unknown>>;
  /** `DocumentView` by doc id (`GET /documents/:id`). Default: absent, answered 404. */
  views: Map<string, unknown>;
  /** `ViewerUrls` by doc id (`GET /documents/:id/view`). Default: absent, answered 404. */
  viewerUrls: Map<string, unknown>;
  /** `DownloadUrl` by doc id. Default: absent, answered 404. */
  downloads: Map<string, unknown>;
  usage: { usedBytes: number; quotaBytes: number };
  /** Replaces the list answer: receives the request URL (filters, `ids`, cursor). */
  listResponder?: (url: URL) => { items: unknown[]; nextCursor?: string } | undefined;
  /** Answers POST/PATCH/PUT/DELETE. Return `undefined` to let the request fall through. */
  onWrite?: (write: DocumentsWrite) => DocumentsWriteAnswer | undefined;
  calls: { method: string; path: string }[];
  writes: DocumentsWrite[];
}

const DOCS_PATH = /^\/v1\/documents(?:\/([^/]+))?(?:\/([^/]+))?$/;
const LINK_PATH = /^\/v1\/pets\/([^/]+)\/records\/([^/]+)\/documents\/([^/]+)$/;

export async function installDocumentsApi(page: Page): Promise<DocumentsApi> {
  const state: DocumentsApi = {
    documents: new Map(),
    views: new Map(),
    viewerUrls: new Map(),
    downloads: new Map(),
    usage: { usedBytes: 0, quotaBytes: 524_288_000 },
    calls: [],
    writes: [],
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const docs = DOCS_PATH.exec(url.pathname);
    const link = LINK_PATH.exec(url.pathname);
    if (!docs && !link) return route.fallback();
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    if (method !== 'GET') {
      if (!state.onWrite) return route.fallback();
      let body: Record<string, unknown> = {};
      try {
        body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
      } catch {
        body = {};
      }
      const write: DocumentsWrite = {
        method,
        path: url.pathname,
        query: url.search.replace(/^\?/, ''),
        body,
        headers: request.headers(),
      };
      const answer = state.onWrite(write);
      if (!answer) return route.fallback();
      state.writes.push(write);
      if (answer.body === undefined) return route.fulfill({ status: answer.status, headers: cors });
      return json(answer.status, answer.body);
    }
    state.calls.push({ method, path: url.pathname + url.search });
    const first = docs?.[1];
    const second = docs?.[2];
    if (docs && !first) {
      const custom = state.listResponder?.(url);
      if (custom) return json(200, custom);
      const ids = url.searchParams.get('ids')?.split(',');
      const all = [...state.documents.values()];
      return json(200, {
        items: ids ? all.filter((d) => ids.includes(String(d.docId))) : all,
      });
    }
    if (first === 'usage' && !second) return json(200, state.usage);
    if (first && !second && state.views.has(first)) return json(200, state.views.get(first));
    if (first && second === 'view' && state.viewerUrls.has(first)) {
      return json(200, state.viewerUrls.get(first));
    }
    if (first && second === 'download' && state.downloads.has(first)) {
      return json(200, state.downloads.get(first));
    }
    return json(404, { code: 'NOT_FOUND', message: 'errors.notFound' });
  };
  await page.route(
    new RegExp(
      `^${API_ORIGIN.replace(/[.]/g, '[.]')}/v1/(documents|pets/[^/]+/records/[^/]+/documents/)`,
    ),
    handle,
  );
  return state;
}

// ---------------------------------------------------------------------------- builders (synthetic data)

const STAMP = '2026-12-20T10:00:00Z';
const FAR_FUTURE = '2099-01-01T00:00:00Z';
const BUCKET = 'https://truffe-pet-health-dev-documents-000000000000.s3.eu-west-1.amazonaws.com';

/** 26-character document id (Crockford alphabet): `01JDDD...` + two digits. */
export const did = (n: number): string => `01JDDDDDDDDDDDDDDDDDDDDD${String(n).padStart(2, '0')}`;

/** A `DocumentListItem` (strict schema): an available prescription PDF of 3 pages by default. */
export function docItem(n: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    docId: did(n),
    title: `Document ${String(n)}`,
    docType: 'prescription',
    docDate: '2026-11-15',
    petIds: [],
    status: 'available',
    mime: 'application/pdf',
    sizeBytes: 1_258_291,
    pages: 3,
    thumbUrl: `${BUCKET}/thumb-${String(n)}.png`,
    linkCount: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    version: 2,
    ...extra,
  };
}

/** A `DocumentView`: the list item plus its notes, page sizes and linked records. */
export function docView(n: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...docItem(n),
    pageSizes: [
      [800, 1100],
      [800, 1100],
      [800, 1100],
    ],
    linkedRecords: [],
    ...extra,
  };
}

/** `ViewerUrls`: one address per page, on the documents bucket (the CSP allows it). */
export function viewerUrls(
  n: number,
  pages = 3,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    docId: did(n),
    kind: 'pdf',
    pages: Array.from({ length: pages }, (_v, i) => ({
      n: i + 1,
      url: `${BUCKET}/page-${String(n)}-${String(i + 1)}.png?sig=a`,
      width: 800,
      height: 1100,
    })),
    expiresAt: FAR_FUTURE,
    ...extra,
  };
}

/** `DownloadUrl` of the original. */
export function downloadUrl(n: number): Record<string, unknown> {
  return {
    url: `${BUCKET}/orig-${String(n)}.pdf?sig=a`,
    expiresAt: FAR_FUTURE,
    fileName: `document-${String(n)}.pdf`,
    mime: 'application/pdf',
    sizeBytes: 1_258_291,
  };
}

/** Puts one fully served document (view, viewer and download addresses) into the mock. */
export function addViewable(
  api: DocumentsApi,
  n: number,
  extra: Record<string, unknown> = {},
  pages = 3,
): void {
  const view = docView(n, extra);
  api.documents.set(did(n), docItem(n, extra));
  api.views.set(did(n), view);
  api.viewerUrls.set(did(n), viewerUrls(n, pages));
  api.downloads.set(did(n), downloadUrl(n));
}

export interface UploadHarness {
  /** Ids handed out by `POST /documents/uploads`, in order. */
  created: string[];
  /** Bodies of the upload requests (`files` manifests). */
  manifests: Record<string, unknown>[];
  /** Makes a created document `available` (or `rejected` with `reason`): the next poll sees it. */
  settle: (docId: string, status: 'available' | 'rejected', reason?: string) => void;
}

/**
 * Answers `POST /v1/documents/uploads` (201 with one presigned post per file) and fills the vault with the new
 * documents in `processing`. Other writes keep falling through to `api.onWrite` set by the spec afterwards.
 */
export function acceptUploads(api: DocumentsApi, firstNumber = 40): UploadHarness {
  const harness: UploadHarness = {
    created: [],
    manifests: [],
    settle: (docId, status, reason) => {
      const current = api.documents.get(docId);
      if (!current) return;
      api.documents.set(docId, {
        ...current,
        status,
        ...(reason ? { reason } : {}),
        ...(status === 'available' ? { thumbUrl: `${BUCKET}/thumb-${docId}.png` } : {}),
      });
    },
  };
  let next = firstNumber;
  const before = api.onWrite;
  api.onWrite = (write) => {
    if (write.method === 'POST' && write.path === '/v1/documents/uploads') {
      harness.manifests.push(write.body);
      const files = Array.isArray(write.body.files)
        ? (write.body.files as Record<string, unknown>[])
        : [];
      const documents = files.map((file) => {
        const id = did(next);
        next += 1;
        harness.created.push(id);
        api.documents.set(
          id,
          docItem(next - 1, {
            docId: id,
            title: file.title,
            docType: file.docType,
            petIds: file.petIds,
            status: 'processing',
            thumbUrl: undefined,
            mime: undefined,
            pages: undefined,
          }),
        );
        return {
          docId: id,
          status: 'pending_upload',
          upload: { url: `${BUCKET}/`, fields: { key: `docs/${id}` }, expiresAt: FAR_FUTURE },
        };
      });
      return { status: 201, body: { documents, usage: api.usage } };
    }
    return before?.(write);
  };
  return harness;
}
