// Authenticated account routes (001) [US-003] [US-005] [US-006] [US-015] [FR-012] [FR-015] [FR-033].
// Mirrors components.schemas of specs/001-identity-access-i18n-pwa/contracts/openapi.yaml.
import { z } from 'zod';
import { PendingAcceptanceSchema } from './account.ts';
import { StaffRoleSchema } from './admin.ts';
import { LangSchema, PasswordSchema, TimeZoneSchema, mustBeTrue } from './auth.ts';

export const ACCOUNT_STATUS_ACTIVE = 'active';

/** Six-digit TOTP code. */
export const TotpCodeSchema = z.string().regex(/^[0-9]{6}$/);

/** GET /v1/me/session and PUT /v1/me/language response. */
export const SessionResponseSchema = z.strictObject({
  sub: z.guid(), // Cognito sub: GUID shape, not always an RFC 9562 UUID
  status: z.literal(ACCOUNT_STATUS_ACTIVE),
  language: LangSchema,
  timeZone: TimeZoneSchema,
  mfaEnabled: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  /** From the token claim, display only (002 CL-16). */
  staffRoles: z.array(StaffRoleSchema),
  /** Documents to accept before using the app (002 CL-02). */
  pendingAcceptances: z.array(PendingAcceptanceSchema),
  exportReady: z
    .strictObject({ exportId: z.string(), availableUntil: z.iso.datetime({ offset: true }) })
    .optional(),
  /** Support reset MFA and the user has not set it up again (002 CL-18). */
  mfaResetPending: z.boolean(),
  /** 004 FR-105: reminder emails to the current address are suppressed (bounce or complaint). Always present (false when delivering). */
  emailDeliveryIssue: z.boolean(),
});
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

export const LanguageRequestSchema = z.strictObject({ language: LangSchema });
export type LanguageRequest = z.infer<typeof LanguageRequestSchema>;

export const ChangePasswordRequestSchema = z.strictObject({
  currentPassword: z.string().min(1).max(256),
  newPassword: PasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

export const MfaStateResponseSchema = z.strictObject({
  mfaEnabled: z.boolean(),
  changed: z.boolean(),
});
export type MfaStateResponse = z.infer<typeof MfaStateResponseSchema>;

export const MfaDisableRequestSchema = z.strictObject({
  password: z.string().min(1).max(256),
  code: TotpCodeSchema,
});
export type MfaDisableRequest = z.infer<typeof MfaDisableRequestSchema>;

/** POST /v1/me/mfa/setup body (0.3.0): password re-authenticates on the server client. */
export const MfaSetupRequestSchema = z.strictObject({
  password: z.string().min(1).max(256),
});
export type MfaSetupRequest = z.infer<typeof MfaSetupRequestSchema>;

/** Base32 TOTP secret from AssociateSoftwareToken. Never logged or stored. */
export const MfaSetupResponseSchema = z.strictObject({
  secretCode: z.string().regex(/^[A-Z2-7]{16,128}$/),
});
export type MfaSetupResponse = z.infer<typeof MfaSetupResponseSchema>;

/** POST /v1/me/mfa/enable body (0.3.0). */
export const MfaEnableRequestSchema = z.strictObject({
  password: z.string().min(1).max(256),
  code: TotpCodeSchema,
});
export type MfaEnableRequest = z.infer<typeof MfaEnableRequestSchema>;

/** POST /v1/me/consents body (0.3.0): same consent rules as sign-up (issue code `required`). */
export const ConsentsRequestSchema = z.strictObject({
  acceptTerms: mustBeTrue,
  acceptPrivacy: mustBeTrue,
  ageConfirmed: mustBeTrue,
  locale: LangSchema,
  timeZone: TimeZoneSchema.optional(),
});
export type ConsentsRequest = z.infer<typeof ConsentsRequestSchema>;
