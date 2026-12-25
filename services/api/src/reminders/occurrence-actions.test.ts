// Tests of snooze, reschedule, edit this and following [US-034] [US-035] [FR-088] [FR-094] [FR-096] [NFR-034]
// (CL-07, CL-09, CL-10; data-model 004-C, 004-D, 004-E, F-11, F-13).
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { OccurrenceEdit } from '@truffe-pet-health/shared/api/reminders';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { idFromKey } from '../platform/deterministic-id.ts';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
} from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  editOccurrence,
  rescheduleOccurrence,
  snoozeOccurrence,
  unsnoozeOccurrence,
} from './occurrences.ts';
import {
  FAILED,
  NOW,
  OK,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SERIES,
  SUB,
  doseRef,
  seedDose,
  cancelled,
  conditionFailed,
  installDb,
  makeOcc,
  makeSeries,
  newDb,
  occId,
  ref,
  seed,
  wire,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

let db: Db;
const SPLIT_ID = (seq: number) => idFromKey(SUB, 'split', `${SERIES}#${seq}`);

const tx = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const update = () => ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
const requests = () =>
  ddb.commandCalls(BatchWriteCommand).flatMap((c) => c.args[0].input.RequestItems!.main!);
const putSks = () =>
  requests()
    .filter((r) => r.PutRequest)
    .map((r) => (r.PutRequest!.Item as { SK: string }).SK);
const deleteSks = () =>
  requests()
    .filter((r) => r.DeleteRequest)
    .map((r) => (r.DeleteRequest!.Key as { SK: string }).SK);
const entryQueries = () =>
  ddb
    .commandCalls(QueryCommand)
    .filter((c) =>
      String(c.args[0].input.ExpressionAttributeValues?.[':prefix']).startsWith('NE#'),
    );

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = newDb();
  installDb(ddb, db);
  seed(db, makeSeries(), makeOcc(1));
});

