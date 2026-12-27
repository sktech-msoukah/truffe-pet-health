// `GET /v1/imports/{importId}/files/{fileId}/pages` (007, CL-17, D19) [FR-136] [NFR-009] [NFR-010] [NFR-014]: 300 s
// presigned GET URLs of the page renditions of ONE file of the caller's import (`Cache-Control: no-store`, never logged).
// An uploaded file reads `imports/<sub>/<importId>/<fileId>/pages/<n>.webp` (1,568 px, `scan-status=clean`); a vault source
// reads the 006 vault renditions `vault/<sub>/<docId>/pages/<n>.webp`. Available once the import left processing.
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ImportFileParamsSchema, type PageUrls } from '@truffe-pet-health/shared/api/imports';
import { IMPORT_TIMING } from '@truffe-pet-health/shared/imports/limits';
import { documentS3Keys, s3Keys } from '@truffe-pet-health/shared/model/keys';
import { documentsBucket, documentsS3 } from '../../documents/storage.ts';
import { NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { getImportFile } from '../repository.ts';
import { importsNow, loadImportDetail, NO_STORE_HEADERS } from './common.ts';

/** Stored statuses with page renditions to look at (review and after). */
const PAGE_STATUSES = [
  'ready_for_review',
  'partially_completed',
  'confirming',
  'confirmed',
] as const;

const MAX_PAGES_PER_FILE = 20;

export async function getImportFilePageUrls(
  sub: string,
  importId: string,
  fileId: string,
): Promise<PageUrls> {
  const now = importsNow();
  const detail = await loadImportDetail(sub, importId, now);
  if (!(PAGE_STATUSES as readonly unknown[]).includes(detail.meta.status)) {
    throw new ResourceReadOnlyError({ details: { reason: 'import_not_ready' } });
  }
  const file = await getImportFile(importId, fileId, { consistent: true, now });
  if (file === undefined) throw new NotFoundError();
  const pages = typeof file.pages === 'number' ? Math.min(file.pages, MAX_PAGES_PER_FILE) : 0;
  if (file.status === 'failed' || pages < 1) {
    throw new ResourceReadOnlyError({ details: { reason: 'file_not_available' } });
  }
  const sizes = Array.isArray(file.pageSizes) ? (file.pageSizes as unknown[]) : [];
  // CR-007-13: once the originals job is done the `imports/` objects of uploaded files are deleted (kept ones live in the vault)
  const originalsDone =
    (detail.meta.originalsJob as { status?: unknown } | undefined)?.status === 'done';
  if (detail.meta.status === 'confirmed' && originalsDone && file.source !== 'vault') {
    throw new ResourceReadOnlyError({ details: { reason: 'file_not_available' } });
  }
  const vaultDocId =
    file.source === 'vault' && typeof file.docId === 'string' ? file.docId : undefined;
  const expiresAt = new Date(now.getTime() + IMPORT_TIMING.viewUrlSeconds * 1000).toISOString();
  const out = await Promise.all(
    Array.from({ length: pages }, async (_, i) => {
      const n = i + 1;
      const key =
        vaultDocId === undefined
          ? s3Keys.importPage(sub, importId, fileId, n)
          : documentS3Keys.page(sub, vaultDocId, n);
      const url = await getSignedUrl(
        documentsS3(),
        new GetObjectCommand({ Bucket: documentsBucket(), Key: key }),
        { expiresIn: IMPORT_TIMING.viewUrlSeconds, signingDate: now },
      );
      const size = sizes[i];
      const dims =
        Array.isArray(size) && typeof size[0] === 'number' && typeof size[1] === 'number'
          ? { width: size[0], height: size[1] }
          : {};
      return { page: n, url, ...dims, expiresAt };
    }),
  );
  return { fileId, pages: out };
}

interface FilePath {
  importId: string;
  fileId: string;
}

export const getFilePages = route<FilePath>(
  { schemas: { path: ImportFileParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const urls = await getImportFilePageUrls(auth.sub, path.importId, path.fileId);
    return json(200, urls, { correlationId, headers: NO_STORE_HEADERS });
  },
);
