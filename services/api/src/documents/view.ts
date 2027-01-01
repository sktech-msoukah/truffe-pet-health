// Document view (006-E) [FR-115] [FR-117] [NFR-010]: the stored document, its derived status and its linked records.
// `linkedRecords`: per pet of the document `Query LINK#DOC#<docId>#` (skipped when `linkCount` is 0 or absent), then one
// `BatchGetItem REC#` projected on the title fields; titles are rendered like the 005 timeline in the account language.
import { BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import type { DocumentView, LinkedRecord } from '@truffe-pet-health/shared/api/documents';
import {
  HEALTH_RECORD_CATEGORIES,
  keys,
  type PrimaryKey,
} from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ConflictError, ServiceUnavailableError } from '../platform/errors.ts';
import { TITLED_ATTRIBUTES, recordTitleText } from '../records/title-text.ts';
import { readRecordOwnerContext } from '../records/repository.ts';
import { documentsNow } from './clock.ts';
import { documentListItem } from './list.ts';
import { thumbnailUrl } from './presign.ts';
import {
  documentIdOf,
  getOwnedDocument,
  linkCountOf,
  petIdsOf,
  queryDocumentLinks,
  type DocumentItem,
} from './repository.ts';

const BATCH_GET_MAX = 100;

/** Linked records of a document: `[{ petId, recordId, category, date, title }]`, newest first. */
export async function readLinkedRecords(
  sub: string,
  item: DocumentItem,
  language?: Awaited<ReturnType<typeof readRecordOwnerContext>>['language'],
): Promise<LinkedRecord[]> {
  if (linkCountOf(item) <= 0) return [];
  const docId = documentIdOf(item);
  const links = (
    await Promise.all(petIdsOf(item).map((petId) => queryDocumentLinks(petId, docId)))
  ).flat();
  if (links.length === 0) return [];
  const lang = language ?? (await readRecordOwnerContext(sub)).language;
  const names: Record<string, string> = { '#pk': 'PK', '#sk': 'SK', '#date': 'date' };
  TITLED_ATTRIBUTES.forEach((attr, i) => {
    names[`#t${i}`] = attr;
  });
  const projection = ['#pk', '#sk', '#date', ...TITLED_ATTRIBUTES.map((_, i) => `#t${i}`)].join(
    ', ',
  );
  const table = mainTableName();
  const out: LinkedRecord[] = [];
  for (let i = 0; i < links.length; i += BATCH_GET_MAX) {
    const chunk = links.slice(i, i + BATCH_GET_MAX);
    let pending: PrimaryKey[] = chunk.map((l) => keys.healthRecord(l.petId, l.recordId));
    for (let attempt = 0; pending.length > 0; attempt += 1) {
      if (attempt >= 3) throw new ServiceUnavailableError();
      const res = await getDocClient().send(
        new BatchGetCommand({
          RequestItems: {
            [table]: {
              Keys: pending,
              ProjectionExpression: projection,
              ExpressionAttributeNames: names,
              ConsistentRead: false,
            },
          },
        }),
      );
      for (const rec of res.Responses?.[table] ?? []) {
        const category: unknown = rec.category;
        if (!(HEALTH_RECORD_CATEGORIES as readonly unknown[]).includes(category)) continue;
        out.push({
          petId: String(rec.PK).replace(/^PET#/, ''),
          recordId: String(rec.SK).replace(/^REC#/, ''),
          category: category as LinkedRecord['category'],
          date: String(rec.date),
          title: recordTitleText(rec, lang),
        });
      }
      pending = (res.UnprocessedKeys?.[table]?.Keys as PrimaryKey[] | undefined) ?? [];
    }
  }
  return out.sort((a, b) =>
    a.date === b.date ? (a.recordId < b.recordId ? 1 : -1) : a.date < b.date ? 1 : -1,
  );
}

/** The wire view of a stored document (also used by the 409 `details.current` and the `PATCH` response). */
export async function buildDocumentView(sub: string, item: DocumentItem): Promise<DocumentView> {
  const now = documentsNow();
  const thumb =
    item.status === 'available' && typeof item.thumbKey === 'string'
      ? await thumbnailUrl(sub, documentIdOf(item))
      : undefined;
  const base = documentListItem(item, now.getTime(), thumb);
  const linkedRecords = item.status === 'available' ? await readLinkedRecords(sub, item) : [];
  return {
    ...base,
    ...(typeof item.notes === 'string' && { notes: item.notes }),
    ...(Array.isArray(item.pageSizes) && { pageSizes: item.pageSizes as [number, number][] }),
    linkedRecords,
  };
}

/** 006-E: strongly consistent `GetItem`, expired or foreign ids are 404. */
export async function getDocumentView(sub: string, docId: string): Promise<DocumentView> {
  const item = await getOwnedDocument(sub, docId, { now: documentsNow() });
  return buildDocumentView(sub, item);
}

/** 409 `VERSION_CONFLICT` with `details.current` = the stored document as a view (read through `ddb-errors.ts`, CL-26). */
export async function documentConflict(sub: string, current: DocumentItem): Promise<ConflictError> {
  return new ConflictError({ details: { current: await buildDocumentView(sub, current) } });
}
