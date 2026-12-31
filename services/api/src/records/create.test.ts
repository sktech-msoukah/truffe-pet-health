// Tests of the record creation (005-A; CL-01 to CL-07, CL-10, CL-11, plan D5) [US-024] [US-025] [US-026] [US-029]
// [FR-062] [FR-064] [FR-065] [FR-067] [FR-068] [FR-069] [FR-075] [FR-078] [NFR-034].
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { RecordCreateSchema, type RecordCreateInput } from '@truffe-pet-health/shared/api/records';
import { defaultBoosterLeadDays } from '@truffe-pet-health/shared/records/valences';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idFromKey } from '../platform/deterministic-id.ts';
import { InternalError, NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { createRecord } from './create.ts';
import {
  KEY,
  NOW,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SUB,
  cancelled,
  makeRecord,
  setupDb,
  wire,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const parse = (input: RecordCreateInput) => RecordCreateSchema.parse(input);
const create = (input: RecordCreateInput, over: { sub?: string; key?: string } = {}) =>
  createRecord({
    sub: over.sub ?? SUB,
    petId: PET,
    idempotencyKey: over.key ?? KEY,
    body: parse(input),
    now: NOW,
  });

const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const recordPut = () => txs()[0]![1]!.Put!.Item as Record<string, unknown>;

const VACCINATION = {
  category: 'vaccination',
  date: '2026-12-01',
  valences: ['distemper', 'parvovirus'],
  product: 'Nobivac DHPPi',
  vetName: 'Dr Martin',
} as const;

let db: ReturnType<typeof setupDb>;
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = setupDb(ddb);
});

describe('classification inputs fail safe (R2-01)', () => {
  it('[FR-063] [NFR-004] a rabies creation does not 5xx when only the identification read fails', async () => {
    ddb.on(GetCommand, { Key: { PK: `PET#${PET}`, SK: 'IDENT' } }).rejects(new TypeError('down'));
    const { record, replay } = await create({ ...VACCINATION, valences: ['rabies'] });
    expect(replay).toBe(false);
    expect(record.rabiesClassification?.value).toBe('unknown');
  });

  it('[FR-063] the pet loaded by the creation is not read again by the view', async () => {
    await create({ ...VACCINATION, valences: ['rabies'] });
    const metaGets = ddb.commandCalls(GetCommand).filter((c) => c.args[0].input.Key?.SK === 'META');
    expect(metaGets).toHaveLength(1);
  });
});

describe('vaccination (US-024)', () => {
  it('[FR-062] puts the record with its table and LSI keys, the derived isRabies and the search text', async () => {
    const { record, replay } = await create({ ...VACCINATION, valences: ['rabies', 'distemper'] });
    expect(replay).toBe(false);
    expect(recordPut()).toMatchObject({
      PK: `PET#${PET}`,
      SK: `REC#${RECORD_ID}`,
      LSI1SK: `REC#2026-12-01#${RECORD_ID}`,
      LSI2SK: `REC#vaccination#2026-12-01#${RECORD_ID}`,
      entityType: 'HealthRecord',
      ownerId: SUB,
      category: 'vaccination',
      isRabies: true,
      origin: 'manual',
      searchText: 'nobivac dhppi dr martin',
      version: 1,
    });
    expect(record).toMatchObject({
      recordId: RECORD_ID,
      petId: PET,
      origin: { type: 'manual' },
      documents: [],
      linkedReminders: [],
      warnings: [],
      version: 1,
    });
    expect(record).not.toHaveProperty('searchText');
  });

  it('[FR-062] the record id derives from the Idempotency-Key and the transaction checks the pet', async () => {
    await create(VACCINATION);
    expect(RECORD_ID).toBe(idFromKey(SUB, 'record', KEY));
    expect(txs()[0]![0]!.ConditionCheck).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: 'META' },
      ConditionExpression: '#ownerId = :sub AND #status = :active',
    });
  });

  it('[FR-080] T002 A1: a vaccination with nothing searchable writes no searchText', async () => {
    await create({ category: 'vaccination', date: '2026-12-01', valences: ['distemper'] });
    expect(recordPut()).not.toHaveProperty('searchText');
  });

  it('[FR-062] stores empty texts as absent and keeps otherLabel only with "other"', async () => {
    await create({
      ...VACCINATION,
      manufacturer: '',
      otherLabel: 'Bordetella',
      valences: ['distemper'],
    });
    const item = recordPut();
    expect(item).not.toHaveProperty('manufacturer');
    expect(item).not.toHaveProperty('otherLabel');
    await create(
      { ...VACCINATION, valences: ['other'], otherLabel: 'Bordetella' },
      { key: 'another-key-0123456789' },
    );
    expect(txs()[1]![1]!.Put!.Item).toMatchObject({ otherLabel: 'Bordetella' });
  });

  it('[FR-062] [US-024] a valence that the species does not take is refused before any write', async () => {
    db.pet = { ...db.pet, species: 'cat' };
    await expect(create({ ...VACCINATION, valences: ['lyme'] })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'valences'], code: 'valence_not_for_species' }] },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-064] a vaccination in the future is refused (the UI offers a reminder)', async () => {
    await expect(create({ ...VACCINATION, date: '2026-12-25' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'date'], code: 'date_in_future' }] },
    });
  });

  it('[FR-062] a date before 1995 or beyond the window is out of range', async () => {
    await expect(create({ ...VACCINATION, date: '1994-12-31' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'date'], code: 'out_of_range' }] },
    });
  });
});

