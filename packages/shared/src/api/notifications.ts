// Notification centre and unsubscribe of 004 [US-036] [US-037] [US-039] [FR-100] [FR-103] [FR-105].
// Mirrors components.schemas of specs/004-reminders-calendar-email/contracts/openapi.yaml.
// Every custom refine sets `params.code` (plan D19).
import { z } from 'zod';
import { REMINDER_FIELD_LIMITS as L } from '../reminders/limits.ts';
import { Id26Schema, InstantSchema } from './pets.ts';

export { ImportNotificationParamsSchema, type ImportNotificationParams } from './imports.ts';
export { TripResultChangedParamsSchema, type TripResultChangedParams } from './travel.ts';
export {
  DocumentRejectedNotificationParamsSchema,
  type DocumentRejectedNotificationParams,
} from './documents.ts';

/** Known types of 004. The enum is open: 007 and 010 add theirs, so readers accept any string. */
export const NOTIFICATION_TYPES = [
  'reminder',
  'reminder_followup',
  'reminder_snooze',
  'export_ready',
  'document_rejected',
  'security_password_changed',
  'security_email_changed',
  'security_mfa_changed',
  'security_signed_out_all',
  'import_ready',
  'import_partially_completed',
  'import_failed',
  'rules_stale',
  'trip_result_changed',
] as const;
export type KnownNotificationType = (typeof NOTIFICATION_TYPES)[number];
export const NotificationTypeSchema = z.string().min(1).max(64);

export const NotificationSchema = z.strictObject({
  notificationId: Id26Schema,
  type: NotificationTypeSchema,
  titleKey: z.string().max(120),
  params: z.record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()])),
  link: z
    .string()
    .regex(/^\/(app|admin)\//)
    .nullable()
    .optional(),
  read: z.boolean(),
  createdAt: InstantSchema,
});
export type NotificationView = z.infer<typeof NotificationSchema>;

export const ListNotificationsQuerySchema = z.strictObject({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(L.notificationsPageMax)
    .default(L.notificationsPageDefault),
  cursor: z.string().max(1024).optional(),
});
export type ListNotificationsQuery = z.infer<typeof ListNotificationsQuerySchema>;

export const NotificationPageSchema = z.strictObject({
  items: z.array(NotificationSchema).max(L.notificationsPageMax),
  nextCursor: z.string().nullable().optional(),
  unread: z.number().int().min(0),
});
export type NotificationPage = z.infer<typeof NotificationPageSchema>;

export const UnreadCountSchema = z.strictObject({ unread: z.number().int().min(0) });

export const MarkReadInputSchema = z.union([
  z.strictObject({
    ids: z
      .array(Id26Schema)
      .min(1)
      .max(L.notificationsMarkReadMax)
      .refine((a) => new Set(a).size === a.length, {
        error: 'duplicate_id',
        params: { code: 'duplicate_id' },
      }),
  }),
  z.strictObject({ all: z.literal(true) }),
]);
export type MarkReadInput = z.infer<typeof MarkReadInputSchema>;

/** POST /v1/email/unsubscribe query. A malformed token gives the issue `invalid_token` (no oracle on validity). */
export const UnsubscribeQuerySchema = z.strictObject({
  t: z
    .string()
    .refine(
      (v) =>
        v.length >= L.unsubscribeTokenMin &&
        v.length <= L.unsubscribeTokenMax &&
        /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v),
      { error: 'invalid_token', params: { code: 'invalid_token' } },
    ),
});
export type UnsubscribeQuery = z.infer<typeof UnsubscribeQuerySchema>;

/** Body: empty, JSON `{}`, or the RFC 8058 form field `List-Unsubscribe=One-Click` (parsed by the handler). */
export const UnsubscribeBodySchema = z.union([
  z.strictObject({}),
  z.strictObject({ 'List-Unsubscribe': z.literal('One-Click') }),
]);

export const UNSUBSCRIBED_STATUS = 'unsubscribed';
export const UnsubscribeResponseSchema = z.strictObject({ status: z.literal(UNSUBSCRIBED_STATUS) });
