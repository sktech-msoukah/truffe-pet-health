import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DATA_REGISTRY, SK_PREFIX, keys, pk } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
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
afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  ddb.reset();
});

describe('registry export plan', () => {
  it('[FR-020] [FR-024] [NFR-019] exports Import as a metadata projection only and nothing of its children (CL-33)', () => {
    const plan = exportPlan();
    const entry = plan.find((e) => e.entityType === 'Import');
    expect(entry?.location).toBe('import-partition');
    expect(entry?.projection).toEqual(DATA_REGISTRY.Import.projection);
    expect(entry?.projection).not.toContain('groups');
    expect(entry?.projection).not.toContain('ownerId');
    const types = plan.map((e) => e.entityType);
    for (const child of [
      'ImportFile',
      'ImportPageResult',
      'ExtractionProposal',
      'ReminderProposal',
    ])
      expect(types).not.toContain(child);
  });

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

describe('registry 009 entries [FR-205]', () => {
  const GLOBAL_RULES = ['RulesCatalog', 'RulesVersion', 'RulesVerification', 'ReferenceCaseRun'];

  it('[FR-205] [NFR-019] RULES# global entries are never in the export plan', () => {
    const exported = exportPlan().map((e) => e.entityType);
    for (const t of GLOBAL_RULES) expect(exported).not.toContain(t);
  });

  it('[FR-205] [NFR-020] RULES# global entries are in no purge unit (never purged)', () => {
    const all = Object.values(purgePlan()).flat();
    for (const t of GLOBAL_RULES) expect(all).not.toContain(t);
  });

  it('[FR-205] rules_stale notifications are Notification items: exported and purged with the user partition', () => {
    expect(exportPlan().map((e) => e.entityType)).toContain('Notification');
    expect(purgePlan()['user-partition']).toContain('Notification');
  });
});

describe('registry 010 entries [CL-26] [H-6]', () => {
  it('[CL-26] [NFR-019] TravelPlan and CheckResult are exported; PetTripLink is never exported', () => {
    const exported = exportPlan().map((e) => e.entityType);
    expect(exported).toContain('TravelPlan');
    expect(exported).toContain('CheckResult');
    expect(exported).not.toContain('PetTripLink');
  });

  it('[CL-26] [NFR-020] TravelPlan and CheckResult are purged with the user partition; PetTripLink with the pet partition', () => {
    const plan = purgePlan();
    expect(plan['user-partition']).toEqual(expect.arrayContaining(['TravelPlan', 'CheckResult']));
    expect(plan.pets).toContain('PetTripLink');
    expect(plan['user-partition']).not.toContain('PetTripLink');
    expect(plan.pets).not.toContain('TravelPlan');
    expect(plan.pets).not.toContain('CheckResult');
  });

  it('[CL-26] [H-6] registry partitions match the key builders of each 010 entity', () => {
    const SUB_ID = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
    const PET_ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
    const plan = keys.travelPlan(SUB_ID, '01JDZ2B3C4D5E6F7G8H9J0K1L2');
    const result = keys.checkResult(
      SUB_ID,
      '01JDZ2B3C4D5E6F7G8H9J0K1L2',
      '2026-11-28T08:00:00.000Z',
    );
    const link = keys.petTripLink(PET_ID, '2027-01-05', '01JDZ2B3C4D5E6F7G8H9J0K1L2');
    expect(DATA_REGISTRY.TravelPlan.location).toBe('user-partition');
    expect(DATA_REGISTRY.CheckResult.location).toBe('user-partition');
    expect(DATA_REGISTRY.PetTripLink.location).toBe('pet-partition');
    expect(plan.PK.startsWith(`${pk.user(SUB_ID)}`)).toBe(true);
    expect(result.PK).toBe(pk.user(SUB_ID));
    expect(plan.SK.startsWith(SK_PREFIX.trip)).toBe(true);
    expect(result.SK.startsWith(SK_PREFIX.trip)).toBe(true);
    expect(link.PK).toBe(pk.pet(PET_ID));
    expect(link.SK.startsWith(SK_PREFIX.tripLink)).toBe(true);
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

  it('[FR-024] [FR-099] 004 registry: series, occurrences, notifications and the filter are exported; entries and markers are not; all are purged', () => {
    const exported = exportPlan().map((e) => e.entityType);
    for (const t of ['ReminderSeries', 'ReminderOccurrence', 'Notification', 'CalendarFilter'])
      expect(exported).toContain(t);
    for (const t of ['NotificationEntry', 'SentMarker']) expect(exported).not.toContain(t);
    const purged = Object.values(purgePlan()).flat();
    for (const t of [
      'ReminderSeries',
      'ReminderOccurrence',
      'Notification',
      'CalendarFilter',
      'NotificationEntry',
      'SentMarker',
    ])
      expect(purged).toContain(t);
  });

  it('[FR-024] [FR-099] cancelUserNotifications cancels only pending 004 entries (GSI2PK present), never markers or digests of others', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [{ PK: `USER#${SUB}`, SK: 'NE#01JFA2B3C4D5E6F7G8H9J0K1N3#S1#00000001#7' }],
    });
    ddb.on(UpdateCommand).resolves({});
    expect(await cancelUserNotifications(SUB)).toBe(1);
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.FilterExpression).toBe('attribute_exists(#g)');
    expect(q.ExpressionAttributeValues).toEqual({ ':pk': `USER#${SUB}`, ':p': 'NE#' });
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.UpdateExpression).toBe(
      'REMOVE #g1, #g2',
    );
  });

  it('[FR-024] cancelUserNotifications is a no-op before 004 (no entries)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    expect(await cancelUserNotifications(SUB)).toBe(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });
});
