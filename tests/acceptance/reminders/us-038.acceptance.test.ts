import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  asOfSlot,
  cleanupMain,
  entriesOf,
  mailsAbout,
  mustCreate,
  newPet,
  plus,
  pollUntil,
  resetNotify,
  setNotify,
  startMain,
  subOf,
  sweepTest,
  type EntryItem,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-038] [FR-104] [FR-102] Monday digest on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * The digest entry `NE#DIGEST#<monday>` sits at Monday's send time; the sweep runs in dev test mode with `asOf` = that
 * slot. After a digest is processed the next Monday's entry is put, so the tests walk three consecutive Mondays in
 * order: (1) nothing to report, (2) digest sent, (3) digest and a reminder in the same email, then (4) disabled.
 * Creates: 3 reminders (paced >= 3 s), 1 pet.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-038 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-038 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let rexId = '';

  beforeAll(async () => {
    s = await startMain('r38');
    await resetNotify(s);
    rexId = await newPet(s, 'Rex', 'dog');
  });
  afterAll(async () => {
    await resetNotify(s).catch(() => undefined);
    await cleanupMain(s);
  });

  const pendingDigest = async (): Promise<EntryItem | undefined> =>
    (await entriesOf(s.rt, subOf(s)))
      .filter((e) => e.SK.startsWith('NE#DIGEST#') && e.status === 'pending')
      .sort((a, b) => a.SK.localeCompare(b.SK))[0];
  const waitPendingDigest = (after?: string) =>
    pollUntil(
      'pending digest entry',
      async () => {
        const e = await pendingDigest();
        return e !== undefined && (after === undefined || e.SK > after) ? e : undefined;
      },
      10_000,
      1_000,
    );
  const mondayOf = (e: EntryItem): string => e.SK.slice('NE#DIGEST#'.length);
  const digestMails = async (e: EntryItem) =>
    (await sweepTest(s, [e.slot ?? ''], asOfSlot(e.slot ?? ''))).rendered;

  it('[FR-104] nothing to report: no digest email is sent when nothing is overdue or due within 7 days', async () => {
    await setNotify(s, { weeklyDigest: true });
    const entry = await waitPendingDigest();
    expect(entry.localTime ?? '09:00').toBe('09:00');
    expect(await digestMails(entry)).toHaveLength(0);
    await waitPendingDigest(entry.SK);
  });

  it('[FR-104] digest sent: overdue items and items due within 7 days appear in one email on Monday', async () => {
    const entry = await waitPendingDigest();
    const monday = mondayOf(entry);
    await mustCreate(s, { petId: rexId, title: 'Digest overdue', dueDate: plus(monday, -2) });
    await mustCreate(s, { petId: rexId, title: 'Digest upcoming', dueDate: plus(monday, 3) });
    const mails = await digestMails(entry);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain('Digest overdue');
    expect(mails[0]?.text).toContain('Digest upcoming');
    await waitPendingDigest(entry.SK);
  });

  it('[FR-102] [FR-104] digest and reminders the same Monday: one email holds both', async () => {
    const entry = await waitPendingDigest();
    const monday = mondayOf(entry);
    await mustCreate(s, {
      petId: rexId,
      title: 'Monday reminder',
      dueDate: monday,
      leadDays: [0],
    });
    const mails = await digestMails(entry);
    expect(mails).toHaveLength(1);
    expect(mailsAbout(mails, 'Monday reminder')).toHaveLength(1);
    expect(mailsAbout(mails, 'Digest overdue')).toHaveLength(1);
    await waitPendingDigest(entry.SK);
  });

  it('[FR-104] digest disabled: the pending digest entry is removed and no digest is planned', async () => {
    await setNotify(s, { weeklyDigest: false });
    await pollUntil(
      'no pending digest entry',
      async () => ((await pendingDigest()) === undefined ? true : undefined),
      10_000,
      1_000,
    );
  });
});
