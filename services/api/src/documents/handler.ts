// Lambda `truffe-pet-health-<env>-api-documents` [US-042] [US-043] [FR-114] [FR-116] [FR-117] [FR-118] [FR-121]
// [NFR-010] [NFR-011] [NFR-014]. The 10 routes of contracts/openapi.yaml (006, tags `documents`, `document-links`):
//   GET    /v1/documents                                           vault list (filters, signed cursor, ?ids= polling)
//   POST   /v1/documents/uploads                                   pending documents + presigned POSTs (Idempotency-Key)
//   GET    /v1/documents/usage                                     storage usage and quota
//   GET    /v1/documents/{docId}                                   one document (ETag)
//   PATCH  /v1/documents/{docId}                                   edit (If-Match)
//   DELETE /v1/documents/{docId}                                   delete (If-Match unless already deleting; 204)
//   GET    /v1/documents/{docId}/view                              300 s page URLs (no-store)
//   GET    /v1/documents/{docId}/download                          300 s download URL (no-store)
//   PUT    /v1/pets/{petId}/records/{recordId}/documents/{docId}   link (idempotent)
//   DELETE /v1/pets/{petId}/records/{recordId}/documents/{docId}   unlink (idempotent; 204)
// Every route is authenticated (JWT claims + session guard). Another owner's document, pet or record is 404 (no oracle).
// Logs carry ids, counts and outcome codes only (CL-21): the domain services log, the router never logs request content
// (no title, note, S3 key or URL). The pet-scoped routes load the pet inside the domain services (`loadOwnedPet`).
import {
  DocumentIdParamsSchema,
  DocumentPatchSchema,
  DocumentRecordLinkParamsSchema,
  ListDocumentsQuerySchema,
  UploadRequestSchema,
  type DocumentPatch,
  type DocumentRecordLinkParams,
  type ListDocumentsQuery,
  type UploadRequest,
} from '@truffe-pet-health/shared/api/documents';
import { IdempotencyKeyHeaderSchema } from '@truffe-pet-health/shared/api/idempotency';
import { etagHeaders, expectedVersion, optionalVersion } from '../pets/common.ts';
import { RateLimitedError, ServiceUnavailableError } from '../platform/errors.ts';
import { errorResponse, json, noContent } from '../platform/http.ts';
import {
  rateLimit,
  route,
  withPlatform,
  type HttpEvent,
  type PlatformContext,
} from '../platform/middleware/index.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { deleteDocument } from './delete.ts';
import { linkDocument, unlinkDocument } from './links.ts';
import { listDocuments } from './list.ts';
import { getDownloadUrl, getViewerUrls } from './presign.ts';
import {
  DOCUMENT_UPLOAD_IP_RATE_LIMIT,
  DOCUMENT_UPLOAD_SUB_RATE_LIMIT,
  DOCUMENT_WRITE_RATE_LIMIT,
} from './rate-limits.ts';
import { updateDocument } from './update.ts';
import { getStorageUsage } from './usage.ts';
import { getDocumentView } from './view.ts';
import { requestUploads } from './uploads.ts';

export { DOCUMENT_UPLOAD_IP_RATE_LIMIT, DOCUMENT_UPLOAD_SUB_RATE_LIMIT, DOCUMENT_WRITE_RATE_LIMIT };

// ---------------------------------------------------------------------------
// Hooks (plan D15): explicit registration, called at module load
// ---------------------------------------------------------------------------

/**
 * The document domain keeps no process-wide hook state: the services are plain imports. The function exists so that
 * `check-bundles` can assert the marker and a future hook has one place to be wired (`sideEffects: false` bundles never
 * rely on a bare side-effect import). Idempotent.
 */
export const registerDocumentHooks = (): string => 'documents.hooks-registered';

registerDocumentHooks();
initRateLimitDeps();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const idempotencyKeyOf = (headers: Record<string, string | undefined>): string => {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  const parsed = IdempotencyKeyHeaderSchema.safeParse(raw);
  if (!parsed.success) {
    throw validationFailed([
      {
        path: ['header', 'Idempotency-Key'],
        code: raw === undefined ? 'required' : 'invalid_format',
      },
    ]);
  }
  return parsed.data;
};

const NO_STORE = { 'cache-control': 'no-store' } as const;

