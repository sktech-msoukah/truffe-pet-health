// Tests of the 002 account schemas [US-008] [US-009] [US-010] [US-011] [US-013] [FR-016] [FR-017] [FR-018] [FR-023].
import { describe, expect, it } from 'vitest';
import {
  AcceptancesRequestSchema,
  DEFAULT_NOTIFY_PREFERENCES,
  DeletionRequestSchema,
  EmailChangeRequestSchema,
  EmailChangeVerifyRequestSchema,
  ExportDownloadSchema,
  ExportJobSchema,
  IfMatchSchema,
  NotifyPreferencesSchema,
  PreferencesSchema,
  PreferencesUpdateSchema,
} from './account.ts';

const notify = {
  emailReminders: true,
  sendTime: '07:30',
  defaultLeadDays: [7, 0],
  weeklyDigest: false,
  importReadyEmails: true,
};
const update = {
  displayName: 'Claire',
  language: 'en',
  timeZone: 'Europe/Dublin',
  homeCountry: 'IE',
  notify,
};

const issueCodes = (r: { error?: { issues: readonly object[] } }): unknown[] =>
  (r.error?.issues ?? []).map((i) => (i as { params?: { code?: string } }).params?.code);

describe('[US-008] [FR-016] [FR-017] preferences', () => {
  it('[FR-017] parses a full update and the defaults of CL-06', () => {
    expect(PreferencesUpdateSchema.parse(update)).toEqual(update);
    expect(NotifyPreferencesSchema.parse(DEFAULT_NOTIFY_PREFERENCES)).toEqual({
      emailReminders: true,
      sendTime: '09:00',
      defaultLeadDays: [7, 0],
      weeklyDigest: false,
      importReadyEmails: true,
    });
  });

  it('[FR-017] [US-008] 25:00 and other malformed send times raise issue code time_format', () => {
    for (const sendTime of ['25:00', '7:30', '07:60', '0730', '']) {
      const r = NotifyPreferencesSchema.safeParse({ ...notify, sendTime });
      expect(r.success, sendTime).toBe(false);
      expect(issueCodes(r)).toContain('time_format');
    }
    expect(NotifyPreferencesSchema.safeParse({ ...notify, sendTime: '23:59' }).success).toBe(true);
    expect(NotifyPreferencesSchema.safeParse({ ...notify, sendTime: '00:00' }).success).toBe(true);
  });

  it('[FR-017] lead days come from {0,1,3,7,14,30,60}, unique, 1 to 7 items', () => {
    for (const defaultLeadDays of [[2], [], [7, 7], [0, 1, 3, 7, 14, 30, 60, 60]]) {
      expect(NotifyPreferencesSchema.safeParse({ ...notify, defaultLeadDays }).success).toBe(false);
    }
    expect(
      NotifyPreferencesSchema.safeParse({ ...notify, defaultLeadDays: [0, 1, 3, 7, 14, 30, 60] })
        .success,
    ).toBe(true);
  });

  it('[FR-016] display name is trimmed, 1 to 80, nullable and optional', () => {
    expect(PreferencesUpdateSchema.parse({ ...update, displayName: '  Claire ' }).displayName).toBe(
      'Claire',
    );
    expect(PreferencesUpdateSchema.parse({ ...update, displayName: null }).displayName).toBeNull();
    const { displayName: _omit, ...without } = update;
    expect(PreferencesUpdateSchema.safeParse(without).success).toBe(true);
    for (const displayName of ['', '   ', 'x'.repeat(81)]) {
      expect(PreferencesUpdateSchema.safeParse({ ...update, displayName }).success).toBe(false);
    }
  });

  it('[FR-016] rejects unknown country, unknown time zone, unknown language and extra keys', () => {
    for (const bad of [
      { ...update, homeCountry: 'XX' },
      { ...update, homeCountry: 'fr' },
      { ...update, timeZone: 'Mars/Olympus' },
      { ...update, language: 'de' },
      { ...update, extra: 1 },
    ]) {
      expect(PreferencesUpdateSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('[FR-016] Preferences adds version and the pending email change view', () => {
    const p = {
      ...update,
      version: 7,
      pendingEmailChange: { newEmailMasked: 'c***@example.com', expiresAt: '2026-12-23T10:10:00Z' },
    };
    expect(PreferencesSchema.parse(p)).toEqual(p);
    expect(PreferencesSchema.safeParse({ ...update, version: 0 }).success).toBe(false);
  });

  it('[FR-017] If-Match accepts "v7", v7, "7" and 7 and returns the number', () => {
    for (const v of ['"v7"', 'v7', '"7"', '7']) expect(IfMatchSchema.parse(v)).toBe(7);
    for (const v of ['', 'abc', '"v"', 'v-1'])
      expect(IfMatchSchema.safeParse(v).success).toBe(false);
  });
});

describe('[US-009] [FR-018] email change', () => {
  it('[FR-018] normalises the new address and makes mfaCode optional', () => {
    const r = EmailChangeRequestSchema.parse({ newEmail: ' New@Example.COM ', password: 'x' });
    expect(r.newEmail).toBe('new@example.com');
    expect(
      EmailChangeRequestSchema.safeParse({ newEmail: 'a@b.io', password: 'x', mfaCode: '123456' })
        .success,
    ).toBe(true);
    expect(
      EmailChangeRequestSchema.safeParse({ newEmail: 'a@b.io', password: 'x', mfaCode: '12345' })
        .success,
    ).toBe(false);
  });
  it('[FR-018] verify needs a 6-digit code and a password', () => {
    expect(
      EmailChangeVerifyRequestSchema.safeParse({ code: '123456', password: 'x' }).success,
    ).toBe(true);
    for (const bad of [
      { code: '12345', password: 'x' },
      { code: '123456' },
      { code: '123456', password: '' },
    ]) {
      expect(EmailChangeVerifyRequestSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('[US-010] [FR-020] [FR-022] exports', () => {
  it('[FR-020] ExportJob and ExportDownload parse the contract shapes', () => {
    const job = {
      exportId: '01JFA2B3C4D5E6F7G8H9J0K1L2',
      status: 'ready',
      requestedAt: '2026-12-22T10:00:00Z',
      readyAt: '2026-12-22T10:05:00Z',
      availableUntil: '2026-12-29T10:05:00Z',
      sizeBytes: 18234,
    };
    expect(ExportJobSchema.parse(job)).toEqual(job);
    expect(ExportJobSchema.safeParse({ ...job, status: 'done' }).success).toBe(false);
    expect(
      ExportDownloadSchema.safeParse({
        url: 'https://example.s3.eu-west-1.amazonaws.com/x.zip?sig=1',
        expiresAt: '2026-12-22T10:10:00Z',
      }).success,
    ).toBe(true);
    expect(
      ExportDownloadSchema.safeParse({ url: 'nope', expiresAt: '2026-12-22T10:10:00Z' }).success,
    ).toBe(false);
  });
});

describe('[US-011] [FR-023] deletion', () => {
  it('[FR-023] confirm must be the literal true', () => {
    expect(DeletionRequestSchema.safeParse({ password: 'x', confirm: true }).success).toBe(true);
    for (const bad of [{ password: 'x', confirm: false }, { password: 'x' }, { confirm: true }]) {
      expect(DeletionRequestSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('[US-013] [US-014] [FR-029] [FR-031] acceptances', () => {
  it('[FR-029] 1 to 3 items of terms, privacy or disc1 with seq >= 1', () => {
    expect(
      AcceptancesRequestSchema.safeParse({
        items: [
          { docType: 'terms', seq: 2 },
          { docType: 'disc1', seq: 1 },
        ],
      }).success,
    ).toBe(true);
    for (const items of [
      [],
      [{ docType: 'legal-notice', seq: 1 }],
      [{ docType: 'terms', seq: 0 }],
    ]) {
      expect(AcceptancesRequestSchema.safeParse({ items }).success).toBe(false);
    }
    const four = Array.from({ length: 4 }, () => ({ docType: 'terms', seq: 1 }));
    expect(AcceptancesRequestSchema.safeParse({ items: four }).success).toBe(false);
  });
});
