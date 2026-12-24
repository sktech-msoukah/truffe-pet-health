import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  asOfSlot,
  cleanupMain,
  listNotifications,
  mustCreate,
  newPet,
  plus,
  pollUntil,
  resetNotify,
  setNotify,
  slotOf,
  startMain,
  sweepTest,
  todayOf,
  token,
  unreadCount,
  waitForNotifications,
  type ErrBody,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-036] [FR-100] [FR-101] [FR-053] Notification centre on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * Notifications are produced by the sweep in dev test mode. "No notifications yet" is an empty state of the page (T035):
 * the shared user already holds notifications by now, so it is not asserted here. Security-event notifications
 * (password, email, MFA, sign-out-all) would revoke the shared user's sessions: covered by the unit tests of
 * notifications/security.ts. Creates: 4 reminders, 1 pet. One export request (limit 1 per 24 h per user).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-036 acceptance skipped: set RUN_ACCEPTANCE=1.');

const EXPORT_NOTIFICATION_TIMEOUT_MS = 5 * 60_000;

describe.skipIf(!enabled)('US-036 acceptance (dev)', { timeout: 420_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  const today = todayOf();
  const due = plus(today, 2);

  beforeAll(async () => {
    s = await startMain('r36');
    await resetNotify(s);
    rexId = await newPet(s, 'Rex', 'dog');
  });
  afterAll(async () => cleanupMain(s));

  it('[FR-100] notification centre: 3 new notifications raise the counter by 3, mark all read clears it', async () => {
    const before = await unreadCount(s);
    for (const title of ['Bell A', 'Bell B', 'Bell C'])
      await mustCreate(s, { petId: rexId, title, dueDate: due, leadDays: [0] });
    const slot = slotOf(due, '09:00');
    const out = await sweepTest(s, [slot], asOfSlot(slot));
    expect(out.groups).toBe(1);
    await pollUntil(
      'counter +3',
      async () => ((await unreadCount(s)) >= before + 3 ? true : undefined),
      10_000,
      1_000,
    );
    const page = await listNotifications(s, 10);
    expect(page.status).toBe(200);
    expect(page.body.unread).toBeGreaterThanOrEqual(3);
    const bell = page.body.items.filter((n) => typeof n.params.title === 'string');
    expect(bell.length).toBeGreaterThanOrEqual(3);
    const read = await api<{ unread: number }>(s.rt, 'POST', '/v1/notifications/read', {
      token: token(s),
      body: { all: true },
    });
    expect(read.status).toBe(200);
    expect(read.body.unread).toBe(0);
    expect(await unreadCount(s)).toBe(0);
  });

  it('[FR-100] mark some read by id; unknown ids are ignored and a malformed id is 400', async () => {
    const items = (await listNotifications(s, 5)).body.items;
    const ids = items.slice(0, 1).map((n) => n.notificationId);
    const ok = await api(s.rt, 'POST', '/v1/notifications/read', {
      token: token(s),
      body: { ids: [...ids, '0'.repeat(26)] },
    });
    expect(ok.status).toBe(200);
    const bad = await api<ErrBody>(s.rt, 'POST', '/v1/notifications/read', {
      token: token(s),
      body: { ids: ['not-an-id'] },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
  });

  it('[FR-100] pagination: limit 1 returns a signed cursor, a tampered cursor is 400 INVALID_CURSOR', async () => {
    const first = await api<{ nextCursor?: string | null }>(
      s.rt,
      'GET',
      '/v1/notifications?limit=1',
      { token: token(s) },
    );
    expect(first.status).toBe(200);
    expect(typeof first.body.nextCursor).toBe('string');
    const tampered = await api<ErrBody>(
      s.rt,
      'GET',
      `/v1/notifications?limit=1&cursor=${encodeURIComponent(`${first.body.nextCursor ?? ''}x`)}`,
      { token: token(s) },
    );
    expect(tampered.status).toBe(400);
    expect(tampered.body.code).toBe('INVALID_CURSOR');
  });

  it('[FR-100] [FR-101] in-app even without email: with email reminders off the notification still appears', async () => {
    await setNotify(s, { emailReminders: false });
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'In-app only',
      dueDate: plus(today, 3),
      leadDays: [0],
    });
    const occId = created.current?.occurrenceId ?? '';
    const slot = slotOf(plus(today, 3), '09:00');
    const out = await sweepTest(s, [slot], asOfSlot(slot));
    expect(out.rendered).toHaveLength(0);
    const items = await waitForNotifications(
      s,
      (list) => list.some((n) => n.params.occurrenceId === occId),
      'in-app notification without email',
    );
    expect(items.find((n) => n.params.occurrenceId === occId)?.type).toBe('reminder');
    await setNotify(s, { emailReminders: true });
  });

  it('[FR-100] export ready appears in the centre and raises the counter (CL-17)', async () => {
    const res = await api(s.rt, 'POST', '/v1/me/exports', { token: token(s) });
    expect([202, 200]).toContain(res.status);
    const items = await pollUntil(
      'export_ready notification',
      async () => {
        const list = await listNotifications(s);
        return list.body.items.some((n) => n.type === 'export_ready') ? list.body.items : undefined;
      },
      EXPORT_NOTIFICATION_TIMEOUT_MS,
      10_000,
    );
    expect(items.find((n) => n.type === 'export_ready')?.read).toBe(false);
  });
});
