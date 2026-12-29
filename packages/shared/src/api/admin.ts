// Back-office routes (002) [US-007] [US-065] [US-066] [FR-190] [FR-191] [FR-192] [FR-193] [FR-194].
// Mirrors components.schemas of specs/002-account-privacy-backoffice/contracts/openapi.yaml.
import { z } from 'zod';
import { ACCOUNT_CONSTANTS } from '../account/limits.ts';
import { AUDIT_ACTIONS } from '../identity/audit-actions.ts';
import { DeletionAcceptedSchema } from './account.ts';

export const STAFF_ROLES = ['support', 'rules-editor', 'admin'] as const;
export const StaffRoleSchema = z.enum(STAFF_ROLES);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

export const StaffReasonSchema = z
  .string()
  .trim()
  .min(ACCOUNT_CONSTANTS.reasonMin)
  .max(ACCOUNT_CONSTANTS.reasonMax);

/** `capabilities` (008): what the caller's roles open in the back office; absent on older responses. */
export const AdminCapabilitiesSchema = z.strictObject({
  aiConfig: z.boolean().optional(),
  feedbackInbox: z.boolean().optional(),
  /** 009: rules editor and admin open the rules catalogue. */
  rulesCatalog: z.boolean().optional(),
});

export const AdminMeSchema = z.strictObject({
  roles: z.array(StaffRoleSchema).min(1),
  capabilities: AdminCapabilitiesSchema.optional(),
});

export const UserSearchRequestSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
});

/** Cognito sub: GUID shape, not always an RFC 9562 UUID. */
export const UserIdSchema = z.guid();
export const UserIdParamsSchema = z.strictObject({ userId: UserIdSchema });

export const UserMetadataSchema = z.strictObject({
  userId: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  verification: z.enum(['confirmed', 'unconfirmed']),
  lastSignInAt: z.iso.datetime({ offset: true }).nullable().optional(),
  status: z.enum(['active', 'disabled', 'deleting']),
  counts: z.strictObject({
    pets: z.number().int().min(0),
    documents: z.number().int().min(0),
    imports: z.number().int().min(0),
  }),
  quota: z.strictObject({
    used: z.number().int().min(0),
    limit: z.number().int().min(0),
    month: z.string().regex(/^[0-9]{4}-[0-9]{2}$/),
  }),
  emailDeliveryStatus: z.enum(['delivering', 'suppressed']),
  mfaEnabled: z.boolean(),
  roles: z.array(StaffRoleSchema),
});
export type UserMetadata = z.infer<typeof UserMetadataSchema>;

/** Body of disable, enable, resend-verification, quota-reset and suppression-clear. */
export const ReasonOnlySchema = z.strictObject({ reason: StaffReasonSchema });
export type ReasonOnly = z.infer<typeof ReasonOnlySchema>;

export const MfaResetRequestSchema = z.strictObject({
  reason: StaffReasonSchema,
  emailControlVerified: z.literal(true, { error: 'required' }),
});

export const AdminDeletionRequestSchema = z.strictObject({
  reason: StaffReasonSchema,
  requestFromAccountEmail: z.literal(true, { error: 'required' }),
});

/** 200 (metadata) or 202 (deletion) answer of an admin user action. */
export const AdminActionResponseSchema = z.union([UserMetadataSchema, DeletionAcceptedSchema]);

export const SetRolesSchema = z.strictObject({
  roles: z
    .array(StaffRoleSchema)
    .max(3)
    .refine((a) => new Set(a).size === a.length, { error: 'unique' }),
  reason: StaffReasonSchema,
});
export type SetRoles = z.infer<typeof SetRolesSchema>;

export const SetRolesResponseSchema = z.strictObject({
  roles: z.array(StaffRoleSchema),
  effectiveAfterTokenRefresh: z.boolean(),
});

const DAY_MS = 86_400_000;
const DateOnly = z.iso.date();

/** Query string of GET /v1/admin/audit. Range from..to at most 31 days (issue code `range_too_long`). */
export const AuditQuerySchema = z
  .strictObject({
    from: DateOnly.optional(),
    to: DateOnly.optional(),
    actor: z.string().max(80).optional(),
    target: z
      .string()
      .max(120)
      .regex(/^[a-z]+:.+$/)
      .optional(),
    action: z.string().max(64).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ACCOUNT_CONSTANTS.auditMaxLimit)
      .default(ACCOUNT_CONSTANTS.auditDefaultLimit),
    cursor: z.string().max(2048).optional(),
  })
  .superRefine((q, ctx) => {
    if (q.from === undefined || q.to === undefined) return;
    const days = (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS;
    if (days < 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'range_inverted',
        params: { code: 'range_inverted' },
      });
    } else if (days > ACCOUNT_CONSTANTS.auditMaxRangeDays) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'range_too_long',
        params: { code: 'range_too_long' },
      });
    }
  });
export type AuditQuery = z.infer<typeof AuditQuerySchema>;

export const AuditEntryViewSchema = z.strictObject({
  at: z.iso.datetime({ offset: true }),
  action: z.string(),
  actorId: z.string(),
  actorRoles: z.array(StaffRoleSchema).optional(),
  targetType: z.string(),
  targetId: z.string(),
  reason: z.string().max(500).nullable().optional(),
  correlationId: z.string().nullable().optional(),
});

export const AuditPageSchema = z.strictObject({
  items: z.array(AuditEntryViewSchema),
  nextCursor: z.string().optional(),
});
export type AuditPage = z.infer<typeof AuditPageSchema>;

/** Known audit action codes (the viewer shows unknown ones as raw text). */
export const KNOWN_AUDIT_ACTIONS: readonly string[] = AUDIT_ACTIONS;
