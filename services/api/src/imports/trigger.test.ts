// Tests of the one-shot worker trigger (D1) [FR-123] [NFR-003] [NFR-034].
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conditionFailedError } from '../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { claimTrigger, setImportWorkerInvoker, triggerIfReady } from './trigger.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
const NOW = new Date('2026-12-26T09:00:00.000Z');

afterEach(() => {
  expectAllCommandsSafe(ddb);
  setImportWorkerInvoker();
});
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('[FR-123] trigger (D1)', () => {
  it('[FR-123] the conditional update is direct (no GetItem) and requires queued, no pending file and no earlier trigger', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(await claimTrigger(IMPORT, NOW)).toBe(true);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.ConditionExpression).toContain('attribute_not_exists(#triggeredAt)');
    expect(input.ConditionExpression).toContain('#status = :queued');
    expect(input.ConditionExpression).toContain('#filesPending = :zero');
    expect(input.UpdateExpression).not.toContain('version');
  });

  it('[NFR-003] when submit and the last preparation race, the worker is invoked exactly once', async () => {
    // Emulates DynamoDB: the first committed conditional write wins, every later one fails the condition.
    let triggered = false;
    ddb.on(UpdateCommand).callsFake(() => {
      if (triggered) throw conditionFailedError();
      triggered = true;
      return {};
    });
    const invoker = vi.fn().mockResolvedValue(undefined);
    setImportWorkerInvoker(invoker);
    const outcomes = await Promise.all([triggerIfReady(IMPORT, NOW), triggerIfReady(IMPORT, NOW)]);
    expect([...outcomes].sort()).toEqual(['invoked', 'not_triggered']);
    expect(invoker).toHaveBeenCalledTimes(1);
    expect(invoker).toHaveBeenCalledWith({ importId: IMPORT, continuation: 0 });
  });

  it('[NFR-003] an import that is not ready is a harmless no-op and invokes nothing', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError());
    const invoker = vi.fn();
    setImportWorkerInvoker(invoker);
    expect(await triggerIfReady(IMPORT, NOW)).toBe('not_triggered');
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[NFR-003] a failed invoke is reported (the import goes stale and retry re-triggers), never thrown', async () => {
    ddb.on(UpdateCommand).resolves({});
    setImportWorkerInvoker(() => Promise.reject(new Error('throttled')));
    expect(await triggerIfReady(IMPORT, NOW)).toBe('invoke_failed');
  });

  it('[NFR-034] another DynamoDB error is not swallowed', async () => {
    ddb.on(UpdateCommand).rejects(new Error('boom'));
    await expect(claimTrigger(IMPORT, NOW)).rejects.toThrow('boom');
  });
});
