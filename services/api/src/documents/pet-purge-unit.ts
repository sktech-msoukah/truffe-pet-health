// Pet purge unit `documents` (006-S, CL-12, T002 F-09) [FR-055] [FR-118] [NFR-020] [NFR-034].
// Runs inside the 003 `pet-purge` state machine BEFORE the `partition` unit, so the `PDOC#` items of the pet still exist.
// For every `PDOC#` of the pet (`Query PK=PET#<petId>, begins_with(SK, 'PDOC#')`, strongly consistent, resumable by the
// key of the last item done):
//   (a) a document attached only to this pet: `UpdateItem` -> `deleting` (`deleteStep = objects`, `#version = :v AND
//       #status = :available`), then the delete flow steps 3 and 4 (S3 objects, then [Delete `DOC#`, `COUNTERS -size, -1`]);
//       its `PDOC#` and links are in the purged partition and are removed by the `partition` unit;
//   (b) a document shared with other pets: `TransactWriteItems` [Update `DOC#` `SET petIds = remaining`, `ADD version 1`,
//       `ADD linkCount -n` (n = this pet's links), Delete `PDOC#`], `#version = :v`; a lost condition re-reads and retries;
//   (c) a document already `deleting` (a user delete in progress): resumed from its `deleteStep`;
//   (d) `pending_upload` / `processing` documents have no `PDOC#` (the processor rejects them `pet_unavailable`), `rejected`
//       ones keep the pet id until their 7-day TTL.
// The unit stops after the budget of the purge context and returns the key of the last finished item as its cursor.
// Registered explicitly (`sideEffects: false` bundles): `registerDocumentPurgeUnit(registerPetPurgeUnit)` is called by
// `pets/pet-purge-worker.ts` at module load. Logs ids and counts only.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { isTransactionCanceled, transact } from '../pets/common.ts';
import type {
  PetPurgeEvent,
  PetPurgeResult,
  PetPurgeUnitHandler,
} from '../pets/pet-purge-worker.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { expired, type PurgeCtx } from '../platform/partition-purge.ts';
import { resumeDeletion } from './delete.ts';
import {
  getDocumentItem,
  linkCountOf,
  petIdsOf,
  queryDocumentLinks,
  type DocumentItem,
} from './repository.ts';

export const DOCUMENT_PURGE_UNIT_MARKER = 'documents.pet-purge-unit';
const PAGE_SIZE = 10;
const MAX_ATTEMPTS = 3;

interface Key {
  PK: string;
  SK: string;
}

const encodeKey = (key: Key | undefined): string =>
  Buffer.from(JSON.stringify(key ?? {})).toString('base64url');

const decodeKey = (cursor: string | undefined, petId: string): Key | undefined => {
  if (cursor === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const k = parsed as Partial<Key> | null;
    return typeof k?.PK === 'string' && typeof k.SK === 'string' && k.PK === keys.pet(petId).PK
      ? { PK: k.PK, SK: k.SK }
      : undefined;
  } catch {
    return undefined;
  }
};

const ownedBy = (item: DocumentItem | undefined, sub: string): item is DocumentItem =>
  item?.ownerId === sub;

/** (a) marks the document `deleting` at `objects`, then finishes steps 3 and 4. */
async function deleteSinglePetDocument(
  ctx: PurgeCtx,
  sub: string,
  docId: string,
  doc: DocumentItem,
): Promise<void> {
  const nowIso = new Date(ctx.nowMs()).toISOString();
  await transact([
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.document(sub, docId),
        UpdateExpression:
          'SET #status = :deleting, #step = :objects, #updatedAt = :now REMOVE #expiresAt ADD #version :one',
        ConditionExpression:
          'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :available',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#step': 'deleteStep',
          '#updatedAt': 'updatedAt',
          '#expiresAt': 'expiresAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
        },
        ExpressionAttributeValues: {
          ':deleting': 'deleting',
          ':available': 'available',
          ':objects': 'objects',
          ':now': nowIso,
          ':sub': sub,
          ':v': doc.version,
          ':one': 1,
        },
      },
    },
  ]);
  await resumeDeletion(
    sub,
    { ...doc, status: 'deleting', deleteStep: 'objects', version: Number(doc.version) + 1 },
    () => expired(ctx),
  );
  ctx.deleted += 1;
}

