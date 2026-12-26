import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  P95_BUDGET_MS,
  api,
  deleteRecord,
  fixedPet,
  getCalendar,
  getRecord,
  getSeries,
  listDoses,
  listRecords,
  measureRoute,
  normIssues,
  patchRecord,
  plus,
  pollUntil,
  recordsPath,
  remKey,
  resetNotify,
  resolveRuntime,
  sleep,
  startMain,
  todayOf,
  tracker,
  type ErrBody,
  type IdentityRuntime,
  type PetsSuite,
  type RecordBody,
  type TimelineItemBody,
  type Tracker,
} from './helpers.ts';

/**
 * [US-030] [FR-080] [FR-081] [FR-082] [FR-213] Browse, filter, edit and delete the history, on dev (T032).
 * Opt-in: RUN_ACCEPTANCE=1; the unauthorised-edit scenario also needs ACCEPTANCE_USER_B_TOKEN (any other account).
 * Main user and pet "Rex" (found or created, never deleted) with 30 records created in this file and deleted at the end
 * (about 40 s of paced writes). "Origin shown" for an AI import cannot be created before 007: it runs on the mocked
 * network (T031) and in 007; here a manual origin is read. Route timings for SC-005-003 are recorded (`.tmp/`).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-030 acceptance skipped: set RUN_ACCEPTANCE=1.');
const tokenB = process.env.ACCEPTANCE_USER_B_TOKEN?.trim();

describe.skipIf(!enabled)('US-030 acceptance (dev)', { timeout: 600_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let rexId = '';
  let rtB: IdentityRuntime | undefined;
  const today = todayOf();
  const lastYear = Number(today.slice(0, 4)) - 1;
  const inLastYear = (month: number, day = 15): string =>
    `${lastYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const issueCodes = (body: ErrBody): string[] =>
    normIssues(body.details?.issues).map((i) => i.code);

  beforeAll(async () => {
    s = await startMain('r5h');
    await resetNotify(s);
    t = tracker(s);
    rexId = await fixedPet(s, 'Rex');
    if (tokenB !== undefined && tokenB !== '')
      rtB = await resolveRuntime(loadIdentityAcceptanceEnv());
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const vaccination = (date: string, product: string): Record<string, unknown> => ({
    category: 'vaccination',
    date,
    valences: ['distemper', 'parvovirus'],
    product,
    batch: 'LOT1',
  });

  const waitFor = async (
    petId: string,
    query: Record<string, string | number>,
    pred: (items: TimelineItemBody[]) => boolean,
    what: string,
  ): Promise<TimelineItemBody[]> =>
    pollUntil(
      what,
      async () => {
        const res = await listRecords(s, petId, query);
        return res.status === 200 && pred(res.body.items) ? res.body.items : undefined;
      },
      10_000,
      1_000,
    );

  it('[FR-080] filter the timeline: "Vaccinations" of last year and "Nobivac" give only the matching vaccinations, newest first (30 records)', async () => {
    // 4 matching + 1 Nobivac two years ago + 1 Nobivac antiparasitic + 4 Eurican + 10 antiparasitics + 10 visits = 30
    for (const [i, m] of [2, 5, 8, 11].entries())
      await t.createOk(
        rexId,
        vaccination(inLastYear(m), i % 2 === 0 ? 'Nobivac DHPPi' : 'NOBIVAC Lepto'),
      );
    await t.createOk(rexId, vaccination(`${lastYear - 1}-03-10`, 'Nobivac ancien'));
    await t.createOk(rexId, {
      category: 'antiparasitic',
      date: inLastYear(4),
      type: 'internal',
      product: 'Nobivac Spot',
      administeredBy: 'owner',
    });
    for (const m of [1, 4, 7, 10])
      await t.createOk(rexId, vaccination(inLastYear(m, 20), 'Eurican'));
    for (let i = 0; i < 10; i += 1)
      await t.createOk(rexId, {
        category: 'antiparasitic',
        date: inLastYear(1 + (i % 12), 3 + i),
        type: 'internal',
        product: 'Milbemax',
        administeredBy: 'owner',
      });
    for (let i = 0; i < 10; i += 1)
      await t.createOk(rexId, {
        category: 'visit',
        status: 'completed',
        date: inLastYear(1 + (i % 12), 5 + i),
        visitType: 'consultation',
        reason: `Visite ${i + 1}`,
      });
    const all = await waitFor(rexId, { limit: 100 }, (items) => items.length >= 30, '30 records');
    expect(all.length).toBeGreaterThanOrEqual(30);
    const items = await waitFor(
      rexId,
      {
        categories: 'vaccination',
        from: `${lastYear}-01-01`,
        to: `${lastYear}-12-31`,
        q: 'Nobivac',
      },
      (found) => found.length === 4,
      'the 4 Nobivac vaccinations of last year',
    );
    expect(items.every((i) => i.category === 'vaccination')).toBe(true);
    expect(items.every((i) => i.date.startsWith(`${lastYear}-`))).toBe(true);
    expect(items.map((i) => i.date)).toEqual([...items.map((i) => i.date)].sort().reverse());
  });

  it('[FR-080] an empty result is an empty page, not an error', async () => {
    const res = await listRecords(s, rexId, { q: 'zzzqqqxxx' });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
    expect(res.body.nextCursor).toBeUndefined();
  });

  it('[FR-080] accent-insensitive search: "sterilisation" finds the visit with reason "stérilisation" (CL-12)', async () => {
    const rec = await t.createOk(rexId, {
      category: 'visit',
      status: 'completed',
      date: plus(today, -60),
      visitType: 'surgery',
      reason: 'stérilisation',
    });
    const items = await waitFor(
      rexId,
      { categories: 'visit', q: 'sterilisation' },
      (found) => found.some((i) => i.recordId === rec.recordId),
      'the accent-insensitive match',
    );
    expect(items.map((i) => i.recordId)).toContain(rec.recordId);
  });

  it('[FR-080] quotes, %, * and emoji in the search are plain text: 200 and no match (CL-12)', async () => {
    for (const q of ['"', "'", '%', '*', '😀', "' OR 1=1 --"]) {
      const res = await listRecords(s, rexId, { q });
      expect(res.status, q).toBe(200);
      expect(res.body.items, q).toEqual([]);
    }
  });

  it('[FR-080] pages of 50 at most with a signed cursor; a tampered cursor answers 400 INVALID_CURSOR (CL-12)', async () => {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await listRecords(s, rexId, {
        limit: 10,
        ...(cursor !== undefined && { cursor }),
      });
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(10);
      for (const i of res.body.items) {
        expect(seen.has(i.recordId)).toBe(false);
        seen.add(i.recordId);
      }
      cursor = res.body.nextCursor;
      pages += 1;
    } while (cursor !== undefined && pages < 10);
    expect(seen.size).toBeGreaterThanOrEqual(30);
    const first = await listRecords(s, rexId, { limit: 10 });
    const good = first.body.nextCursor ?? '';
    expect(good).not.toBe('');
    const bad = `${good.slice(0, -2)}${good.endsWith('AA') ? 'BB' : 'AA'}`;
    const tampered = await listRecords(s, rexId, { limit: 10, cursor: bad });
    expect(tampered.status).toBe(400);
    expect(tampered.body.code).toBe('INVALID_CURSOR');
  });

  it('[FR-081] a record entered by hand shows its manual origin and its creation and modification dates (CL-13)', async () => {
    const rec = await t.createOk(rexId, vaccination(plus(today, -12), 'Origine manuelle'));
    const got = await getRecord(s, rexId, rec.recordId);
    expect(got.status).toBe(200);
    expect(got.body.origin.type).toBe('manual');
    expect(got.body.documents).toEqual([]);
    expect(Date.parse(got.body.createdAt)).not.toBeNaN();
    expect(Date.parse(got.body.updatedAt)).not.toBeLessThan(Date.parse(got.body.createdAt));
  });

  it('[FR-082] delete with reminders: the choice is required (reminders_choice_required); keep leaves the series, cancel cancels it', async () => {
    const dueDate = plus(today, 300);
    const make = (title: string) =>
      t.createOk(rexId, {
        ...vaccination(plus(today, -14), `Rappel ${title}`),
        validUntil: dueDate,
        booster: { title, dueDate, leadDays: [7] },
      });
    const kept = await make('garder');
    const keptSeries = kept.linkedReminders[0]?.seriesId ?? '';
    expect(keptSeries).not.toBe('');
    t.trackSeries(keptSeries);
    const missing = await deleteRecord(s, rexId, kept.recordId, kept.version);
    expect(missing.status).toBe(400);
    expect(issueCodes(missing.body)).toContain('reminders_choice_required');
    const keep = await deleteRecord(s, rexId, kept.recordId, kept.version, 'keep');
    expect(keep.status).toBe(204);
    expect((await getRecord(s, rexId, kept.recordId)).status).toBe(404);
    expect((await getSeries(s, keptSeries)).body.series.state).toBe('active');
    const cal = await getCalendar(s, dueDate, dueDate);
    expect(
      (cal.body.items.find((i) => i.seriesId === keptSeries) as { recordId?: string } | undefined)
        ?.recordId,
    ).toBeUndefined();
    const cancelled = await make('annuler');
    const cancelledSeries = cancelled.linkedReminders[0]?.seriesId ?? '';
    t.trackSeries(cancelledSeries);
    const cancel = await deleteRecord(s, rexId, cancelled.recordId, cancelled.version, 'cancel');
    expect(cancel.status).toBe(204);
    expect((await getSeries(s, cancelledSeries)).body.series.state).toBe('cancelled');
  });

  it('[FR-213] concurrent edit: the stale save gets 409 VERSION_CONFLICT with the current record; overwriting with the current version succeeds (CL-15)', async () => {
    const rec = await t.createOk(rexId, vaccination(plus(today, -20), 'Conflit'));
    const phone = await patchRecord(s, rexId, rec.recordId, rec.version, {
      category: 'vaccination',
      batch: 'TELEPHONE',
    });
    expect(phone.status).toBe(200);
    const laptop = await patchRecord(s, rexId, rec.recordId, rec.version, {
      category: 'vaccination',
      batch: 'ORDINATEUR',
    });
    expect(laptop.status).toBe(409);
    expect(laptop.body.code).toBe('VERSION_CONFLICT');
    const current = laptop.body.details?.current as RecordBody | undefined;
    expect(current?.batch).toBe('TELEPHONE');
    expect(current?.version).toBe(phone.body.version);
    const overwrite = await patchRecord(s, rexId, rec.recordId, current?.version ?? 0, {
      category: 'vaccination',
      batch: 'ORDINATEUR',
    });
    expect(overwrite.status).toBe(200);
    expect(overwrite.body.batch).toBe('ORDINATEUR');
  });

  it('[FR-082] unauthorised edit: another account gets 404 and nothing changes', async () => {
    if (rtB === undefined) {
      console.warn('[T032] US-030 unauthorised edit skipped: set ACCEPTANCE_USER_B_TOKEN.');
      return;
    }
    const rec = await t.createOk(rexId, vaccination(plus(today, -21), 'Autre compte'));
    const res = await api<ErrBody>(rtB, 'PATCH', recordsPath(rexId, rec.recordId), {
      token: tokenB ?? '',
      body: { category: 'vaccination', batch: 'PIRATE' },
      headers: { 'if-match': `"v${rec.version}"` },
    });
    expect(res.status).toBe(404);
    const del = await api<ErrBody>(rtB, 'DELETE', recordsPath(rexId, rec.recordId), {
      token: tokenB ?? '',
      headers: { 'if-match': `"v${rec.version}"` },
    });
    expect(del.status).toBe(404);
    const after = await getRecord(s, rexId, rec.recordId);
    expect(after.body.batch).toBe('LOT1');
    expect(after.body.version).toBe(rec.version);
  });

  it('[FR-082] [FR-074] delete a course: the record, its dose series and its planned doses are removed', async () => {
    const start = plus(today, 60);
    const rec = await t.createOk(rexId, {
      category: 'medication',
      medication: 'Cure à supprimer',
      dosageText: '1 gélule le soir',
      schedule: { kind: 'times', times: ['19:00'] },
      start,
      end: { type: 'days', count: 4 },
    });
    const seriesId = rec.course?.doseSeriesId ?? '';
    expect(seriesId).not.toBe('');
    let status = 0;
    for (let i = 0; i < 5 && status !== 204; i += 1) {
      const current = await getRecord(s, rexId, rec.recordId);
      if (current.status === 404) break;
      status = (await deleteRecord(s, rexId, rec.recordId, current.body.version)).status;
      expect([202, 204]).toContain(status);
      if (status === 202) await sleep(1_000);
    }
    expect((await getRecord(s, rexId, rec.recordId)).status).toBe(404);
    expect((await getSeries(s, seriesId)).status).toBe(404);
    const cal = await getCalendar(s, start, plus(start, 5));
    expect(cal.body.items.some((i) => i.seriesId === seriesId)).toBe(false);
    expect((await listDoses(s, rexId, rec.recordId, start, plus(start, 5))).status).toBe(404);
  });

  it('[FR-082] strict schemas: an unknown key such as vetContactId is refused (unrecognized_keys), and a replayed create answers 200 with the same record', async () => {
    const bad = await t.create(rexId, {
      ...vaccination(plus(today, -3), 'Strict'),
      vetContactId: 'x',
    });
    expect(bad.status).toBe(400);
    expect(issueCodes(bad.body)).toContain('unrecognized_keys');
    const key = remKey(s, 'rpl');
    const first = await t.create(rexId, vaccination(plus(today, -4), 'Rejeu'), key);
    expect(first.status).toBe(201);
    const second = await t.create(rexId, vaccination(plus(today, -4), 'Rejeu'), key);
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotent-replay')).toBe('true');
    expect(second.body.recordId).toBe(first.body.recordId);
  });

  it('[NFR-001] SC-005-003: GET /v1/pets/{petId}/records p95 stays within the budget with 30 records (timings recorded)', async () => {
    const { p95 } = await measureRoute('GET /v1/pets/{petId}/records', () =>
      listRecords(s, rexId, { limit: 50 }),
    );
    expect(p95).toBeLessThanOrEqual(P95_BUDGET_MS);
  });
});
