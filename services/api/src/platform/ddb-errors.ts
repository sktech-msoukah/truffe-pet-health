// Condition-failure items are wire format (plan D4, data-model.md section 5) [FR-053] [NFR-034].
// `ConditionalCheckFailedException.Item` and `TransactionCanceledException.CancellationReasons[].Item` come back
// as DynamoDB AttributeValues (`{ version: { N: '3' } }`), NOT unmarshalled by the DocumentClient. Every 409 that
// needs the current item reads it through this module. Plain items (already unmarshalled) are accepted too.
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';

export type PlainItem = Record<string, unknown>;

const WIRE_TYPES = new Set(['S', 'N', 'B', 'SS', 'NS', 'BS', 'M', 'L', 'NULL', 'BOOL']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isWireAttribute = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && WIRE_TYPES.has(keys[0]!);
};

/** Unmarshalls a wire-format item; returns an already-plain item unchanged; undefined when absent or unusable. */
export const toPlainItem = (item: unknown): PlainItem | undefined => {
  if (!isRecord(item)) return undefined;
  const values = Object.values(item);
  if (values.length === 0) return undefined;
  if (values.every(isWireAttribute)) {
    try {
      return unmarshall(item as Record<string, AttributeValue>);
    } catch {
      return undefined;
    }
  }
  return item;
};

/** Item of a `ConditionalCheckFailedException` (needs `ReturnValuesOnConditionCheckFailure`), plain, or undefined. */
export const conditionFailedItem = (err: unknown): PlainItem | undefined =>
  isRecord(err) ? toPlainItem(err.Item) : undefined;

export interface CancellationReason {
  /** DynamoDB reason code (`ConditionalCheckFailed`, `TransactionConflict`, `ThrottlingError`, `None`, ...). */
  code: string | undefined;
  /** Unmarshalled old item when DynamoDB returned it. */
  item: PlainItem | undefined;
}

/** One entry per transaction item, aligned with the request order. Empty when the error carries no reasons. */
export const cancellationReasons = (err: unknown): CancellationReason[] => {
  if (!isRecord(err) || !Array.isArray(err.CancellationReasons)) return [];
  return (err.CancellationReasons as unknown[]).map((reason) => {
    if (!isRecord(reason)) return { code: undefined, item: undefined };
    return {
      code: typeof reason.Code === 'string' ? reason.Code : undefined,
      item: toPlainItem(reason.Item),
    };
  });
};

/** Unmarshalled items of `CancellationReasons[]`, aligned with the request order (undefined where none). */
export const cancellationItems = (err: unknown): (PlainItem | undefined)[] =>
  cancellationReasons(err).map((reason) => reason.item);

const RETRYABLE_CODES = new Set([
  'TransactionConflict',
  'ThrottlingError',
  'ProvisionedThroughputExceeded',
  'RequestLimitExceeded',
]);

/**
 * True when any reason is a conflict or throttle: the caller retries (bounded) and never maps it to 404/409
 * (data-model.md section 8, F-10).
 */
export const hasRetryableCancellation = (err: unknown): boolean =>
  cancellationReasons(err).some(
    (reason) => reason.code !== undefined && RETRYABLE_CODES.has(reason.code),
  );