describe('booster proposal (US-024, CL-05)', () => {
  const WITH_BOOSTER = {
    category: 'vaccination',
    date: '2026-12-01',
    valences: ['rabies'],
    validUntil: '2027-12-01',
    booster: { title: 'Rappel rage', dueDate: '2027-12-01', leadDays: [60, 30, 7] },
  } as const;

  it('[FR-156] [FR-065] a rabies booster saved with the shared default leads (60/30/7) stores them unchanged', async () => {
    const leads = defaultBoosterLeadDays(['rabies']);
    expect(leads).toEqual([60, 30, 7]);
    await create({ ...WITH_BOOSTER, booster: { ...WITH_BOOSTER.booster, leadDays: leads } });
    const [, seriesTx] = txs();
    expect(seriesTx![1]!.Put!.Item).toMatchObject({ kind: 'reminder', leadDays: [60, 30, 7] });
  });

  it('[FR-065] creates a user-managed series linked to the record, with deterministic ids', async () => {
    const { record } = await create(WITH_BOOSTER);
    const seriesId = idFromKey(SUB, 'reminder', `${KEY}#booster`);
    expect(recordPut()).toMatchObject({ reminderSeriesId: seriesId });
    const [, seriesTx] = txs();
    expect(seriesTx![1]!.Put!.Item).toMatchObject({
      SK: `RSER#${seriesId}`,
      kind: 'reminder',
      category: 'vaccination',
      title: 'Rappel rage',
      anchorDate: '2027-12-01',
      leadDays: [60, 30, 7],
      channels: new Set(['inapp', 'email']),
      sourceRecordId: RECORD_ID,
      recurrence: { type: 'none' },
    });
    expect(seriesTx![1]!.Put!.Item).not.toHaveProperty('managedBy');
    expect(record.linkedReminders).toEqual([
      { seriesId, kind: 'reminder', state: 'active', managed: false, nextDueDate: '2027-12-01' },
    ]);
  });

  it('[FR-065] a booster date outside the 004 window is refused before the record is written', async () => {
    await expect(
      create({ ...WITH_BOOSTER, booster: { ...WITH_BOOSTER.booster, dueDate: '2046-01-01' } }),
    ).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'booster', 'dueDate'], code: 'out_of_range' }] },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-065] no booster without a booster object: no series, no link', async () => {
    const { record } = await create({ ...WITH_BOOSTER, booster: null });
    expect(txs()).toHaveLength(1);
    expect(recordPut()).not.toHaveProperty('reminderSeriesId');
    expect(record.linkedReminders).toEqual([]);
  });

  it('[NFR-034] a replay of the key answers the stored record and re-runs the series step (healing)', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed' },
          { Code: 'ConditionalCheckFailed', Item: wire({ ownerId: SUB, recordId: RECORD_ID }) },
        ]),
      )
      .resolves({});
    // Replay: the stored record is read back from the failed condition item, the series is read for its state.
    ddb
      .on(GetCommand, {
        Key: { PK: `PET#${PET}`, SK: `RSER#${idFromKey(SUB, 'reminder', `${KEY}#booster`)}` },
      })
      .resolves({});
    const { replay, record } = await create(WITH_BOOSTER);
    expect(replay).toBe(true);
    expect(record.recordId).toBe(RECORD_ID);
    expect(txs()).toHaveLength(2);
  });
});

