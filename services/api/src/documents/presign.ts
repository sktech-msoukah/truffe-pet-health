// Presigned addresses of the vault (plan D5, D16; CL-04, CL-07, CL-09) [FR-114] [FR-116] [FR-121] [NFR-009] [NFR-012].
//  - POST of an upload: exact key, pinned `Content-Type`, `content-length-range` = exactly the declared size, 600 s,
//    NO tagging, ACL or SSE key-id field (the scan gate and Object Ownership would refuse the upload, T006 section 3);
//  - GET of a viewer page or of the original: 300 s, `ResponseContentDisposition` / `ResponseContentType` for downloads;
//  - GET of a thumbnail: signing time rounded down to the quarter hour so the browser can cache it; the validity is 30
//    minutes from the rounded time, so at least 15 minutes remain at any moment (003 D11 precedent).
// Only `available` documents get an address (409 `RESOURCE_READ_ONLY`). URLs are never logged (CL-21). The clock is
// injected through `setDocumentsClock`.
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type {
  DownloadUrl,
  PresignedPost,
  ViewerUrls,
} from '@truffe-pet-health/shared/api/documents';
import {
  contentDispositionAttachment,
  downloadFileName,
} from '@truffe-pet-health/shared/documents/filename';
import { DOCUMENT_TIMING } from '@truffe-pet-health/shared/documents/limits';
import { documentS3Keys } from '@truffe-pet-health/shared/model/keys';
import { documentsNow } from './clock.ts';
import {
  documentIdOf,
  documentNotAvailable,
  getOwnedDocument,
  type DocumentItem,
} from './repository.ts';
import { documentsBucket, documentsS3 } from './storage.ts';

const QUARTER_MS = 900_000;
/** Validity of a thumbnail address counted from the rounded signing time. */
export const THUMB_URL_VALIDITY_SECONDS = 1800;

/** Signing date of a thumbnail: `now` rounded down to the quarter hour. */
export const thumbSigningDate = (now: Date): Date =>
  new Date(Math.floor(now.getTime() / QUARTER_MS) * QUARTER_MS);

/** Presigned POST of one pending document. `expiresAt` is `now + 600 s` of the injected clock. */
export async function createUploadPost(input: {
  sub: string;
  docId: string;
  mime: string;
  sizeBytes: number;
  s3?: S3Client;
}): Promise<PresignedPost> {
  // `createPresignedPost` signs with the system clock (it has no signing-date option): only `expiresAt` below follows the
  // injected clock, so the signed policy expiry and `expiresAt` can differ by the clock offset in tests.
  const post = await createPresignedPost(input.s3 ?? documentsS3(), {
    Bucket: documentsBucket(),
    Key: documentS3Keys.staging(input.sub, input.docId),
    Fields: { 'Content-Type': input.mime },
    Conditions: [
      ['content-length-range', input.sizeBytes, input.sizeBytes],
      ['eq', '$Content-Type', input.mime],
    ],
    Expires: DOCUMENT_TIMING.postExpirySeconds,
  });
  return {
    url: post.url,
    fields: post.fields,
    expiresAt: new Date(
      documentsNow().getTime() + DOCUMENT_TIMING.postExpirySeconds * 1000,
    ).toISOString(),
  };
}

const signGet = (
  key: string,
  options: {
    signingDate: Date;
    expiresIn: number;
    disposition?: string;
    contentType?: string;
    s3?: S3Client;
  },
): Promise<string> =>
  getSignedUrl(
    options.s3 ?? documentsS3(),
    new GetObjectCommand({
      Bucket: documentsBucket(),
      Key: key,
      ...(options.disposition !== undefined && { ResponseContentDisposition: options.disposition }),
      ...(options.contentType !== undefined && { ResponseContentType: options.contentType }),
    }),
    { expiresIn: options.expiresIn, signingDate: options.signingDate },
  );

/** Thumbnail address of an available document (cacheable). */
export function thumbnailUrl(sub: string, docId: string): Promise<string> {
  return signGet(documentS3Keys.thumb(sub, docId), {
    signingDate: thumbSigningDate(documentsNow()),
    expiresIn: THUMB_URL_VALIDITY_SECONDS,
  });
}

/** 409 unless the stored document is `available` (never an address for a document that is not). */
export function assertAvailable(item: DocumentItem): void {
  if (item.status !== 'available') throw documentNotAvailable(item.status);
}

/** 006-J viewer: one 300 s address per page of an `available` document. */
export async function getViewerUrls(sub: string, docId: string): Promise<ViewerUrls> {
  const now = documentsNow();
  const item = await getOwnedDocument(sub, docId, { now });
  assertAvailable(item);
  const pages = Number(item.pages ?? 1);
  const sizes = Array.isArray(item.pageSizes) ? (item.pageSizes as number[][]) : [];
  const urls = await Promise.all(
    Array.from({ length: pages }, (_, i) =>
      signGet(documentS3Keys.page(sub, docId, i + 1), {
        signingDate: now,
        expiresIn: DOCUMENT_TIMING.viewUrlSeconds,
      }),
    ),
  );
  return {
    docId,
    kind: item.mime === 'application/pdf' ? 'pdf' : 'image',
    pages: urls.map((url, i) => ({
      n: i + 1,
      url,
      width: sizes[i]?.[0] ?? 1,
      height: sizes[i]?.[1] ?? 1,
    })),
    expiresAt: new Date(now.getTime() + DOCUMENT_TIMING.viewUrlSeconds * 1000).toISOString(),
  };
}

/** 006-J download: a 300 s address of the stored original with `Content-Disposition: attachment` and its `Content-Type`. */
export async function getDownloadUrl(sub: string, docId: string): Promise<DownloadUrl> {
  const now = documentsNow();
  const item = await getOwnedDocument(sub, docId, { now });
  assertAvailable(item);
  const mime = String(item.mime) as DownloadUrl['mime'];
  const title = typeof item.title === 'string' ? item.title : '';
  const url = await signGet(documentS3Keys.original(sub, documentIdOf(item)), {
    signingDate: now,
    expiresIn: DOCUMENT_TIMING.viewUrlSeconds,
    disposition: contentDispositionAttachment(title, mime),
    contentType: mime,
  });
  return {
    url,
    expiresAt: new Date(now.getTime() + DOCUMENT_TIMING.viewUrlSeconds * 1000).toISOString(),
    fileName: downloadFileName(title, mime),
    mime,
    sizeBytes: Number(item.sizeBytes ?? 1),
  };
}
