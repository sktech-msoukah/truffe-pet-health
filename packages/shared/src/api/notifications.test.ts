import { describe, expect, it } from 'vitest';
import {
  ListNotificationsQuerySchema,
  MarkReadInputSchema,
  NotificationPageSchema,
  NotificationSchema,
  UnsubscribeBodySchema,
  UnsubscribeQuerySchema,
} from './notifications.ts';
import { NotifyPreferencesSchema, DEFAULT_NOTIFY_PREFERENCES } from './account.ts';
import { SessionResponseSchema } from './me.ts';

const ID = '01JDCK1M00Q3V8X1B6N9R2T5W7';
const notif = {
  notificationId: ID,
  type: 'reminder',
  titleKey: 'notifications.reminder.lead',
  params: { dueDate: '2026-12-01', leadDays: 7, urgent: true },
  link: '/app/calendar?occurrence=x',
  read: false,
  createdAt: '2026-11-24T08:00:41Z',
};

describe('[FR-100] notification schemas', () => {
  it('[FR-100] a notification and a page', () => {
    expect(NotificationSchema.safeParse(notif).success).toBe(true);
    expect(NotificationSchema.safeParse({ ...notif, type: 'import_ready' }).success).toBe(true); // open enum
    expect(NotificationSchema.safeParse({ ...notif, link: null }).success).toBe(true);
    expect(NotificationSchema.safeParse({ ...notif, link: 'https://evil.example' }).success).toBe(
      false,
    );
    expect(NotificationSchema.safeParse({ ...notif, params: { a: { b: 1 } } }).success).toBe(false);
    expect(
      NotificationPageSchema.safeParse({ items: [notif], unread: 1, nextCursor: null }).success,
    ).toBe(true);
    expect(NotificationPageSchema.safeParse({ items: [], unread: -1 }).success).toBe(false);
  });

  it('[FR-100] list query defaults to 20 and caps at 50', () => {
    expect(ListNotificationsQuerySchema.parse({}).limit).toBe(20);
    expect(ListNotificationsQuerySchema.parse({ limit: '50' }).limit).toBe(50);
    expect(ListNotificationsQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(ListNotificationsQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
  });

  it('[FR-100] mark read by ids (1 to 50, unique) or all', () => {
    expect(MarkReadInputSchema.safeParse({ ids: [ID] }).success).toBe(true);
    expect(MarkReadInputSchema.safeParse({ all: true }).success).toBe(true);
    expect(MarkReadInputSchema.safeParse({ all: false }).success).toBe(false);
    expect(MarkReadInputSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(MarkReadInputSchema.safeParse({ ids: [ID, ID] }).success).toBe(false);
    expect(MarkReadInputSchema.safeParse({ ids: [ID], all: true }).success).toBe(false);
  });
});

describe('[FR-103] unsubscribe schemas', () => {
  it('[FR-103] token shape: two base64url parts, 20 to 512 characters', () => {
    expect(
      UnsubscribeQuerySchema.safeParse({ t: `${'a'.repeat(12)}.${'b'.repeat(20)}` }).success,
    ).toBe(true);
    expect(UnsubscribeQuerySchema.safeParse({ t: 'short.x' }).success).toBe(false);
    expect(UnsubscribeQuerySchema.safeParse({ t: 'a'.repeat(40) }).success).toBe(false);
    expect(
      UnsubscribeQuerySchema.safeParse({ t: `${'a'.repeat(300)}.${'b'.repeat(300)}` }).success,
    ).toBe(false);
    expect(UnsubscribeQuerySchema.safeParse({}).success).toBe(false);
  });

  it('[FR-103] body: empty object or the one-click form field', () => {
    expect(UnsubscribeBodySchema.safeParse({}).success).toBe(true);
    expect(UnsubscribeBodySchema.safeParse({ 'List-Unsubscribe': 'One-Click' }).success).toBe(true);
    expect(UnsubscribeBodySchema.safeParse({ 'List-Unsubscribe': 'x' }).success).toBe(false);
    expect(UnsubscribeBodySchema.safeParse({ a: 1 }).success).toBe(false);
  });
});

describe('[FR-098] [FR-105] extended 002 schemas', () => {
  it('[FR-098] notify.overdueFollowUps is optional', () => {
    const base = { ...DEFAULT_NOTIFY_PREFERENCES };
    expect(NotifyPreferencesSchema.safeParse(base).success).toBe(true);
    expect(
      NotifyPreferencesSchema.parse({ ...base, overdueFollowUps: false }).overdueFollowUps,
    ).toBe(false);
    expect(NotifyPreferencesSchema.safeParse({ ...base, overdueFollowUps: 'no' }).success).toBe(
      false,
    );
  });

  it('[FR-105] session carries emailDeliveryIssue', () => {
    const session = {
      sub: '5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f5f60',
      status: 'active',
      language: 'fr',
      timeZone: 'Europe/Paris',
      mfaEnabled: false,
      createdAt: '2026-11-24T08:00:41Z',
      staffRoles: [],
      pendingAcceptances: [],
      mfaResetPending: false,
      emailDeliveryIssue: false,
    };
    expect(SessionResponseSchema.safeParse(session).success).toBe(true);
    // T014: the field is required (the server always sends it)
    expect(
      SessionResponseSchema.safeParse({ ...session, emailDeliveryIssue: undefined }).success,
    ).toBe(false);
    expect(
      SessionResponseSchema.parse({ ...session, emailDeliveryIssue: true }).emailDeliveryIssue,
    ).toBe(true);
    expect(SessionResponseSchema.safeParse({ ...session, emailDeliveryIssue: 'x' }).success).toBe(
      false,
    );
  });
});

describe('[FR-114] document_rejected notification type (006)', () => {
  it('[FR-114] is a known type', async () => {
    const { NOTIFICATION_TYPES } = await import('./notifications.ts');
    expect(NOTIFICATION_TYPES).toContain('document_rejected');
  });
});

describe('[FR-126] import notification types (007)', () => {
  it('[FR-126] are known types', async () => {
    const { NOTIFICATION_TYPES, ImportNotificationParamsSchema } =
      await import('./notifications.ts');
    expect(NOTIFICATION_TYPES).toEqual(
      expect.arrayContaining(['import_ready', 'import_partially_completed', 'import_failed']),
    );
    expect(
      ImportNotificationParamsSchema.safeParse({
        importId: '01JDX5K8Q2N3V4W5X6Y7Z8A9BC',
        fileCount: 1,
      }).success,
    ).toBe(true);
  });
});

describe('[FR-205] rules_stale notification type (009)', () => {
  it('[FR-205] is a known type and the link may open the back office', async () => {
    const { NOTIFICATION_TYPES } = await import('./notifications.ts');
    expect(NOTIFICATION_TYPES).toContain('rules_stale');
    const n = {
      notificationId: '01JDX5K8Q2N3V4W5X6Y7Z8A9BC',
      type: 'rules_stale',
      titleKey: 'notifications.rulesStale.title',
      params: { count: 2, rules: 'RULE-ECH-1, RULE-NB-1', version: '2026.1' },
      link: '/admin/rules',
      read: false,
      createdAt: '2027-04-23T04:00:01.000Z',
    };
    expect(NotificationSchema.safeParse(n).success).toBe(true);
    expect(NotificationSchema.safeParse({ ...n, link: '/app/pets' }).success).toBe(true);
    expect(NotificationSchema.safeParse({ ...n, link: '/other/x' }).success).toBe(false);
    expect(NotificationSchema.safeParse({ ...n, link: '//admin/x' }).success).toBe(false);
  });
});
