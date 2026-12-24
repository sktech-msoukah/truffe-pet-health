// Tests of the pet deletion request [US-022] [FR-055] [FR-099] [NFR-014] [NFR-034] (CL-12, plan D9, 003-F).
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { getDocClient } from '../platform/ddb.ts';

const h = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock('../platform/audit.ts', () => ({ writeAudit: h.audit }));

import { deletePet } from './deletion.ts';

const ddb = mockClient(getDocClient());

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const OTHER = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const NOW = new Date('2026-12-23T11:00:00.000Z');
const startPurge = vi.fn();

const arrange = (item: Record<string, unknown> | undefined) =>
  ddb.on(GetCommand).resolves({ Item: item });
const pet = (over: Record<string, unknown> = {}) => ({
  PK: `PET#${PET}`,
  SK: 'META',
  ownerId: SUB,
  status: 'active',
  name: 'Rex',
  ...over,
});
const run = (confirmName: string) =>
  deletePet(
    { sub: SUB, petId: PET, confirmName, correlationId: 'corr-1' },
    { now: () => NOW, startPurge },
  );
const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input);

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  ddb.reset();
  ddb.on(TransactWriteCommand).resolves({});
  startPurge.mockReset().mockResolvedValue(undefined);
  h.audit.mockReset().mockResolvedValue(undefined);
});

describe('[FR-055] deletion request', () => {
  it('[FR-055] a near-miss name ("rex2", "rex") changes nothing and is 400 confirm_name_mismatch', async () => {
    arrange(pet());
    for (const typed of ['rex2', 'rex']) {
      await expect(run(typed)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: ['confirmName'], code: 'confirm_name_mismatch' }] },
      });
    }
    expect(txs()).toHaveLength(0);
    expect(startPurge).not.toHaveBeenCalled();
  });

  it('[FR-055] "Rex" (trim + NFC) is accepted: PET#deleting#, PETPURGE bucket, activePets - 1, audit, start', async () => {
    arrange(pet());
    await expect(run('  Rex ')).resolves.toEqual({ petId: PET, status: 'deleting' });
    const [meta, counter] = txs()[0]!.TransactItems!;
    expect(meta!.Update!.ExpressionAttributeValues).toMatchObject({
      ':deleting': 'deleting',
      ':g1sk': `PET#deleting#${PET}`,
      ':g2pk': 'PETPURGE',
      ':g2sk': `${NOW.toISOString()}#${PET}`,
      ':name': 'Rex',
      ':sub': SUB,
      ':from': 'active', // [m-1] the status read is pinned: no double activePets decrement
    });
    expect(meta!.Update!.ConditionExpression).toBe(
      'ownerId = :sub AND #status = :from AND #name = :name',
    );
    expect(counter!.Update!.ExpressionAttributeValues).toEqual({ ':minusOne': -1 });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'pets.pet.deletion.requested',
        actorId: SUB,
        targetId: PET,
      }),
      { bestEffort: true },
    );
    expect(startPurge).toHaveBeenCalledWith({ name: PET, input: { sub: SUB, petId: PET } });
  });

  it('[FR-055] an archived pet leaves the counters alone', async () => {
    arrange(pet({ status: 'deceased' }));
    await run('Rex');
    expect(txs()[0]!.TransactItems).toHaveLength(1);
  });

  it('[FR-055] normalises Unicode: a decomposed typed name matches the composed stored name', async () => {
    arrange(pet({ name: 'Noël' }));
    await expect(run('Noe\u0308l')).resolves.toMatchObject({ status: 'deleting' });
  });

  it('[FR-055] a start failure is retried once, logged, and the answer is still 202', async () => {
    arrange(pet());
    startPurge.mockRejectedValue(new Error('sfn down'));
    await expect(run('Rex')).resolves.toEqual({ petId: PET, status: 'deleting' });
    expect(startPurge).toHaveBeenCalledTimes(2);
  });

  it('[FR-055] another owner, a missing pet and a deleting pet are 404 and write nothing', async () => {
    for (const item of [pet({ ownerId: OTHER }), undefined, pet({ status: 'deleting' })]) {
      arrange(item);
      await expect(run('Rex')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(txs()).toHaveLength(0);
  });

  it('[NFR-034] a rename between read and write is re-read once, a concurrent deletion is 404', async () => {
    arrange(pet());
    const reason = (item: Record<string, unknown>) =>
      Object.assign(new Error('x'), {
        CancellationReasons: [
          { Code: 'ConditionalCheckFailed', Item: { ownerId: { S: SUB }, ...item } },
        ],
      });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(reason({ status: { S: 'active' }, name: { S: 'Rexy' } }))
      .resolves({});
    await expect(run('Rex')).resolves.toMatchObject({ status: 'deleting' });
    expect(txs()).toHaveLength(2);
    ddb.on(TransactWriteCommand).rejects(reason({ status: { S: 'deleting' } }));
    await expect(run('Rex')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[NFR-014] logs and audits ids only (no name in the audit entry)', async () => {
    arrange(pet());
    await run('Rex');
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain('Rex');
  });
});
