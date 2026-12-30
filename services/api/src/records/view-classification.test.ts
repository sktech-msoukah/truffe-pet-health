// The rabies classification of a record view, read through the engine chain (009 CL-07, review CR-01) [FR-063] [FR-152]
// [FR-153]: the record view and the rabies panel of the same pet always agree.
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../platform/logger.ts';
import type { PetMetaItem } from '../platform/ownership.ts';
import { resetRulesCaches } from '../rules/catalog.ts';
import { computeRabiesStatus } from '../rules/rabies-status.ts';
import {
  PET,
  SUB,
  addPet,
  addVaccination,
  addVersions,
  installDb,
  makeVersion,
  newDb,
  type FakeDb,
} from '../rules/test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { buildRecordItem } from './repository.ts';
import { loadRecordView } from './view.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let db: FakeDb;
const TODAY = '2026-12-24';

const record = (recordId: string, date: string, attributes: Record<string, unknown> = {}) =>
  ({
    ...buildRecordItem({
      sub: SUB,
      petId: PET,
      recordId,
      category: 'vaccination',
      date,
      attributes: { valences: ['rabies'], isRabies: true, ...attributes },
      now: '2026-12-24T10:00:00.000Z',
    }),
  }) as Record<string, unknown>;

/** The pet of the CR-01 example: chip on 2026-03-01. */
const seed = (): void => {
  addVersions(db, [makeVersion('2026.1', '2026-01-01')]);
  addPet(db, PET, { birthDate: '2025-01-01' }, { type: 'microchip', date: '2026-03-01' });
};
const vaccination = (id: string, date: string, extra: Record<string, unknown> = {}) => {
  addVaccination(db, PET, id, date, extra);
  return record(id, date, extra);
};
const viewOf = (item: Record<string, unknown>) =>
  loadRecordView(item, { today: TODAY, knownLinked: [] });

beforeEach(() => {
  ddb.reset();
  resetRulesCaches();
  process.env.MAIN_TABLE_NAME = 'main';
  db = newDb();
  installDb(ddb, db);
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('record view classification over the engine chain (CR-01)', () => {
  it('[FR-063] [FR-153] a vaccination before the chip does not count: the next one is a primary, as in the rabies panel', async () => {
    seed();
    vaccination('A', '2026-02-01', { validUntil: '2029-02-01' }); // before the chip (RULE-RAB-1)
    const b = vaccination('B', '2026-06-01');
    const view = await viewOf(b);
    expect(view.rabiesClassification).toEqual({
      value: 'primary',
      source: 'computed',
      provisional: false,
    });
    const panel = await computeRabiesStatus({ sub: SUB, timeZone: 'Europe/Paris' }, PET, TODAY);
    expect(panel.vaccinationId).toBe('B');
    expect(panel.classification?.value).toBe(view.rabiesClassification?.value);
  });

  it('[FR-063] the vaccination that does not count is unknown, not a booster or a primary', async () => {
    seed();
    const a = vaccination('A', '2026-02-01', { validUntil: '2029-02-01' });
    expect((await viewOf(a)).rabiesClassification?.value).toBe('unknown');
  });

  it('[FR-063] a counting vaccination in its validity makes the next one a booster, consistent with the panel', async () => {
    seed();
    vaccination('A', '2026-03-10', { validUntil: '2027-03-10' });
    const b = vaccination('B', '2026-12-01');
    expect((await viewOf(b)).rabiesClassification?.value).toBe('booster');
    const panel = await computeRabiesStatus({ sub: SUB, timeZone: 'Europe/Paris' }, PET, TODAY);
    expect(panel.vaccinationId).toBe('B');
    expect(panel.classification?.value).toBe('booster');
  });

  it('[FR-063] [FR-153] the owner value of an earlier record counts: after a primary_dose_1 the next is a primary', async () => {
    seed();
    vaccination('A', '2026-03-10', {
      validUntil: '2027-03-10',
      rabiesClassification: 'primary_dose_1',
    });
    const b = vaccination('B', '2026-03-30');
    expect((await viewOf(b)).rabiesClassification?.value).toBe('primary');
  });

  it('[FR-063] without a published version the computed value is unknown, never a guess', async () => {
    addPet(db, PET, {}, { type: 'microchip', date: '2026-03-01' });
    db.catalog = undefined;
    const b = vaccination('B', '2026-06-01');
    expect((await viewOf(b)).rabiesClassification?.value).toBe('unknown');
  });

  it('[FR-063] an owner value is returned as set, with no engine read; a record that is not rabies has none', async () => {
    seed();
    const owner = await viewOf(record('B', '2026-06-01', { rabiesClassification: 'booster' }));
    expect(owner.rabiesClassification).toEqual({
      value: 'booster',
      source: 'user',
      provisional: false,
    });
    const other = await viewOf(
      record('C', '2026-06-01', { valences: ['distemper'], isRabies: false }),
    );
    expect(other).not.toHaveProperty('rabiesClassification');
    expect(db.catalogReads).toBe(0);
  });
});

describe('record view classification fails safe (R2-01)', () => {
  const metaReads = () =>
    ddb.commandCalls(GetCommand).filter((c) => c.args[0].input.Key?.SK === 'META');

  it('[FR-063] [NFR-004] an identification read that throws gives a 200 view, classification unknown, and the log', async () => {
    seed();
    const b = vaccination('B', '2026-06-01');
    ddb
      .on(GetCommand, { Key: { PK: `PET#${PET}`, SK: 'IDENT' } })
      .rejects(new TypeError('ident down'));
    const error = vi.spyOn(logger, 'error');
    const view = await viewOf(b);
    expect(view.rabiesClassification?.value).toBe('unknown');
    expect(error).toHaveBeenCalledWith('RabiesEvaluationFailed', {
      scope: 'record_classification',
      error: 'TypeError',
    });
    error.mockRestore();
  });

  it('[FR-063] a failing LSI2 history read also gives unknown, not a throw', async () => {
    seed();
    const b = vaccination('B', '2026-06-01');
    db.failQueryFor.add(PET);
    const error = vi.spyOn(logger, 'error');
    expect((await viewOf(b)).rabiesClassification?.value).toBe('unknown');
    expect(error).toHaveBeenCalledWith('RabiesEvaluationFailed', {
      scope: 'record_classification',
      error: 'Error',
    });
    error.mockRestore();
  });

  it('[FR-063] the pet record passed in is not read again; without one META is read once', async () => {
    seed();
    const b = vaccination('B', '2026-06-01');
    const pet = db.pets.get(PET) as unknown as PetMetaItem;
    await loadRecordView(b, { today: TODAY, knownLinked: [], pet });
    expect(metaReads()).toHaveLength(0);
    await viewOf(b);
    expect(metaReads()).toHaveLength(1);
  });
});
