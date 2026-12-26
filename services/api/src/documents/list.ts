// Vault lists (006-B all, 006-C one pet, 006-D batch status) [FR-114] [FR-115] [FR-116] (CL-13, T002 F-03).
// - all documents: `Query LSI1 PK=USER#<sub>, begins_with(LSI1SK, 'DOC#')`, newest sort date first;
// - one pet: `loadOwnedPet` (strongly consistent) then `Query LSI1 PK=PET#<petId>, begins_with(LSI1SK, 'PDOC#')`, the full
//   items from one `BatchGetItem` (the `PDOC#` copy holds only the list fields);
// - `ids`: `BatchGetItem` of <= 10 ids in the order asked, unknown and expired ids omitted (upload polling).
// Every item goes through `isExpired` and the derived `processing_failed`. Thumbnails only for `available` items.
// The cursor is signed and bound to the caller, the pet and the type filter. Titles are never logged.
import type {
  DocumentListItem,
  DocumentPage,
  ListDocumentsQuery,
} from '@truffe-pet-health/shared/api/documents';
import { isExpired, keys } from '@truffe-pet-health/shared/model/keys';
import { decodeCursor, encodeCursor } from '../platform/cursor.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { documentsNow } from './clock.ts';
import { thumbnailUrl } from './presign.ts';
import {
  batchGetDocuments,
  displayState,
  documentIdOf,
  petIdsOf,
  queryLsi1Page,
  type DocumentItem,
} from './repository.ts';

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Wire list item of a stored document (`thumbUrl` is passed in, only for `available` items). */
export function documentListItem(
  item: DocumentItem,
  nowMs: number,
  thumbUrl?: string,
): DocumentListItem {
  const state = displayState(item, nowMs);
  const out: Record<string, unknown> = {
    docId: documentIdOf(item),
    title: item.title,
    docType: item.docType,
    petIds: petIdsOf(item),
    status: state.status,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    version: item.version,
  };
  if (str(item.docDate) !== undefined) out.docDate = item.docDate;
  if (state.reason !== undefined) out.reason = state.reason;
  if (str(item.mime) !== undefined) out.mime = item.mime;
  if (num(item.sizeBytes) !== undefined) out.sizeBytes = item.sizeBytes;
  if (num(item.pages) !== undefined) out.pages = item.pages;
  if (thumbUrl !== undefined) out.thumbUrl = thumbUrl;
  if (state.status === 'available' || state.status === 'deleting') {
    out.linkCount = num(item.linkCount) ?? 0;
  }
  return out as unknown as DocumentListItem;
}

/** Items with their thumbnail address (`available` only). */
export async function toListItems(
  sub: string,
  items: readonly DocumentItem[],
  now: Date,
): Promise<DocumentListItem[]> {
  return Promise.all(
    items.map(async (item) => {
      const thumb =
        item.status === 'available' && typeof item.thumbKey === 'string'
          ? await thumbnailUrl(sub, documentIdOf(item))
          : undefined;
      return documentListItem(item, now.getTime(), thumb);
    }),
  );
}

const fingerprint = (sub: string, q: ListDocumentsQuery): string =>
  `documents:list:${sub}:${q.petId ?? ''}:${[...(q.types ?? [])].sort().join(',')}`;

const notExpired =
  (now: Date) =>
  (item: PlainItem): boolean =>
    !isExpired(typeof item.expiresAt === 'number' ? item.expiresAt : undefined, now);

export async function listDocuments(sub: string, query: ListDocumentsQuery): Promise<DocumentPage> {
  const now = documentsNow();
  if (query.ids !== undefined) {
    const found = await batchGetDocuments(sub, query.ids, { consistent: false, now });
    return { items: await toListItems(sub, found, now) };
  }
  if (query.petId !== undefined) await loadOwnedPet(sub, query.petId, { consistent: true });
  const partition = query.petId === undefined ? keys.userProfile(sub).PK : keys.pet(query.petId).PK;
  const q = fingerprint(sub, query);
  const startKey =
    query.cursor === undefined
      ? undefined
      : await decodeCursor(query.cursor, { q, partitionKey: partition });
  const page = await queryLsi1Page({
    partition,
    prefix: query.petId === undefined ? 'DOC#' : 'PDOC#',
    types: query.types,
    limit: query.limit,
    startKey,
    keep: query.petId === undefined ? notExpired(now) : () => true,
  });
  let documents: DocumentItem[] = page.items;
  if (query.petId !== undefined) {
    documents = await batchGetDocuments(
      sub,
      page.items.map((link) => String(link.docId)),
      { consistent: false, now },
    );
  }
  const items = await toListItems(sub, documents, now);
  return {
    items,
    ...(page.lastKey !== undefined && { nextCursor: await encodeCursor({ q, k: page.lastKey }) }),
  };
}
