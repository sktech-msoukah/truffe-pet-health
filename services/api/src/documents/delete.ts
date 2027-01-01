// Document delete (006-N, resumable, D9, T002) [FR-118] [NFR-020] [NFR-034].
// available -> deleting -> (links, objects, item) -> gone:
//   1. `TransactWriteItems` [Update `DOC#` -> `deleting`, `deleteStep = links` (`#version = :v AND #status = :available`),
//      Delete every `PDOC#`] so the pet lists never show a document being deleted;
//   2. every link pair (conditional deletes, `HealthRecord.docLinkCount - 1`), `deleteStep = objects`;
//   3. S3 `DeleteObjects` of every key of the document, `deleteStep = item`;
//   4. `TransactWriteItems` [Delete `DOC#` (`#status = :deleting`), `COUNTERS ADD storageBytesUsed -size, documents -1`].
// A retry on a `deleting` document resumes at `deleteStep` and needs no `If-Match`. The request stops starting steps after
// ~20 s and answers 503 with `retry-after: 2` (the retry resumes). `pending_upload` and `rejected` documents, and a
// `processing` one shown `processing_failed`, are deleted at once (no usage, no `PDOC#`, no link). Never logs titles or keys.
import { DeleteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys, gsi2 } from '@truffe-pet-health/shared/model/keys';
import { PROCESSING_FAILED_AFTER_MS } from '@truffe-pet-health/shared/documents/limits';
import { isConditionFailed, isTransactionCanceled, transact } from '../pets/common.ts';
import {
  cancellationReasons,
  conditionFailedItem,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { NotFoundError, ServiceUnavailableError } from '../platform/errors.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { logger } from '../platform/logger.ts';
import { documentsNow } from './clock.ts';
import { unlinkAllForDocument } from './links.ts';
import {
  allDocumentKeys,
  countersUpdateItem,
  documentIdOf,
  documentNotAvailable,
  getOwnedDocument,
  isProcessingFailed,
  petIdsOf,
  type DocumentItem,
} from './repository.ts';
import { deleteObjects, deleteObjectsBestEffort } from './storage.ts';
import { documentConflict } from './view.ts';

/** Time after which a delete request stops starting new steps (the API request has ~30 s). */
export const DELETE_BUDGET_MS = 20_000;
export const DELETE_RETRY_AFTER_SECONDS = 2;

export type DeleteStep = 'links' | 'objects' | 'item';

const busy = (): ServiceUnavailableError =>
  new ServiceUnavailableError({ details: { retryAfter: DELETE_RETRY_AFTER_SECONDS } });

/** `over()` is true once the budget is spent (injected clock). */
export const budgetOf = (budgetMs = DELETE_BUDGET_MS): (() => boolean) => {
  const start = documentsNow().getTime();
  return () => documentsNow().getTime() - start > budgetMs;
};

const stepOf = (item: PlainItem): DeleteStep =>
  item.deleteStep === 'objects' || item.deleteStep === 'item' ? item.deleteStep : 'links';

/** `UpdateItem SET deleteStep` of a `deleting` document; false when the document is already gone. */
async function setStep(sub: string, docId: string, step: DeleteStep): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.document(sub, docId),
        UpdateExpression: 'SET #step = :step, #updatedAt = :now',
        ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #status = :deleting',
        ExpressionAttributeNames: {
          '#step': 'deleteStep',
          '#updatedAt': 'updatedAt',
          '#ownerId': 'ownerId',
          '#status': 'status',
        },
        ExpressionAttributeValues: {
          ':step': step,
          ':now': documentsNow().toISOString(),
          ':sub': sub,
          ':deleting': 'deleting',
        },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/** Step 4: deletes the item and releases its size; a cancelled transaction on the item means it is already gone. */
export async function finishDelete(sub: string, item: DocumentItem): Promise<void> {
  const docId = documentIdOf(item);
  try {
    await transact([
      {
        Delete: {
          TableName: mainTableName(),
          Key: keys.document(sub, docId),
          ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #status = :deleting',
          ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
          ExpressionAttributeValues: { ':sub': sub, ':deleting': 'deleting' },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      countersUpdateItem({ sub, bytes: -Number(item.sizeBytes ?? 0), documents: -1 }),
    ]);
  } catch (err) {
    if (
      isTransactionCanceled(err) &&
      cancellationReasons(err)[0]?.code === 'ConditionalCheckFailed'
    ) {
      return;
    }
    throw err;
  }
}

/**
 * Resumes the delete of a `deleting` document at its `deleteStep` (links, objects, item). Throws 503 `retry-after` when
 * `over()` says the budget is spent before a step starts.
 */
export async function resumeDeletion(
  sub: string,
  item: DocumentItem,
  over: () => boolean = budgetOf(),
): Promise<void> {
  const docId = documentIdOf(item);
  let step = stepOf(item);
  if (step === 'links') {
    if (over()) throw busy();
    const links = await unlinkAllForDocument({
      sub,
      docId,
      petIds: petIdsOf(item),
      shouldStop: over,
    });
    if (!links.complete) throw busy();
    if (!(await setStep(sub, docId, 'objects'))) return;
    step = 'objects';
  }
  if (step === 'objects') {
    if (over()) throw busy();
    await deleteObjects(
      allDocumentKeys(sub, docId, typeof item.pages === 'number' ? item.pages : undefined),
    );
    if (!(await setStep(sub, docId, 'item'))) return;
    step = 'item';
  }
  if (over()) throw busy();
  await finishDelete(sub, item);
  logger.info('document deleted', { event: 'DocumentDeleted', docId, outcome: 'deleted' });
}

export interface DeleteDocumentInput {
  sub: string;
  docId: string;
  /** Version of the `If-Match` header; not needed when the document is already `deleting`. */
  expectedVersion?: number | undefined;
}

const requireVersion = (input: DeleteDocumentInput): number => {
  if (input.expectedVersion === undefined) {
    throw validationFailed([{ path: ['header', 'If-Match'], code: 'required' }]);
  }
  return input.expectedVersion;
};

/** Maps a failed condition of a conditional write on the document: 404, 409 version conflict or 409 not available. */
async function mapFailure(
  sub: string,
  current: PlainItem | undefined,
  expected: number,
): Promise<never> {
  if (current?.ownerId !== sub) throw new NotFoundError();
  if (current.version !== expected) throw await documentConflict(sub, current);
  throw documentNotAvailable(current.status);
}

/** `pending_upload`, `rejected` and `processing_failed`: one `DeleteItem`, then best-effort S3 clean-up. */
async function deleteAtOnce(
  input: DeleteDocumentInput,
  item: DocumentItem,
  expected: number,
  nowMs: number,
): Promise<void> {
  const { sub, docId } = input;
  const processing = item.status === 'processing';
  try {
    await getDocClient().send(
      new DeleteCommand({
        TableName: mainTableName(),
        Key: keys.document(sub, docId),
        ConditionExpression: processing
          ? 'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :processing AND #started < :failedBefore'
          : 'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status IN (:pending, :rejected)',
        ExpressionAttributeNames: {
          '#ownerId': 'ownerId',
          '#version': 'version',
          '#status': 'status',
          ...(processing && { '#started': 'processingStartedAt' }),
        },
        ExpressionAttributeValues: {
          ':sub': sub,
          ':v': expected,
          ...(processing
            ? {
                ':processing': 'processing',
                ':failedBefore': new Date(nowMs - PROCESSING_FAILED_AFTER_MS).toISOString(),
              }
            : { ':pending': 'pending_upload', ':rejected': 'rejected' }),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    return mapFailure(sub, conditionFailedItem(err), expected);
  }
  await deleteObjectsBestEffort(allDocumentKeys(sub, docId));
  logger.info('document deleted', { event: 'DocumentDeleted', docId, outcome: 'deleted_at_once' });
}

/** DELETE `/v1/documents/{docId}` (006-N). Resolves when the document is gone; throws 503 `retry-after` to be retried. */
export async function deleteDocument(input: DeleteDocumentInput): Promise<void> {
  const { sub, docId } = input;
  const over = budgetOf();
  const now = documentsNow();
  const item = await getOwnedDocument(sub, docId, { now });
  if (item.status === 'deleting') return resumeDeletion(sub, item, over);
  if (item.status === 'pending_upload' || item.status === 'rejected') {
    const expected = requireVersion(input);
    if (item.version !== expected) throw await documentConflict(sub, item);
    return deleteAtOnce(input, item, expected, now.getTime());
  }
  if (item.status === 'processing') {
    if (!isProcessingFailed(item, now.getTime())) throw documentNotAvailable('processing');
    const expected = requireVersion(input);
    if (item.version !== expected) throw await documentConflict(sub, item);
    return deleteAtOnce(input, item, expected, now.getTime());
  }
  const expected = requireVersion(input);
  if (item.version !== expected) throw await documentConflict(sub, item);
  const nowIso = now.toISOString();
  const docDeleteKeys = gsi2.docDelete(nowIso, sub, docId);
  try {
    await transact([
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.document(sub, docId),
          UpdateExpression:
            'SET #status = :deleting, #step = :links, #updatedAt = :now, #g2pk = :g2pk, #g2sk = :g2sk REMOVE #expiresAt ADD #version :one',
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
            ':links': 'links',
            ':now': nowIso,
            ':g2pk': docDeleteKeys.GSI2PK,
            ':g2sk': docDeleteKeys.GSI2SK,
            ':sub': sub,
            ':v': expected,
            ':one': 1,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      ...petIdsOf(item).map((petId) => ({
        Delete: { TableName: mainTableName(), Key: keys.petDocumentLink(petId, docId) },
      })),
    ]);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const first = cancellationReasons(err)[0];
    // Only a failed condition on the `DOC#` update is a business outcome; any other cancellation is an infrastructure fault.
    if (first?.code !== 'ConditionalCheckFailed') throw err;
    const current = first.item;
    if (current?.status === 'deleting' && current.ownerId === sub)
      return resumeDeletion(sub, current, over);
    return mapFailure(sub, current, expected);
  }
  await resumeDeletion(
    sub,
    { ...item, status: 'deleting', deleteStep: 'links', version: expected + 1 },
    over,
  );
}
