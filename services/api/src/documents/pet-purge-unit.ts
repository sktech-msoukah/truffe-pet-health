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
//   (c') (fix R-13) a `deleting` document of this pet whose `PDOC#` the user delete already removed (step 1): a second pass
//       `Query USER# DOC#` filtered on status and `contains(petIds)` resumes it; the cursor carries a phase marker;
//   (d) `pending_upload` / `processing` documents have no `PDOC#` (the processor rejects them `pet_unavailable`), `rejected`
//       ones keep the pet id until their 7-day TTL.
// The unit stops after the budget of the purge context and returns the key of the last finished item as its cursor.
// Registered explicitly (`sideEffects: false` bundles): `registerDocumentPurgeUnit(registerPetPurgeUnit)` is called by
// `pets/pet-purge-worker.ts` at module load. Logs ids and counts only.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { keys, gsi2 } from '@truffe-pet-health/shared/model/keys';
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

/** Cursor: the key of the last `PDOC#` done (phase 1), or `{ phase: 'deleting', key }` once the `DOC#` pass runs (fix R-13). */
interface Cursor {
  phase: 'pdoc' | 'deleting';
  key: Key | undefined;
}

const encodeCursor = (phase: Cursor['phase'], key: Key | undefined): string =>
  Buffer.from(
    JSON.stringify(phase === 'pdoc' ? (key ?? {}) : { phase, key: key ?? null }),
  ).toString('base64url');

const isKey = (k: Partial<Key> | null | undefined): k is Key =>
  typeof k?.PK === 'string' && typeof k.SK === 'string';

const decodeCursor = (cursor: string | undefined, petId: string, sub: string): Cursor => {
  if (cursor === undefined) return { phase: 'pdoc', key: undefined };
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as
      (Partial<Key> & { phase?: unknown; key?: Partial<Key> | null }) | null;
    if (parsed?.phase === 'deleting') {
      const k = parsed.key;
      return {
        phase: 'deleting',
        key: isKey(k) && k.PK === keys.userCounters(sub).PK ? { PK: k.PK, SK: k.SK } : undefined,
      };
    }
    return {
      phase: 'pdoc',
      key:
        isKey(parsed) && parsed.PK === keys.pet(petId).PK
          ? { PK: parsed.PK, SK: parsed.SK }
          : undefined,
    };
  } catch {
    return { phase: 'pdoc', key: undefined };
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
  const docDeleteKeys = gsi2.docDelete(nowIso, sub, docId);
  await transact([
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.document(sub, docId),
        UpdateExpression:
          'SET #status = :deleting, #step = :objects, #updatedAt = :now, #g2pk = :g2pk, #g2sk = :g2sk REMOVE #expiresAt ADD #version :one',
        ConditionExpression:
          'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :available',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#step': 'deleteStep',
          '#updatedAt': 'updatedAt',
          '#expiresAt': 'expiresAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
          '#g2pk': 'GSI2PK',
          '#g2sk': 'GSI2SK',
        },
        ExpressionAttributeValues: {
          ':deleting': 'deleting',
          ':available': 'available',
          ':objects': 'objects',
          ':now': nowIso,
          ':g2pk': docDeleteKeys.GSI2PK,
          ':g2sk': docDeleteKeys.GSI2SK,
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

/**
 * Fix R-13: a user delete removes the `PDOC#` in its step 1, so a document interrupted after it is not reachable from the
 * pet partition. Second pass: `Query USER#<sub>, begins_with(SK, 'DOC#')` (main table, strongly consistent, paginated, no
 * Scan) filtered on `#status = deleting AND contains(#petIds, :pet)`, each hit resumed through `purgeDocument`.
 */
async function resumeDeletingDocuments(
  ctx: PurgeCtx,
  event: PetPurgeEvent,
  start: Key | undefined,
): Promise<PetPurgeResult> {
  let startKey = start;
  let processed = 0;
  for (;;) {
    if (expired(ctx)) return { done: false, cursor: encodeCursor('deleting', startKey) };
    const page = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        FilterExpression: '#status = :deleting AND contains(#petIds, :pet)',
        ExpressionAttributeNames: {
          '#pk': 'PK',
          '#sk': 'SK',
          '#status': 'status',
          '#petIds': 'petIds',
        },
        ExpressionAttributeValues: {
          ':pk': keys.userCounters(event.sub).PK,
          ':prefix': 'DOC#',
          ':deleting': 'deleting',
          ':pet': event.petId,
        },
        ProjectionExpression: '#pk, #sk',
        ConsistentRead: true,
        Limit: PAGE_SIZE,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    for (const row of page.Items ?? []) {
      if (expired(ctx)) return { done: false, cursor: encodeCursor('deleting', startKey) };
      if (!String(row.SK).startsWith('DOC#')) continue;
      const docId = String(row.SK).replace(/^DOC#/, '');
      try {
        await purgeDocument(ctx, event.sub, event.petId, docId);
      } catch (err) {
        if (err instanceof ServiceUnavailableError && expired(ctx)) {
          return { done: false, cursor: encodeCursor('deleting', startKey) };
        }
        throw err;
      }
      processed += 1;
      startKey = { PK: String(row.PK), SK: String(row.SK) };
    }
    if (page.LastEvaluatedKey === undefined) {
      logger.info('document purge unit done', {
        event: 'DocumentPurgeUnit',
        petId: event.petId,
        resumedDeleting: processed,
      });
      return { done: true };
    }
    startKey = page.LastEvaluatedKey as Key;
  }
}

export async function purgeDocumentsUnit(
  ctx: PurgeCtx,
  event: PetPurgeEvent,
): Promise<PetPurgeResult> {
  const cursor = decodeCursor(event.cursor, event.petId, event.sub);
  if (cursor.phase === 'deleting') return resumeDeletingDocuments(ctx, event, cursor.key);
  let startKey: Key | undefined = cursor.key;
  let processed = 0;
  for (;;) {
    if (expired(ctx)) return { done: false, cursor: encodeCursor('pdoc', startKey) };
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
      if (expired(ctx)) return { done: false, cursor: encodeCursor('pdoc', startKey) };
      const docId = String(row.SK).replace(/^PDOC#/, '');
      try {
        await purgeDocument(ctx, event.sub, event.petId, docId);
      } catch (err) {
        // The delete flow ran out of budget: the next invocation resumes the same document.
        if (err instanceof ServiceUnavailableError && expired(ctx)) {
          return { done: false, cursor: encodeCursor('pdoc', startKey) };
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
      logger.info('document purge unit pet pass done', {
        event: 'DocumentPurgeUnit',
        petId: event.petId,
        documents: processed,
      });
      return resumeDeletingDocuments(ctx, event, undefined);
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
