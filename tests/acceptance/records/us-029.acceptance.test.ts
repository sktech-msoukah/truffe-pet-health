import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  fixedPet,
  getRecord,
  healthStatus,
  listRecords,
  patchRecord,
  plus,
  pollUntil,
  resetNotify,
  startMain,
  todayOf,
  tracker,
  type HealthStatusBody,
  type PetsSuite,
  type Tracker,
} from './helpers.ts';

/**
 * [US-029] [FR-078] [FR-079] Allergies and known conditions, on dev (T032). Opt-in: RUN_ACCEPTANCE=1.
 * Main user and pet "Mina" (cat): found or created, never deleted. The "Active allergy" badge is a screen (T031);
 * here the profile data (`GET /v1/pets/{petId}/health-status`) is checked.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-029 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-029 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let minaId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r5k');
    await resetNotify(s);
    t = tracker(s);
    minaId = await fixedPet(s, 'Mina');
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const status = (pred: (h: HealthStatusBody) => boolean): Promise<HealthStatusBody> =>
    pollUntil(
      'health status of Mina',
      async () => {
        const res = await healthStatus(s, minaId);
        return res.status === 200 && pred(res.body) ? res.body : undefined;
      },
      10_000,
      1_000,
    );

  it('[FR-078] record an allergy "chicken" since 2025-01: stored with month precision and listed as an active condition', async () => {
    const rec = await t.createOk(minaId, {
      category: 'condition',
      name: 'poulet',
      conditionType: 'allergy',
      since: '2025-01',
    });
    expect(rec.since).toBe('2025-01');
    expect(rec.status).toBe('active');
    expect(rec.date).toBe('2025-01-01');
    const h = await status((x) => x.conditions.some((c) => c.recordId === rec.recordId));
    expect(h.conditions.find((c) => c.recordId === rec.recordId)).toMatchObject({
      name: 'poulet',
      conditionType: 'allergy',
      since: '2025-01',
    });
  });

  it('[FR-078] several active items, allergies first: the header lists the two active ones and not the resolved one', async () => {
    const intolerance = await t.createOk(minaId, {
      category: 'condition',
      name: 'lactose',
      conditionType: 'intolerance',
    });
    const resolved = await t.createOk(minaId, {
      category: 'condition',
      name: 'otite',
      conditionType: 'chronic',
      status: 'resolved',
      resolvedOn: plus(today, -10),
    });
    const h = await status((x) => x.conditions.some((c) => c.recordId === intolerance.recordId));
    const mine = h.conditions.filter((c) => ['poulet', 'lactose', 'otite'].includes(c.name));
    expect(mine.map((c) => c.name)).toEqual(['poulet', 'lactose']);
    expect(h.conditions.some((c) => c.recordId === resolved.recordId)).toBe(false);
    const page = await listRecords(s, minaId, { categories: 'condition' });
    expect(page.body.items.some((i) => i.recordId === resolved.recordId)).toBe(true);
  });

  it('[FR-078] resolved condition: it leaves the highlighted list and stays in the history', async () => {
    const rec = await t.createOk(minaId, {
      category: 'condition',
      name: 'asthme',
      conditionType: 'chronic',
    });
    await status((x) => x.conditions.some((c) => c.recordId === rec.recordId));
    const res = await patchRecord(s, minaId, rec.recordId, rec.version, {
      category: 'condition',
      status: 'resolved',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('resolved');
    expect(res.body.resolvedOn).toBeDefined();
    const h = await status((x) => !x.conditions.some((c) => c.recordId === rec.recordId));
    expect(h.conditions.some((c) => c.recordId === rec.recordId)).toBe(false);
    const page = await listRecords(s, minaId, { categories: 'condition', q: 'asthme' });
    expect(page.body.items.map((i) => i.recordId)).toContain(rec.recordId);
  });

  it('[FR-079] no interpretation: an allergy "penicillin" and a course of "Amoxicilline" carry no warning or link', async () => {
    const allergy = await t.createOk(minaId, {
      category: 'condition',
      name: 'penicillin',
      conditionType: 'allergy',
    });
    const course = await t.createOk(minaId, {
      category: 'medication',
      medication: 'Amoxicilline',
      dosageText: '1 comprimé matin et soir',
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      start: plus(today, -1),
      end: { type: 'days', count: 3 },
    });
    const got = await getRecord(s, minaId, course.recordId);
    expect(got.body.warnings).toEqual([]);
    expect(JSON.stringify(got.body).toLowerCase()).not.toContain('penicillin');
    expect(JSON.stringify(got.body).toLowerCase()).not.toContain(allergy.recordId.toLowerCase());
    const h = await status((x) => x.courses.some((c) => c.recordId === course.recordId));
    const entry = h.courses.find((c) => c.recordId === course.recordId);
    expect(JSON.stringify(entry).toLowerCase()).not.toContain('penicillin');
  });
});
