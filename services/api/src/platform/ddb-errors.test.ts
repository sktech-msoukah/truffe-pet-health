import { describe, expect, it } from 'vitest';
import {
  cancellationItems,
  cancellationReasons,
  conditionFailedItem,
  hasRetryableCancellation,
  toPlainItem,
} from './ddb-errors.ts';

const wire = {
  version: { N: '3' },
  status: { S: 'active' },
  tags: { SS: ['a'] },
  nested: { M: { x: { BOOL: true } } },
};

describe('[FR-053] [NFR-034] ddb-errors', () => {
  it('[NFR-034] unmarshalls a wire-format ConditionalCheckFailedException item', () => {
    expect(conditionFailedItem({ name: 'ConditionalCheckFailedException', Item: wire })).toEqual({
      version: 3,
      status: 'active',
      tags: new Set(['a']),
      nested: { x: true },
    });
  });

  it('[NFR-034] accepts an already-plain item', () => {
    expect(conditionFailedItem({ Item: { version: 3, status: 'active' } })).toEqual({
      version: 3,
      status: 'active',
    });
    expect(toPlainItem({ lastRequestedAt: '2026-01-01T00:00:00Z' })).toEqual({
      lastRequestedAt: '2026-01-01T00:00:00Z',
    });
  });

  it('[NFR-034] returns undefined when the item is absent or unusable', () => {
    expect(conditionFailedItem(undefined)).toBeUndefined();
    expect(conditionFailedItem(new Error('x'))).toBeUndefined();
    expect(conditionFailedItem({ Item: {} })).toBeUndefined();
    expect(conditionFailedItem({ Item: 'nope' })).toBeUndefined();
  });

  it('[FR-053] unmarshalls CancellationReasons aligned with the request order', () => {
    const err = {
      CancellationReasons: [
        { Code: 'None' },
        { Code: 'ConditionalCheckFailed', Item: wire },
        { Code: 'ConditionalCheckFailed', Item: { n: 1 } },
      ],
    };
    expect(cancellationItems(err)).toEqual([
      undefined,
      { version: 3, status: 'active', tags: new Set(['a']), nested: { x: true } },
      { n: 1 },
    ]);
    expect(cancellationReasons(err).map((r) => r.code)).toEqual([
      'None',
      'ConditionalCheckFailed',
      'ConditionalCheckFailed',
    ]);
  });

  it('[NFR-034] missing reasons give an empty list', () => {
    expect(cancellationItems({})).toEqual([]);
    expect(cancellationItems(undefined)).toEqual([]);
    expect(cancellationItems({ CancellationReasons: 'x' })).toEqual([]);
    expect(cancellationReasons({ CancellationReasons: [null] })).toEqual([
      { code: undefined, item: undefined },
    ]);
  });

  it('[NFR-034] conflict and throttle reasons are retryable, condition failures are not', () => {
    const reasons = (...codes: string[]) => ({
      CancellationReasons: codes.map((Code) => ({ Code })),
    });
    expect(hasRetryableCancellation(reasons('None', 'TransactionConflict'))).toBe(true);
    expect(hasRetryableCancellation(reasons('ThrottlingError'))).toBe(true);
    expect(hasRetryableCancellation(reasons('ProvisionedThroughputExceeded'))).toBe(true);
    expect(hasRetryableCancellation(reasons('ConditionalCheckFailed', 'None'))).toBe(false);
    expect(hasRetryableCancellation({})).toBe(false);
  });
});
