// Tests of the record views (CL-04, CL-13, FR-069, R-4) [FR-063] [FR-069] [FR-081] [FR-079].
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { RecordViewSchema } from '@truffe-pet-health/shared/api/records';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { PET, SUB, makeRecord, setupDb } from './test-helpers.ts';
import { buildRecordItem } from './repository.ts';
import {
  deriveCourse,
  recordSubtitleText,
  recordTitleText,
  renderTextRef,
  toRecordView,
} from './view.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setupDb(ddb);
});

const TODAY = '2026-12-24';
const item = (category: string, date: string, attributes: Record<string, unknown>) =>
  buildRecordItem({
    sub: SUB,
    petId: PET,
    recordId: 'R'.repeat(26),
    category: category as 'vaccination',
    date,
    attributes,
    now: '2026-12-24T10:00:00.000Z',
  });

describe('toRecordView (CL-02, CL-13)', () => {
  it('[FR-081] hides keys, owner and search text, adds origin, documents, linkedReminders and warnings', () => {
    const view = toRecordView(makeRecord(), { today: TODAY, linkedReminders: [] });
    expect(RecordViewSchema.safeParse(view).success).toBe(true);
    for (const hidden of ['PK', 'SK', 'LSI1SK', 'LSI2SK', 'ownerId', 'searchText', 'entityType']) {
      expect(view).not.toHaveProperty(hidden);
    }
    expect(view).toMatchObject({
      origin: { type: 'manual' },
      documents: [],
      linkedReminders: [],
      warnings: [],
      version: 1,
      product: 'Nobivac',
    });
  });

  it('[FR-081] an AI record carries its import id and confirmation instant (007 data, read only)', () => {
    const view = toRecordView(
      makeRecord({
        origin: 'ai-import',
        importId: 'I'.repeat(26),
        confirmedAt: '2026-12-01T10:00:00.000Z',
        confirmedBy: SUB,
      }),
      { today: TODAY, linkedReminders: [] },
    );
    expect(view.origin).toEqual({
      type: 'ai-import',
      importId: 'I'.repeat(26),
      confirmedAt: '2026-12-01T10:00:00.000Z',
      confirmedBy: SUB,
    });
    expect(view).not.toHaveProperty('confirmedBy');
  });

  it('[FR-143] an AI record also reports the fields the owner edited and its source document and page (007 origin)', () => {
    const view = toRecordView(
      makeRecord({
        origin: 'ai-import',
        importId: 'I'.repeat(26),
        confirmedAt: '2026-12-01T10:00:00.000Z',
        confirmedBy: SUB,
        editedFields: ['batch'],
        sourceDocumentId: 'D'.repeat(26),
        sourcePage: 3,
      }),
      { today: TODAY, linkedReminders: [] },
    );
    expect(view.origin).toEqual({
      type: 'ai-import',
      importId: 'I'.repeat(26),
      confirmedAt: '2026-12-01T10:00:00.000Z',
      confirmedBy: SUB,
      editedFields: ['batch'],
      sourceDocumentId: 'D'.repeat(26),
      sourcePage: 3,
    });
    for (const key of ['editedFields', 'sourceDocumentId', 'sourcePage'])
      expect(view).not.toHaveProperty(key);
  });

  it('[FR-146] a course saved by an import shows "dose reminders not set" until its dose series is linked', () => {
    const course = makeRecord({ category: 'medication', doseSeries: 'deferred' });
    expect(toRecordView(course, { today: TODAY, linkedReminders: [] })).toMatchObject({
      doseSeries: 'deferred',
    });
    const linked = makeRecord({
      category: 'medication',
      doseSeries: 'deferred',
      doseSeriesId: 'S'.repeat(26),
    });
    expect(toRecordView(linked, { today: TODAY, linkedReminders: [] })).not.toHaveProperty(
      'doseSeries',
    );
  });

  it('[FR-069] echinococcus by the owner warns and does not count for travel', () => {
    const owner = item('antiparasitic', '2026-12-01', {
      type: 'echinococcus',
      administeredBy: 'owner',
      time: '10:00',
      vetName: 'Dr M',
      clinic: 'C',
    });
    const view = toRecordView(owner, { today: TODAY, linkedReminders: [] });
    expect(view.warnings).toEqual(['echinococcus_owner_not_counted']);
    expect(view.countsForTravel).toBe(false);
  });

  it('[FR-069] echinococcus by a vet with time, vet and clinic counts for travel', () => {
    const vet = item('antiparasitic', '2026-12-01', {
      type: 'echinococcus',
      administeredBy: 'vet',
      time: '10:00',
      vetName: 'Dr M',
      clinic: 'C',
    });
    const view = toRecordView(vet, { today: TODAY, linkedReminders: [] });
    expect(view.warnings).toEqual([]);
    expect(view.countsForTravel).toBe(true);
    const plain = toRecordView(
      item('antiparasitic', '2026-12-01', { type: 'internal', administeredBy: 'owner' }),
      {
        today: TODAY,
        linkedReminders: [],
      },
    );
    expect(plain).not.toHaveProperty('countsForTravel');
  });
});

