import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DATA_REGISTRY } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDocClient } from '../platform/ddb.ts';
import {
  PURGE_UNITS,
  cancelUserNotifications,
  exportPlan,
  onNotifyPreferencesChanged,
  purgePlan,
  registerNotifyPreferencesListener,
} from './registry.ts';

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const ddb = mockClient(getDocClient());

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  ddb.reset();
});

describe('registry export plan', () => {
  it('[FR-020] lists exactly the registry entries flagged exported', () => {
    const planned = exportPlan()
      .map((e) => e.entityType)
      .sort();
    const expected = Object.entries(DATA_REGISTRY)
      .filter(([, e]) => e.exported)
      .map(([k]) => k)
      .sort();
    expect(planned).toEqual(expected);
    expect(planned).toContain('UserProfile');
    expect(planned).not.toContain('AuditEntry');
    expect(planned).not.toContain('DeletionEvidence');
  });
});

describe('registry purge plan', () => {
  it('[FR-024] identity is the first unit and complete the last', () => {
    expect(PURGE_UNITS[0]).toBe('identity');
    expect(PURGE_UNITS.at(-1)).toBe('complete');
  });

  it('[FR-024] every personal entity belongs to a unit; retained and global ones to none', () => {
    const plan = purgePlan();
    expect(plan.pets).toContain('Pet');
    expect(plan.imports).toContain('Import');
    expect(plan['user-partition']).toContain('UserProfile');
    expect(plan.lookups).toContain('CalendarFeedLookup');
    expect(plan.s3).toEqual(expect.arrayContaining(['Document', 'DataExport', 'Import']));
    const all = Object.values(plan).flat();
    expect(all).not.toContain('DeletionEvidence');
    expect(all).not.toContain('AuditEntry');
    expect(all).not.toContain('AppConfig');
  });
});

describe('registry 003 entries (CL-21)', () => {
  it('[FR-055] [NFR-020] PetPhotoUpload is purged with the pet partition and never exported; Pet exports its photo', () => {
    expect(exportPlan().map((e) => e.entityType)).not.toContain('PetPhotoUpload');
    const plan = purgePlan();
    expect(plan.pets).toEqual(
      expect.arrayContaining([
        'Pet',
        'PetIdentification',
        'Passport',
        'WeightEntry',
        'PetPhotoUpload',
      ]),
    );
    const pet = exportPlan().find((e) => e.entityType === 'Pet');
    expect(pet?.files).toMatchObject({ bucket: 'documents', keyAttribute: 'photoKey' });
    expect(pet?.files?.archivePath({ PK: 'PET#ABC' })).toBe('files/Pet/ABC/photo.webp');
    expect(plan.s3).toEqual(expect.arrayContaining([]));
  });
});

describe('registry hooks', () => {
  it('[FR-017] onNotifyPreferencesChanged calls registered listeners and is a no-op without any', async () => {
    await expect(
      onNotifyPreferencesChanged({ sub: SUB, changed: ['timeZone'] }),
    ).resolves.toBeUndefined();
    const listener = vi.fn();
    const off = registerNotifyPreferencesListener(listener);
    await onNotifyPreferencesChanged({ sub: SUB, changed: ['sendTime'] });
    expect(listener).toHaveBeenCalledWith({ sub: SUB, changed: ['sendTime'] });
    off();
    await onNotifyPreferencesChanged({ sub: SUB, changed: ['sendTime'] });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('[FR-024] cancelUserNotifications removes GSI2PK/GSI2SK of pending NE# items, across pages', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({
        Items: [{ PK: `USER#${SUB}`, SK: 'NE#a' }],
        LastEvaluatedKey: { PK: `USER#${SUB}`, SK: 'NE#a' },
      })
      .resolvesOnce({ Items: [{ PK: `USER#${SUB}`, SK: 'NE#b' }] });
    ddb.on(UpdateCommand).resolves({});
    expect(await cancelUserNotifications(SUB)).toBe(2);
    const query = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(query.ExpressionAttributeValues).toMatchObject({ ':pk': `USER#${SUB}`, ':p': 'NE#' });
    const updates = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
    expect(updates.map((u) => u.Key)).toEqual([
      { PK: `USER#${SUB}`, SK: 'NE#a' },
      { PK: `USER#${SUB}`, SK: 'NE#b' },
    ]);
    expect(updates[0]!.UpdateExpression).toBe('REMOVE #g1, #g2');
    expect(updates[0]!.ExpressionAttributeNames).toEqual({ '#g1': 'GSI2PK', '#g2': 'GSI2SK' });
  });

  it('[FR-024] cancelUserNotifications is a no-op before 004 (no entries)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    expect(await cancelUserNotifications(SUB)).toBe(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });
});