/** (b) removes the pet from a shared document and deletes its `PDOC#`. */
async function detachPet(
  ctx: PurgeCtx,
  sub: string,
  petId: string,
  docId: string,
  first: DocumentItem,
): Promise<void> {
  let doc: DocumentItem | undefined = first;
  for (let attempt = 1; doc !== undefined; attempt += 1) {
    const remaining = petIdsOf(doc).filter((p) => p !== petId);
    const links = linkCountOf(doc) > 0 ? (await queryDocumentLinks(petId, docId)).length : 0;
    try {
      await transact([
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.document(sub, docId),
            UpdateExpression:
              'SET #petIds = :remaining, #updatedAt = :now ADD #version :one' +
              (links > 0 ? ', #linkCount :minusN' : ''),
            ConditionExpression:
              'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :available',
            ExpressionAttributeNames: {
              '#petIds': 'petIds',
              '#updatedAt': 'updatedAt',
              '#version': 'version',
              '#ownerId': 'ownerId',
              '#status': 'status',
              ...(links > 0 && { '#linkCount': 'linkCount' }),
            },
            ExpressionAttributeValues: {
              ':remaining': remaining,
              ':now': new Date(ctx.nowMs()).toISOString(),
              ':one': 1,
              ':sub': sub,
              ':v': doc.version,
              ':available': 'available',
              ...(links > 0 && { ':minusN': -links }),
            },
          },
        },
        { Delete: { TableName: mainTableName(), Key: keys.petDocumentLink(petId, docId) } },
      ]);
      ctx.deleted += 1;
      return;
    } catch (err) {
      if (
        !isTransactionCanceled(err) ||
        cancellationReasons(err)[0]?.code !== 'ConditionalCheckFailed' ||
        attempt >= MAX_ATTEMPTS
      ) {
        throw err;
      }
      doc = await getDocumentItem(sub, docId, { now: new Date(ctx.nowMs()) });
      if (!ownedBy(doc, sub) || doc.status !== 'available') return;
      if (!petIdsOf(doc).includes(petId)) return;
    }
  }
}

/** Handles one `PDOC#` of the pet. */
async function purgeDocument(
  ctx: PurgeCtx,
  sub: string,
  petId: string,
  docId: string,
): Promise<void> {
  const doc = await getDocumentItem(sub, docId, { now: new Date(ctx.nowMs()) });
  if (!ownedBy(doc, sub)) return;
  if (doc.status === 'deleting') {
    await resumeDeletion(sub, doc, () => expired(ctx));
    ctx.deleted += 1;
    return;
  }
  if (doc.status !== 'available') return;
  const pets = petIdsOf(doc);
  if (!pets.includes(petId)) return;
  if (pets.length === 1) {
    try {
      await deleteSinglePetDocument(ctx, sub, docId, doc);
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      // The document changed under us (a user edit or delete): re-read and decide again on the next pass.
      const fresh = await getDocumentItem(sub, docId, { now: new Date(ctx.nowMs()) });
      if (!ownedBy(fresh, sub)) return;
      if (fresh.status === 'deleting') {
        await resumeDeletion(sub, fresh, () => expired(ctx));
      } else if (fresh.status === 'available' && petIdsOf(fresh).length === 1) {
        await deleteSinglePetDocument(ctx, sub, docId, fresh);
      } else if (fresh.status === 'available') {
        await detachPet(ctx, sub, petId, docId, fresh);
      }
    }
    return;
  }
  await detachPet(ctx, sub, petId, docId, doc);
}

export async function purgeDocumentsUnit(
  ctx: PurgeCtx,
  event: PetPurgeEvent,
): Promise<PetPurgeResult> {
  let startKey: Key | undefined = decodeKey(event.cursor, event.petId);
  let processed = 0;
  for (;;) {
    if (expired(ctx)) return { done: false, cursor: encodeKey(startKey) };
    const page = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
        ExpressionAttributeValues: { ':pk': keys.pet(event.petId).PK, ':prefix': 'PDOC#' },
        ProjectionExpression: '#pk, #sk',
        ConsistentRead: true,
        Limit: PAGE_SIZE,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    for (const row of page.Items ?? []) {
      if (expired(ctx)) return { done: false, cursor: encodeKey(startKey) };
      const docId = String(row.SK).replace(/^PDOC#/, '');
      try {
        await purgeDocument(ctx, event.sub, event.petId, docId);
      } catch (err) {
        // The delete flow ran out of budget: the next invocation resumes the same document.
        if (err instanceof ServiceUnavailableError && expired(ctx)) {
          return { done: false, cursor: encodeKey(startKey) };
        }
        throw err;
      }
      processed += 1;
      startKey = { PK: String(row.PK), SK: String(row.SK) };
    }
    if ((page.Items?.length ?? 0) === 0 && page.LastEvaluatedKey !== undefined) {
      startKey = page.LastEvaluatedKey as Key;
    }
    if (page.LastEvaluatedKey === undefined) {
      logger.info('document purge unit done', {
        event: 'DocumentPurgeUnit',
        petId: event.petId,
        documents: processed,
      });
      return { done: true };
    }
  }
}

/**
 * Registers the `documents` unit through the 003 `registerPetPurgeUnit` (passed in: no import cycle with the worker).
 * Called explicitly by `pets/pet-purge-worker.ts` at module load; returns the bundle marker asserted by `check-bundles`.
 */
export function registerDocumentPurgeUnit(
  register: (unit: 'documents', handler: PetPurgeUnitHandler) => () => void,
): string {
  register('documents', purgeDocumentsUnit);
  return DOCUMENT_PURGE_UNIT_MARKER;
}