describe('rabies classification (CL-04, 009 engine)', () => {
  const rabies = (over: Record<string, unknown> = {}) =>
    item('vaccination', '2026-03-01', { valences: ['rabies'], isRabies: true, ...over });

  it('[FR-063] the owner value is returned as set by the user, no longer provisional', () => {
    const view = toRecordView(rabies({ rabiesClassification: 'primary_dose_1' }), {
      today: TODAY,
      linkedReminders: [],
    });
    expect(view.rabiesClassification).toEqual({
      value: 'primary_dose_1',
      source: 'user',
      provisional: false,
    });
  });

  it('[FR-063] is computed at read time from the earlier rabies vaccinations', () => {
    const none = toRecordView(rabies(), { today: TODAY, linkedReminders: [], rabiesHistory: [] });
    expect(none.rabiesClassification).toEqual({
      value: 'primary',
      source: 'computed',
      provisional: false,
    });
    const booster = toRecordView(rabies(), {
      today: TODAY,
      linkedReminders: [],
      rabiesHistory: [{ recordId: 'A', date: '2025-03-01', validUntil: '2026-03-01' }],
    });
    expect(booster.rabiesClassification?.value).toBe('booster');
    const unknown = toRecordView(rabies(), {
      today: TODAY,
      linkedReminders: [],
      rabiesHistory: [{ recordId: 'A', date: '2025-03-01' }],
    });
    expect(unknown.rabiesClassification?.value).toBe('unknown');
  });

  it('[FR-063] [CL-07] with the engine context: unavailable rules say unknown, a vaccination before the chip does not count', () => {
    const history = [{ recordId: 'A', date: '2026-02-01', validUntil: '2029-02-01' }];
    const unavailable = toRecordView(
      item('vaccination', '2026-06-01', { valences: ['rabies'], isRabies: true }),
      {
        today: TODAY,
        linkedReminders: [],
        rabiesHistory: history,
        rabiesContext: null,
      },
    );
    expect(unavailable.rabiesClassification).toEqual({
      value: 'unknown',
      source: 'computed',
      provisional: false,
    });
    const view = toRecordView(
      item('vaccination', '2026-06-01', { valences: ['rabies'], isRabies: true }),
      {
        today: TODAY,
        linkedReminders: [],
        rabiesHistory: history,
        rabiesContext: {
          identification: { type: 'microchip', date: '2026-03-01' },
          birthDate: '2025-01-01',
          minAgeDays: 84,
          waitingDays: 21,
        },
      },
    );
    expect(view.rabiesClassification?.value).toBe('primary');
  });

  it('[FR-063] a vaccination without rabies has no classification, and none is stored', () => {
    const view = toRecordView(
      item('vaccination', '2026-03-01', { valences: ['distemper'], isRabies: false }),
      {
        today: TODAY,
        linkedReminders: [],
      },
    );
    expect(view).not.toHaveProperty('rabiesClassification');
  });
});