describe('snoozeOccurrence (004-C, CL-07)', () => {
  const snooze = (
    snoozeInput: Parameters<typeof snoozeOccurrence>[0]['snooze'],
    seq = 1,
    expectedVersion = 1,
  ) =>
    snoozeOccurrence({ sub: SUB, ref: ref(seq), expectedVersion, snooze: snoozeInput, now: NOW });

  it('[FR-094] [US-034] a preset counts from today in the owner zone and sets snoozedUntil without touching the due date', async () => {
    const out = await snooze({ preset: '1w' });
    expect(update().ExpressionAttributeValues).toMatchObject({
      ':until': '2026-12-31',
      ':nv': 2,
      ':v': 1,
    });
    expect(update().UpdateExpression).not.toContain('dueDate');
    expect(out.occurrence).toMatchObject({
      snoozed: true,
      snoozedUntil: '2026-12-31',
      dueDate: '2026-12-01',
      state: 'overdue',
    });
    expect(out.etagVersion).toBe(2);
  });

  it('[F-13] the write is conditioned on the state and the version only, never on an absent field', async () => {
    await snooze({ preset: '1d' });
    expect(update().ConditionExpression).toBe('#state = :pending AND #version = :v');
    expect(update().ConditionExpression).not.toContain('currentSeq');
    expect(update().ExpressionAttributeValues).toMatchObject({ ':until': '2026-12-25' });
  });

  it('[FR-094] plans one wake-up entry at snoozedUntil and drops the entries before it', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { dueDate: '2026-12-28' });
    db.entries = [{ PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000001#L001` }];
    await snooze({ until: '2026-12-31' });
    // F001 is 12-29 (before the wake-up, dropped); F007 is 2027-01-04 (after it, kept).
    expect(putSks().map((s) => s.split('#').pop())).toEqual(['S001', 'F007']);
    expect(deleteSks()).toEqual([`NE#${PET}#${SERIES}#000001#L001`]);
  });

  it('[FR-094] until must be after today and at most 365 days away (out_of_range)', async () => {
    for (const until of ['2026-12-24', '2026-12-23', '2027-12-25']) {
      await expect(snooze({ until })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: ['body', 'until'], code: 'out_of_range' }] },
      });
    }
    await expect(snooze({ until: '2027-12-24' })).resolves.toBeDefined();
  });

  it('[CL-07] only the current occurrence: projected or later seq is occurrence_not_current, closed is occurrence_closed', async () => {
    await expect(snooze({ preset: '1d' }, 3)).rejects.toMatchObject({
      details: { reason: 'occurrence_not_current' },
    });
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { state: 'done' });
    await expect(snooze({ preset: '1d' })).rejects.toMatchObject({
      details: { reason: 'occurrence_closed' },
    });
  });

  it('[NFR-034] If-Match mismatch is 409 with the current occurrence; a lost race returns the closed one', async () => {
    await expect(snooze({ preset: '1d' }, 1, 5)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 1 } },
    });
    ddb.on(UpdateCommand).rejects(
      conditionFailed({
        ownerId: SUB,
        petId: PET,
        seriesId: SERIES,
        seq: 1,
        title: 't',
        category: 'other',
        dueDate: '2026-12-01',
        state: 'done',
        version: 2,
      }),
    );
    await expect(snooze({ preset: '1d' })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { state: 'done' } },
    });
  });

  it('[FR-054] an archived pet refuses snooze; a foreign occurrence is 404', async () => {
    db.pet = { ...db.pet!, status: 'deceased' };
    await expect(snooze({ preset: '1d' })).rejects.toBeInstanceOf(ResourceReadOnlyError);
    db.pet = { ...db.pet, status: 'active' };
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { ownerId: OTHER_SUB });
    await expect(snooze({ preset: '1d' })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('unsnoozeOccurrence (CL-07)', () => {
  const unsnooze = () =>
    unsnoozeOccurrence({ sub: SUB, ref: ref(1), expectedVersion: 2, now: NOW });

  it('[FR-094] ends the snooze and re-plans the normal entries', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, {
      dueDate: '2026-12-28',
      snoozedUntil: '2026-12-31',
      version: 2,
    });
    const out = await unsnooze();
    expect(update().UpdateExpression).toContain('REMOVE snoozedUntil');
    expect(out.occurrence).toMatchObject({ snoozed: false, version: 3 });
    expect(out.occurrence).not.toHaveProperty('snoozedUntil');
    // Normal plan again: L001 (12-27), F001 (12-29) and F007 (2027-01-04); the lead 7 is in the past.
    expect(putSks().map((s) => s.split('#').pop())).toEqual(['L001', 'F001', 'F007']);
  });

  it('[FR-094] answers 200 without a write when there was no snooze', async () => {
    const out = await unsnooze();
    expect(out.occurrence.snoozed).toBe(false);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[NFR-034] If-Match mismatch while snoozed is 409', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { snoozedUntil: '2026-12-31', version: 4 });
    await expect(unsnooze()).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('rescheduleOccurrence (004-D, CL-10)', () => {
  const reschedule = (
    body: { dueDate: string; dueTime?: string | null },
    seq = 1,
    expectedVersion = 1,
  ) => rescheduleOccurrence({ sub: SUB, ref: ref(seq), expectedVersion, body, now: NOW });

  it('[FR-088] [US-032] moves a stored current occurrence: keys rewritten, override recorded, entries follow', async () => {
    db.entries = [{ PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000001#F007` }];
    const out = await reschedule({ dueDate: '2027-01-15', dueTime: '08:30' });
    const u = update();
    expect(u.ConditionExpression).toBe('#state = :pending AND #version = :v');
    expect(u.UpdateExpression).toContain('ADD overrides :ov');
    expect(u.ExpressionAttributeValues).toMatchObject({
      ':dd': '2027-01-15',
      ':dt': '08:30',
      ':lsi': `OCC#2027-01-15#${SERIES}#000001`,
      ':agenda': `AGD#P#2027-01-15#08:30#${PET}#${SERIES}#000001`,
      ':nv': 2,
    });
    expect(u.ExpressionAttributeValues![':ov']).toEqual(new Set(['dueDate', 'dueTime']));
    expect(out.occurrence).toMatchObject({
      dueDate: '2027-01-15',
      dueTime: '08:30',
      overrides: ['dueDate', 'dueTime'],
      version: 2,
    });
    // Entries of the new date: L007 2027-01-08, L001 2027-01-14, F001, F007 (the F007 key already existed).
    expect(putSks().map((s) => s.split('#').pop())).toEqual(['L007', 'L001', 'F001', 'F007']);
    expect(deleteSks()).toEqual([]);
  });

  it('[FR-088] a null time clears the due time', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { dueTime: '09:15' });
    const out = await reschedule({ dueDate: '2027-01-15', dueTime: null });
    expect(update().UpdateExpression).toContain('REMOVE dueTime');
    expect(update().ExpressionAttributeValues![':agenda']).toContain('#--:--#');
    expect(out.occurrence).not.toHaveProperty('dueTime');
  });

  it('[FR-088] without a time in the body the current time is kept', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { dueTime: '09:15' });
    const out = await reschedule({ dueDate: '2027-01-15' });
    expect(out.occurrence.dueTime).toBe('09:15');
  });

  it('[CL-10] a closed occurrence is 409 occurrence_closed (the UI makes it non-draggable)', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { state: 'skipped' });
    await expect(reschedule({ dueDate: '2027-01-15' })).rejects.toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'occurrence_closed' },
    });
  });

  it('[CL-10] any date inside today - 5 years .. today + 10 years is allowed, others are out_of_range', async () => {
    await expect(reschedule({ dueDate: '2036-12-24' })).resolves.toBeDefined();
    await expect(reschedule({ dueDate: '2036-12-25' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'dueDate'], code: 'out_of_range' }] },
    });
  });

  it('[CL-04] a projected occurrence is materialised with the override, under the series version', async () => {
    const out = await reschedule({ dueDate: '2027-06-10' }, 3, 1);
    const [items] = tx();
    expect(items).toHaveLength(3);
    expect(items![0]!.Put).toMatchObject({
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        SK: `OCC#${SERIES}#000003`,
        dueDate: '2027-06-10',
        overrides: new Set(['dueDate']),
        version: 1,
        state: 'pending',
      },
    });
    expect(items![1]!.Update).toMatchObject({
      Key: { SK: `RSER#${SERIES}` },
      UpdateExpression: 'ADD #ms :seq',
      ConditionExpression:
        '#version = :v AND #state = :active AND (attribute_not_exists(#ms) OR size(#ms) < :cap)',
    });
    expect(out.occurrence).toMatchObject({
      seq: 3,
      projected: false,
      dueDate: '2027-06-10',
      version: 1,
    });
    expect(entryQueries()).toHaveLength(1); // not current: its pending entries are cleaned, none planned
    expect(putSks()).toEqual([]);
  });

  it('[CL-04] a stale series version on a projected occurrence is 409', async () => {
    await expect(reschedule({ dueDate: '2027-06-10' }, 3, 7)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[CL-04] concurrent materialisations: the loser gets 409 with the stored occurrence', async () => {
    ddb.on(TransactWriteCommand).rejects(
      cancelled([
        {
          ...FAILED,
          Item: wire({
            ownerId: SUB,
            petId: PET,
            seriesId: SERIES,
            seq: 3,
            title: 'x',
            category: 'other',
            dueDate: '2027-06-02',
            state: 'pending',
            version: 1,
          }),
        },
        OK,
        OK,
      ]),
    );
    await expect(reschedule({ dueDate: '2027-06-10' }, 3, 1)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { dueDate: '2027-06-02' } },
    });
  });

  it('[FR-096] the series changed or the pet was archived during the materialisation', async () => {
    ddb.on(TransactWriteCommand).rejects(
      cancelled([
        OK,
        {
          ...FAILED,
          Item: wire({
            ownerId: SUB,
            petId: PET,
            SK: `RSER#${SERIES}`,
            title: 'x',
            category: 'other',
            anchorDate: '2026-12-01',
            repeatFrom: 'due',
            state: 'active',
            version: 3,
            createdAt: 'a',
            updatedAt: 'b',
          }),
        },
        OK,
      ]),
    );
    await expect(reschedule({ dueDate: '2027-06-10' }, 3, 1)).rejects.toMatchObject({
      details: { current: { version: 3 } },
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([OK, OK, { ...FAILED, Item: wire({ ownerId: SUB, status: 'deceased' }) }]),
      );
    await expect(reschedule({ dueDate: '2027-06-10' }, 3, 1)).rejects.toMatchObject({
      details: { reason: 'pet_not_active' },
    });
  });

  it('[F-11] the 51st override is refused (the size condition fails, version and state still match)', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          OK,
          { ...FAILED, Item: wire({ ownerId: SUB, version: 1, state: 'active' }) },
          OK,
        ]),
      );
    await expect(reschedule({ dueDate: '2027-06-10' }, 3, 1)).rejects.toMatchObject({
      details: { issues: [{ code: 'too_many_overrides' }] },
    });
  });
});

