import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  fixedPet,
  getSeries,
  listRecords,
  normIssues,
  plus,
  resetNotify,
  shiftDate,
  startMain,
  todayOf,
  tracker,
  type PetsSuite,
  type Tracker,
} from './helpers.ts';

/**
 * [US-026] [FR-067] [FR-068] [FR-069] [FR-058] Flea and worm treatments with my own schedule, on dev (T032).
 * Opt-in: RUN_ACCEPTANCE=1. Main user; pets "Rex" (dog), "Mina" (cat), "Furet" (ferret): found or created, never deleted.
 * "The travel checker does not count it" is the stored `administeredBy` and the `countsForTravel` flag; 010 re-runs it.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-026 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-026 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let rexId = '';
  let minaId = '';
  let furetId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r5a');
    await resetNotify(s);
    t = tracker(s);
    rexId = await fixedPet(s, 'Rex');
    minaId = await fixedPet(s, 'Mina');
    furetId = await fixedPet(s, 'Furet');
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const treatment = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    category: 'antiparasitic',
    date: plus(today, -5),
    type: 'external',
    product: 'Frontline',
    administeredBy: 'owner',
    ...over,
  });
  const issues = (body: unknown) =>
    normIssues(
      (body as { details?: { issues?: { path: string | string[]; code: string }[] } }).details
        ?.issues,
    );

  it('[FR-067] [FR-068] log an external treatment repeating every 1 month: saved, and a recurring reminder starts one month after the date', async () => {
    const date = plus(today, -5);
    const rec = await t.createOk(
      rexId,
      treatment({
        date,
        recurrence: { every: 1, unit: 'months' },
        reminder: { title: 'Antipuces Rex', leadDays: [7] },
      }),
    );
    expect(rec.linkedReminders).toHaveLength(1);
    expect(rec.linkedReminders[0]).toMatchObject({ kind: 'reminder', managed: false });
    const series = await getSeries(s, rec.linkedReminders[0]?.seriesId ?? '');
    expect(series.status).toBe(200);
    expect(series.body.series.anchorDate).toBe(shiftDate(date, { months: 1 }));
    expect(series.body.series.recurring).toBe(true);
    expect(series.body.series.repeatFrom).toBe('completion');
  });

  it('[FR-068] no suggested interval: a treatment without recurrence creates no reminder', async () => {
    const rec = await t.createOk(rexId, treatment({ product: 'Sans rappel' }));
    expect(rec.linkedReminders).toEqual([]);
  });

  it('[FR-067] echinococcus requires time and vet: the rejection flags time, vetName and clinic', async () => {
    const res = await t.create(rexId, treatment({ type: 'echinococcus', product: 'Milbemax' }));
    expect(res.status).toBe(400);
    const flagged = issues(res.body)
      .filter((i) => i.code === 'required')
      .map((i) => i.path);
    expect(flagged).toEqual(expect.arrayContaining(['time', 'vetName', 'clinic']));
  });

  it('[FR-069] owner-administered echinococcus: saved with the warning, and it does not count for travel', async () => {
    const rec = await t.createOk(
      rexId,
      treatment({
        type: 'echinococcus',
        product: 'Milbemax',
        time: '10:00',
        vetName: 'Dr Martin',
        clinic: 'Clinique du Parc',
        administeredBy: 'owner',
      }),
    );
    expect(rec.warnings).toContain('echinococcus_owner_not_counted');
    expect(rec.administeredBy).toBe('owner');
    expect(rec.countsForTravel).toBe(false);
  });

  it('[FR-069] echinococcus by a vet with date, time, vet and clinic: no warning, and it counts', async () => {
    const rec = await t.createOk(
      rexId,
      treatment({
        type: 'echinococcus',
        product: 'Droncit',
        time: '14:30',
        vetName: 'Dr Martin',
        clinic: 'Clinique du Parc',
        administeredBy: 'vet',
        date: plus(today, -6),
      }),
    );
    expect(rec.warnings).toEqual([]);
    expect(rec.countsForTravel).toBe(true);
  });

  it('[FR-058] [FR-067] echinococcus is refused for a cat and a ferret: 400 type_not_for_species', async () => {
    for (const petId of [minaId, furetId]) {
      const res = await t.create(
        petId,
        treatment({
          type: 'echinococcus',
          time: '10:00',
          vetName: 'Dr Martin',
          clinic: 'Clinique du Parc',
          administeredBy: 'vet',
        }),
      );
      expect(res.status).toBe(400);
      expect(issues(res.body).map((i) => i.code)).toContain('type_not_for_species');
    }
  });

  it('[FR-068] a lead time longer than the interval is rejected (lead_exceeds_interval) and nothing is saved', async () => {
    const res = await t.create(
      rexId,
      treatment({
        product: 'LeadTrop',
        recurrence: { every: 1, unit: 'months' },
        reminder: { title: 'Trop long', leadDays: [60] },
      }),
    );
    expect(res.status).toBe(400);
    const issue = issues(res.body).find((i) => i.code === 'lead_exceeds_interval');
    expect(issue?.path).toMatch(/^reminder\.leadDays/);
    const found = await listRecords(s, rexId, { categories: 'antiparasitic', q: 'leadtrop' });
    expect(found.status).toBe(200);
    expect(found.body.items).toEqual([]);
  });
});