describe('course status (CL-08)', () => {
  const med = (attributes: Record<string, unknown>) => item('medication', '2026-12-20', attributes);
  it('[FR-074] derives active, ended and stopped from the stored fields', () => {
    expect(deriveCourse({ ...med({ lastDay: '2026-12-30' }), doseSeriesId: 'S' }, TODAY)).toEqual({
      state: 'active',
      lastDay: '2026-12-30',
      doseSeriesId: 'S',
    });
    expect(deriveCourse(med({ lastDay: '2026-12-23' }), TODAY).state).toBe('ended');
    expect(deriveCourse(med({}), TODAY).state).toBe('active');
    expect(
      deriveCourse(
        med({ lastDay: '2026-12-30', stoppedOn: '2026-12-22', stopReason: 'allergy' }),
        TODAY,
      ),
    ).toMatchObject({
      state: 'stopped',
      stoppedOn: '2026-12-22',
      stopReason: 'allergy',
    });
  });

  it('[FR-073] the dosage text is returned byte for byte', () => {
    const dosage = '  1 comprimé matin et soir\n(½ le soir)  ';
    const view = toRecordView(med({ dosageText: dosage, medication: 'X' }), {
      today: TODAY,
      linkedReminders: [],
    });
    expect(view.dosageText).toBe(dosage);
    expect(view.course).toMatchObject({ state: 'active' });
  });

  it('[FR-074] a course status supplied by the course module wins', () => {
    const view = toRecordView(med({}), {
      today: TODAY,
      linkedReminders: [],
      course: { state: 'ended' },
    });
    expect(view.course).toEqual({ state: 'ended' });
  });
});

describe('title and subtitle (R-4)', () => {
  it('[FR-080] renders plain strings in the account language', () => {
    const vaccination = item('vaccination', '2026-03-01', {
      valences: ['rabies', 'distemper'],
      product: 'Nobivac',
      vetName: 'Dr Martin',
      clinic: 'Clinique du Parc',
    });
    expect(recordTitleText(vaccination, 'en')).toBe('Nobivac');
    expect(recordSubtitleText(vaccination, 'en')).toBe('Rabies, Distemper');
    const noProduct = item('vaccination', '2026-03-01', { valences: ['rabies', 'distemper'] });
    expect(recordTitleText(noProduct, 'fr')).toBe('Rage, Maladie de Carré');
    expect(recordSubtitleText(noProduct, 'fr')).toBeUndefined();
  });

  it('[FR-080] antiparasitic, visit and condition titles use the catalogue labels, user texts untouched', () => {
    const anti = item('antiparasitic', '2026-03-01', {
      type: 'external',
      product: 'Frontline {type}',
    });
    expect(recordTitleText(anti, 'en')).toBe('External (fleas and ticks): Frontline {type}');
    expect(recordSubtitleText(anti, 'en')).toBe('External (fleas and ticks)');
    const visit = item('visit', '2026-03-01', {
      visitType: 'check_up',
      reason: 'Bilan annuel',
      status: 'completed',
      vetName: 'Dr M',
      clinic: 'Parc',
    });
    expect(recordTitleText(visit, 'en')).toBe('Check-up: Bilan annuel');
    expect(recordSubtitleText(visit, 'en')).toBe('Dr M · Parc');
    const condition = item('condition', '2025-01-01', {
      name: 'Poulet',
      conditionType: 'allergy',
      status: 'active',
    });
    expect(recordTitleText(condition, 'en')).toBe('Poulet');
    expect(recordSubtitleText(condition, 'en')).toBe('Allergy');
    expect(
      recordTitleText(item('medication', '2026-03-01', { medication: 'Amoxicilline' }), 'fr'),
    ).toBe('Amoxicilline');
  });

  it('[FR-080] an unknown reference falls back to its key', () => {
    expect(renderTextRef({ key: 'records.title.unknown' }, 'en')).toBe('records.title.unknown');
  });
});