describe('editOccurrence scope this (CL-09)', () => {
  const edit = (body: OccurrenceEdit, seq = 1, expectedVersion = 1) =>
    editOccurrence({ sub: SUB, ref: ref(seq), expectedVersion, body, now: NOW });

  it('[FR-096] a title override changes the occurrence only and does not re-plan the entries', async () => {
    const out = await edit({ scope: 'this', changes: { title: 'Vermifuge Rex' } });
    expect(update().UpdateExpression).toContain('title = :title');
    expect(update().ExpressionAttributeValues![':ov']).toEqual(new Set(['title']));
    expect(out.occurrence).toMatchObject({ title: 'Vermifuge Rex', overrides: ['title'] });
    expect(out.series.title).toBe('Vermifuge');
    expect(entryQueries()).toHaveLength(0);
  });

  it('[FR-096] a null note removes the override', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { notes: 'old' });
    await edit({ scope: 'this', changes: { notes: null } });
    expect(update().UpdateExpression).toMatch(/REMOVE notes ADD overrides/);
  });

  it('[FR-096] a new note is set', async () => {
    const out = await edit({ scope: 'this', changes: { notes: 'bring the book' } });
    expect(update().UpdateExpression).toContain('notes = :notes');
    expect(out.occurrence.notes).toBe('bring the book');
  });

  it('[FR-096] a non-recurring reminder ignores the scope: following is applied as this', async () => {
    db.series[SERIES] = makeSeries({ recurrence: { type: 'none' } });
    await edit({ scope: 'following', changes: { title: 'Solo' } });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(update().ExpressionAttributeValues).toMatchObject({ ':title': 'Solo' });
  });

  it('[FR-096] a request that changes nothing the occurrence can hold is no_changes', async () => {
    await expect(edit({ scope: 'this', changes: {} })).rejects.toMatchObject({
      details: { issues: [{ code: 'no_changes' }] },
    });
  });
});