interface DocPath {
  docId: string;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const getDocuments = route<Record<string, never>, ListDocumentsQuery>(
  { schemas: { query: ListDocumentsQuerySchema } },
  async ({ auth, query, correlationId }) => {
    const page = await listDocuments(auth.sub, query);
    return json(200, page, { correlationId });
  },
);

/**
 * The upload limits run AFTER the replay check (003 F-10): `requestUploads` calls `admit` only for a request that is not
 * a replay, so a client retrying a timed-out upload with the same `Idempotency-Key` never burns a slot nor gets a 429.
 */
const admitUpload = (event: HttpEvent, context: PlatformContext) => async (): Promise<void> => {
  const limiter = rateLimit([DOCUMENT_UPLOAD_SUB_RATE_LIMIT, DOCUMENT_UPLOAD_IP_RATE_LIMIT]);
  await (limiter.before as (request: unknown) => Promise<void>)({ event, context });
};

export const postUploads = route<Record<string, never>, undefined, UploadRequest>(
  { schemas: { body: UploadRequestSchema } },
  async ({ auth, body, event, context, correlationId }) => {
    let result;
    try {
      result = await requestUploads({
        sub: auth.sub,
        idempotencyKey: idempotencyKeyOf(event.headers ?? {}),
        request: body,
        correlationId,
        admit: admitUpload(event, context),
      });
    } catch (err) {
      if (err instanceof RateLimitedError) {
        const retryAfter = Number(err.details?.retryAfter);
        return errorResponse(429, err.toApiError(), {
          correlationId,
          ...(Number.isFinite(retryAfter) && { headers: { 'retry-after': String(retryAfter) } }),
        });
      }
      throw err;
    }
    if (result.replay) {
      return json(200, result.response, {
        correlationId,
        headers: { 'idempotent-replay': 'true' },
      });
    }
    return json(201, result.response, { correlationId });
  },
);

export const getUsage = route({ schemas: {} }, async ({ auth, correlationId }) => {
  const usage = await getStorageUsage(auth.sub);
  return json(200, usage, { correlationId });
});

export const getOneDocument = route<DocPath>(
  { schemas: { path: DocumentIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const view = await getDocumentView(auth.sub, path.docId);
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const patchOneDocument = route<DocPath, undefined, DocumentPatch>(
  {
    schemas: { path: DocumentIdParamsSchema, body: DocumentPatchSchema },
    rateLimit: [DOCUMENT_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const view = await updateDocument({
      sub: auth.sub,
      docId: path.docId,
      expectedVersion: expectedVersion(event.headers ?? {}),
      patch: body,
    });
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

// `If-Match` is optional here: the service requires it unless the document is already `deleting` (a retry resumes it).
export const deleteOneDocument = route<DocPath>(
  { schemas: { path: DocumentIdParamsSchema }, rateLimit: [DOCUMENT_WRITE_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    try {
      await deleteDocument({
        sub: auth.sub,
        docId: path.docId,
        expectedVersion: optionalVersion(event.headers ?? {}),
      });
    } catch (err) {
      if (err instanceof ServiceUnavailableError) {
        const retryAfter = Number(err.details?.retryAfter);
        return errorResponse(503, err.toApiError(), {
          correlationId,
          ...(Number.isFinite(retryAfter) &&
            retryAfter > 0 && { headers: { 'retry-after': String(retryAfter) } }),
        });
      }
      throw err;
    }
    return noContent({ correlationId });
  },
);

export const getViewUrls = route<DocPath>(
  { schemas: { path: DocumentIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const urls = await getViewerUrls(auth.sub, path.docId);
    return json(200, urls, { correlationId, headers: NO_STORE });
  },
);

export const getDownload = route<DocPath>(
  { schemas: { path: DocumentIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const url = await getDownloadUrl(auth.sub, path.docId);
    return json(200, url, { correlationId, headers: NO_STORE });
  },
);

export const putLink = route<DocumentRecordLinkParams>(
  { schemas: { path: DocumentRecordLinkParamsSchema }, rateLimit: [DOCUMENT_WRITE_RATE_LIMIT] },
  async ({ auth, path, correlationId }) => {
    const link = await linkDocument({ sub: auth.sub, ...path });
    return json(200, link, { correlationId });
  },
);

export const deleteLink = route<DocumentRecordLinkParams>(
  { schemas: { path: DocumentRecordLinkParamsSchema }, rateLimit: [DOCUMENT_WRITE_RATE_LIMIT] },
  async ({ auth, path, correlationId }) => {
    await unlinkDocument({ sub: auth.sub, ...path });
    return noContent({ correlationId });
  },
);

export const routes: HttpRoute[] = [
  { method: 'GET', path: '/v1/documents', handler: getDocuments },
  { method: 'POST', path: '/v1/documents/uploads', handler: postUploads },
  { method: 'GET', path: '/v1/documents/usage', handler: getUsage },
  { method: 'GET', path: '/v1/documents/{docId}', handler: getOneDocument },
  { method: 'PATCH', path: '/v1/documents/{docId}', handler: patchOneDocument },
  { method: 'DELETE', path: '/v1/documents/{docId}', handler: deleteOneDocument },
  { method: 'GET', path: '/v1/documents/{docId}/view', handler: getViewUrls },
  { method: 'GET', path: '/v1/documents/{docId}/download', handler: getDownload },
  {
    method: 'PUT',
    path: '/v1/pets/{petId}/records/{recordId}/documents/{docId}',
    handler: putLink,
  },
  {
    method: 'DELETE',
    path: '/v1/pets/{petId}/records/{recordId}/documents/{docId}',
    handler: deleteLink,
  },
];

export const handler = withPlatform(httpRouter(routes));
