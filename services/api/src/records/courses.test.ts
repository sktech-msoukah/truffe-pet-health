// Tests of the medication courses (005-D, 005-K, AP-15; CL-08, CL-09; T002 A2, A5, A6, A12) [US-027] [FR-070]
// [FR-071] [FR-073] [FR-074] [FR-213] [NFR-034]. The DocumentClient is mocked over the 004 in-memory table.
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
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
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  DOSE_SERIES,
  FAILED,
  OK,
  RECORD_ID as COURSE_ID,
  makeDoseOcc,
  makeDoseSeries,
  seedDose,
} from '../reminders/test-helpers.ts';
import { createRecord } from './create.ts';
import {
  buildCourseStatus,
  courseSeriesId,
  courseStatusFor,
  createCourse,
  listCourseDoses,
  repairCourse,
  stopCourse,
  updateCourse,
} from './courses.ts';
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
import { updateRecord } from './update.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

type TestDb = ReturnType<typeof setupDb>;
let db: TestDb;
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = setupDb(ddb);
});

const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const plain = (item: unknown): Record<string, unknown> => item as Record<string, unknown>;

/** The course of the dose fixtures (2 doses a day from 2026-12-20 to 2026-12-31; today 2026-12-24 11:00 Paris). */
const course = (
  over: Record<string, unknown> = {},
  attributes: Record<string, unknown> = {},
): Record<string, unknown> => ({
  ...buildRecordItem({
    sub: SUB,
    petId: PET,
    recordId: COURSE_ID,
    category: 'medication',
    date: '2026-12-20',
    attributes: {
      medication: 'Amoxicilline',
      dosageText: '  1 comprimé matin et soir\n',
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      start: '2026-12-20',
      end: { type: 'until', date: '2026-12-31' },
      lastDay: '2026-12-31',
      doseEmails: false,
      ...attributes,
    },
    doseSeriesId: DOSE_SERIES,
    now: '2026-12-19T08:00:00.000Z',
  }),
  ...over,
});

const install = (record: Record<string, unknown> = course(), seedSeries = true): void => {
  seedRecord(ddb, record);
  echoUpdates(ddb, record);
  if (seedSeries) seedDose(db);
};

const seedRecorded = (seq: number, dueDate: string, dueTime: string, state = 'done'): void => {
  db.occurrences[`${DOSE_SERIES}#${seq}`] = makeDoseOcc(seq, dueDate, dueTime, { state });
};

const patch = (body: Record<string, unknown>) =>
  RecordPatchSchema.parse({ category: 'medication', ...body });
const edit = (
  body: Record<string, unknown>,
  over: { sub?: string; expectedVersion?: number } = {},
): Promise<RecordView> =>
  updateRecord(
    {
      sub: over.sub ?? SUB,
      petId: PET,
      recordId: COURSE_ID,
      expectedVersion: over.expectedVersion ?? 1,
      body: patch(body),
      now: NOW,
    },
    { updateCourse },
  );

// ---------------------------------------------------------------------------

