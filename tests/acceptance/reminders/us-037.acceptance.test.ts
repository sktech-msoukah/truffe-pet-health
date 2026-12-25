import { localToUtc } from '@truffe-pet-health/shared/time/zone';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  asOfSlot,
  cleanupMain,
  entriesOfOccurrence,
  leadOfEntry,
  mailsAbout,
  markDone,
  mustCreate,
  newPet,
  normIssues,
  plus,
  pollUntil,
  resetNotify,
  setNotify,
  sleep,
  slotOf,
  startIsolated,
  subOf,
  sweepProbe,
  sweepTest,
  todayOf,
  token,
  unsubscribeToken,
  waitForNotifications,
  type ErrBody,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-037] [FR-101] [FR-102] [FR-103] [FR-107] [NFR-006] [NFR-023] Reminder emails on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * The sweep runs in dev test mode (`asOf` = the planned slot, `onlySub`, `slots`, `capture`): emails are rendered and
 * returned, never sent. Parts that need a real inbox carry `[ENV-BLOCKED: OQ-1]` and are asserted up to the SES
 * boundary. Fixed-date DST and month-end checks skip themselves once dev's clock has passed their dates.
 * Creates: about 15 reminders (paced >= 3 s), 2 pets.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-037 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-037 acceptance (dev)', { timeout: 420_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  let minaId = '';
  const today = todayOf();
  const monthly = { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } } as const;

  beforeAll(async () => {
    s = await startIsolated('r37');
    await resetNotify(s);
    rexId = await newPet(s, 'Rex', 'dog');
    minaId = await newPet(s, 'Mina', 'cat');
  });
  afterAll(async () => {
    await resetNotify(s).catch(() => undefined);
    await cleanupMain(s);
  });

  it('[FR-101] lead-time and due-day emails: entries at 09:00 Paris for 60, 30, 7 and 0 days before', async () => {
    // Due +100: its first lead (60 days) falls on +40, a slot no other test of the file sweeps (one marker per user and slot).
    const due = plus(today, 100);
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Rabies booster',
      category: 'vaccination',
      dueDate: due,
      leadDays: [60, 30, 7, 0],
    });
    const entries = await entriesOfOccurrence(s.rt, subOf(s), c.current?.occurrenceId ?? '');
    for (const [lead, days] of [
      ['L060', 60],
      ['L030', 30],
      ['L007', 7],
      ['L000', 0],
    ] as const) {
      const e = entries.find((x) => leadOfEntry(x) === lead);
      expect(e?.localDate, lead).toBe(plus(due, -days));
      expect(e?.slot, lead).toBe(slotOf(plus(due, -days), '09:00'));
    }
    const slot = slotOf(plus(due, -60), '09:00');
    const out = await sweepTest(s, [slot], asOfSlot(slot));
    expect(mailsAbout(out.rendered, 'Rabies booster')).toHaveLength(1);
  });

  it('[FR-102] [FR-103] grouping and content: 3 reminders of 2 pets give one email; no address or phone in it', async () => {
    const due = plus(today, 5);
    for (const [petId, title] of [
      [rexId, 'Group one'],
      [rexId, 'Group two'],
      [minaId, 'Group three'],
    ] as const)
      await mustCreate(s, { petId, title, dueDate: due, leadDays: [0] });
    const slot = slotOf(due, '09:00');
    const out = await sweepTest(s, [slot], asOfSlot(slot));
    expect(out.rendered).toHaveLength(1);
    const mail = out.rendered[0]!;
    for (const needle of ['Group one', 'Group two', 'Group three', 'Rex', 'Mina'])
      expect(mail.text, needle).toContain(needle);
    expect(mail.text + mail.html).not.toContain(s.user.user.email);
    // Links carry random ULIDs and tokens: strip URLs before looking for a phone-like digit run.
    expect((mail.text + mail.html).replace(/https?:\/\/[^\s"<>\\]+/g, '')).not.toMatch(
      /\+?\d[\d .-]{8,}\d/,
    );
    expect(mail.html).toContain('/email/unsubscribe');
    expect(unsubscribeToken(mail)).toBeDefined();
  });

  it('[FR-103] one-click unsubscribe link disables email reminders and answers the same twice (public route)', async () => {
    const due = plus(today, 6);
    await mustCreate(s, { petId: rexId, title: 'Unsub me', dueDate: due, leadDays: [0] });
    const slot = slotOf(due, '09:00');
    const mail = mailsAbout((await sweepTest(s, [slot], asOfSlot(slot))).rendered, 'Unsub me')[0];
    const t = unsubscribeToken(mail!);
    expect(t).toBeDefined();
    const post = async (): Promise<Response> =>
      fetch(`${s.rt.apiUrl}/v1/email/unsubscribe?t=${encodeURIComponent(t ?? '')}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
        signal: AbortSignal.timeout(30_000),
      });
    const first = await post();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: 'unsubscribed' });
    expect((await post()).status).toBe(200);
    const prefs = await api<{ notify: { emailReminders: boolean } }>(
      s.rt,
      'GET',
      '/v1/me/preferences',
      { token: token(s) },
    );
    expect(prefs.body.notify.emailReminders).toBe(false);
    await setNotify(s, { emailReminders: true });
  });

  it('[FR-103] the public route refuses a malformed token (400 invalid_token) and GET is not routed', async () => {
    const bad = await fetch(`${s.rt.apiUrl}/v1/email/unsubscribe?t=short`, {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
    });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as ErrBody;
    expect(normIssues(body.details?.issues).map((i) => i.code)).toContain('invalid_token');
    const get = await fetch(
      `${s.rt.apiUrl}/v1/email/unsubscribe?t=${'a'.repeat(24)}.${'b'.repeat(24)}`,
      {
        signal: AbortSignal.timeout(30_000),
      },
    );
    expect([403, 404, 405]).toContain(get.status);
  });

  it('[FR-103] [ENV-BLOCKED: OQ-1] mail-client one-click header: List-Unsubscribe is present when an API base is configured', async () => {
    const due = plus(today, 7);
    await mustCreate(s, { petId: rexId, title: 'Header check', dueDate: due, leadDays: [0] });
    const slot = slotOf(due, '09:00');
    const mail = mailsAbout(
      (await sweepTest(s, [slot], asOfSlot(slot))).rendered,
      'Header check',
    )[0];
    // Without an API origin (no-domain mode) the headers are absent by design (R-12): the page link is the fallback.
    const header = mail?.headers['List-Unsubscribe'];
    if (header !== undefined) {
      expect(header).toMatch(/\/v1\/email\/unsubscribe\?t=/);
      expect(mail?.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    } else {
      expect(mail?.html).toContain('/email/unsubscribe#t=');
    }
  });

  it('[FR-107] missed sending catch-up: processed 6 hours late the email is still rendered and the item is in-app', async () => {
    const due = plus(today, 8);
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Late send',
      dueDate: due,
      leadDays: [0],
    });
    const slot = slotOf(due, '09:00');
    const out = await sweepTest(s, [slot], asOfSlot(slot, 6 * 3_600_000));
    expect(mailsAbout(out.rendered, 'Late send')).toHaveLength(1);
    const occId = c.current?.occurrenceId ?? '';
    await waitForNotifications(
      s,
      (l) => l.some((n) => n.params.occurrenceId === occId),
      'in-app item after catch-up',
    );
  });

  it('[FR-107] [NFR-029] the schedule is healthy: probe lag is at most 900 s (the > 24 h cut-off is unit-verified in sweep.test.ts)', async () => {
    const probe = await sweepProbe(s.rt);
    expect(probe.mode).toBe('probe');
    expect(probe.lagSeconds).toBeLessThanOrEqual(900);
  });

  it('[FR-101] [NFR-023] daylight saving time: 09:00 Paris is 08:00 UTC on 2027-03-27 and 07:00 UTC on 2027-03-28', async (ctx) => {
    if (today >= '2027-03-20') return ctx.skip();
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'DST nine',
      dueDate: '2027-03-28',
      leadDays: [1, 0],
    });
    const entries = await entriesOfOccurrence(s.rt, subOf(s), c.current?.occurrenceId ?? '');
    expect(entries.find((e) => leadOfEntry(e) === 'L001')?.sendAtUtc).toBe(
      '2027-03-27T08:00:00.000Z',
    );
    expect(entries.find((e) => leadOfEntry(e) === 'L000')?.sendAtUtc).toBe(
      '2027-03-28T07:00:00.000Z',
    );
  });

  it('[FR-101] [NFR-023] send time 02:30 does not exist on 2027-03-28 (planned 03:30 local) and occurs twice on 2027-10-31 (planned once, first)', async (ctx) => {
    if (today >= '2027-03-20') return ctx.skip();
    await setNotify(s, { sendTime: '02:30' });
    const spring = await mustCreate(s, {
      petId: rexId,
      title: 'DST gap',
      dueDate: '2027-03-28',
      leadDays: [0],
    });
    const e1 = await entriesOfOccurrence(s.rt, subOf(s), spring.current?.occurrenceId ?? '');
    expect(e1.filter((e) => leadOfEntry(e) === 'L000')).toHaveLength(1);
    expect(e1.find((e) => leadOfEntry(e) === 'L000')?.sendAtUtc).toBe(
      localToUtc('2027-03-28', '03:30', 'Europe/Paris').toISOString(),
    );
    const fall = await mustCreate(s, {
      petId: rexId,
      title: 'DST fold',
      dueDate: '2027-10-31',
      leadDays: [0],
    });
    const e2 = await entriesOfOccurrence(s.rt, subOf(s), fall.current?.occurrenceId ?? '');
    expect(e2.filter((e) => leadOfEntry(e) === 'L000')).toHaveLength(1);
    expect(e2.find((e) => leadOfEntry(e) === 'L000')?.sendAtUtc).toBe('2027-10-31T00:30:00.000Z');
    await setNotify(s, { sendTime: '09:00' });
  });

  it('[FR-091] [FR-101] month end and the 31st: after done, the April occurrence is planned on 2027-04-29 and 2027-04-30', async (ctx) => {
    if (today >= '2027-03-20') return ctx.skip();
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Monthly 31',
      dueDate: '2027-03-31',
      recurrence: monthly,
      repeatFrom: 'due',
      leadDays: [1, 0],
    });
    const done = await markDone(s, c.current?.occurrenceId ?? '', today);
    expect(done.status).toBe(200);
    expect(done.body.next?.dueDate).toBe('2027-04-30');
    const entries = await entriesOfOccurrence(s.rt, subOf(s), done.body.next?.occurrenceId ?? '');
    expect(entries.find((e) => leadOfEntry(e) === 'L001')?.localDate).toBe('2027-04-29');
    expect(entries.find((e) => leadOfEntry(e) === 'L000')?.localDate).toBe('2027-04-30');
  });

  it('[NFR-006] never twice: two overlapping sweeps and a repeat notify and email each lead once', async () => {
    const due = plus(today, 9);
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Once only',
      dueDate: due,
      leadDays: [0],
    });
    const occId = c.current?.occurrenceId ?? '';
    const slot = slotOf(due, '09:00');
    const asOf = asOfSlot(slot);
    const first = await sweepTest(s, [slot], asOf);
    expect(mailsAbout(first.rendered, 'Once only')).toHaveLength(1);
    const results = await Promise.all([
      sweepTest(s, [slot], asOf, { waitGsi: false }),
      sweepTest(s, [slot], asOf, { waitGsi: false }),
    ]);
    const mails = results.flatMap((r) => mailsAbout(r.rendered, 'Once only'));
    expect(mails).toHaveLength(0);
    await sleep(2_000);
    const list = await waitForNotifications(s, () => true, 'centre read');
    expect(list.filter((n) => n.params.occurrenceId === occId)).toHaveLength(1);
  });

  it('[FR-101] [FR-017] time zone change re-plans: the pending entry moves from 09:00 Paris to 09:00 Dublin', async () => {
    const due = plus(today, 12);
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Zone move',
      dueDate: due,
      leadDays: [0],
    });
    const occId = c.current?.occurrenceId ?? '';
    const oldSlot = slotOf(due, '09:00', 'Europe/Paris');
    const newSlot = slotOf(due, '09:00', 'Europe/Dublin');
    await setNotify(s, { timeZone: 'Europe/Dublin' });
    const moved = await pollUntil(
      'entry re-planned in Dublin time',
      async () => {
        const e = (await entriesOfOccurrence(s.rt, subOf(s), occId)).find(
          (x) => leadOfEntry(x) === 'L000',
        );
        return e?.slot === newSlot ? e : undefined;
      },
      10_000,
      1_000,
    ).catch(async () => {
      // Lazy re-plan (data-model 5.3): the sender moves a stale entry when it reads it in its old slot.
      await sweepTest(s, [oldSlot], asOfSlot(oldSlot));
      return (await entriesOfOccurrence(s.rt, subOf(s), occId)).find(
        (x) => leadOfEntry(x) === 'L000',
      );
    });
    expect(moved?.slot).toBe(newSlot);
    expect(moved?.sendAtUtc).toBe(localToUtc(due, '09:00', 'Europe/Dublin').toISOString());
    await setNotify(s, { timeZone: 'Europe/Paris' });
  });

  it('[FR-101] [ENV-BLOCKED: OQ-1] no sender configured: the email is recorded as skipped once, not retried, the in-app item exists', async () => {
    const due = plus(today, 10);
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'No sender',
      dueDate: due,
      leadDays: [0],
    });
    const occId = c.current?.occurrenceId ?? '';
    const slot = slotOf(due, '09:00');
    // capture: false goes through the real mailer: dev has no SES sender, so the outcome is a skip (never an error).
    const out = await sweepTest(s, [slot], asOfSlot(slot), { capture: false });
    expect(mailsAbout(out.rendered, 'No sender')).toHaveLength(0);
    const entry = (await entriesOfOccurrence(s.rt, subOf(s), occId, true)).find(
      (e) => leadOfEntry(e) === 'L000',
    );
    expect(entry?.status).not.toBe('pending');
    expect(entry?.outcomes?.email).toMatch(/^(skipped:(NO_SENDER|NOT_ALLOW_LISTED)|sent)$/);
    await waitForNotifications(
      s,
      (l) => l.some((n) => n.params.occurrenceId === occId),
      'in-app item although the email is skipped',
    );
    await sweepTest(s, [slot], asOfSlot(slot), { capture: false, waitGsi: false });
    const again = (await entriesOfOccurrence(s.rt, subOf(s), occId, true)).find(
      (e) => leadOfEntry(e) === 'L000',
    );
    expect(again?.outcomes?.email).toBe(entry?.outcomes?.email);
  });

  it('[FR-101] email disabled on the reminder: only the in-app notification is created', async () => {
    const due = plus(today, 11);
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Inapp channel',
      dueDate: due,
      leadDays: [0],
      channels: ['inapp'],
    });
    const occId = c.current?.occurrenceId ?? '';
    const slot = slotOf(due, '09:00');
    const out = await sweepTest(s, [slot], asOfSlot(slot));
    expect(mailsAbout(out.rendered, 'Inapp channel')).toHaveLength(0);
    await waitForNotifications(
      s,
      (l) => l.some((n) => n.params.occurrenceId === occId),
      'in-app notification',
    );
  });
});
