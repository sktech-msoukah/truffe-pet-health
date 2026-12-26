// Tests of visits and appointments (005-A, 005-E, 005-F, 005-G; CL-10) [US-028] [FR-075] [FR-076] [FR-077] [FR-213]
// [NFR-034]. The DocumentClient is mocked over the 004 in-memory table.
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  RecordCreateSchema,
  RecordPatchSchema,
  type RecordCreateInput,
  type RecordView,
} from '@truffe-pet-health/shared/api/records';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { buildOccurrenceItem, buildSeriesItem } from '../reminders/series.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  appointmentSeriesId,
  cancelAppointment,
  completeAppointment,
  planAppointment,
  updatePlannedVisit,
} from './appointments.ts';
import { createRecord } from './create.ts';
import { buildRecordItem } from './repository.ts';
import {
  KEY,
  NOW,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SUB,
  cancelled,
  echoUpdates,
  makeRecord,
  seed,
  seedRecord,
  setupDb,
} from './test-helpers.ts';
import { renderTextRef } from './view.ts';
import { updateRecord } from './update.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const OK = { Code: 'None' };
const FAILED = { Code: 'ConditionalCheckFailed' };
const APPT = appointmentSeriesId(SUB, KEY);

type TestDb = ReturnType<typeof setupDb>;
let db: TestDb;
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = setupDb(ddb);
});

const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const plain = (item: unknown): Record<string, unknown> => item as Record<string, unknown>;
const values = (
  item:
    | { Update?: { ExpressionAttributeValues?: Record<string, unknown> | undefined } | undefined }
    | undefined,
) => item?.Update?.ExpressionAttributeValues ?? {};

/** The planned visit of 2026-12-30 at 10:30 (Paris), its appointment series and its single occurrence. */
const planned = (
  over: Record<string, unknown> = {},
  attributes: Record<string, unknown> = {},
  date = '2026-12-30',
): Record<string, unknown> => ({
  ...buildRecordItem({
    sub: SUB,
    petId: PET,
    recordId: RECORD_ID,
    category: 'visit',
    date,
    attributes: {
      status: 'planned',
      visitType: 'check_up',
      time: '10:30',
      zone: 'Europe/Paris',
      reason: 'Bilan annuel',
      clinic: 'Clinique du Parc',
      ...attributes,
    },
    reminderSeriesId: APPT,
    now: '2026-12-01T08:00:00.000Z',
  }),
  ...over,
});

const installAppointment = (dueDate = '2026-12-30', dueTime = '10:30'): void => {
  seed(
    db,
    buildSeriesItem({
      sub: SUB,
      petId: PET,
      seriesId: APPT,
      kind: 'appointment',
      managedBy: 'record',
      title: 'Bilan annuel',
      category: 'appointment',
      anchorDate: dueDate,
      dueTime,
      recurrence: { type: 'none' },
      repeatFrom: 'due',
      leadDays: [1],
      channels: ['inapp', 'email'],
      sourceRecordId: RECORD_ID,
      now: '2026-12-01T08:00:00.000Z',
    }),
    buildOccurrenceItem({
      sub: SUB,
      ref: { petId: PET, seriesId: APPT, seq: 1 },
      title: 'Bilan annuel',
      category: 'appointment',
      dueDate,
      dueTime,
      now: '2026-12-01T08:00:00.000Z',
    }),
  );
};

const install = (record = planned(), withSeries = true, dueDate = String(record.date)): void => {
  seedRecord(ddb, record);
  echoUpdates(ddb, record);
  if (withSeries)
    installAppointment(dueDate, typeof record.time === 'string' ? record.time : '10:30');
};

// ---------------------------------------------------------------------------