describe('create (005-A + 005-K)', () => {
  const MEDICATION: RecordCreateInput = {
    category: 'medication',
    medication: 'Amoxicilline',
    dosageText: '½ cp 2x/j — ne pas dépasser',
    schedule: { kind: 'times', times: ['08:00', '20:00'] },
    start: '2026-12-24',
    end: { type: 'days', count: 10 },
  };
  const create = (input: RecordCreateInput) =>
    createRecord(
      {
        sub: SUB,
        petId: PET,
        idempotencyKey: KEY,
        body: RecordCreateSchema.parse(input),
        now: NOW,
      },
      { createCourse },
    );

  it('[FR-146] [CL-28] deferDoseSeries saves the course with its import origin and WITHOUT a dose series', async () => {
    const { record } = await createRecord(
      {
        sub: SUB,
        petId: PET,
        idempotencyKey: KEY,
        body: RecordCreateSchema.parse(MEDICATION),
        now: NOW,
        origin: {
          importId: 'I'.repeat(26),
          proposalId: 'P'.repeat(26),
          confirmedAt: NOW.toISOString(),
          confirmedBy: SUB,
          editedFields: ['dosageText'],
          sourcePage: 2,
        },
      },
      { createCourse, deferDoseSeries: true },
    );
    expect(txs()).toHaveLength(1);
    const stored = plain(txs()[0]![1]!.Put!.Item);
    expect(stored).toMatchObject({
      category: 'medication',
      origin: 'ai-import',
      importId: 'I'.repeat(26),
      confirmedBy: SUB,
      editedFields: ['dosageText'],
      sourcePage: 2,
      doseSeries: 'deferred',
    });
    expect(stored).not.toHaveProperty('doseSeriesId');
    expect(record.linkedReminders).toEqual([]);
    expect(record).toMatchObject({
      doseSeries: 'deferred',
      origin: { type: 'ai-import', sourcePage: 2 },
    });
  });

  it('[FR-070] writes the record (date = start, last day) then the dose series with its current dose', async () => {
    const { record, replay } = await create(MEDICATION);
    const seriesId = courseSeriesId(SUB, RECORD_ID);
    expect(replay).toBe(false);
    const [recordTx, seriesTx] = txs();
    expect(plain(recordTx![1]!.Put!.Item)).toMatchObject({
      SK: `REC#${RECORD_ID}`,
      LSI1SK: `REC#2026-12-24#${RECORD_ID}`,
      LSI2SK: `REC#medication#2026-12-24#${RECORD_ID}`,
      category: 'medication',
      date: '2026-12-24',
      start: '2026-12-24',
      end: { type: 'days', count: 10 },
      lastDay: '2027-01-02',
      doseEmails: false,
      doseSeriesId: seriesId,
      version: 1,
    });
    expect(plain(seriesTx![1]!.Put!.Item)).toMatchObject({
      SK: `RSER#${seriesId}`,
      kind: 'dose',
      managedBy: 'record',
      sourceRecordId: RECORD_ID,
      title: 'Amoxicilline',
      courseEnd: '2027-01-02',
    });
    expect(record.linkedReminders).toEqual([
      { seriesId, kind: 'dose', state: 'active', managed: true, nextDueDate: '2026-12-24' },
    ]);
    expect(record.course).toMatchObject({
      state: 'active',
      lastDay: '2027-01-02',
      doseSeriesId: seriesId,
      hasRecordedDoses: false,
      nextDose: { dueDate: '2026-12-24', dueTime: '20:00' },
    });
  });

  it('[FR-073] the dosage is stored and answered byte for byte (never parsed, no trim)', async () => {
    const dosage = '  ½ cp 2x/j — ne pas dépasser\n(avec nourriture)  ';
    const { record } = await create({ ...MEDICATION, dosageText: dosage });
    expect(plain(txs()[0]![1]!.Put!.Item).dosageText).toBe(dosage);
    expect(plain(txs()[1]![1]!.Put!.Item).dosageText).toBe(dosage);
    expect(record.dosageText).toBe(dosage);
    expect(plain(txs()[0]![1]!.Put!.Item).searchText).toContain('cp 2x/j');
  });

  it('[FR-070] an ongoing course has no last day and no course end', async () => {
    await create({ ...MEDICATION, end: { type: 'ongoing' } });
    expect(plain(txs()[0]![1]!.Put!.Item)).not.toHaveProperty('lastDay');
    expect(plain(txs()[1]![1]!.Put!.Item)).not.toHaveProperty('courseEnd');
  });

  it('[FR-071] [NFR-023] doseEmails puts the email channel on the series', async () => {
    await create({ ...MEDICATION, doseEmails: true });
    expect([...(plain(txs()[1]![1]!.Put!.Item).channels as Set<string>)].sort()).toEqual([
      'email',
      'inapp',
    ]);
  });

  it('[FR-070] a start more than a year away is out of range and nothing is written', async () => {
    await expect(create({ ...MEDICATION, start: '2028-01-02' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'start'], code: 'out_of_range' }] },
    });
    await expect(create({ ...MEDICATION, start: '2025-12-23' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'start'], code: 'out_of_range' }] },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-073] control characters other than line breaks are refused in the dosage', () => {
    // S-2: the shared schema now refuses it at the door, so the service never sees it.
    const parsed = RecordCreateSchema.safeParse({ ...MEDICATION, dosageText: 'a\tb' });
    expect(parsed.success).toBe(false);
    expect(txs()).toHaveLength(0);
  });

  it('[NFR-034] a replay of the key answers the stored record and re-runs the series step (healing)', async () => {
    const stored = course({ recordId: RECORD_ID, SK: `REC#${RECORD_ID}` });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed' },
          { Code: 'ConditionalCheckFailed', Item: stored },
        ]),
      )
      .resolves({});
    const { replay, record } = await create(MEDICATION);
    expect(replay).toBe(true);
    expect(record.recordId).toBe(RECORD_ID);
    // The series step ran again with the STORED values (not the body's).
    expect(txs()).toHaveLength(2);
    expect(plain(txs()[1]![1]!.Put!.Item)).toMatchObject({
      title: 'Amoxicilline',
      courseStart: '2026-12-20',
    });
  });

  it('[NFR-010] a pet of another owner is 404 and nothing is written', async () => {
    await expect(
      createRecord(
        {
          sub: OTHER_SUB,
          petId: PET,
          idempotencyKey: KEY,
          body: RecordCreateSchema.parse(MEDICATION),
          now: NOW,
        },
        { createCourse },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(txs()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe('edit (005-D, CL-08)', () => {
  it('[FR-073] a dosage edit puts the record first and conditions the series on sourceRecordId only', async () => {
    install();
    const out = await edit({ dosageText: '  2 comprimés ½  ' });
    const [items] = txs();
    expect(items).toHaveLength(2);
    expect(items![0]!.Update!.ConditionExpression).toContain('#version = :expected');
    expect(items![0]!.Update!.Key).toEqual({ PK: `PET#${PET}`, SK: `REC#${COURSE_ID}` });
    expect(items![1]!.Update!.ConditionExpression).toBe('sourceRecordId = :rid AND ownerId = :sub');
    expect(items![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':dosage': '  2 comprimés ½  ',
    });
    expect(out.dosageText).toBe('  2 comprimés ½  ');
    expect(out.version).toBe(2);
    expect(out.course).toMatchObject({ state: 'active', lastDay: '2026-12-31' });
  });

  it('[FR-073] a notes-only edit changes the record alone (no transaction)', async () => {
    install();
    const out = await edit({ notes: 'avec nourriture', prescriber: 'Dr Martin' });
    expect(txs()).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
    expect(out).toMatchObject({ notes: 'avec nourriture', version: 2 });
    expect(out.course).toMatchObject({ state: 'active' });
  });

  it('[FR-074] extending the end moves lastDay and the series course end', async () => {
    install();
    const out = await edit({ end: { type: 'until', date: '2027-01-05' } });
    const set = txs()[0]![0]!.Update!.ExpressionAttributeValues!;
    expect(Object.values(set)).toContain('2027-01-05');
    expect(txs()[0]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':courseEnd': '2027-01-05',
    });
    expect(out.lastDay).toBe('2027-01-05');
    expect(out.end).toEqual({ type: 'until', date: '2027-01-05' });
  });

  it('[FR-074] shortening to a future day is accepted', async () => {
    install();
    const out = await edit({ end: { type: 'until', date: '2026-12-26' } });
    expect(txs()[0]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':courseEnd': '2026-12-26',
    });
    expect(out.lastDay).toBe('2026-12-26');
  });

  it('[FR-074] a shortening into the past is refused with use_stop', async () => {
    install();
    await expect(edit({ end: { type: 'until', date: '2026-12-22' } })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'end'], code: 'use_stop' }] },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-074] an end before the latest recorded dose is stop_before_recorded_dose', async () => {
    install();
    seedRecorded(9, '2026-12-24', '08:00');
    await expect(edit({ end: { type: 'until', date: '2026-12-23' } })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'end'], code: 'stop_before_recorded_dose' }] },
    });
  });

  it('[FR-070] A2: an end-only patch is checked against the STORED start (365-day bound)', async () => {
    install();
    // 2026-12-20 + 364 days = 2027-12-19 is the last allowed day; the patch carries no start.
    await expect(edit({ end: { type: 'until', date: '2027-12-20' } })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'end', 'date'], code: 'out_of_range' }] },
    });
    expect(txs()).toHaveLength(0);
    await edit({ end: { type: 'until', date: '2027-12-19' } });
    expect(txs()).toHaveLength(1);
  });

  it('[FR-070] an end before the stored start is end_before_start', async () => {
    install();
    await expect(edit({ end: { type: 'until', date: '2026-12-19' } })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'end', 'date'], code: 'end_before_start' }] },
    });
  });

  it('[FR-070] [FR-074] A6: extending the end of an ended course re-activates its series', async () => {
    const ended = course({}, { end: { type: 'until', date: '2026-12-21' }, lastDay: '2026-12-21' });
    seedRecord(ddb, ended);
    echoUpdates(ddb, ended);
    seed(db, makeDoseSeries({ state: 'ended', currentSeq: undefined, courseEnd: '2026-12-21' }));
    const out = await edit({ end: { type: 'until', date: '2026-12-31' } });
    const items = txs()[0]!;
    expect(items[1]!.Update!.ConditionExpression).toBe(
      '#state = :ended AND sourceRecordId = :rid AND ownerId = :sub',
    );
    expect(items[1]!.Update!.ExpressionAttributeValues).toMatchObject({ ':active': 'active' });
    expect(items[2]!.Put!.Item).toMatchObject({ state: 'pending' });
    expect(out.course).toMatchObject({ state: 'active' });
  });

  it('[FR-074] a schedule change with a recorded dose is 409 course_has_recorded_doses', async () => {
    install();
    seedRecorded(9, '2026-12-24', '08:00');
    await expect(edit({ schedule: { kind: 'times', times: ['09:00'] } })).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'course_has_recorded_doses' },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-070] a skipped dose counts as recorded for a start change', async () => {
    install();
    seedRecorded(9, '2026-12-24', '08:00', 'skipped');
    await expect(edit({ start: '2026-12-21' })).rejects.toMatchObject({
      details: { reason: 'course_has_recorded_doses' },
    });
  });

  it('[FR-070] a schedule change with no recorded dose replaces the series (record first)', async () => {
    install();
    const out = await edit({ schedule: { kind: 'times', times: ['09:00'] } });
    const items = txs()[0]!;
    expect(items[0]!.Update!.Key).toEqual({ PK: `PET#${PET}`, SK: `REC#${COURSE_ID}` });
    expect(items[1]!.Update!.ConditionExpression).toContain('sourceRecordId = :rid');
    expect(items[1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':schedule': { kind: 'times', times: ['09:00'] },
    });
    expect(out.schedule).toEqual({ kind: 'times', times: ['09:00'] });
  });

  it('[FR-070] A2: a new start rewrites date, the LSI keys and the last day of a "days" course', async () => {
    install(course({}, { end: { type: 'days', count: 10 }, lastDay: '2026-12-29' }));
    const out = await edit({ start: '2026-12-22' });
    const values = txs()[0]![0]!.Update!.ExpressionAttributeValues!;
    expect(Object.values(values)).toEqual(
      expect.arrayContaining([
        '2026-12-22',
        '2026-12-31',
        `REC#2026-12-22#${COURSE_ID}`,
        `REC#medication#2026-12-22#${COURSE_ID}`,
      ]),
    );
    expect(out).toMatchObject({ date: '2026-12-22', start: '2026-12-22', lastDay: '2026-12-31' });
  });

  it('[FR-070] a start outside today ± 1 year is refused', async () => {
    install(course({}, { end: { type: 'days', count: 10 }, lastDay: '2026-12-29' }));
    await expect(edit({ start: '2028-06-01' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'start'], code: 'out_of_range' }] },
    });
  });

  it('[FR-074] A6: a stopped course keeps its stop; text edits stay possible, date edits are refused', async () => {
    const stopped = course({ stoppedOn: '2026-12-23' });
    install(stopped);
    await expect(edit({ end: { type: 'until', date: '2027-01-05' } })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'end'], code: 'out_of_range' }] },
    });
    const out = await edit({ dosageText: 'autre' });
    const items = txs()[0]!;
    expect(items[1]!.Update!.ConditionExpression).toBe('sourceRecordId = :rid AND ownerId = :sub');
    expect(items[1]!.Update!.ExpressionAttributeValues).not.toHaveProperty([':courseEnd']);
    expect(out.course).toMatchObject({ state: 'stopped', stoppedOn: '2026-12-23' });
  });

  it('[FR-213] a stale version answers 409 with the current record and writes nothing', async () => {
    install();
    const err = await edit({ dosageText: 'x' }, { expectedVersion: 5 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { recordId: COURSE_ID, version: 1 },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-213] a record version lost inside the transaction answers 409 with the current record', async () => {
    install();
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { Code: 'ConditionalCheckFailed', Item: { ...course(), version: 2, notes: 'ailleurs' } },
          OK,
        ]),
      );
    const err = await edit({ dosageText: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { version: 2, notes: 'ailleurs' },
    });
  });

  it('[NFR-034] A5: a chain step during the edit is retried once on the fresh series, then committed', async () => {
    install();
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, FAILED]))
      .resolves({});
    const out = await edit({ dosageText: 'x' });
    expect(txs()).toHaveLength(2);
    expect(out.version).toBe(2);
  });

  it('[NFR-034] A5: a series lost twice answers 409 VERSION_CONFLICT with the current record', async () => {
    install();
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, FAILED]));
    const err = await edit({ dosageText: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({ current: { recordId: COURSE_ID } });
    expect(txs()).toHaveLength(2);
  });

  it('[FR-074] a missing dose series is re-created from the record, then the edit runs', async () => {
    install(course(), false);
    const rser = { Key: { PK: `PET#${PET}`, SK: `RSER#${DOSE_SERIES}` } };
    ddb.on(GetCommand, rser).resolvesOnce({}).resolvesOnce({}).resolves({ Item: makeDoseSeries() });
    const out = await edit({ dosageText: 'x' });
    expect(txs()).toHaveLength(2);
    expect(txs()[0]![1]!.Put!.Item).toMatchObject({ kind: 'dose', sourceRecordId: COURSE_ID });
    expect(out.version).toBe(2);
  });

  it('[NFR-010] a record of another owner is 404', async () => {
    install();
    await expect(edit({ dosageText: 'x' }, { sub: OTHER_SUB })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('[FR-073] control characters other than line breaks are refused in an edited dosage', async () => {
    // S-2: the shared schema refuses it before the service runs (the service check stays as a second line).
    expect(
      RecordPatchSchema.safeParse({ category: 'medication', dosageText: 'a\u0007b' }).success,
    ).toBe(false);
    install();
    await expect(edit({ dosageText: 'a\nb' })).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------

describe('stop (005-D, FR-074)', () => {
  const stop = (
    body: { stoppedOn: string; reason?: string },
    over: { expectedVersion?: number; sub?: string } = {},
  ) =>
    stopCourse({
      sub: over.sub ?? SUB,
      petId: PET,
      recordId: COURSE_ID,
      expectedVersion: over.expectedVersion ?? 1,
      body,
      now: NOW,
    });

  it('[FR-074] stops the course: the record and the series change together, the later dose is removed', async () => {
    install();
    const view = await stop({ stoppedOn: '2026-12-23', reason: 'guérison' });
    const items = txs()[0]!;
    expect(items[0]!.Update!.ExpressionAttributeValues).toEqual(
      expect.objectContaining({ ':expected': 1 }),
    );
    expect(Object.values(items[0]!.Update!.ExpressionAttributeValues!)).toEqual(
      expect.arrayContaining(['2026-12-23', 'guérison']),
    );
    expect(items[1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':courseEnd': '2026-12-23',
      ':ended': 'ended',
    });
    expect(items[2]!.Delete!.Key).toMatchObject({ PK: `PET#${PET}` });
    expect(view.course).toEqual(
      expect.objectContaining({
        state: 'stopped',
        stoppedOn: '2026-12-23',
        stopReason: 'guérison',
        hasRecordedDoses: false,
      }),
    );
    expect(view.version).toBe(2);
  });

  it('[FR-074] stopping on the day of a recorded dose is accepted', async () => {
    install();
    seedRecorded(9, '2026-12-24', '08:00');
    const view = await stop({ stoppedOn: '2026-12-24' });
    expect(view.course).toMatchObject({ state: 'stopped', hasRecordedDoses: true });
  });

  it('[FR-074] a stop date before a recorded dose is refused with stop_before_recorded_dose', async () => {
    install();
    seedRecorded(9, '2026-12-24', '08:00');
    await expect(stop({ stoppedOn: '2026-12-23' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'stoppedOn'], code: 'stop_before_recorded_dose' }] },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-074] the stop date lies between the start and today', async () => {
    install();
    for (const stoppedOn of ['2026-12-19', '2026-12-25']) {
      await expect(stop({ stoppedOn })).rejects.toMatchObject({
        details: { issues: [{ path: ['body', 'stoppedOn'], code: 'out_of_range' }] },
      });
    }
  });

  it('[FR-074] a course that is already stopped cannot be stopped again', async () => {
    install(course({ stoppedOn: '2026-12-22' }));
    await expect(stop({ stoppedOn: '2026-12-23' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'stoppedOn'], code: 'out_of_range' }] },
    });
  });

  it('[FR-074] A6: stopping a naturally ended course never re-activates its series', async () => {
    install(course(), false);
    seed(db, makeDoseSeries({ state: 'ended', currentSeq: undefined }));
    await stop({ stoppedOn: '2026-12-22' });
    const items = txs()[0]!;
    expect(items[1]!.Update!.ConditionExpression).toContain('#state = :ended');
    expect(items).toHaveLength(2);
    expect(items[1]!.Update!.ExpressionAttributeValues).not.toHaveProperty([':active']);
  });

  it('[NFR-034] a chain step during the stop is retried once (A5)', async () => {
    install();
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, FAILED, OK]))
      .resolves({});
    const view = await stop({ stoppedOn: '2026-12-23' });
    expect(txs()).toHaveLength(2);
    expect(view.course?.state).toBe('stopped');
  });

  it('[FR-213] a stale version is 409 with the current record', async () => {
    install();
    const err = await stop({ stoppedOn: '2026-12-23' }, { expectedVersion: 3 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({ current: { recordId: COURSE_ID } });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-213] a record version lost inside the transaction is 409 with the current record', async () => {
    install();
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([{ Code: 'ConditionalCheckFailed', Item: { ...course(), version: 2 } }, OK, OK]),
      );
    const err = await stop({ stoppedOn: '2026-12-23' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({ current: { version: 2 } });
  });

  it('[FR-074] a record that is not a course is 409 not_a_course', async () => {
    seedRecord(ddb, makeRecord({ recordId: COURSE_ID, SK: `REC#${COURSE_ID}` }));
    await expect(stop({ stoppedOn: '2026-12-23' })).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'not_a_course' },
    });
  });

  it('[NFR-010] a course of another owner is 404', async () => {
    install();
    await expect(stop({ stoppedOn: '2026-12-23' }, { sub: OTHER_SUB })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('[US-022] a stop on an archived pet is 409 pet_not_active', async () => {
    db = setupDb(ddb, { status: 'deceased' });
    install();
    await expect(stop({ stoppedOn: '2026-12-23' })).rejects.toMatchObject({
      details: { reason: 'pet_not_active' },
    });
  });
});

// ---------------------------------------------------------------------------

describe('doses list (AP-15, A12)', () => {
  const list = (over: { sub?: string } = {}) =>
    listCourseDoses({
      sub: over.sub ?? SUB,
      petId: PET,
      recordId: COURSE_ID,
      from: '2026-12-23',
      to: '2026-12-25',
      now: NOW,
    });

  it('[FR-071] wraps the engine list with recordId, medication and the dosage verbatim (ConsistentRead LSI1)', async () => {
    install();
    ddb.on(QueryCommand, { IndexName: 'LSI1' }).resolves({
      Items: [
        makeDoseOcc(9, '2026-12-24', '08:00', {
          state: 'done',
          completedAt: '2026-12-24T07:14:00.000Z',
        }),
      ],
    });
    const out = await list();
    expect(out).toMatchObject({
      recordId: COURSE_ID,
      medication: 'Amoxicilline',
      dosageText: '  1 comprimé matin et soir\n',
      today: '2026-12-24',
    });
    expect(out.items.find((d) => d.seq === 9)).toMatchObject({ state: 'given', projected: false });
    expect(out.items.find((d) => d.seq === 10)).toMatchObject({ state: 'due', current: true });
    const lsi = ddb.commandCalls(QueryCommand).find((c) => c.args[0].input.IndexName === 'LSI1');
    expect(lsi!.args[0].input.ConsistentRead).toBe(true);
  });

  it('[FR-071] a course without its dose series is projected from the record (nothing stored)', async () => {
    install(course(), false);
    const out = await list();
    expect(out.items.length).toBeGreaterThan(0);
    expect(out.items.every((d) => d.projected && d.version === 0)).toBe(true);
    expect(out.items.map((d) => [d.seq, d.state])).toEqual([
      [7, 'not_recorded'],
      [8, 'not_recorded'],
      [9, 'due'],
      [10, 'due'],
      [11, 'upcoming'],
      [12, 'upcoming'],
    ]);
    expect(out.items[0]!.occurrenceId).toContain(DOSE_SERIES);
  });

  it('[FR-071] a record that is not a course is 409 not_a_course', async () => {
    seedRecord(ddb, makeRecord({ recordId: COURSE_ID, SK: `REC#${COURSE_ID}` }));
    await expect(list()).rejects.toMatchObject({ details: { reason: 'not_a_course' } });
  });

  it('[NFR-010] a course of another owner is 404', async () => {
    install();
    await expect(list({ sub: OTHER_SUB })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[US-022] the doses of an archived pet stay readable', async () => {
    db = setupDb(ddb, { status: 'deceased' });
    install();
    const out = await list();
    expect(out.recordId).toBe(COURSE_ID);
  });
});

// ---------------------------------------------------------------------------

describe('repair and status (CL-08, CL-09)', () => {
  it('[FR-074] repair re-creates a missing dose series with the deterministic id of the record', async () => {
    const sid = courseSeriesId(SUB, COURSE_ID);
    const record = course({ doseSeriesId: sid });
    install(record, false);
    const view = await repairCourse({ sub: SUB, petId: PET, recordId: COURSE_ID, now: NOW });
    expect(txs()).toHaveLength(1);
    expect(txs()[0]![1]!.Put!.Item).toMatchObject({
      SK: `RSER#${sid}`,
      sourceRecordId: COURSE_ID,
      kind: 'dose',
    });
    expect(view.course).toMatchObject({ state: 'active', doseSeriesId: sid });
  });

  it('[FR-074] repair of a stopped course ends the new series on the stop date', async () => {
    const sid = courseSeriesId(SUB, COURSE_ID);
    install(course({ doseSeriesId: sid, stoppedOn: '2026-12-22' }), false);
    await repairCourse({ sub: SUB, petId: PET, recordId: COURSE_ID, now: NOW });
    expect(txs()[0]![1]!.Put!.Item).toMatchObject({ courseEnd: '2026-12-22', state: 'ended' });
  });

  it('[FR-071] repair of a course whose series exists creates nothing', async () => {
    install();
    await repairCourse({ sub: SUB, petId: PET, recordId: COURSE_ID, now: NOW });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-070] the course state: active, ended (series or last day) and stopped', () => {
    const rec = course();
    expect(buildCourseStatus(rec, makeDoseSeries(), '2026-12-24')).toMatchObject({
      state: 'active',
      nextDose: { dueDate: '2026-12-24', dueTime: '20:00' },
    });
    expect(buildCourseStatus(rec, makeDoseSeries({ state: 'ended' }), '2026-12-24').state).toBe(
      'ended',
    );
    expect(buildCourseStatus(rec, undefined, '2027-01-01').state).toBe('ended');
    expect(
      buildCourseStatus({ ...rec, stoppedOn: '2026-12-22' }, undefined, '2026-12-24'),
    ).toMatchObject({
      state: 'stopped',
      stoppedOn: '2026-12-22',
    });
    expect(buildCourseStatus(rec, undefined, '2026-12-24')).not.toHaveProperty('nextDose');
  });

  it('[FR-071] courseStatusFor reads the series and the recorded doses', async () => {
    install();
    seedRecorded(9, '2026-12-24', '08:00');
    const status = await courseStatusFor(course(), '2026-12-24');
    expect(status).toMatchObject({
      state: 'active',
      hasRecordedDoses: true,
      doseSeriesId: DOSE_SERIES,
    });
  });
});
