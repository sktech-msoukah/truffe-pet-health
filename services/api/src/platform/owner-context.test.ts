import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { resetDocClient } from './ddb.ts';
import { readOwnerContext } from './owner-context.ts';

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('[FR-051] [FR-059] readOwnerContext', () => {
  it('[FR-051] reads the PROFILE projection consistently', async () => {
    ddb.on(GetCommand).resolves({ Item: { timeZone: 'Pacific/Auckland', homeCountry: 'BE' } });
    await expect(readOwnerContext('sub-1', { consistent: true })).resolves.toEqual({
      timeZone: 'Pacific/Auckland',
      homeCountry: 'BE',
    });
    const input = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(input.ConsistentRead).toBe(true);
    // Regression (T043 on dev): a bare `timeZone` is a reserved word and DynamoDB rejects it.
    expect(input.ProjectionExpression).toBe('#tz, homeCountry');
    expect(input.ExpressionAttributeNames).toEqual({ '#tz': 'timeZone' });
    expect(input.Key).toEqual({ PK: 'USER#sub-1', SK: 'PROFILE' });
  });

  it('[FR-051] defaults to Europe/Paris and FR (A-14) when absent or invalid', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({})
      .resolvesOnce({ Item: { timeZone: 'Not/AZone', homeCountry: '' } });
    const expected = { timeZone: 'Europe/Paris', homeCountry: 'FR' };
    await expect(readOwnerContext('sub-1', { consistent: false })).resolves.toEqual(expected);
    await expect(readOwnerContext('sub-1', { consistent: false })).resolves.toEqual(expected);
  });

  it('[NFR-034] is not cached: a changed home country applies to the next call', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({ Item: { timeZone: 'Europe/Paris', homeCountry: 'FR' } })
      .resolvesOnce({ Item: { timeZone: 'Europe/Paris', homeCountry: 'BE' } });
    expect((await readOwnerContext('sub-1', { consistent: true })).homeCountry).toBe('FR');
    expect((await readOwnerContext('sub-1', { consistent: true })).homeCountry).toBe('BE');
  });
});
