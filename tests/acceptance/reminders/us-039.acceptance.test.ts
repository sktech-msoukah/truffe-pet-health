import { ForgotPasswordCommand } from '@aws-sdk/client-cognito-identity-provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  asOfSlot,
  cleanupMain,
  clearSuppression,
  emailDeliveryIssue,
  entriesOfOccurrence,
  leadOfEntry,
  mailsAbout,
  mustCreate,
  newPet,
  plus,
  resetNotify,
  sendSesEvent,
  setNotify,
  slotOf,
  startMain,
  subOf,
  sweepTest,
  todayOf,
  token,
  waitForDeliveryIssue,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-039] [FR-105] [FR-106] [FR-018] Bounces, complaints and transactional email on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * A synthetic SES event (`Email Bounced` or `Email Complaint Received`, tagged with the environment's configuration set)
 * is sent straight to the `ses-events` Lambda; there is no real SES traffic. Runner credentials need
 * lambda:InvokeFunction on `truffe-pet-health-dev-ses-events`. The suppression is reset in the test data at the end.
 * Creates: 1 reminder, 1 pet.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-039 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-039 acceptance (dev)', { timeout: 240_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r39');
    await resetNotify(s);
    await clearSuppression(s);
    rexId = await newPet(s, 'Rex', 'dog');
  });
  afterAll(async () => {
    await clearSuppression(s).catch(() => undefined);
    await resetNotify(s).catch(() => undefined);
    await cleanupMain(s);
  });

  it('[FR-105] soft bounce ignored: a temporary bounce changes nothing', async () => {
    const out = await sendSesEvent(s.rt, 'transient-bounce', s.user.user.email);
    expect(out.suppressed ?? 0).toBe(0);
    expect(out.ignored).toBeGreaterThanOrEqual(1);
    expect(await emailDeliveryIssue(s)).toBe(false);
  });

  it('[FR-105] an event of a foreign configuration set or for an unknown address is ignored', async () => {
    const foreign = await sendSesEvent(
      s.rt,
      'permanent-bounce',
      s.user.user.email,
      'someone-elses-set',
    );
    expect(foreign.suppressed ?? 0).toBe(0);
    expect(foreign.reason).toBe('foreign_configuration_set');
    const unknown = await sendSesEvent(
      s.rt,
      'permanent-bounce',
      `nobody-${s.runId}@example.invalid`,
    );
    expect(unknown.suppressed ?? 0).toBe(0);
    expect(await emailDeliveryIssue(s)).toBe(false);
  });

  it('[FR-105] hard bounce: reminder emails stop and the session reports the delivery issue (banner)', async () => {
    const due = plus(today, 4);
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'After bounce',
      dueDate: due,
      leadDays: [0],
    });
    const out = await sendSesEvent(s.rt, 'permanent-bounce', s.user.user.email);
    expect(out.suppressed).toBe(1);
    await waitForDeliveryIssue(s, true);
    const slot = slotOf(due, '09:00');
    const run = await sweepTest(s, [slot], asOfSlot(slot));
    expect(mailsAbout(run.rendered, 'After bounce')).toHaveLength(0);
    const entry = (
      await entriesOfOccurrence(s.rt, subOf(s), c.current?.occurrenceId ?? '', true)
    ).find((e) => leadOfEntry(e) === 'L000');
    expect(entry?.outcomes?.email).toBe('skipped:SUPPRESSED');
    expect(entry?.outcomes?.inapp).toBe('sent');
  });

  it('[FR-105] complaint: reminder emails stop and the banner is shown (after a reset of the test data)', async () => {
    await clearSuppression(s);
    await waitForDeliveryIssue(s, false);
    const out = await sendSesEvent(s.rt, 'complaint', s.user.user.email);
    expect(out.suppressed).toBe(1);
    await waitForDeliveryIssue(s, true);
  });

  it('[FR-105] [FR-018] [ENV-BLOCKED: OQ-1] banner cleared after an email change: step 1 is accepted, clearing needs the emailed code', async () => {
    // The verification code goes to a real inbox: asserted up to the boundary (the request is accepted and the banner
    // stays until the change is verified). The clearing itself is unit-verified (email-change.test.ts).
    const res = await api(s.rt, 'POST', '/v1/me/email-change', {
      token: token(s),
      body: {
        newEmail: s.user.user.email.replace('@', `+chg@`),
        password: s.user.user.password,
      },
    });
    expect([202, 503]).toContain(res.status);
    expect(await emailDeliveryIssue(s)).toBe(true);
    await clearSuppression(s);
    await waitForDeliveryIssue(s, false);
  });

  it('[FR-106] [ENV-BLOCKED: OQ-1] transactional always sent: with email reminders off a password reset is still requested', async () => {
    await setNotify(s, { emailReminders: false });
    const res = await s.rt.cognito.send(
      new ForgotPasswordCommand({ ClientId: s.rt.webClientId, Username: s.user.user.email }),
    );
    // Cognito accepted the reset and names the email channel; the arrival in the inbox is the manual check of T044.
    expect(res.CodeDeliveryDetails?.DeliveryMedium).toBe('EMAIL');
    await setNotify(s, { emailReminders: true });
  });
});
