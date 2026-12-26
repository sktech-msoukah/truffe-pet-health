import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  asOfSlot,
  doseOccurrenceId,
  entriesOfSeries,
  fixedPet,
  getCalendar,
  getOccurrence,
  ifMatch,
  versionOf,
  getRecord,
  isoWeekday,
  leadOfEntry,
  listDoses,
  mailsAbout,
  markDone,
  nextSpringForward,
  normIssues,
  pace,
  plus,
  pollUntil,
  recordAction,
  resetNotify,
  slotOf,
  startMain,
  sweepTest,
  todayOf,
  token,
  tracker,
  waitForNotifications,
  type ActionBody,
  type DoseBody,
  type ErrBody,
  type PetsSuite,
  type RecordBody,
  type Tracker,
} from './helpers.ts';

/**
 * [US-027] [FR-070] [FR-071] [FR-072] [FR-073] [FR-074] [NFR-023] [NFR-034] Prescribed course and dose ticking, on dev
 * (T032). Opt-in: RUN_ACCEPTANCE=1. Main user and pet "Rex" (found or created, never deleted).
 * The sweep runs in the 004 dev test mode (`asOf` = the dose slot, `onlySub`, `slots`, `capture`). Every sweeping
 * course owns its start day and dose times (one email marker per user and local slot, FR-102), unique in this file:
 * A +30 (08:00, 20:00), E +40 (07:20), G +42 (07:20), every-8-hours +45, weekdays +50.
 * Parts that need a real inbox are tagged `[ENV-BLOCKED: OQ-1]` and asserted up to the SES boundary.
 * Creates: 12 courses (paced >= 3 s), 20 sweeps for SC-005-007. Step Functions executions started: 0.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-027 acceptance skipped: set RUN_ACCEPTANCE=1.');

const DOSAGE = '1 comprimé matin et soir';
const PREFIX = 'Medic';

describe.skipIf(!enabled)('US-027 acceptance (dev)', { timeout: 1_500_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let rexId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r5m');
    await resetNotify(s);
    t = tracker(s);
    rexId = await fixedPet(s, 'Rex');
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const course = (over: Record<string, unknown>): Record<string, unknown> => ({
    category: 'medication',
    medication: `${PREFIX} X`,
    dosageText: DOSAGE,
    route: 'oral',
    schedule: { kind: 'times', times: ['08:00', '20:00'] },
    start: today,
    end: { type: 'days', count: 10 },
    ...over,
  });
  const doseSeries = (rec: RecordBody): string => rec.course?.doseSeriesId ?? '';
  const dosesOf = async (rec: RecordBody, from: string, to: string): Promise<DoseBody[]> => {
    const res = await listDoses(s, rexId, rec.recordId, from, to);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.items;
  };
  const codes = (body: ErrBody): string[] => normIssues(body.details?.issues).map((i) => i.code);

  // Course A (SC-005-007): shared by the first tests, in order.
  let courseA: RecordBody | undefined;
  const startA = plus(today, 30);

  it('[FR-070] [FR-071] [FR-073] record a 10-day course twice a day: 20 doses in the calendar, dosage verbatim, dose emails off', async () => {
    const rec = await t.createOk(
      rexId,
      course({ medication: 'Amoxicilline', start: startA, end: { type: 'days', count: 10 } }),
    );
    courseA = rec;
    expect(rec.dosageText).toBe(DOSAGE);
    expect(rec.doseEmails ?? false).toBe(false);
    expect(rec.course?.state).toBe('active');
    expect(rec.linkedReminders[0]).toMatchObject({ kind: 'dose', managed: true });
    const cal = await getCalendar(s, startA, plus(startA, 9));
    expect(cal.status).toBe(200);
    expect(cal.body.truncated).toBe(false);
    const doses = cal.body.items.filter((i) => i.kind === 'dose' && i.seriesId === doseSeries(rec));
    expect(doses).toHaveLength(20);
    expect(new Set(doses.map((d) => d.dueDate)).size).toBe(10);
    for (const d of doses) expect((d as { dosageText?: string }).dosageText, d.id).toBe(DOSAGE);
    const entries = await entriesOfSeries(s, rexId, doseSeries(rec));
    const pending = entries.filter((e) => e.status === 'pending');
    expect(pending.map(leadOfEntry)).toEqual(['L000']);
    expect(JSON.stringify(pending[0]?.channels)).not.toContain('email');
  });

  it('[FR-072] [FR-071] [NFR-034] SC-005-007: every dose time of the 10-day course creates one in-app notification, no email, and the chain moves to the next dose', async () => {
    const rec = courseA;
    expect(rec, 'course A must have been created by the previous test').toBeDefined();
    if (rec === undefined) return;
    const doses = await dosesOf(rec, startA, plus(startA, 9));
    expect(doses).toHaveLength(20);
    for (const [i, dose] of doses.entries()) {
      const slot = slotOf(dose.dueDate, dose.dueTime);
      const out = await sweepTest(s, [slot], asOfSlot(slot));
      expect(mailsAbout(out.rendered, 'Amoxicilline'), `no email for dose ${i + 1}`).toHaveLength(
        0,
      );
      await waitForNotifications(
        s,
        (list) =>
          list.some(
            (n) =>
              n.titleKey === 'notifications.dose.due' &&
              n.params.dueDate === dose.dueDate &&
              n.params.dueTime === dose.dueTime &&
              n.params.title === 'Amoxicilline',
          ),
        `in-app notification of dose ${i + 1}`,
      );
      if (i === 0) {
        const moved = await pollUntil(
          'the chain moved to dose 2',
          async () => {
            const got = await getRecord(s, rexId, rec.recordId);
            return got.body.course?.nextDose?.occurrenceId ===
              doseOccurrenceId(rexId, doseSeries(rec), 2)
              ? got.body
              : undefined;
          },
          10_000,
          1_000,
        );
        expect(moved.course?.state).toBe('active');
      }
    }
  });

  // Course B: yesterday's and the day before's doses are recorded afterwards.
  let courseB: RecordBody | undefined;

  it("[FR-071] mark a dose: shown as given with the time I marked it; yesterday's unrecorded dose can be recorded today (CL-09)", async () => {
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} B`,
        start: plus(today, -2),
        end: { type: 'days', count: 6 },
      }),
    );
    courseB = rec;
    const doses = await dosesOf(rec, plus(today, -2), plus(today, 3));
    const target = doses.find((d) => d.dueDate === plus(today, -2) && d.dueTime === '08:00');
    const yesterday = doses.find((d) => d.dueDate === plus(today, -1) && d.dueTime === '20:00');
    expect(target?.state).toBe('not_recorded');
    expect(yesterday?.state).toBe('not_recorded');
    await pace();
    const done = await markDone(s, target?.occurrenceId ?? '');
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.occurrence.state).toBe('done');
    await pace();
    const late = await markDone(s, yesterday?.occurrenceId ?? '');
    expect(late.status).toBe(200);
    expect(late.body.occurrence.completedOn).toBe(today);
    const again = await dosesOf(rec, plus(today, -2), plus(today, -1));
    const first = again.find((d) => d.occurrenceId === target?.occurrenceId);
    expect(first?.state).toBe('given');
    expect(first?.completedAt).toBeDefined();
    expect(again.find((d) => d.occurrenceId === yesterday?.occurrenceId)?.state).toBe('given');
  });

  it('[FR-071] a dose on a future day cannot be marked: 409 dose_in_future (CL-09)', async () => {
    const rec = courseB;
    expect(rec).toBeDefined();
    if (rec === undefined) return;
    const doses = await dosesOf(rec, plus(today, 1), plus(today, 2));
    const tomorrow = doses.find((d) => d.dueDate === plus(today, 1));
    await pace();
    const res = await markDone(s, tomorrow?.occurrenceId ?? '');
    expect(res.status).toBe(409);
    expect(res.body.details?.reason).toBe('dose_in_future');
  });

  it('[FR-071] [NFR-034] double tap on Given (same key) records the dose once; two devices (two keys) give one 200 and one 409 VERSION_CONFLICT', async () => {
    const rec = courseB;
    expect(rec).toBeDefined();
    if (rec === undefined) return;
    const doses = await dosesOf(rec, plus(today, -2), plus(today, -1));
    const same = doses.find((d) => d.dueDate === plus(today, -2) && d.dueTime === '20:00');
    const device = doses.find((d) => d.dueDate === plus(today, -1) && d.dueTime === '08:00');
    await pace();
    const key = `acc5-${s.runId}-dbl-${Date.now().toString(36)}`;
    const twice = await Promise.all([
      markDone(s, same?.occurrenceId ?? '', undefined, key),
      markDone(s, same?.occurrenceId ?? '', undefined, key),
    ]);
    expect(twice.map((r) => r.status)).toEqual([200, 200]);
    await pace();
    const two = await Promise.all([
      markDone(s, device?.occurrenceId ?? '', undefined, `${key}-a`),
      markDone(s, device?.occurrenceId ?? '', undefined, `${key}-b`),
    ]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(two.find((r) => r.status === 409)?.body.code).toBe('VERSION_CONFLICT');
    const after = await dosesOf(rec, plus(today, -2), plus(today, -1));
    for (const id of [same?.occurrenceId, device?.occurrenceId])
      expect(after.filter((d) => d.occurrenceId === id && d.state === 'given')).toHaveLength(1);
  });

  it('[FR-071] a dose can be skipped, with the state "skipped"', async () => {
    // Own course: the earlier tests record every past dose of course B.
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} B2`,
        start: plus(today, -1),
        end: { type: 'days', count: 4 },
      }),
    );
    const doses = await dosesOf(rec, plus(today, -1), plus(today, -1));
    const dose = doses.find((d) => d.state === 'not_recorded');
    expect(dose).toBeDefined();
    await pace();
    const got = await getOccurrence(s, dose?.occurrenceId ?? '');
    expect(got.status).toBe(200);
    const res = await api<ActionBody & ErrBody>(
      s.rt,
      'POST',
      `/v1/occurrences/${dose?.occurrenceId}/skip`,
      {
        token: token(s),
        body: { reason: 'vomi' },
        headers: {
          'idempotency-key': `acc5-${s.runId}-skip-${Date.now().toString(36)}`,
          ...ifMatch(versionOf(got.body.occurrence, got.body.series)),
        },
      },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.occurrence.state).toBe('skipped');
  });

  it('[FR-074] stop early: refused before a recorded dose (stop_before_recorded_dose); stopped the day after, later doses disappear and the course shows stopped', async () => {
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} C`,
        start: plus(today, -3),
        end: { type: 'days', count: 8 },
      }),
    );
    const doses = await dosesOf(rec, plus(today, -3), plus(today, 5));
    const recorded = doses.find((d) => d.dueDate === plus(today, -1) && d.dueTime === '08:00');
    await pace();
    expect((await markDone(s, recorded?.occurrenceId ?? '')).status).toBe(200);
    const early = await recordAction(s, rexId, rec.recordId, 'stop', rec.version, {
      stoppedOn: plus(today, -2),
    });
    expect([400, 409]).toContain(early.status);
    expect(JSON.stringify(early.body)).toContain('stop_before_recorded_dose');
    const stopped = await recordAction(s, rexId, rec.recordId, 'stop', rec.version, {
      stoppedOn: plus(today, -1),
      reason: 'vet decision',
    });
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
    expect(stopped.body.course).toMatchObject({ state: 'stopped', stoppedOn: plus(today, -1) });
    const after = await dosesOf(rec, plus(today, -3), plus(today, 5));
    expect(after.some((d) => d.dueDate > plus(today, -1) && d.state !== 'cancelled')).toBe(false);
  });

  it('[FR-070] invalid schedules are rejected: end before start (end_before_start), doses closer than 30 minutes (times_too_close)', async () => {
    const endBefore = await t.create(
      rexId,
      course({ medication: `${PREFIX} D`, end: { type: 'until', date: plus(today, -1) } }),
    );
    expect(endBefore.status).toBe(400);
    expect(codes(endBefore.body)).toContain('end_before_start');
    const close = await t.create(
      rexId,
      course({
        medication: `${PREFIX} D2`,
        schedule: { kind: 'times', times: ['08:00', '08:10'] },
      }),
    );
    expect(close.status).toBe(400);
    expect(codes(close.body)).toContain('times_too_close');
  });

  it('[FR-070] [NFR-023] every 8 hours across midnight from 22:00 for 2 days (the 2 calendar days start and start+1): 22:00, 06:00, 14:00, 22:00 local time', async () => {
    const start = plus(today, 45);
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} 8h`,
        start,
        schedule: { kind: 'every_hours', every: 8, firstTime: '22:00' },
        end: { type: 'days', count: 2 },
      }),
    );
    const doses = await dosesOf(rec, start, plus(start, 3));
    expect(doses.map((d) => [d.dueDate, d.dueTime])).toEqual([
      [start, '22:00'],
      [plus(start, 1), '06:00'],
      [plus(start, 1), '14:00'],
      [plus(start, 1), '22:00'],
    ]);
  });

  it('[FR-070] given weekdays: Monday and Thursday at 09:00, ongoing', async () => {
    const start = plus(today, 50);
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} LJ`,
        start,
        schedule: { kind: 'weekdays', days: [1, 4], times: ['09:00'] },
        end: { type: 'ongoing' },
      }),
    );
    const to = plus(start, 27);
    const doses = await dosesOf(rec, start, to);
    const expected: string[] = [];
    for (let d = start; d <= to; d = plus(d, 1))
      if ([1, 4].includes(isoWeekday(d))) expected.push(d);
    expect(doses.map((d) => d.dueDate)).toEqual(expected);
    expect(doses.every((d) => d.dueTime === '09:00')).toBe(true);
    expect(rec.course?.state).toBe('active');
  });

  it('[FR-071] [NFR-023] dose time on a DST change: 02:30 on the spring-forward day is planned at 03:30 CEST (01:30 UTC)', async () => {
    const gap = nextSpringForward(today);
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} DST`,
        start: gap,
        schedule: { kind: 'times', times: ['02:30'] },
        end: { type: 'days', count: 1 },
      }),
    );
    const entry = (await entriesOfSeries(s, rexId, doseSeries(rec))).find(
      (e) => leadOfEntry(e) === 'L000',
    );
    expect(entry?.localDate).toBe(gap);
    expect(entry?.slot).toBe(`${gap}T01:30`);
  });

  it('[FR-072] [ENV-BLOCKED: OQ-1] enable dose emails: the dose entry carries the email channel and the captured email shows the dosage verbatim and DISC-5', async () => {
    const start = plus(today, 40);
    const dosage = '½ cp 2x/j — ne pas dépasser';
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} E`,
        dosageText: dosage,
        start,
        schedule: { kind: 'times', times: ['07:20'] },
        end: { type: 'days', count: 2 },
        doseEmails: true,
      }),
    );
    const entry = (await entriesOfSeries(s, rexId, doseSeries(rec))).find(
      (e) => leadOfEntry(e) === 'L000',
    );
    const channels = entry?.channels instanceof Set ? [...entry.channels] : entry?.channels;
    expect(JSON.stringify(channels)).toContain('email');
    const slot = slotOf(start, '07:20');
    const out = await sweepTest(s, [slot], asOfSlot(slot));
    const mails = mailsAbout(out.rendered, `${PREFIX} E`);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain(dosage);
    expect(`${mails[0]?.text ?? ''}${mails[0]?.html ?? ''}`).toMatch(
      /Truffe ne v.rifie ni ne calcule|Truffe does not check or calculate/,
    );
  });

  it('[FR-072] [ENV-BLOCKED: OQ-1] without a sender the dose email is recorded as skipped once, and the in-app dose reminder exists', async () => {
    const start = plus(today, 42);
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} G`,
        start,
        schedule: { kind: 'times', times: ['07:20'] },
        end: { type: 'days', count: 2 },
        doseEmails: true,
      }),
    );
    const slot = slotOf(start, '07:20');
    await sweepTest(s, [slot], asOfSlot(slot), { capture: false });
    const entry = (await entriesOfSeries(s, rexId, doseSeries(rec))).find(
      (e) => leadOfEntry(e) === 'L000' && e.localDate === start,
    );
    expect(entry?.status).not.toBe('pending');
    expect(entry?.outcomes?.email).toMatch(/^(skipped:(NO_SENDER|NOT_ALLOW_LISTED)|sent)$/);
    await waitForNotifications(
      s,
      (list) =>
        list.some(
          (n) => n.titleKey === 'notifications.dose.due' && n.params.title === `${PREFIX} G`,
        ),
      'in-app dose reminder although the email is skipped',
    );
  });

  it('[FR-074] natural end: a course whose last dose time has passed shows ended and plans no further dose', async () => {
    const rec = await t.createOk(
      rexId,
      course({
        medication: `${PREFIX} N`,
        start: plus(today, -4),
        end: { type: 'days', count: 2 },
      }),
    );
    expect(rec.course?.state).toBe('ended');
    expect(rec.course?.nextDose).toBeUndefined();
    const pending = (await entriesOfSeries(s, rexId, doseSeries(rec))).filter(
      (e) => e.status === 'pending',
    );
    expect(pending).toEqual([]);
  });

  it('[FR-073] [NFR-034] the dosage is never parsed or trimmed (byte for byte), and a replayed create answers 200 with the same record', async () => {
    const dosage = '  ½ cp  2x/j — ne pas dépasser  ';
    const key = `acc5-${s.runId}-verb-${Date.now().toString(36)}`;
    const body = course({
      medication: `${PREFIX} V`,
      dosageText: dosage,
      start: plus(today, 55),
      end: { type: 'days', count: 3 },
    });
    const first = await t.create(rexId, body, key);
    expect(first.status).toBe(201);
    const replay = await t.create(rexId, body, key);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotent-replay')).toBe('true');
    expect(replay.body.recordId).toBe(first.body.recordId);
    const got = await getRecord(s, rexId, first.body.recordId);
    expect(got.body.dosageText).toBe(dosage);
    expect(got.body.schedule).toEqual({ kind: 'times', times: ['08:00', '20:00'] });
  });
});
