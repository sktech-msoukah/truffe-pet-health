// Document metadata update (006-K, CL-03, CL-12, CL-26; T002 F-07) [FR-115] [FR-213] [NFR-034].
// `PATCH /v1/documents/{docId}` with `If-Match`: title, type, date, pets and notes of an `available` document.
//   - plain update (`UpdateItem`) when no pet is added or removed and no `PDOC#` copy needs a rewrite;
//   - otherwise one `TransactWriteItems` [Update `DOC#`, `PDOC#` puts for added pets and for kept pets when a display
//     field changed (with `LSI1SK`), ConditionCheck `META` active for added pets, per removed pet: Delete `PDOC#` and every
//     link pair with `HealthRecord.docLinkCount - 1`] (<= 100 items: <= 10 pets and <= 20 links).
// A removal also carries `ADD linkCount -N` and the guard `linkCount = :readLinkCount`: a link written after the pair
// query cancels the transaction, the request re-reads and retries (then 409 `VERSION_CONFLICT`). Pair deletes are
// conditional (`attribute_exists(PK)`); a lost pair or a missing `REC#` re-queries. `docDate` null clears the date and
// restores `sortDate = createdLocalDate`. Never logs titles or notes (CL-21).
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DocumentPatch, DocumentView } from '@truffe-pet-health/shared/api/documents';
import { documentSortDate, keys } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { isConditionFailed, isTransactionCanceled, transact } from '../pets/common.ts';
import {
  cancellationReasons,
  conditionFailedItem,
  type CancellationReason,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { readOwnerContext } from '../platform/owner-context.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { documentsNow } from './clock.ts';
import {
  buildPetDocumentLinkItem,
  documentIdOf,
  documentLsi1,
  documentNotAvailable,
  getOwnedDocument,
  linkCountOf,
  petIdsOf,
  queryDocumentLinks,
  type DocumentItem,
} from './repository.ts';
import { buildDocumentView, documentConflict } from './view.ts';

export interface UpdateDocumentInput {
  sub: string;
  docId: string;
  /** Version of the `If-Match` header. */
  expectedVersion: number;
  patch: DocumentPatch;
}

const MAX_ATTEMPTS = 3;
const failed = (reason: CancellationReason | undefined): boolean =>
  reason?.code === 'ConditionalCheckFailed';

interface Changes {
  set: Record<string, unknown>;
  remove: string[];
  displayChanged: boolean;
}

/** The attribute changes of a patch (`sortDate` and `LSI1SK` follow `docDate`). */
function changesOf(stored: DocumentItem, patch: DocumentPatch, petIds: string[]): Changes {
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.docType !== undefined) set.docType = patch.docType;
  if (patch.notes === null) remove.push('notes');
  else if (patch.notes !== undefined) set.notes = patch.notes;
  if (patch.petIds !== undefined) set.petIds = petIds;
  const docId = documentIdOf(stored);
  if (patch.docDate !== undefined) {
    const sortDate = documentSortDate(patch.docDate ?? undefined, String(stored.createdLocalDate));
    if (patch.docDate === null) remove.push('docDate');
    else set.docDate = patch.docDate;
    set.sortDate = sortDate;
    set.LSI1SK = documentLsi1(sortDate, docId);
  }
  return {
    set,
    remove,
    displayChanged:
      patch.title !== undefined || patch.docType !== undefined || patch.docDate !== undefined,
  };
}

/** The stored item after the update (a transaction returns nothing). */
function applyChanges(
  stored: DocumentItem,
  changes: Changes,
  nowIso: string,
  linkDelta: number,
): DocumentItem {
  const out: DocumentItem = {
    ...stored,
    ...changes.set,
    updatedAt: nowIso,
    version: Number(stored.version) + 1,
    ...(linkDelta !== 0 && { linkCount: Math.max(0, linkCountOf(stored) + linkDelta) }),
  };
  for (const name of changes.remove) delete out[name];
  return out;
}

interface DocUpdateParts {
  UpdateExpression: string;
  names: Record<string, string>;
  values: Record<string, unknown>;
}