describe('editOccurrence scope following: the split (004-E, CL-09)', () => {
  const split = (changes: OccurrenceEdit['changes'], seq = 3, expectedVersion = 1) =>
    editOccurrence({
      sub: SUB,
      ref: ref(seq),
      expectedVersion,
      body: { scope: 'following', changes },
      now: NOW,
    });

  beforeEach(() => {
    db.series[SERIES] = makeSeries({
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'after', count: 5 } },
    });
  });

  it('[FR-096] [US-034] 2026-12-01 stays, 2027-06-01 and later follow the new series (deterministic id, remaining count)', async () => {
    const out = await split({ title: 'Vermifuge Rex', leadDays: [3] });
    const newId = SPLIT_ID(3);
    const [items] = tx();
    expect(items).toHaveLength(4);
    expect(items![0]!.ConditionCheck).toMatchObject({ Key: { SK: 'META' } });
    expect(items![1]!.Update).toMatchObject({
      Key: { SK: `RSER#${SERIES}` },
      ConditionExpression: '#version = :v AND ownerId = :sub AND attribute_not_exists(#ms)',
    });
    expect(items![1]!.Update!.ExpressionAttributeValues).toMatchObject({ ':ebs': 3, ':nv': 2 });
    expect(items![1]!.Update!.UpdateExpression).not.toContain('REMOVE');
    expect(items![2]!.Put).toMatchObject({
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        SK: `RSER#${newId}`,
        title: 'Vermifuge Rex',
        anchorDate: '2027-06-01',
        anchorSeq: 1,
        currentSeq: 1,
        splitFrom: { seriesId: SERIES, seq: 3 },
        leadDays: [3],
        recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'after', count: 3 } },
        state: 'active',
        GSI1PK: `USER#${SUB}`,
      },
    });
    expect(items![3]!.Put!.Item).toMatchObject({
      SK: `OCC#${newId}#000001`,
      dueDate: '2027-06-01',
      title: 'Vermifuge Rex',
    });
    expect(out.occurrence).toMatchObject({
      occurrenceId: occId(1, newId),
      seq: 1,
      dueDate: '2027-06-01',
    });
    expect(out.series).toMatchObject({ seriesId: newId, splitFrom: { seriesId: SERIES, seq: 3 } });
    // Entries: the old series from seq 3 are removed, the new current occurrence is planned.
    expect(entryQueries()[0]!.args[0].input.ExpressionAttributeValues![':prefix']).toBe(
      `NE#${PET}#${SERIES}#`,
    );
    expect(putSks().every((s) => s.includes(`#${newId}#000001#`))).toBe(true);
  });

  it('[FR-096] the current occurrence moves to the new series and the old one ends', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { snoozedUntil: '2026-12-30' });
    const out = await split({ dueDate: '2027-01-10' }, 1);
    const [items] = tx();
    expect(items![1]!.Update!.UpdateExpression).toContain('REMOVE currentSeq, GSI1PK, GSI1SK, #ms');
    expect(items![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':ebs': 1,
      ':ended': 'ended',
    });
    expect(items![4]!.Delete).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `OCC#${SERIES}#000001` },
      ConditionExpression: '#state = :pending',
    });
    expect(items![3]!.Put!.Item).toMatchObject({
      dueDate: '2027-01-10',
      snoozedUntil: '2026-12-30',
    });
    expect(items![2]!.Put!.Item).toMatchObject({
      recurrence: { ends: { type: 'after', count: 5 } },
      anchorDate: '2027-01-10',
    });
    expect(out.occurrence.dueDate).toBe('2027-01-10');
  });

  it('[FR-096] the old overrides after the split are deleted in the same transaction', async () => {
    db.occurrences[`${SERIES}#5`] = makeOcc(5, { dueDate: '2027-12-01' });
    db.occurrences[`${SERIES}#6`] = makeOcc(6, { state: 'skipped' });
    await split({ title: 'New' }, 3);
    const deletes = tx()[0]!
      .filter((i) => i.Delete !== undefined)
      .map((i) => (i.Delete!.Key as { SK: string }).SK);
    expect(deletes).toEqual([`OCC#${SERIES}#000005`]);
  });

  it('[FR-096] [CR-01] the split removes the stored overrides at or after it from the set and guards its size', async () => {
    db.series[SERIES] = makeSeries({
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'after', count: 9 } },
      materialisedSeqs: new Set([2, 4, 6]),
    });
    db.occurrences[`${SERIES}#4`] = makeOcc(4);
    await split({ title: 'New' }, 3);
    const u = tx()[0]![1]!.Update!;
    expect(u.UpdateExpression).toMatch(/ DELETE #ms :gone$/);
    expect(u.ConditionExpression).toBe('#version = :v AND ownerId = :sub AND size(#ms) = :n');
    expect(u.ExpressionAttributeValues).toMatchObject({ ':n': 3, ':gone': new Set([4, 6]) });
    expect(u.ExpressionAttributeNames).toMatchObject({ '#ms': 'materialisedSeqs' });
  });

  it('[FR-096] [CR-01] with no override at or after the split there is no DELETE clause', async () => {
    db.series[SERIES] = makeSeries({
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'after', count: 9 } },
      materialisedSeqs: new Set([2]),
    });
    await split({ title: 'New' }, 3);
    const u = tx()[0]![1]!.Update!;
    expect(u.UpdateExpression).not.toContain('DELETE');
    expect(u.ConditionExpression).toContain('size(#ms) = :n');
    expect(u.ExpressionAttributeValues).not.toHaveProperty(':gone');
  });

  it('[FR-096] [CR-01] a split that ends the old series removes the whole set', async () => {
    db.series[SERIES] = makeSeries({
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'after', count: 9 } },
      materialisedSeqs: new Set([4]),
    });
    await split({ dueDate: '2027-01-10' }, 1);
    const u = tx()[0]![1]!.Update!;
    expect(u.UpdateExpression).toContain('REMOVE currentSeq, GSI1PK, GSI1SK, #ms');
    expect(u.UpdateExpression).not.toContain('DELETE');
    expect(u.ExpressionAttributeValues).not.toHaveProperty(':gone');
  });

  it('[FR-096] [CR-01] a failed size condition (a concurrent materialise) is 409', async () => {
    db.series[SERIES] = makeSeries({
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'after', count: 9 } },
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          OK,
          { ...FAILED, Item: wire({ ownerId: SUB, version: 1, state: 'active' }) },
          OK,
          OK,
        ]),
      );
    await expect(split({ title: 'New' }, 3)).rejects.toBeInstanceOf(ConflictError);
  });

  it('[FR-096] a retried PATCH (the new series already exists) answers with the split result', async () => {
    const newId = SPLIT_ID(3);
    seed(
      db,
      makeSeries({
        SK: `RSER#${newId}`,
        splitFrom: { seriesId: SERIES, seq: 3 },
        anchorDate: '2027-06-01',
      }),
      makeOcc(1, { seriesId: newId, SK: `OCC#${newId}#000001`, dueDate: '2027-06-01' }),
    );
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, OK, { ...FAILED, Item: wire({ ownerId: SUB }) }, OK]));
    const out = await split({ title: 'Again' });
    expect(out.series.seriesId).toBe(newId);
    expect(out.occurrence.seq).toBe(1);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[FR-091] a recurrence change replaces the carried one; lead times must stay shorter than the interval', async () => {
    await expect(
      split({
        recurrence: { type: 'every', every: 7, unit: 'day', ends: { type: 'never' } },
        leadDays: [7],
      }),
    ).rejects.toMatchObject({
      details: {
        issues: [{ path: ['body', 'changes', 'leadDays'], code: 'lead_exceeds_interval' }],
      },
    });
    await expect(
      split({
        recurrence: {
          type: 'every',
          every: 6,
          unit: 'month',
          ends: { type: 'on', date: '2027-01-01' },
        },
      }),
    ).rejects.toMatchObject({
      details: { issues: [{ code: 'ends_before_start' }] },
    });
    await expect(split({ dueDate: '2036-12-25' })).rejects.toMatchObject({
      details: { issues: [{ code: 'out_of_range' }] },
    });
  });

  it('[FR-091] a split into a non-recurring reminder is allowed', async () => {
    await split({ recurrence: { type: 'none' } });
    expect(tx()[0]![2]!.Put!.Item).toMatchObject({ recurrence: { type: 'none' } });
  });

  it('[NFR-034] If-Match mismatch (series version for a projected occurrence) is 409 and writes nothing', async () => {
    await expect(split({ title: 'x' }, 3, 9)).rejects.toBeInstanceOf(ConflictError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] a series version race and a deleted pending item are 409', async () => {
    ddb.on(TransactWriteCommand).rejects(
      cancelled([
        OK,
        {
          ...FAILED,
          Item: wire({
            ownerId: SUB,
            petId: PET,
            SK: `RSER#${SERIES}`,
            title: 'x',
            category: 'other',
            anchorDate: '2026-12-01',
            repeatFrom: 'due',
            state: 'active',
            version: 8,
            createdAt: 'a',
            updatedAt: 'b',
          }),
        },
        OK,
        OK,
      ]),
    );
    await expect(split({ title: 'x' })).rejects.toMatchObject({
      details: { current: { version: 8 } },
    });
    db.occurrences[`${SERIES}#5`] = makeOcc(5);
    ddb.on(TransactWriteCommand).rejects(
      cancelled([
        OK,
        OK,
        OK,
        OK,
        {
          ...FAILED,
          Item: wire({
            ownerId: SUB,
            petId: PET,
            seriesId: SERIES,
            seq: 5,
            title: 'x',
            category: 'other',
            dueDate: '2027-12-01',
            state: 'done',
            version: 2,
          }),
        },
      ]),
    );
    await expect(split({ title: 'x' })).rejects.toMatchObject({
      details: { current: { state: 'done' } },
    });
  });

  it('[FR-054] the pet archived in the meantime: 409 pet_not_active; a pet of another owner 404', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([{ ...FAILED, Item: wire({ ownerId: SUB, status: 'rehomed' }) }, OK, OK, OK]),
      );
    await expect(split({ title: 'x' })).rejects.toMatchObject({
      details: { reason: 'pet_not_active' },
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { ...FAILED, Item: wire({ ownerId: OTHER_SUB, status: 'active' }) },
          OK,
          OK,
          OK,
        ]),
      );
    await expect(split({ title: 'x' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[F-11] more pending items than a transaction can hold is refused before any write', async () => {
    for (let seq = 4; seq < 100; seq += 1) db.occurrences[`${SERIES}#${seq}`] = makeOcc(seq);
    await expect(split({ title: 'x' })).rejects.toBeInstanceOf(LimitReachedError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-096] an unchanged transient failure is retried, never mapped to 404 or 409', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([{ Code: 'TransactionConflict' }, OK, OK, OK]))
      .resolves({});
    await expect(split({ title: 'x' })).resolves.toBeDefined();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
  });
});

