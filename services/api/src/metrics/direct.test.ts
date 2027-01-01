// Tests of metrics/direct.ts [FR-206] [NFR-011] (011 CL-12): best-effort direct counters.
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../platform/logger.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { incrementMetric } from './direct.ts';

const ddb = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  ddb.reset();
  vi.stubEnv('MAIN_TABLE_NAME', 'main');
  ddb.on(UpdateCommand).resolves({});
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-31T23:30:00Z'));
});

afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const sent = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);

describe('incrementMetric', () => {
  it('[FR-206] [CL-12] adds 1 to METRICS#<UTC month> with the dimension _ when none is given', async () => {
    await incrementMetric('signups');
    expect(sent()).toHaveLength(1);
    const input = sent()[0]!;
    expect(input.TableName).toBe('main');
    expect(input.Key).toEqual({ PK: 'METRICS#2026-12', SK: 'signups#_' });
    expect(input.UpdateExpression).toBe('ADD #v :one SET #u = :now, #et = if_not_exists(#et, :et)');
    expect(input.ExpressionAttributeNames).toEqual({
      '#v': 'value',
      '#u': 'updatedAt',
      '#et': 'entityType',
    });
    expect(input.ExpressionAttributeValues).toEqual({
      ':one': 1,
      ':now': '2026-12-31T23:30:00.000Z',
      ':et': 'MetricAggregate',
    });
    expect(input.ConditionExpression).toBeUndefined();
  });

  it('[FR-206] [CL-12] uses the dimension as <name>#<dim> (travelChecks#quick)', async () => {
    await incrementMetric('travelChecks', 'quick');
    expect(sent()[0]?.Key).toEqual({ PK: 'METRICS#2026-12', SK: 'travelChecks#quick' });
  });

  it('[FR-206] [CL-12] the month is the UTC month of the call, across the year boundary', async () => {
    vi.setSystemTime(new Date('2027-01-01T00:00:30Z'));
    await incrementMetric('signups');
    expect(sent()[0]?.Key).toEqual({ PK: 'METRICS#2027-01', SK: 'signups#_' });
  });

  it('[NFR-011] [FR-206] a DynamoDB error is logged MetricWriteFailed { metric } and never thrown', async () => {
    ddb.on(UpdateCommand).rejects(new Error('ProvisionedThroughputExceeded'));
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    await expect(incrementMetric('travelChecks', 'quick')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('MetricWriteFailed', { metric: 'travelChecks#quick' });
  });

  it('[FR-206] writes no personal data: the item holds only the key, the value, updatedAt and entityType', async () => {
    await incrementMetric('signups');
    const input = sent()[0]!;
    const serialised = JSON.stringify(input);
    expect(serialised).not.toMatch(/@|sub|email|USER#/i);
  });
});
