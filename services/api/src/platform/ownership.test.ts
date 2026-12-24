import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDocClient } from './ddb.ts';
import { ErrorCode } from '@truffe-pet-health/shared/errors';
import type { AppError } from './errors.ts';
import { loadOwnedPet } from './ownership.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const meta = (over: Record<string, unknown> = {}) => ({
  PK: 'PET#P1',
  SK: 'META',
  ownerId: 'sub-1',
  status: 'active',
  ...over,
});

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
});

const codeOf = async (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => (e as AppError).code,
  );

describe('[FR-053] [NFR-010] loadOwnedPet', () => {
  it('[FR-053] returns the item with a strongly consistent read by default', async () => {
    ddb.on(GetCommand).resolves({ Item: meta() });
    const item = await loadOwnedPet('sub-1', 'P1');
    expect(item.status).toBe('active');
    const input = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(input.ConsistentRead).toBe(true);
    expect(input.Key).toEqual({ PK: 'PET#P1', SK: 'META' });
  });

  it('[FR-053] other owner, missing and deleting are 404', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({ Item: meta({ ownerId: 'other' }) })
      .resolvesOnce({})
      .resolvesOnce({ Item: meta({ status: 'deleting' }) });
    expect(await codeOf(loadOwnedPet('sub-1', 'P1'))).toBe(ErrorCode.NOT_FOUND);
    expect(await codeOf(loadOwnedPet('sub-1', 'P1'))).toBe(ErrorCode.NOT_FOUND);
    expect(await codeOf(loadOwnedPet('sub-1', 'P1'))).toBe(ErrorCode.NOT_FOUND);
  });

  it('[FR-054] requireActive refuses archived pets with RESOURCE_READ_ONLY pet_not_active', async () => {
    ddb.on(GetCommand).resolves({ Item: meta({ status: 'deceased' }) });
    const err = await loadOwnedPet('sub-1', 'P1', { requireActive: true }).catch(
      (e: unknown) => e as AppError,
    );
    expect((err as AppError).code).toBe(ErrorCode.RESOURCE_READ_ONLY);
    expect((err as AppError).details).toEqual({ reason: 'pet_not_active' });
    await expect(loadOwnedPet('sub-1', 'P1')).resolves.toMatchObject({ status: 'deceased' });
  });

  it('[NFR-034] a 404 is not cached: the second call after the item appears succeeds', async () => {
    ddb.on(GetCommand).resolvesOnce({}).resolvesOnce({ Item: meta() });
    expect(await codeOf(loadOwnedPet('sub-1', 'P1'))).toBe(ErrorCode.NOT_FOUND);
    await expect(loadOwnedPet('sub-1', 'P1')).resolves.toMatchObject({ ownerId: 'sub-1' });
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
  });

  it('[FR-053] consistent:false is honoured', async () => {
    ddb.on(GetCommand).resolves({ Item: meta() });
    await loadOwnedPet('sub-1', 'P1', { consistent: false });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(false);
  });
});
