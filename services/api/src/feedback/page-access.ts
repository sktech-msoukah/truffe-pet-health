// Permitted page view (CL-21, D12, data-model 008 AP-60) [FR-212] [NFR-013] [NFR-014]. Two steps, both without presigner:
//   1. `pageDecision(feedback, roles, now)`: pure and clock-injected; `allowed`, `no_page_permission` or
//      `page_permission_ended` (resolved, or `pagePermissionUntil <= now`: the permission is strict).
//   2. `resolvePageObject(sub, ref, now)`: the S3 key of the page that still exists, else `undefined` (`page_unavailable`).
//      Upload source: `imports/<sub>/<importId>/<fileId>/pages/<n>.webp`; when it is gone, the vault rendition of the
//      deterministic originals document (`idFromKey(sub, 'document', 'imp-<importId>-<fileId>')`, read directly: it exists only
//      when the import was confirmed with `keepOriginals`, so no `META` read) if that document is `available`. Vault source:
//      the document `docId` if `available`. Existence is `HeadObject`; the role has no `ListBucket`, so S3 answers 403 for a
//      missing or not-clean key (IAM F-5): 403 and 404 both mean "not there". Nothing is copied.
// Only `routes/page.ts` imports the presigner; keys come from `keys.ts` out of stored ids and are never logged.
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { documentS3Keys, s3Keys } from '@truffe-pet-health/shared/model/keys';
import { ID_SCOPES } from '@truffe-pet-health/shared/model/keys';
import { getDocumentItem } from '../documents/repository.ts';
import { documentsBucket, documentsS3 } from '../documents/storage.ts';
import { asUnavailable } from '../imports/routes/common.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { mayViewPage } from './common.ts';
import { subOfItem, type StoredImportRef } from './repository.ts';

export type PageDecision = 'allowed' | 'no_page_permission' | 'page_permission_ended';

/** Pure decision of CL-21 (the role check is also done by the route guard: a non-support role never reaches it). */
export function pageDecision(
  feedback: PlainItem,
  roles: readonly string[],
  now: Date,
): PageDecision {
  if (!mayViewPage(roles)) return 'no_page_permission';
  if (feedback.category !== 'extraction_problem' || feedback.importRef === undefined) {
    return 'no_page_permission';
  }
  // Resolving removes the permission (CL-22); a resolved report never lets a page out again.
  if (feedback.status === 'resolved') return 'page_permission_ended';
  const until =
    typeof feedback.pagePermissionUntil === 'string' ? feedback.pagePermissionUntil : undefined;
  if (until === undefined) return 'no_page_permission';
  return Date.parse(until) > now.getTime() ? 'allowed' : 'page_permission_ended';
}

const NOT_THERE_STATUSES = new Set([403, 404]);

/** `HeadObject`: true when the object exists; 403 and 404 mean absent (no `ListBucket`), anything else is a 503. */
export async function objectExists(key: string): Promise<boolean> {
  try {
    await documentsS3().send(new HeadObjectCommand({ Bucket: documentsBucket(), Key: key }));
    return true;
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    const name = err instanceof Error ? err.name : '';
    if (
      (status !== undefined && NOT_THERE_STATUSES.has(status)) ||
      name === 'NotFound' ||
      name === 'NoSuchKey' ||
      name === 'Forbidden'
    ) {
      return false;
    }
    throw asUnavailable(err);
  }
}

/** The vault page of an `available` document of `sub`, if the document and the object exist. */
async function vaultPageKey(
  sub: string,
  docId: string,
  page: number,
  now: Date,
): Promise<string | undefined> {
  const doc = await getDocumentItem(sub, docId, { consistent: true, now });
  if (doc?.status !== 'available') return undefined;
  const key = documentS3Keys.page(sub, docId, page);
  return (await objectExists(key)) ? key : undefined;
}

/** S3 key of the page to show (CL-21 order), or undefined when it no longer exists. */
export async function resolvePageObject(
  feedback: PlainItem,
  now: Date,
): Promise<string | undefined> {
  const sub = subOfItem(feedback);
  const ref = feedback.importRef as StoredImportRef;
  if (ref.source === 'vault') {
    return ref.docId === undefined ? undefined : vaultPageKey(sub, ref.docId, ref.page, now);
  }
  const uploaded = s3Keys.importPage(sub, ref.importId, ref.fileId, ref.page);
  if (await objectExists(uploaded)) return uploaded;
  const originalsDocId = idFromKey(sub, ID_SCOPES.document, `imp-${ref.importId}-${ref.fileId}`);
  return vaultPageKey(sub, originalsDocId, ref.page, now);
}
