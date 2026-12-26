// Record-document links (006-L link, 006-M unlink, 006-R/006-N clean-ups; T002 amendments) [FR-117] [FR-082] [NFR-034].
// A link is a pair of items in the pet partition (`LINK#REC#<recordId>#DOC#<docId>` and its mirror) written and deleted
// in ONE transaction with the counters `HealthRecord.docLinkCount` and `Document.linkCount` (<= 20 each, no `version`
// bump of the record, D8). Pair deletes are conditional (`attribute_exists(PK)` on the `LINK#REC#` item) so that two
// writers removing the same link never decrement a counter twice. Condition failures are read only through
// `platform/ddb-errors.ts`. Logs: ids and counts only.
import type { RecordDocumentLink } from '@truffe-pet-health/shared/api/documents';
import { DOCUMENT_LIMITS } from '@truffe-pet-health/shared/documents/limits';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { isTransactionCanceled, transact } from '../pets/common.ts';
import { cancellationReasons, type CancellationReason } from '../platform/ddb-errors.ts';
import { mainTableName } from '../platform/ddb.ts';
import { LimitReachedError, NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { getOwnedRecordItem } from '../records/repository.ts';
import { documentsNow } from './clock.ts';
import {
  buildLinkItems,
  buildPetDocumentLinkItem,
  documentNotAvailable,
  getOwnedDocument,
  petIdsOf,
  queryDocumentLinks,
  queryRecordLinks,
} from './repository.ts';

export interface LinkInput {
  sub: string;
  petId: string;
  recordId: string;
  docId: string;
}

const failed = (reason: CancellationReason | undefined): boolean =>
  reason?.code === 'ConditionalCheckFailed';

const MAX_LINK_ATTEMPTS = 2;

/**
 * 006-L: links a document and a record (idempotent). Requires an active pet, a record of this pet owned by the caller
 * and an `available` document; adds the pet to the document when it is missing (<= 10). Failure precedence (T002):
 * `META` (404 / 409 `pet_not_active`), record missing (404), document missing (404) or not available (409), existing
 * link (200 replay, whatever the counters say), a lost `petIds` branch (one re-read), then the counters
 * (409 `LIMIT_REACHED` `links_per_record` / `links_per_document`, 400 `too_many_pets`).
 */
export async function linkDocument(input: LinkInput): Promise<RecordDocumentLink> {
  const { sub, petId, recordId, docId } = input;
  await loadOwnedPet(sub, petId, { requireActive: true });
  const table = mainTableName();
  for (let attempt = 1; ; attempt += 1) {
    const nowDate = documentsNow();
    const doc = await getOwnedDocument(sub, docId, { now: nowDate });
    if (doc.status !== 'available') throw documentNotAvailable(doc.status);
    const attached = petIdsOf(doc).includes(petId);
    const now = nowDate.toISOString();
    const [linkRec, linkDoc] = buildLinkItems({ sub, petId, recordId, docId, linkedAt: now });
    const items: NonNullable<Parameters<typeof transact>[0]> = [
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
      {
        Update: {
          TableName: table,
          Key: keys.healthRecord(petId, recordId),
          UpdateExpression: 'ADD #dlc :one',
          ConditionExpression:
            'attribute_exists(PK) AND #ownerId = :sub AND (attribute_not_exists(#dlc) OR #dlc < :max)',
          ExpressionAttributeNames: { '#dlc': 'docLinkCount', '#ownerId': 'ownerId' },
          ExpressionAttributeValues: {
            ':one': 1,
            ':sub': sub,
            ':max': DOCUMENT_LIMITS.maxLinksPerRecord,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Update: {
          TableName: table,
          Key: keys.document(sub, docId),
          UpdateExpression: attached
            ? 'ADD #linkCount :one'
            : 'SET #petIds = list_append(#petIds, :petList), #updatedAt = :now ADD #linkCount :one, #version :one',
          ConditionExpression: attached
            ? 'attribute_exists(PK) AND #ownerId = :sub AND #status = :available AND (attribute_not_exists(#linkCount) OR #linkCount < :max) AND contains(#petIds, :petId)'
            : 'attribute_exists(PK) AND #ownerId = :sub AND #status = :available AND (attribute_not_exists(#linkCount) OR #linkCount < :max) AND NOT contains(#petIds, :petId) AND size(#petIds) < :maxPets',
          ExpressionAttributeNames: {
            '#linkCount': 'linkCount',
            '#petIds': 'petIds',
            '#ownerId': 'ownerId',
            '#status': 'status',
            ...(!attached && { '#updatedAt': 'updatedAt', '#version': 'version' }),
          },
          ExpressionAttributeValues: {
            ':one': 1,
            ':sub': sub,
            ':available': 'available',
            ':max': DOCUMENT_LIMITS.maxLinksPerDocument,
            ':petId': petId,
            ...(!attached && {
              ':petList': [petId],
              ':now': now,
              ':maxPets': DOCUMENT_LIMITS.maxPetsPerDocument,
            }),
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
    ];
    if (!attached) {
      items.push({
        Put: {
          TableName: table,
          Item: buildPetDocumentLinkItem(doc, petId),
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      });
    }
    const linkIndex = items.length;
    items.push(
      {
        Put: {
          TableName: table,
          Item: linkRec,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      { Put: { TableName: table, Item: linkDoc, ConditionExpression: 'attribute_not_exists(PK)' } },
    );
    try {
      await transact(items);
      return { petId, recordId, docId, linkedAt: now };
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const reasons = cancellationReasons(err);
      const [meta, rec, docReason] = reasons;
      if (failed(meta)) {
        if (meta?.item?.ownerId !== sub || meta.item.status === 'deleting')
          throw new NotFoundError();
        throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
      }
      if (failed(rec) && rec?.item?.ownerId !== sub) throw new NotFoundError();
      if (failed(docReason)) {
        if (docReason?.item?.ownerId !== sub) throw new NotFoundError();
        if (docReason.item.status !== 'available')
          throw documentNotAvailable(docReason.item.status);
      }
      const linkReason = reasons[linkIndex];
      if (failed(linkReason)) {
        const linkedAt = linkReason?.item?.linkedAt;
        return { petId, recordId, docId, linkedAt: typeof linkedAt === 'string' ? linkedAt : now };
      }
      if (failed(docReason)) {
        const nowAttached = petIdsOf(docReason?.item ?? {}).includes(petId);
        if (nowAttached !== attached && attempt < MAX_LINK_ATTEMPTS) continue;
      }
      if (failed(rec)) {
        throw new LimitReachedError({
          details: { limit: 'links_per_record', max: DOCUMENT_LIMITS.maxLinksPerRecord },
        });
      }
      if (failed(docReason)) {
        const linkCount = Number(docReason?.item?.linkCount ?? 0);
        if (linkCount >= DOCUMENT_LIMITS.maxLinksPerDocument) {
          throw new LimitReachedError({
            details: { limit: 'links_per_document', max: DOCUMENT_LIMITS.maxLinksPerDocument },
          });
        }
        if (!attached) throw validationFailed([{ path: ['path', 'petId'], code: 'too_many_pets' }]);
      }
      throw err;
    }
  }
}

export interface RemovePairInput extends LinkInput {
  /** Decrement `Document.linkCount` (false when the document itself is being deleted). */
  touchDoc: boolean;
  /** Decrement `HealthRecord.docLinkCount` (false when the record partition is being purged). */
  touchRecord: boolean;
}

const MAX_REMOVE_ATTEMPTS = 3;

/**
 * Deletes one link pair with its counter decrements in one transaction. Returns false when the pair was already gone
 * (no counter touched). A cancellation caused only by a missing `REC#` or `DOC#` (the other side was deleted) retries
 * without that update: the pair is still removed.
 */
export async function removeLinkPair(input: RemovePairInput): Promise<boolean> {
  const { sub, petId, recordId, docId } = input;
  const table = mainTableName();
  let touchDoc = input.touchDoc;
  let touchRecord = input.touchRecord;
  const [linkRec, linkDoc] = keys.recordDocumentLinks(petId, recordId, docId);
  for (let attempt = 1; attempt <= MAX_REMOVE_ATTEMPTS; attempt += 1) {
    const items: NonNullable<Parameters<typeof transact>[0]> = [
      {
        Delete: {
          TableName: table,
          Key: linkRec,
          ConditionExpression: 'attribute_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      { Delete: { TableName: table, Key: linkDoc } },
    ];
    let recIndex: number | undefined;
    let docIndex: number | undefined;
    if (touchRecord) {
      recIndex = items.length;
      items.push({
        Update: {
          TableName: table,
          Key: keys.healthRecord(petId, recordId),
          UpdateExpression: 'ADD #dlc :minusOne',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#dlc': 'docLinkCount' },
          ExpressionAttributeValues: { ':minusOne': -1 },
        },
      });
    }
    if (touchDoc) {
      docIndex = items.length;
      items.push({
        Update: {
          TableName: table,
          Key: keys.document(sub, docId),
          UpdateExpression: 'ADD #linkCount :minusOne',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#linkCount': 'linkCount' },
          ExpressionAttributeValues: { ':minusOne': -1 },
        },
      });
    }
    try {
      await transact(items);
      return true;
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const reasons = cancellationReasons(err);
      if (failed(reasons[0])) return false;
      let changed = false;
      if (recIndex !== undefined && failed(reasons[recIndex])) {
        touchRecord = false;
        changed = true;
      }
      if (docIndex !== undefined && failed(reasons[docIndex])) {
        touchDoc = false;
        changed = true;
      }
      if (!changed) throw err;
    }
  }
  throw new NotFoundError();
}

/**
 * 006-M: unlinks (idempotent: 204 also when no link existed on the caller's own record). Needs an active pet and a record
 * of this pet owned by the caller (404 otherwise).
 */
export async function unlinkDocument(input: LinkInput): Promise<void> {
  await loadOwnedPet(input.sub, input.petId, { requireActive: true });
  await getOwnedRecordItem(input.sub, input.petId, input.recordId);
  await removeLinkPair({ ...input, touchDoc: true, touchRecord: true });
}

/**
 * 006-R (005-B step 0): removes every link of a record (pair, `Document.linkCount - 1`, `HealthRecord.docLinkCount - 1`).
 * The documents stay. Returns the number of pairs removed. Called by the record delete before the 005 steps.
 */
export async function unlinkAllForRecord(input: {
  sub: string;
  petId: string;
  recordId: string;
}): Promise<number> {
  const links = await queryRecordLinks(input.petId, input.recordId);
  let removed = 0;
  for (const link of links) {
    if (
      await removeLinkPair({
        sub: input.sub,
        petId: input.petId,
        recordId: input.recordId,
        docId: link.docId,
        touchDoc: true,
        touchRecord: true,
      })
    ) {
      removed += 1;
    }
  }
  return removed;
}

/**
 * 006-N step 2: removes every link of a document on its pets (pair and `HealthRecord.docLinkCount - 1`; the document is
 * being deleted, so its counter is left alone). `shouldStop` is checked before each pair (time budget): the result says
 * whether every link is gone (`complete`), so the caller can answer 503 and resume.
 */
export async function unlinkAllForDocument(input: {
  sub: string;
  docId: string;
  petIds: readonly string[];
  shouldStop?: () => boolean;
}): Promise<{ removed: number; complete: boolean }> {
  let removed = 0;
  for (const petId of input.petIds) {
    const links = await queryDocumentLinks(petId, input.docId);
    for (const link of links) {
      if (input.shouldStop?.() === true) return { removed, complete: false };
      if (
        await removeLinkPair({
          sub: input.sub,
          petId,
          recordId: link.recordId,
          docId: input.docId,
          touchDoc: false,
          touchRecord: true,
        })
      ) {
        removed += 1;
      }
    }
  }
  return { removed, complete: true };
}