describe('[FR-071] [FR-076] managed series refuse the 004 edits (CL-09, CL-10)', () => {
  const guard = { constructor: ResourceReadOnlyError, details: { reason: 'managed_by_record' } };
  const seedAppointment = (): void => {
    db.series[SERIES] = makeSeries({
      kind: 'appointment',
      managedBy: 'record',
      category: 'appointment',
      anchorDate: '2026-12-24',
      dueTime: '15:00',
      recurrence: { type: 'none' },
      leadDays: [1],
      sourceRecordId: RECORD_ID,
      currentSeq: 1,
    });
    db.occurrences[`${SERIES}#1`] = makeOcc(1, {
      category: 'appointment',
      dueDate: '2026-12-24',
      dueTime: '15:00',
    });
  };

  it('[FR-071] snooze and unsnooze answer managed_by_record on a dose', async () => {
    seedDose(db);
    await expect(
      snoozeOccurrence({
        sub: SUB,
        ref: doseRef(10),
        expectedVersion: 1,
        snooze: { preset: '1d' },
        now: NOW,
      }),
    ).rejects.toMatchObject(guard);
    await expect(
      unsnoozeOccurrence({ sub: SUB, ref: doseRef(10), expectedVersion: 1, now: NOW }),
    ).rejects.toMatchObject(guard);
  });

  it('[FR-071] reschedule, edit this and edit following answer managed_by_record on a dose', async () => {
    seedDose(db);
    await expect(
      rescheduleOccurrence({
        sub: SUB,
        ref: doseRef(10),
        expectedVersion: 1,
        body: { dueDate: '2026-12-26' },
        now: NOW,
      }),
    ).rejects.toMatchObject(guard);
    await expect(
      editOccurrence({
        sub: SUB,
        ref: doseRef(10),
        expectedVersion: 1,
        body: { scope: 'this', changes: { title: 'x' } },
        now: NOW,
      }),
    ).rejects.toMatchObject(guard);
    await expect(
      editOccurrence({
        sub: SUB,
        ref: doseRef(10),
        expectedVersion: 1,
        body: { scope: 'following', changes: { title: 'x' } },
        now: NOW,
      }),
    ).rejects.toMatchObject(guard);
    expect(tx()).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-076] reschedule and edit answer managed_by_record on an appointment (it moves through its record)', async () => {
    seedAppointment();
    await expect(
      rescheduleOccurrence({
        sub: SUB,
        ref: ref(1),
        expectedVersion: 1,
        body: { dueDate: '2026-12-26' },
        now: NOW,
      }),
    ).rejects.toMatchObject(guard);
    await expect(
      editOccurrence({
        sub: SUB,
        ref: ref(1),
        expectedVersion: 1,
        body: { scope: 'this', changes: { dueTime: '16:00' } },
        now: NOW,
      }),
    ).rejects.toMatchObject(guard);
  });

  it('[FR-077] an appointment can be snoozed and un-snoozed (it stays pending, no follow-up)', async () => {
    seedAppointment();
    const out = await snoozeOccurrence({
      sub: SUB,
      ref: ref(1),
      expectedVersion: 1,
      snooze: { preset: '1d' },
      now: NOW,
    });
    expect(out.occurrence.snoozed).toBe(true);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
  });
});
