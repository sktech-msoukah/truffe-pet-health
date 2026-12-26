import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  entriesOfSeries,
  fixedPet,
  getCalendar,
  getRecord,
  healthStatus,
  leadOfEntry,
  normIssues,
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
 * [US-024] [FR-062] [FR-064] [FR-065] [FR-066] Vaccinations with their validity, on dev (T032). Opt-in: RUN_ACCEPTANCE=1.
 * Main user; pets "Rex" and "Max" (dogs), "Mina" (cat), "Furet" (ferret): found or created, never deleted. Every record
 * and booster reminder is deleted at the end. Dates are relative to today (CL-26).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-024 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-024 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let rexId = '';
  let maxId = '';
  let minaId = '';
  let furetId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r5v');
    await resetNotify(s);
    t = tracker(s);
    rexId = await fixedPet(s, 'Rex');
    maxId = await fixedPet(s, 'Max');
    minaId = await fixedPet(s, 'Mina');
    furetId = await fixedPet(s, 'Furet');
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const vaccination = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    category: 'vaccination',
    date: plus(today, -30),
    valences: ['distemper', 'hepatitis', 'parvovirus', 'leptospirosis'],
    product: 'Nobivac',
    batch: 'A123',
    validUntil: plus(today, 335),
    ...over,
  });
  const issuesOf = (body: unknown): { path: string; code: string }[] =>
    normIssues(
      (body as { details?: { issues?: { path: string | string[]; code: string }[] } }).details
        ?.issues,
    );
  const statusOf = (
    petId: string,
    pred: (h: HealthStatusBody) => boolean,
  ): Promise<HealthStatusBody> =>
    pollUntil(
      'vaccination status',
      async () => {
        const res = await healthStatus(s, petId);
        return res.status === 200 && pred(res.body) ? res.body : undefined;
      },
      10_000,
      1_000,
    );

  it('[FR-062] [FR-065] record a vaccination: saved with batch, and the booster reminder due on "valid until" (30 and 7 days) is created and linked', async () => {
    const dueDate = plus(today, 335);
    const rec = await t.createOk(
      rexId,
      vaccination({
        booster: { title: 'Rappel DHPPi', dueDate, leadDays: [30, 7] },
      }),
    );
    expect(rec.category).toBe('vaccination');
    expect(rec.batch).toBe('A123');
    expect(rec.origin.type).toBe('manual');
    expect(rec.documents).toEqual([]);
    expect(rec.linkedReminders).toHaveLength(1);
    expect(rec.linkedReminders[0]).toMatchObject({ kind: 'reminder', managed: false });
    const cal = await getCalendar(s, dueDate, dueDate);
    const item = cal.body.items.find((i) => i.seriesId === rec.linkedReminders[0]?.seriesId);
    expect(item?.dueDate).toBe(dueDate);
    // A user-managed reminder exposes its record as `sourceRecordId` (the `recordId` field is for dose/appointment items).
    expect((item as { sourceRecordId?: string } | undefined)?.sourceRecordId).toBe(rec.recordId);
    const leads = (await entriesOfSeries(s, rexId, rec.linkedReminders[0]?.seriesId ?? ''))
      .map(leadOfEntry)
      .sort();
    expect(leads).toEqual(expect.arrayContaining(['L007', 'L030']));
    expect(leads).not.toContain('L060');
  });

  it('[FR-065] rabies booster lead times are 60, 30 and 7 days (CL-05)', async () => {
    const dueDate = plus(today, 700);
    const rec = await t.createOk(
      rexId,
      vaccination({
        date: plus(today, -20),
        valences: ['rabies'],
        validUntil: dueDate,
        booster: { title: 'Rappel rage', dueDate, leadDays: [60, 30, 7] },
      }),
    );
    const leads = (await entriesOfSeries(s, rexId, rec.linkedReminders[0]?.seriesId ?? ''))
      .map(leadOfEntry)
      .sort();
    expect(leads).toEqual(expect.arrayContaining(['L007', 'L030', 'L060']));
  });

  it('[FR-065] decline the reminder: the record is saved without reminder', async () => {
    const rec = await t.createOk(
      rexId,
      vaccination({ date: plus(today, -31), booster: null, batch: 'B456' }),
    );
    expect(rec.linkedReminders).toEqual([]);
    const got = await getRecord(s, rexId, rec.recordId);
    expect(got.status).toBe(200);
    expect(got.body.linkedReminders).toEqual([]);
  });

  it('[FR-065] a booster needs a "valid until": 400 booster_without_valid_until (CL-05)', async () => {
    const { validUntil: _omit, ...rest } = vaccination();
    const res = await t.create(rexId, {
      ...rest,
      booster: { title: 'Sans date', dueDate: plus(today, 100), leadDays: [7] },
    });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body).map((i) => i.code)).toContain('booster_without_valid_until');
  });

  it('[FR-064] a future vaccination date is rejected with date_in_future (the UI offers a reminder or an appointment)', async () => {
    const res = await t.create(rexId, vaccination({ date: plus(today, 14) }));
    expect(res.status).toBe(400);
    expect(issuesOf(res.body).map((i) => i.code)).toContain('date_in_future');
  });

  it('[FR-064] inconsistent validity: "valid until" before or equal to the date is rejected (valid_until_not_after_date)', async () => {
    const before = await t.create(rexId, vaccination({ validUntil: plus(today, -40) }));
    expect(before.status).toBe(400);
    expect(issuesOf(before.body).map((i) => i.code)).toContain('valid_until_not_after_date');
    const equal = await t.create(rexId, vaccination({ validUntil: plus(today, -30) }));
    expect(equal.status).toBe(400);
    expect(issuesOf(equal.body).map((i) => i.code)).toContain('valid_until_not_after_date');
  });

  it('[FR-066] status per valence: leptospirosis "expires in 12 days", rabies "expired", no end date, latest vaccination wins (CL-06)', async () => {
    await t.createOk(
      maxId,
      vaccination({
        date: plus(today, -300),
        valences: ['leptospirosis'],
        validUntil: plus(today, 12),
        booster: null,
      }),
    );
    await t.createOk(
      maxId,
      vaccination({
        date: plus(today, -455),
        valences: ['rabies'],
        validUntil: plus(today, -90),
        booster: null,
      }),
    );
    await t.createOk(
      maxId,
      vaccination({ date: plus(today, -50), valences: ['parvovirus'], validUntil: undefined }),
    );
    const first = await statusOf(maxId, (h) => h.vaccinations.length >= 3);
    const by = (v: string) => first.vaccinations.find((x) => x.valence === v);
    expect(by('leptospirosis')).toMatchObject({ status: 'expiring', daysLeft: 12 });
    expect(by('rabies')).toMatchObject({ status: 'expired', validUntil: plus(today, -90) });
    expect(by('parvovirus')?.status).toBe('no_end_date');
    // A later rabies vaccination valid for years makes rabies up to date again.
    await t.createOk(
      maxId,
      vaccination({
        date: plus(today, -10),
        valences: ['rabies'],
        validUntil: plus(today, 1085),
        booster: null,
      }),
    );
    const second = await statusOf(
      maxId,
      (h) => h.vaccinations.find((x) => x.valence === 'rabies')?.status === 'up_to_date',
    );
    expect(second.rabies.status).toBe('unknown');
  });

  it('[FR-062] species lists: a ferret takes rabies, distemper and other only; a cat refuses leishmaniasis (valence_not_for_species)', async () => {
    const ok = await t.create(
      furetId,
      vaccination({ valences: ['rabies', 'distemper'], booster: null }),
    );
    expect(ok.status).toBe(201);
    const ferretBad = await t.create(furetId, vaccination({ valences: ['hepatitis'] }));
    expect(ferretBad.status).toBe(400);
    expect(issuesOf(ferretBad.body).map((i) => i.code)).toContain('valence_not_for_species');
    const cat = await t.create(minaId, vaccination({ valences: ['leishmaniasis'] }));
    expect(cat.status).toBe(400);
    const issue = issuesOf(cat.body).find((i) => i.code === 'valence_not_for_species');
    expect(issue?.path).toMatch(/^valences/);
  });
});