describe('antiparasitic (US-026)', () => {
  const FLEA = {
    category: 'antiparasitic',
    date: '2026-12-01',
    type: 'external',
    product: 'Frontline Combo',
    administeredBy: 'owner',
  } as const;

  it('[FR-067] stores the type, the product and the administrator', async () => {
    await create(FLEA);
    expect(recordPut()).toMatchObject({
      category: 'antiparasitic',
      type: 'external',
      administeredBy: 'owner',
      LSI2SK: `REC#antiparasitic#2026-12-01#${RECORD_ID}`,
      searchText: 'frontline combo',
    });
    expect(recordPut()).not.toHaveProperty('zone');
  });

  it('[FR-058] [FR-067] echinococcus is refused for a cat by the API', async () => {
    db.pet = { ...db.pet, species: 'cat' };
    await expect(
      create({ ...FLEA, type: 'echinococcus', time: '10:00', vetName: 'Dr M', clinic: 'C' }),
    ).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'type'], code: 'type_not_for_species' }] },
    });
  });

  it('[FR-069] echinococcus stores the time with the owner zone and warns when given by the owner', async () => {
    const { record } = await create({
      ...FLEA,
      type: 'echinococcus',
      time: '10:00',
      vetName: 'Dr M',
      clinic: 'Parc',
    });
    expect(recordPut()).toMatchObject({ time: '10:00', zone: 'Europe/Paris' });
    expect(record.warnings).toEqual(['echinococcus_owner_not_counted']);
    expect(record.countsForTravel).toBe(false);
  });

  it('[FR-167] echinococcus timeZone is stored as zone and returned as timeZone', async () => {
    const { record } = await create({
      ...FLEA,
      type: 'echinococcus',
      time: '12:00',
      timeZone: 'Europe/Dublin',
      vetName: 'Dr M',
      clinic: 'Parc',
    });
    const put = recordPut();
    expect(put).toMatchObject({ time: '12:00', zone: 'Europe/Dublin' });
    expect(put).not.toHaveProperty('timeZone');
    expect(record.timeZone).toBe('Europe/Dublin');
  });

  it('[FR-167] echinococcus without timeZone defaults to the profile zone in the view', async () => {
    const { record } = await create({
      ...FLEA,
      type: 'echinococcus',
      time: '12:00',
      vetName: 'Dr M',
      clinic: 'Parc',
    });
    expect(record.timeZone).toBe('Europe/Paris');
  });

  it('[FR-069] echinococcus by a vet counts for travel', async () => {
    const { record } = await create({
      ...FLEA,
      type: 'echinococcus',
      administeredBy: 'vet',
      time: '10:00',
      vetName: 'Dr M',
      clinic: 'Parc',
    });
    expect(record.countsForTravel).toBe(true);
    expect(record.warnings).toEqual([]);
  });

  it('[FR-068] a recurrence creates an endless series from date + interval, repeating from completion', async () => {
    const { record } = await create({
      ...FLEA,
      date: '2026-12-01',
      recurrence: { every: 3, unit: 'months' },
      reminder: { title: 'Frontline', leadDays: [7, 1] },
    });
    const seriesId = idFromKey(SUB, 'reminder', `${KEY}#recurrence`);
    expect(recordPut()).toMatchObject({
      recurrence: { every: 3, unit: 'months' },
      reminderSeriesId: seriesId,
    });
    expect(txs()[1]![1]!.Put!.Item).toMatchObject({
      SK: `RSER#${seriesId}`,
      category: 'antiparasitic',
      title: 'Frontline',
      anchorDate: '2027-03-01',
      repeatFrom: 'completion',
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
      leadDays: [7, 1],
      sourceRecordId: RECORD_ID,
    });
    expect(record.linkedReminders).toHaveLength(1);
  });

  it('[FR-068] no recurrence means no series and no default', async () => {
    await create(FLEA);
    expect(txs()).toHaveLength(1);
    expect(recordPut()).not.toHaveProperty('recurrence');
  });
});

describe('condition (US-029)', () => {
  it('[FR-078] the sort date is "since" expanded to its first day, the status defaults to active', async () => {
    const { record } = await create({
      category: 'condition',
      name: 'Poulet',
      conditionType: 'allergy',
      since: '2025-01',
    });
    expect(recordPut()).toMatchObject({
      date: '2025-01-01',
      LSI1SK: `REC#2025-01-01#${RECORD_ID}`,
      LSI2SK: `REC#condition#2025-01-01#${RECORD_ID}`,
      name: 'Poulet',
      since: '2025-01',
      status: 'active',
      searchText: 'poulet',
    });
    expect(record).toMatchObject({ status: 'active', since: '2025-01' });
  });

  it('[FR-078] without "since" the date is the creation local date; a year expands to 01-01', async () => {
    await create({ category: 'condition', name: 'Asthme', conditionType: 'chronic' });
    expect(recordPut().date).toBe('2026-12-24');
    await create(
      { category: 'condition', name: 'Asthme', conditionType: 'chronic', since: '2019' },
      { key: 'other-key-0123456789ab' },
    );
    expect(txs()[1]![1]!.Put!.Item!.date).toBe('2019-01-01');
  });

  it('[FR-078] a resolved condition is dated resolved today when no date is given', async () => {
    await create({
      category: 'condition',
      name: 'Otite',
      conditionType: 'other',
      status: 'resolved',
    });
    expect(recordPut()).toMatchObject({ status: 'resolved', resolvedOn: '2026-12-24' });
  });
});