describe('plan (005-A, FR-076)', () => {
  const PLANNED: RecordCreateInput = {
    category: 'visit',
    status: 'planned',
    date: '2026-12-30',
    time: '10:30',
    visitType: 'check_up',
    reason: 'Bilan annuel',
    clinic: 'Clinique du Parc',
  };
  const plan = (input: RecordCreateInput) =>
    createRecord(
      {
        sub: SUB,
        petId: PET,
        idempotencyKey: KEY,
        body: RecordCreateSchema.parse(input),
        now: NOW,
      },
      { planAppointment },
    );

  it('[FR-076] [S-5] a multi-line reason gives a one-line series title of at most 120 characters', async () => {
    await plan({ ...PLANNED, reason: `Line one\r\n\r\n  line\ttwo ${'x'.repeat(200)}` });
    const [, seriesTx] = txs();
    const title = String(plain(seriesTx![1]!.Put!.Item).title);
    expect(title).not.toMatch(/[\r\n\t]|\s{2}/u);
    expect(title.startsWith('Line one line two xxx')).toBe(true);
    expect([...title].length).toBeLessThanOrEqual(120);
  });

  it('[FR-076] writes the planned visit, then its appointment series with the default reminder (1 day before)', async () => {
    const { record, replay } = await plan(PLANNED);
    expect(replay).toBe(false);
    const [recordTx, seriesTx] = txs();
    const item = plain(recordTx![1]!.Put!.Item);
    expect(item).toMatchObject({
      category: 'visit',
      status: 'planned',
      date: '2026-12-30',
      time: '10:30',
      zone: 'Europe/Paris',
      reminderSeriesId: APPT,
      LSI2SK: `REC#visit#2026-12-30#${RECORD_ID}`,
    });
    expect(item).not.toHaveProperty('GSI2PK');
    expect(plain(seriesTx![1]!.Put!.Item)).toMatchObject({
      SK: `RSER#${APPT}`,
      kind: 'appointment',
      managedBy: 'record',
      category: 'appointment',
      title: 'Bilan annuel',
      anchorDate: '2026-12-30',
      dueTime: '10:30',
      leadDays: [1],
      sourceRecordId: RECORD_ID,
    });
    expect(plain(seriesTx![2]!.Put!.Item)).toMatchObject({
      dueDate: '2026-12-30',
      dueTime: '10:30',
    });
    expect(ddb.commandCalls(BatchWriteCommand).length).toBeGreaterThan(0);
    expect(record.status).toBe('planned');
    expect(record.linkedReminders).toEqual([
      {
        seriesId: APPT,
        kind: 'appointment',
        state: 'active',
        managed: true,
        nextDueDate: '2026-12-30',
      },
    ]);
  });

  it('[FR-076] the reminder leads of the body reach the series', async () => {
    await plan({ ...PLANNED, reminder: { leadDays: [7, 1] } });
    expect(plain(txs()[1]![1]!.Put!.Item).leadDays).toEqual([7, 1]);
  });

  it('[FR-076] without a reason the title is the visit-type label; a long reason is cut to 120 characters', async () => {
    await plan({ ...PLANNED, reason: undefined });
    expect(plain(txs()[1]![1]!.Put!.Item).title).toBe(
      renderTextRef({ key: 'records.title.visit.type', params: { visitType: 'check_up' } }, 'en'),
    );
    await createRecord(
      {
        sub: SUB,
        petId: PET,
        idempotencyKey: 'other-key-0123456789abcdef',
        body: RecordCreateSchema.parse({ ...PLANNED, reason: 'é'.repeat(300) }),
        now: NOW,
      },
      { planAppointment },
    );
    expect([...String(plain(txs()[3]![1]!.Put!.Item).title)]).toHaveLength(120);
  });

  it('[FR-076] an appointment for yesterday is date_in_past (the UI offers "Record a past visit")', async () => {
    await expect(plan({ ...PLANNED, date: '2026-12-23' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'date'], code: 'date_in_past' }] },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-076] an earlier time today is date_in_past on the time', async () => {
    await expect(plan({ ...PLANNED, date: '2026-12-24', time: '10:30' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'time'], code: 'date_in_past' }] },
    });
    await plan({ ...PLANNED, date: '2026-12-24', time: '11:30' });
    expect(txs()).toHaveLength(2);
  });

  it('[FR-076] a date more than 2 years ahead is out of range', async () => {
    await expect(plan({ ...PLANNED, date: '2029-01-02' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'date'], code: 'out_of_range' }] },
    });
  });

  it('[NFR-034] a replay answers the stored record and re-runs the series step (healing)', async () => {
    const stored = planned();
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed' },
          { Code: 'ConditionalCheckFailed', Item: stored },
        ]),
      )
      .resolves({});
    const { replay, record } = await plan(PLANNED);
    expect(replay).toBe(true);
    expect(record.recordId).toBe(RECORD_ID);
    expect(txs()).toHaveLength(2);
  });

  it('[NFR-034] a replay of a visit that is no longer planned does not create a series', async () => {
    const stored = planned({}, { status: 'completed' });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed' },
          { Code: 'ConditionalCheckFailed', Item: stored },
        ]),
      )
      .resolves({});
    const { replay, record } = await plan(PLANNED);
    expect(replay).toBe(true);
    expect(record.status).toBe('completed');
    expect(txs()).toHaveLength(1);
  });

  it('[NFR-010] a pet of another owner is 404', async () => {
    await expect(
      createRecord(
        {
          sub: OTHER_SUB,
          petId: PET,
          idempotencyKey: KEY,
          body: RecordCreateSchema.parse(PLANNED),
          now: NOW,
        },
        { planAppointment },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

// ---------------------------------------------------------------------------

describe('reschedule (005-G, FR-076)', () => {
  const edit = (body: Record<string, unknown>, expectedVersion = 1): Promise<RecordView> =>
    updateRecord(
      {
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        expectedVersion,
        body: RecordPatchSchema.parse({ category: 'visit', ...body }),
        now: NOW,
      },
      { updatePlannedVisit },
    );

  it('[FR-076] a new date and time move the record, the series and the occurrence in one transaction', async () => {
    install();
    const out = await edit({ date: '2026-12-31', time: '09:00' });
    const [items] = txs();
    expect(items).toHaveLength(3);
    expect(items![0]!.Update!.Key).toEqual({ PK: `PET#${PET}`, SK: `REC#${RECORD_ID}` });
    expect(Object.values(values(items![0]))).toEqual(
      expect.arrayContaining([
        '2026-12-31',
        '09:00',
        `REC#2026-12-31#${RECORD_ID}`,
        `REC#visit#2026-12-31#${RECORD_ID}`,
      ]),
    );
    expect(items![1]!.Update!.ConditionExpression).toContain('sourceRecordId = :rid');
    expect(values(items![1])).toMatchObject({ ':dd': '2026-12-31', ':dt': '09:00' });
    expect(values(items![2])).toMatchObject({ ':dd': '2026-12-31', ':dt': '09:00' });
    expect(out).toMatchObject({ date: '2026-12-31', time: '09:00', status: 'planned', version: 2 });
  });

  it('[FR-076] an edit that keeps the date and time changes the record alone', async () => {
    install();
    const out = await edit({ notes: 'apporter le carnet', clinic: 'Clinique du Lac' });
    expect(txs()).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
    expect(out).toMatchObject({ clinic: 'Clinique du Lac', version: 2 });
  });

  const titleUpdates = () =>
    txs()
      .flat()
      .map((i) => i.Update)
      .filter((u) => u?.ExpressionAttributeValues?.[':title'] !== undefined);

  it('[FR-076] [R-15] editing the reason refreshes the series AND occurrence title as one line, in the record transaction', async () => {
    install();
    await edit({ reason: '  Vaccin\n\n rage   et\tbilan ' });
    expect(txs()).toHaveLength(1);
    expect(txs()[0]).toHaveLength(3);
    const updates = titleUpdates();
    expect(updates).toHaveLength(2);
    expect(updates[0]!.Key).toEqual({ PK: `PET#${PET}`, SK: `RSER#${APPT}` });
    for (const u of updates) {
      expect(u!.ExpressionAttributeValues).toMatchObject({ ':title': 'Vaccin rage et bilan' });
    }
  });

  it('[FR-076] [R-15] clearing the reason falls back to the visit-type title', async () => {
    install();
    await edit({ reason: null });
    expect(titleUpdates()[0]!.ExpressionAttributeValues?.[':title']).toBe(
      renderTextRef({ key: 'records.title.visit.type', params: { visitType: 'check_up' } }, 'en'),
    );
  });

  it('[FR-076] [R-15] editing the visit type refreshes the title when there is no reason', async () => {
    install(planned({}, { reason: undefined }));
    await edit({ visitType: 'dental' });
    expect(titleUpdates()[0]!.ExpressionAttributeValues?.[':title']).toBe(
      renderTextRef({ key: 'records.title.visit.type', params: { visitType: 'dental' } }, 'en'),
    );
  });

  it('[FR-076] [R-15] an edit that touches neither reason nor type leaves the title alone', async () => {
    install();
    await edit({ notes: 'carnet' });
    expect(titleUpdates()).toHaveLength(0);
  });

  it('[FR-076] [R-15] a reschedule and a title change share the same two writes', async () => {
    install();
    await edit({ date: '2026-12-31', reason: 'Contrôle' });
    expect(txs()).toHaveLength(1);
    expect(txs()[0]).toHaveLength(3);
    const updates = titleUpdates();
    expect(updates).toHaveLength(2);
    expect(updates[0]!.ExpressionAttributeValues).toMatchObject({
      ':title': 'Contrôle',
      ':dd': '2026-12-31',
    });
  });

  it('[FR-076] a new date in the past is date_in_past and nothing is written', async () => {
    install();
    await expect(edit({ date: '2026-12-23' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'date'], code: 'date_in_past' }] },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-076] an appointment whose series is gone is rescheduled on the record alone', async () => {
    install(planned(), false);
    const out = await edit({ date: '2026-12-31' });
    expect(txs()).toHaveLength(1);
    expect(txs()[0]).toHaveLength(1);
    expect(out.date).toBe('2026-12-31');
  });

  it('[NFR-034] a snooze during the reschedule is retried once on the fresh series (A5)', async () => {
    install();
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, FAILED, OK]))
      .resolves({});
    const out = await edit({ date: '2026-12-31' });
    expect(txs()).toHaveLength(2);
    expect(out.version).toBe(2);
  });

  it('[NFR-034] a series lost twice answers 409 with the current record', async () => {
    install();
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, FAILED, OK]));
    const err = await edit({ date: '2026-12-31' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({ current: { recordId: RECORD_ID } });
  });

  it('[FR-213] a record version lost inside the transaction is 409 with the current record', async () => {
    install();
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([{ ...FAILED, Item: { ...planned(), version: 2, notes: 'ailleurs' } }, OK, OK]),
      );
    const err = await edit({ date: '2026-12-31' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { version: 2, notes: 'ailleurs' },
    });
  });

  it('[FR-213] a stale version is 409 with the current record', async () => {
    install();
    const err = await edit({ date: '2026-12-31' }, 4).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect(txs()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe('complete and cancel (005-E, 005-F, FR-077)', () => {
  const PAST = '2026-12-12';
  const base = { sub: SUB, petId: PET, recordId: RECORD_ID, expectedVersion: 1, now: NOW };
  const complete = (
    body: Record<string, unknown> = {},
    over: { sub?: string; expectedVersion?: number } = {},
  ) =>
    completeAppointment({
      ...base,
      ...over,
      body: {
        date: PAST,
        time: '10:30',
        visitType: 'check_up',
        reason: 'Bilan annuel',
        vetName: 'Dr Martin',
        clinic: 'Clinique du Parc',
        ...body,
      },
    });
  const cancel = (over: { sub?: string; expectedVersion?: number } = {}) =>
    cancelAppointment({ ...base, ...over });

  it('[FR-077] complete: the visit becomes completed, the occurrence done and the series ended, in one transaction', async () => {
    install(planned({}, {}, PAST), true, PAST);
    const view = await complete();
    const [items] = txs();
    expect(items).toHaveLength(3);
    expect(items![0]!.Update!.ConditionExpression).toContain('#version = :expected');
    expect(items![0]!.Update!.ConditionExpression).toContain('#reqStatus = :requiredStatus');
    expect(values(items![0])).toMatchObject({ ':requiredStatus': 'planned', ':expected': 1 });
    expect(Object.values(values(items![0]))).toEqual(
      expect.arrayContaining(['completed', true, 'Dr Martin']),
    );
    expect(values(items![1])).toMatchObject({ ':to': 'done', ':co': '2026-12-24' });
    expect(values(items![2])).toMatchObject({ ':ended': 'ended' });
    expect(view).toMatchObject({
      status: 'completed',
      completedFromAppointment: true,
      vetName: 'Dr Martin',
      version: 2,
    });
  });

  it('[FR-077] the confirmed fields replace the planned ones: an omitted field is removed, a new date rewrites the LSI keys', async () => {
    install(planned({}, { notes: 'x' }, PAST), true, PAST);
    const view = await complete({ date: '2026-12-13', reason: undefined, time: undefined });
    const set = Object.values(values(txs()[0]![0]));
    expect(set).toEqual(
      expect.arrayContaining([
        '2026-12-13',
        `REC#2026-12-13#${RECORD_ID}`,
        `REC#visit#2026-12-13#${RECORD_ID}`,
      ]),
    );
    const input = txs()[0]![0]!.Update!;
    expect(input.UpdateExpression).toContain('REMOVE');
    expect(Object.values(input.ExpressionAttributeNames!)).toEqual(
      expect.arrayContaining(['reason', 'time', 'zone']),
    );
    expect(view).not.toHaveProperty('reason');
    expect(view.date).toBe('2026-12-13');
  });

  it('[FR-077] complete is allowed on the day of the appointment, not before', async () => {
    install(planned({}, {}, '2026-12-24'), true, '2026-12-24');
    await complete({ date: '2026-12-24' });
    expect(txs()).toHaveLength(1);
    ddb.reset();
    db = setupDb(ddb);
    install();
    await expect(complete()).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'appointment_not_due' },
    });
  });

  it('[FR-075] a completed date in the future is date_in_future', async () => {
    install(planned({}, {}, PAST), true, PAST);
    await expect(complete({ date: '2026-12-25' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'date'], code: 'date_in_future' }] },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-077] complete or cancel of a visit that is not planned is 409 appointment_not_planned', async () => {
    install(planned({}, { status: 'completed' }, PAST));
    for (const run of [() => complete(), () => cancel()]) {
      await expect(run()).rejects.toMatchObject({
        constructor: ResourceReadOnlyError,
        details: { reason: 'appointment_not_planned' },
      });
    }
    expect(txs()).toHaveLength(0);
  });

  it('[FR-077] a record that is not a visit is 409 not_an_appointment', async () => {
    seedRecord(ddb, makeRecord());
    await expect(complete()).rejects.toMatchObject({ details: { reason: 'not_an_appointment' } });
    await expect(cancel()).rejects.toMatchObject({ details: { reason: 'not_an_appointment' } });
  });

  it('[FR-077] cancel: the visit is cancelled, the occurrence cancelled and the series cancelled, and it stays in the timeline', async () => {
    install(planned({}, {}, PAST), true, PAST);
    const view = await cancel();
    const [items] = txs();
    expect(items).toHaveLength(3);
    expect(values(items![0])).toMatchObject({ ':requiredStatus': 'planned' });
    expect(Object.values(values(items![0]))).toContain('cancelled');
    expect(values(items![1])).toMatchObject({ ':to': 'cancelled', ':user': 'user' });
    expect(values(items![2])).toMatchObject({ ':cancelled': 'cancelled', ':user': 'user' });
    expect(view).toMatchObject({ status: 'cancelled', date: PAST, version: 2 });
  });

  it('[FR-077] cancel with a missing appointment series still cancels the record', async () => {
    install(planned({}, {}, PAST), false);
    const view = await cancel();
    expect(txs()[0]).toHaveLength(1);
    expect(view.status).toBe('cancelled');
  });

  it('[NFR-034] a snooze racing the cancel is retried once (the series condition is not the version)', async () => {
    install(planned({}, {}, PAST), true, PAST);
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, FAILED, OK]))
      .resolves({});
    await cancel();
    expect(txs()).toHaveLength(2);
  });

  it('[FR-213] a double tap: the second answer is 409 with the current (completed) record', async () => {
    install(planned({}, {}, PAST), true, PAST);
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { ...FAILED, Item: { ...planned({}, { status: 'completed' }, PAST), version: 2 } },
          OK,
          OK,
        ]),
      );
    const err = await cancel().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { status: 'completed', version: 2 },
    });
  });

  it('[FR-213] a stale If-Match is 409 with the current record and nothing is written', async () => {
    install(planned({}, {}, PAST), true, PAST);
    const err = await complete({}, { expectedVersion: 7 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({ current: { recordId: RECORD_ID } });
    expect(txs()).toHaveLength(0);
  });

  it('[NFR-010] a visit of another owner is 404', async () => {
    install(planned({}, {}, PAST), true, PAST);
    await expect(complete({}, { sub: OTHER_SUB })).rejects.toBeInstanceOf(NotFoundError);
    await expect(cancel({ sub: OTHER_SUB })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[US-022] complete on an archived pet is 409 pet_not_active', async () => {
    db = setupDb(ddb, { status: 'deceased' });
    install(planned({}, {}, PAST), true, PAST);
    await expect(complete()).rejects.toMatchObject({ details: { reason: 'pet_not_active' } });
  });
});
