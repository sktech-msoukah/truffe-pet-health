// Account routes of 002 (preferences, email change, export, deletion, acceptances)
// [US-008] [US-009] [US-010] [US-011] [US-013] [US-014] [FR-016] [FR-017] [FR-018] [FR-020] [FR-022] [FR-023] [FR-029] [FR-031].
// Mirrors components.schemas of specs/002-account-privacy-backoffice/contracts/openapi.yaml.
import { z } from 'zod';
import { isCountryCode } from '../reference/countries.ts';
import { ACCEPTABLE_DOC_TYPES } from '../legal/manifest.ts';
import { LangSchema, TimeZoneSchema, EmailSchema } from './auth.ts';

/** Issue code of a malformed `sendTime` (HH:mm, 00:00 to 23:59). */
export const TIME_FORMAT_ISSUE = 'time_format';
const SEND_TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
export const LEAD_DAYS = [0, 1, 3, 7, 14, 30, 60] as const;
export const DISPLAY_NAME_MAX_LENGTH = 80;

const TotpCode = z.string().regex(/^[0-9]{6}$/);
/** Re-authentication password: not policy-checked (existing passwords), only bounded. */
const CurrentPassword = z.string().min(1).max(256);

export const NotifyPreferencesSchema = z.strictObject({
  emailReminders: z.boolean(),
  sendTime: z.string().refine((v) => SEND_TIME_PATTERN.test(v), {
    error: TIME_FORMAT_ISSUE,
    params: { code: TIME_FORMAT_ISSUE },
  }),
  defaultLeadDays: z
    .array(
      z
        .number()
        .int()
        .refine((d) => (LEAD_DAYS as readonly number[]).includes(d), {
          error: 'invalid_lead_days',
        }),
    )
    .min(1)
    .max(7)
    .refine((a) => new Set(a).size === a.length, { error: 'unique' }),
  weeklyDigest: z.boolean(),
  importReadyEmails: z.boolean(),
  /** FR-098 follow-ups; optional on the wire, absent = true (004 CL-12). */
  overdueFollowUps: z.boolean().optional(),
});
export type NotifyPreferences = z.infer<typeof NotifyPreferencesSchema>;

/** Defaults of spec CL-06 when `notify` is absent. */
export const DEFAULT_NOTIFY_PREFERENCES: NotifyPreferences = {
  emailReminders: true,
  sendTime: '09:00',
  defaultLeadDays: [7, 0],
  weeklyDigest: false,
  importReadyEmails: true,
};

export const HomeCountrySchema = z
  .string()
  .refine((v) => isCountryCode(v), { error: 'invalid_country' });

export const PreferencesUpdateSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(DISPLAY_NAME_MAX_LENGTH).nullable().optional(),
  language: LangSchema,
  timeZone: TimeZoneSchema,
  homeCountry: HomeCountrySchema,
  notify: NotifyPreferencesSchema,
});
export type PreferencesUpdate = z.infer<typeof PreferencesUpdateSchema>;

export const PendingEmailChangeViewSchema = z.strictObject({
  newEmailMasked: z.string().max(260),
  expiresAt: z.iso.datetime({ offset: true }),
});

export const PreferencesSchema = PreferencesUpdateSchema.extend({
  version: z.number().int().min(1),
  pendingEmailChange: PendingEmailChangeViewSchema.optional(),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

/** `If-Match` header of PUT /v1/me/preferences: `"v7"`, `v7`, `"7"` or `7`; returns the version. */
export const IfMatchSchema = z
  .string()
  .regex(/^"?v?[0-9]+"?$/)
  .transform((v) => Number(v.replace(/[^0-9]/g, '')));

export const EmailChangeRequestSchema = z.strictObject({
  newEmail: EmailSchema,
  password: CurrentPassword,
  mfaCode: TotpCode.optional(),
});
export type EmailChangeRequest = z.infer<typeof EmailChangeRequestSchema>;

export const EMAIL_CHANGE_ACCEPTED_STATUS = 'code_sent_if_possible';
export const EmailChangeAcceptedSchema = z.strictObject({
  status: z.literal(EMAIL_CHANGE_ACCEPTED_STATUS),
  expiresAt: z.iso.datetime({ offset: true }),
});

export const EmailChangeVerifyRequestSchema = z.strictObject({
  code: z.string().regex(/^[0-9]{6}$/),
  password: CurrentPassword,
  mfaCode: TotpCode.optional(),
});
export type EmailChangeVerifyRequest = z.infer<typeof EmailChangeVerifyRequestSchema>;

export const EMAIL_CHANGED_STATUS = 'email_changed';
export const EmailChangeVerifiedSchema = z.strictObject({
  status: z.literal(EMAIL_CHANGED_STATUS),
});

export const EXPORT_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const ExportIdSchema = z.string().regex(EXPORT_ID_PATTERN);
export const EXPORT_STATUSES = ['pending', 'ready', 'failed', 'cancelled'] as const;

export const ExportJobSchema = z.strictObject({
  exportId: z.string(),
  status: z.enum(EXPORT_STATUSES),
  requestedAt: z.iso.datetime({ offset: true }),
  readyAt: z.iso.datetime({ offset: true }).optional(),
  availableUntil: z.iso.datetime({ offset: true }).optional(),
  sizeBytes: z.number().int().min(0).optional(),
});
export type ExportJob = z.infer<typeof ExportJobSchema>;

export const ExportListSchema = z.strictObject({ items: z.array(ExportJobSchema).max(7) });

export const ExportDownloadSchema = z.strictObject({
  url: z.url(),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type ExportDownload = z.infer<typeof ExportDownloadSchema>;

export const DeletionRequestSchema = z.strictObject({
  password: CurrentPassword,
  mfaCode: TotpCode.optional(),
  confirm: z.literal(true, { error: 'required' }),
});
export type DeletionRequest = z.infer<typeof DeletionRequestSchema>;

export const DELETION_REQUESTED_STATUS = 'deletion_requested';
export const DeletionAcceptedSchema = z.strictObject({
  status: z.literal(DELETION_REQUESTED_STATUS),
  requestedAt: z.iso.datetime({ offset: true }),
});
export type DeletionAccepted = z.infer<typeof DeletionAcceptedSchema>;

export const AcceptableDocTypeSchema = z.enum(ACCEPTABLE_DOC_TYPES);
export const PendingAcceptanceSchema = z.strictObject({
  docType: AcceptableDocTypeSchema,
  seq: z.number().int().min(1),
});
export type PendingAcceptanceView = z.infer<typeof PendingAcceptanceSchema>;

export const AcceptancesRequestSchema = z.strictObject({
  items: z.array(PendingAcceptanceSchema).min(1).max(3),
});
export type AcceptancesRequest = z.infer<typeof AcceptancesRequestSchema>;

export const AcceptancesResponseSchema = z.strictObject({
  pending: z.array(PendingAcceptanceSchema),
});
export type AcceptancesResponse = z.infer<typeof AcceptancesResponseSchema>;
