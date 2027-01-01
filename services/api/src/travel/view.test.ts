// Tests of the travel wire views (010 CL-10, CL-12, CL-14) [FR-162] [FR-166] [FR-170].
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import {
  StoredCheckResultSchema,
  TravelCheckResultSchema,
} from '@truffe-pet-health/shared/api/travel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetRulesCaches } from '../rules/catalog.ts';
import { setRulesClock } from '../rules/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { evaluateTrip, type TripInput } from './evaluate.ts';
import {
  PET,
  SUB,
  addPet,
  addVersions,
  installTravelDb,
  makeVersion,
  newTravelDb,
  type TravelDb,
} from './test-helpers.ts';
import {
  loadResultContent,
  resultFromItem,
  toCheckResultView,
  toStoredResultView,
} from './view.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let db: TravelDb;
beforeEach(() => {
  ddb.reset();
  resetRulesCaches();
  process.env.MAIN_TABLE_NAME = 'main';
  setRulesClock(() => new Date('2026-12-01T10:00:00Z'));
  db = newTravelDb();
  installTravelDb(ddb, db);
  addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
  addPet(db, PET, { frenchCategory: 1 });
});
afterEach(() => {
  setRulesClock(undefined);
  expectAllCommandsSafe(ddb);
});

const trip: TripInput = {
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-20',
  entryTime: '10:00',
  returnDate: null,
};

async function evaluated(overrides: Partial<TripInput> = {}) {
  const out = await evaluateTrip({
    sub: SUB,
    petIds: [PET],
    trip: { ...trip, ...overrides },
    profileZone: 'Europe/Paris',
  });
  if (out.status !== 'ok') throw new Error(out.status);
  return out.evaluation;
}

describe('toCheckResultView', () => {
  it('[FR-162] each item carries its rule with the legal basis and links in the caller language', async () => {
    const e = await evaluated();
    const fr = toCheckResultView(e.core, '2026-12-01T10:00:00.000Z', e.content, 'fr');
    const en = toCheckResultView(e.core, '2026-12-01T10:00:00.000Z', e.content, 'en');
    expect(TravelCheckResultSchema.safeParse(fr).success).toBe(true);
    const ech = fr.pets[0]!.items.find((i) => i.item === 'echinococcus')!;
    expect(ech.rule).toMatchObject({
      code: 'RULE-ECH-1',
      version: '2026.1',
      stale: true,
      lastVerifiedOn: null,
    });
    expect(ech.rule!.citations.length).toBeGreaterThan(0);
    const enEch = en.pets[0]!.items.find((i) => i.item === 'echinococcus')!;
    expect(enEch.rule!.citations).not.toEqual(ech.rule!.citations);
    expect(ech).not.toHaveProperty('lastVerifiedOn');
    expect(ech.reasonKey).toBe('missing');
  });

  it('[FR-166] national notes of the destination, localised, with the legal basis', async () => {
    const e = await evaluated({ origin: 'DE', destination: 'FR', entryTime: null });
    const fr = toCheckResultView(e.core, '2026-12-01T10:00:00.000Z', e.content, 'fr');
    const en = toCheckResultView(e.core, '2026-12-01T10:00:00.000Z', e.content, 'en');
    expect(fr.nationalNotes).toHaveLength(1);
    expect(fr.nationalNotes[0]!.noteId).toBe('fr-category-1-dogs');
    expect(fr.nationalNotes[0]!.text).not.toBe(en.nationalNotes[0]!.text);
    expect(fr.nationalNotes[0]!.legalBasis.length).toBeGreaterThan(0);
    expect(fr.pets[0]!.nationalNoteIds).toEqual(['fr-category-1-dogs']);
  });

  it('[FR-159] not covered carries the official link of the version, no items', async () => {
    const e = await evaluated({ destination: 'CH' });
    const v = toCheckResultView(e.core, '2026-12-01T10:00:00.000Z', e.content, 'en');
    expect(v).toMatchObject({ overall: 'not_covered', pets: [], tripItems: [], entry: null });
    expect(v.notCoveredLink?.url).toMatch(/^https:\/\//);
    expect(TravelCheckResultSchema.safeParse(v).success).toBe(true);
  });

  it('[FR-160] rules unavailable: no link, no legal basis, valid shape', async () => {
    db.catalog = undefined;
    const e = await evaluated();
    const v = toCheckResultView(e.core, '2026-12-01T10:00:00.000Z', e.content, 'fr');
    expect(v).toMatchObject({
      overall: 'cannot_determine',
      reason: 'rules_unavailable',
      rules: null,
      notCoveredLink: null,
    });
    expect(TravelCheckResultSchema.safeParse(v).success).toBe(true);
  });

  it('[NFR-021] never exposes who published or verified a version', async () => {
    const e = await evaluated();
    const text = JSON.stringify(toCheckResultView(e.core, 'x', e.content, 'en'));
    expect(text).not.toMatch(/publishedBy|staff-sub-secret|Staff Secret Name|byName/);
  });
});

describe('stored results', () => {
  it('[FR-164] a stored item maps back to a valid StoredCheckResult', async () => {
    const e = await evaluated();
    const item = {
      PK: `USER#${SUB}`,
      SK: 'x',
      entityType: 'CheckResult',
      evaluatedAt: '2026-12-01T10:00:00.000Z',
      trigger: 'create',
      resultHash: e.resultHash,
      ...e.core,
    };
    const record = resultFromItem(item);
    const view = toStoredResultView(record, e.content, 'en');
    expect(StoredCheckResultSchema.safeParse(view).success).toBe(true);
    expect(view.resultHash).toBe(e.resultHash);
  });

  it('[FR-169] loadResultContent reads the version the result used; unknown or null gives null', async () => {
    const e = await evaluated();
    expect(await loadResultContent(e.core.rules)).not.toBeNull();
    expect(await loadResultContent({ version: '2099.9' })).toBeNull();
    expect(await loadResultContent(null)).toBeNull();
  });

  it('[FR-169] invalid content of the version gives null, not an error', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22', undefined, { sha: 'f'.repeat(64) })]);
    resetRulesCaches();
    expect(await loadResultContent({ version: '2026.1' })).toBeNull();
  });
});