function docUpdateParts(changes: Changes, nowIso: string, linkDelta: number): DocUpdateParts {
  const names: Record<string, string> = {
    '#ownerId': 'ownerId',
    '#status': 'status',
    '#version': 'version',
    '#updatedAt': 'updatedAt',
  };
  const values: Record<string, unknown> = { ':now': nowIso, ':one': 1, ':available': 'available' };
  const sets = ['#updatedAt = :now'];
  let n = 0;
  for (const [attr, value] of Object.entries(changes.set)) {
    names[`#f${n}`] = attr;
    values[`:f${n}`] = value;
    sets.push(`#f${n} = :f${n}`);
    n += 1;
  }
  const removes: string[] = [];
  for (const attr of changes.remove) {
    names[`#f${n}`] = attr;
    removes.push(`#f${n}`);
    n += 1;
  }
  const adds = ['#version :one'];
  if (linkDelta !== 0) {
    names['#linkCount'] = 'linkCount';
    values[':linkDelta'] = linkDelta;
    adds.push('#linkCount :linkDelta');
  }
  return {
    UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''} ADD ${adds.join(', ')}`,
    names,
    values,
  };
}

/** Maps a failed condition on the document itself: 404, not available, version conflict. */
async function documentFailure(
  sub: string,
  current: PlainItem | undefined,
  expected: number,
): Promise<'retry'> {
  if (current?.ownerId !== sub) throw new NotFoundError();
  if (current.status !== 'available') throw documentNotAvailable(current.status);
  if (current.version !== expected) throw await documentConflict(sub, current);
  return 'retry';
}

const petFailure = (reason: CancellationReason | undefined, sub: string): never => {
  const meta = reason?.item;
  if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
  throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
};

export async function updateDocument(input: UpdateDocumentInput): Promise<DocumentView> {
  const { sub, docId, expectedVersion, patch } = input;
  if (typeof patch.docDate === 'string') {
    const today = todayInZone((await readOwnerContext(sub)).timeZone, documentsNow());
    if (patch.docDate > today) {
      throw validationFailed([{ path: ['body', 'docDate'], code: 'date_in_future' }]);
    }
  }
  const table = mainTableName();
  // Records whose `REC#` is gone (orphan pair): their counter update is dropped on the retry, the pair is still deleted.
  const skipRecordUpdate = new Set<string>();
  for (let attempt = 1; ; attempt += 1) {
    const now = documentsNow();
    const nowIso = now.toISOString();
    const stored = await getOwnedDocument(sub, docId, { now });
    if (stored.status !== 'available') throw documentNotAvailable(stored.status);
    if (stored.version !== expectedVersion) throw await documentConflict(sub, stored);

    const oldPets = petIdsOf(stored);
    const newPets = patch.petIds ?? oldPets;
    const added = newPets.filter((p) => !oldPets.includes(p));
    const removed = oldPets.filter((p) => !newPets.includes(p));
    const kept = newPets.filter((p) => oldPets.includes(p));
    for (const petId of added) await loadOwnedPet(sub, petId, { requireActive: true });

    const changes = changesOf(stored, patch, newPets);
    const needsTransaction =
      added.length > 0 || removed.length > 0 || (changes.displayChanged && kept.length > 0);

    if (!needsTransaction) {
      const parts = docUpdateParts(changes, nowIso, 0);
      try {
        const out = await getDocClient().send(
          new UpdateCommand({
            TableName: table,
            Key: keys.document(sub, docId),
            UpdateExpression: parts.UpdateExpression,
            ConditionExpression:
              'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :available',
            ExpressionAttributeNames: parts.names,
            ExpressionAttributeValues: { ...parts.values, ':sub': sub, ':v': expectedVersion },
            ReturnValues: 'ALL_NEW',
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          }),
        );
        return buildDocumentView(sub, out.Attributes as DocumentItem);
      } catch (err) {
        if (!isConditionFailed(err)) throw err;
        await documentFailure(sub, conditionFailedItem(err), expectedVersion);
        throw err;
      }
    }

    // Links of the removed pets (skipped when the counter says there is none).
    const pairs =
      removed.length > 0 && linkCountOf(stored) > 0
        ? (await Promise.all(removed.map((petId) => queryDocumentLinks(petId, docId)))).flat()
        : [];
    const linkDelta = -pairs.length;
    const updated = applyChanges(stored, changes, nowIso, linkDelta);
    const parts = docUpdateParts(changes, nowIso, linkDelta);
    const items: NonNullable<Parameters<typeof transact>[0]> = [
      {
        Update: {
          TableName: table,
          Key: keys.document(sub, docId),
          UpdateExpression: parts.UpdateExpression,
          ConditionExpression:
            'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :available' +
            (removed.length > 0
              ? ' AND (attribute_not_exists(#linkCount) OR #linkCount = :readLinkCount)'
              : ''),
          ExpressionAttributeNames: {
            ...parts.names,
            ...(removed.length > 0 && { '#linkCount': 'linkCount' }),
          },
          ExpressionAttributeValues: {
            ...parts.values,
            ':sub': sub,
            ':v': expectedVersion,
            ...(removed.length > 0 && { ':readLinkCount': linkCountOf(stored) }),
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
    ];
    const pairIndexes: number[] = [];
    const recordIndexes: { index: number; key: string }[] = [];
    for (const petId of removed) {
      items.push({ Delete: { TableName: table, Key: keys.petDocumentLink(petId, docId) } });
      for (const link of pairs.filter((p) => p.petId === petId)) {
        const [linkRec, linkDoc] = keys.recordDocumentLinks(petId, link.recordId, docId);
        pairIndexes.push(items.length);
        items.push(
          {
            Delete: {
              TableName: table,
              Key: linkRec,
              ConditionExpression: 'attribute_exists(PK)',
              ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
            },
          },
          { Delete: { TableName: table, Key: linkDoc } },
        );
        const recordKey = `${petId}#${link.recordId}`;
        if (skipRecordUpdate.has(recordKey)) continue;
        recordIndexes.push({ index: items.length, key: recordKey });
        items.push({
          Update: {
            TableName: table,
            Key: keys.healthRecord(petId, link.recordId),
            UpdateExpression: 'ADD #dlc :minusOne',
            ConditionExpression: 'attribute_exists(PK)',
            ExpressionAttributeNames: { '#dlc': 'docLinkCount' },
            ExpressionAttributeValues: { ':minusOne': -1 },
          },
        });
      }
    }
    const checkIndexes: number[] = [];
    for (const petId of added) {
      checkIndexes.push(items.length);
      items.push(
        {
          ConditionCheck: {
            TableName: table,
            Key: keys.pet(petId),
            ConditionExpression: '#ownerId = :sub AND #status = :active',
            ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
            ExpressionAttributeValues: { ':sub': sub, ':active': 'active' },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        { Put: { TableName: table, Item: buildPetDocumentLinkItem(updated, petId) } },
      );
    }
    if (changes.displayChanged) {
      for (const petId of kept) {
        items.push({ Put: { TableName: table, Item: buildPetDocumentLinkItem(updated, petId) } });
      }
    }

    try {
      await transact(items);
      return buildDocumentView(sub, updated);
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const reasons = cancellationReasons(err);
      if (failed(reasons[0])) {
        await documentFailure(sub, reasons[0]?.item, expectedVersion);
        // Same version and status: a link was written after the read (`linkCount` guard): re-read, then 409.
        if (attempt >= MAX_ATTEMPTS) throw await documentConflict(sub, reasons[0]!.item!);
        continue;
      }
      for (const index of checkIndexes) if (failed(reasons[index])) petFailure(reasons[index], sub);
      const lostRecords = recordIndexes.filter(({ index }) => failed(reasons[index]));
      for (const { key } of lostRecords) skipRecordUpdate.add(key);
      const lostPair = pairIndexes.some((index) => failed(reasons[index]));
      if ((lostPair || lostRecords.length > 0) && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
}
