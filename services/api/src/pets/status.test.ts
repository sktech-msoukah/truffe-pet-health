// Tests of the pet status change [US-022] [FR-054] [FR-057] [FR-099] [NFR-034] (CL-11, plan D10, D15, 003-E).
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { resetAppLimitsCache } from '../platform/app-config.ts';
import { getDocClient } from '../platform/ddb.ts';
import { registerPetStatusListener, onPetStatusChanged } from './hooks.ts';
import { changePetStatus } from './status.ts';

vi.mock('./pets.ts', () => ({
  loadPetDetail: vi.fn((_sub: string, m: { version: number; status: string }) =>
    Promise.resolve({ version: m.version, status: m.status }),
  ),
}));

const ddb = mockClient(getDocClient());

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const OTHER = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const NOW = new Date('2026-12-23T10:00:00.000Z');

const meta = (over: Record<string, unknown> = {}) => ({
  PK: `PET#${PET}`,
  SK: 'META',
  ownerId: SUB,
  status: 'active',
  name: 'Rex',
  version: 3,
  ...over,
});
const arrange = (item: Record<string, unknown> | undefined) =>
  ddb.on(GetCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } }).resolves({ Item: item });
const input = (status: 'active' | 'deceased' | 'rehomed', expectedVersion = 3) => ({
  sub: SUB,
  petId: PET,
  status,
  expectedVersion,
});
const cancelled = (...codes: string[]) =>
  Object.assign(new Error('cancelled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: codes.map((Code) => ({ Code })),
  });
const calls = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input);

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  ddb.reset();
  ddb.on(GetCommand).resolves({});
  ddb.on(TransactWriteCommand).resolves({});
  resetAppLimitsCache();
});

describe('[FR-054] status change', () => {
  it('[FR-054] deceased: leaves the active list key, drops the active count, calls the listener after the commit', async () => {
    arrange(meta());
    const seen: string[] = [];
    const off = registerPetStatusListener((c) => {
      seen.push(`${c.from}>${c.to}:${String(calls().length)}`);
    });
    const out = await changePetStatus(input('deceased'), { now: () => NOW });
    off();
    expect(out.changed).toBe(true);
    expect(out.pet).toMatchObject({
      status: 'deceased',
      GSI1SK: `PET#deceased#${PET}`,
      version: 4,
      statusChangedAt: NOW.toISOString(),
    });
    const [tx] = calls();
    const [metaUpdate, counter] = tx!.TransactItems!;
    expect(metaUpdate!.Update!.ExpressionAttributeValues).toMatchObject({
      ':g1sk': `PET#deceased#${PET}`,
      ':v': 3,
      ':next': 4,
      ':sub': SUB,
    });
    expect(metaUpdate!.Update!.ConditionExpression).toContain('#v = :v');
    expect(counter!.Update!.ExpressionAttributeValues).toEqual({ ':d': -1 });
    expect(seen).toEqual(['active>deceased:1']); // listener ran after the transaction
  });

  it('[FR-054] deceased to rehomed keeps the counter untouched', async () => {
    arrange(meta({ status: 'deceased' }));
    await changePetStatus(input('rehomed'));
    expect(calls()[0]!.TransactItems).toHaveLength(1);
  });

  it('[FR-054] the same status is a 200 no-op: no write, no hook', async () => {
    arrange(meta());
    const hook = vi.fn();
    const off = registerPetStatusListener(hook);
    const out = await changePetStatus(input('active', 1));
    off();
    expect(out.changed).toBe(false);
    expect(calls()).toHaveLength(0);
    expect(hook).not.toHaveBeenCalled();
  });

  it('[FR-057] reactivation at 20 active pets is refused 409 LIMIT_REACHED after a fresh read of the limits', async () => {
    arrange(meta({ status: 'deceased' }));
    ddb.on(TransactWriteCommand).rejects(cancelled('None', 'ConditionalCheckFailed'));
    await expect(changePetStatus(input('active'))).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'active_pets', max: 20 },
    });
    expect(calls()).toHaveLength(2); // cached limits, then fresh limits
    expect(calls()[0]!.TransactItems![1]!.Update!.ConditionExpression).toContain(
      'activePets < :max',
    );
  });

  it('[FR-057] reactivation succeeds when an operator just raised the limit (fresh re-read)', async () => {
    arrange(meta({ status: 'rehomed' }));
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled('None', 'ConditionalCheckFailed'))
      .resolves({});
    const out = await changePetStatus(input('active'));
    expect(out.pet.status).toBe('active');
    expect(calls()[1]!.TransactItems![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':d': 1,
    });
  });

  it('[NFR-034] a stale If-Match is 409 VERSION_CONFLICT with the current version', async () => {
    arrange(meta({ version: 5 }));
    await expect(changePetStatus(input('deceased', 3))).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 5, status: 'active' } },
    });
    expect(calls()).toHaveLength(0);
  });

  it('[NFR-034] a concurrent write between read and transaction is 409 (wire-format item read through ddb-errors)', async () => {
    arrange(meta());
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('x'), {
        CancellationReasons: [
          {
            Code: 'ConditionalCheckFailed',
            Item: {
              ownerId: { S: SUB },
              status: { S: 'active' },
              version: { N: '4' },
            },
          },
        ],
      }),
    );
    await expect(changePetStatus(input('deceased'))).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { status: 'active' } }, // [m-2] contract: details.current
    });
  });

  it('[NFR-034] a transaction conflict is retried a bounded number of times', async () => {
    arrange(meta());
    ddb.on(TransactWriteCommand).rejects(cancelled('TransactionConflict', 'None'));
    await expect(changePetStatus(input('deceased'))).rejects.toBeDefined();
    expect(calls()).toHaveLength(3);
  });

  it('[FR-053] another owner and a deleting pet are 404', async () => {
    arrange(meta({ ownerId: OTHER }));
    await expect(changePetStatus(input('deceased'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    arrange(meta({ status: 'deleting' }));
    await expect(changePetStatus(input('deceased'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    arrange(undefined);
    await expect(changePetStatus(input('deceased'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(calls()).toHaveLength(0);
  });
});

describe('[FR-099] status hook', () => {
  it('[FR-099] is a no-op without listener and survives a failing listener', async () => {
    const change = { sub: SUB, petId: PET, from: 'active', to: 'deceased' } as const;
    await expect(onPetStatusChanged(change)).resolves.toBeUndefined();
    const second = vi.fn();
    const off1 = registerPetStatusListener(() => Promise.reject(new Error('boom')));
    const off2 = registerPetStatusListener(second);
    await expect(onPetStatusChanged(change)).resolves.toBeUndefined();
    off1();
    off2();
    expect(second).toHaveBeenCalledWith(change);
  });
});