describe('completed visit (US-028)', () => {
  const VISIT = {
    category: 'visit',
    status: 'completed',
    date: '2026-12-10',
    visitType: 'check_up',
    reason: 'Bilan annuel',
    clinic: 'Clinique du Parc',
  } as const;

  it('[FR-075] stores a completed visit with its status, and the zone next to a time', async () => {
    await create({ ...VISIT, time: '10:30' });
    expect(recordPut()).toMatchObject({
      category: 'visit',
      status: 'completed',
      visitType: 'check_up',
      time: '10:30',
      zone: 'Europe/Paris',
      searchText: 'bilan annuel clinique du parc',
    });
  });

  it('[FR-075] a completed visit in the future is refused (the UI offers "Plan an appointment")', async () => {
    await expect(create({ ...VISIT, date: '2026-12-30' })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'date'], code: 'date_in_future' }] },
    });
  });
});

describe('ownership and pet status (CL-01)', () => {
  it('[NFR-010] a pet of another owner is 404 and nothing is written', async () => {
    await expect(create(VACCINATION, { sub: OTHER_SUB })).rejects.toBeInstanceOf(NotFoundError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[US-022] a record on an archived pet is 409 pet_not_active', async () => {
    setupDb(ddb, { status: 'deceased' });
    await expect(create(VACCINATION)).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'pet_not_active' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] a replay on an archived pet still answers the stored record (the replay wins)', async () => {
    const stored = makeRecord({
      attributes: { valences: ['distemper', 'parvovirus'], isRabies: false },
    });
    setupDb(ddb, { status: 'deceased', records: [stored] });
    const { replay, record } = await create(VACCINATION);
    expect(replay).toBe(true);
    expect(record.recordId).toBe(RECORD_ID);
  });
});

describe('categories created by T014 (extensions)', () => {
  const MEDICATION = {
    category: 'medication',
    medication: 'Amoxicilline',
    dosageText: '1 comprimé matin et soir',
    schedule: { kind: 'times', times: ['08:00', '20:00'] },
    start: '2026-12-24',
    end: { type: 'days', count: 10 },
  } as const;
  const PLANNED = {
    category: 'visit',
    status: 'planned',
    date: '2026-12-30',
    time: '10:30',
    visitType: 'check_up',
  } as const;

  it('[FR-070] a course without its creator is an internal error and nothing is written', async () => {
    await expect(create(MEDICATION)).rejects.toBeInstanceOf(InternalError);
    await expect(create(PLANNED)).rejects.toBeInstanceOf(InternalError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-070] [FR-076] the creators receive the context and their outcome becomes the view', async () => {
    const item = makeRecord({ category: 'medication' });
    const createCourse = vi.fn().mockResolvedValue({
      item: { ...item, medication: 'Amoxicilline', lastDay: '2027-01-02' },
      replay: false,
      linked: [{ seriesId: 'S', kind: 'dose', state: 'active', managed: true }],
      course: { state: 'active', lastDay: '2027-01-02' },
    });
    const planAppointment = vi.fn().mockResolvedValue({
      item: makeRecord({ category: 'visit', status: 'planned' }),
      replay: true,
    });
    const body = parse(MEDICATION);
    const { record } = await createRecord(
      { sub: SUB, petId: PET, idempotencyKey: KEY, body, now: NOW },
      { createCourse, planAppointment },
    );
    expect(createCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        idempotencyKey: KEY,
        today: '2026-12-24',
        owner: { timeZone: 'Europe/Paris', language: 'en' },
      }),
      body,
    );
    expect(record.linkedReminders).toEqual([
      { seriesId: 'S', kind: 'dose', state: 'active', managed: true },
    ]);
    expect(record.course).toEqual({ state: 'active', lastDay: '2027-01-02' });
    const planned = await createRecord(
      { sub: SUB, petId: PET, idempotencyKey: KEY, body: parse(PLANNED), now: NOW },
      { createCourse, planAppointment },
    );
    expect(planned.replay).toBe(true);
  });
});
