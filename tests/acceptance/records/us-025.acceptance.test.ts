import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  fixedPet,
  getRecord,
  normIssues,
  patchRecord,
  plus,
  resetNotify,
  startMain,
  todayOf,
  tracker,
  type PetsSuite,
  type Tracker,
} from './helpers.ts';

/**
 * [US-025] [FR-063] Primary vaccination or booster, on dev (T032). Opt-in: RUN_ACCEPTANCE=1.
 * The classification is the PROVISIONAL RULE-RAB-4 reading of 005 (CL-04): 009 replaces it and re-runs the validity
 * explanation. Each scenario runs on its own fixed pet so that the "latest earlier rabies vaccination" is unambiguous:
 * Rex (booster and override), Max (late injection), Furet (previous validity unknown). Records are deleted at the end.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-025 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-025 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let rexId = '';
  let maxId = '';
  let furetId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r5c');
    await resetNotify(s);
    t = tracker(s);
    rexId = await fixedPet(s, 'Rex');
    maxId = await fixedPet(s, 'Max');
    furetId = await fixedPet(s, 'Furet');
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const rabies = (date: string, validUntil?: string, over: Record<string, unknown> = {}) => ({
    category: 'vaccination',
    date,
    valences: ['rabies'],
    booster: null,
    ...(validUntil !== undefined && { validUntil }),
    ...over,
  });

  it('[FR-063] classification computed and shown: an injection before the previous validity ends is a booster (computed, provisional)', async () => {
    await t.createOk(rexId, rabies(plus(today, -400), plus(today, -10)));
    const rec = await t.createOk(rexId, rabies(plus(today, -20), plus(today, 345)));
    expect(rec.rabiesClassification).toEqual({
      value: 'booster',
      source: 'computed',
      provisional: true,
    });
    const got = await getRecord(s, rexId, rec.recordId);
    expect(got.body.rabiesClassification?.value).toBe('booster');
  });

  it('[FR-063] user override: "primary, dose 1 of 2" is stored and shown as set by the user', async () => {
    const list = await t.createOk(rexId, rabies(plus(today, -15), plus(today, 350)));
    const res = await patchRecord(s, rexId, list.recordId, list.version, {
      category: 'vaccination',
      rabiesClassification: 'primary_dose_1',
    });
    expect(res.status).toBe(200);
    expect(res.body.rabiesClassification).toEqual({
      value: 'primary_dose_1',
      source: 'user',
      provisional: true,
    });
    const cleared = await patchRecord(s, rexId, res.body.recordId, res.body.version, {
      category: 'vaccination',
      rabiesClassification: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.rabiesClassification?.source).toBe('computed');
  });

  it('[FR-063] a late injection is a new primary: the previous validity had already ended (CL-04)', async () => {
    await t.createOk(maxId, rabies(plus(today, -400), plus(today, -40)));
    const rec = await t.createOk(maxId, rabies(plus(today, -35), plus(today, 330)));
    expect(rec.rabiesClassification).toMatchObject({ value: 'primary', source: 'computed' });
  });

  it('[FR-063] previous validity unknown: the new one is "classification unknown (computed)" (CL-04)', async () => {
    await t.createOk(furetId, rabies(plus(today, -400)));
    const rec = await t.createOk(furetId, rabies(plus(today, -20), plus(today, 345)));
    expect(rec.rabiesClassification).toMatchObject({ value: 'unknown', source: 'computed' });
  });

  it('[FR-063] a classification only exists for rabies: 400 classification_not_rabies (CL-04)', async () => {
    const res = await t.create(rexId, {
      category: 'vaccination',
      date: plus(today, -5),
      valences: ['distemper'],
      rabiesClassification: 'booster',
    });
    expect(res.status).toBe(400);
    expect(normIssues(res.body.details?.issues).map((i) => i.code)).toContain(
      'classification_not_rabies',
    );
  });
});
