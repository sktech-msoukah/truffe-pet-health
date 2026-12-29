// Tests of the back-office schemas [US-007] [US-065] [US-066] [FR-190] [FR-191] [FR-192] [FR-193] [FR-194].
import { describe, expect, it } from 'vitest';
import {
  AdminDeletionRequestSchema,
  AuditPageSchema,
  AuditQuerySchema,
  MfaResetRequestSchema,
  ReasonOnlySchema,
  SetRolesSchema,
  StaffReasonSchema,
  StaffRoleSchema,
  UserIdParamsSchema,
  UserMetadataSchema,
  UserSearchRequestSchema,
} from './admin.ts';

const SUB = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d'; // Cognito GUID, not an RFC 9562 UUID

const meta = {
  userId: SUB,
  createdAt: '2026-12-20T09:01:00Z',
  verification: 'confirmed',
  lastSignInAt: null,
  status: 'active',
  counts: { pets: 2, documents: 0, imports: 1 },
  quota: { used: 1, limit: 10, month: '2026-12' },
  emailDeliveryStatus: 'delivering',
  mfaEnabled: false,
  roles: [],
};

describe('[FR-190] [FR-193] staff roles and reasons', () => {
  it('[FR-193] only support, rules-editor and admin are roles', () => {
    for (const r of ['support', 'rules-editor', 'admin']) {
      expect(StaffRoleSchema.safeParse(r).success).toBe(true);
    }
    expect(StaffRoleSchema.safeParse('root').success).toBe(false);
  });
  it('[FR-192] reason is 3 to 500 characters after trimming', () => {
    for (const bad of ['', 'ab', '  a ', 'x'.repeat(501)]) {
      expect(StaffReasonSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(StaffReasonSchema.parse('  user asked by mail ')).toBe('user asked by mail');
  });
  it('[FR-191] user ids are Cognito GUIDs, including non-RFC ones', () => {
    expect(UserIdParamsSchema.safeParse({ userId: SUB }).success).toBe(true);
    expect(
      UserIdParamsSchema.safeParse({ userId: '4225a474-1091-7070-d53c-2952ad3366ca' }).success,
    ).toBe(true);
    expect(UserIdParamsSchema.safeParse({ userId: 'not-a-guid' }).success).toBe(false);
  });
});

describe('[FR-191] [FR-192] user metadata and actions', () => {
  it('[FR-191] UserMetadata is strict (no pet, record or display-name data)', () => {
    expect(UserMetadataSchema.parse(meta)).toEqual(meta);
    expect(UserMetadataSchema.safeParse({ ...meta, displayName: 'Claire' }).success).toBe(false);
    expect(UserMetadataSchema.safeParse({ ...meta, email: 'a@b.io' }).success).toBe(false);
    expect(UserMetadataSchema.safeParse({ ...meta, status: 'locked' }).success).toBe(false);
  });
  it('[FR-191] search is an exact normalised email', () => {
    expect(UserSearchRequestSchema.parse({ email: ' Claire@Example.com ' }).email).toBe(
      'claire@example.com',
    );
    expect(UserSearchRequestSchema.safeParse({ email: 'claire' }).success).toBe(false);
  });
  it('[FR-192] attestations are the literal true and reason is mandatory', () => {
    expect(ReasonOnlySchema.safeParse({ reason: 'abc' }).success).toBe(true);
    expect(ReasonOnlySchema.safeParse({}).success).toBe(false);
    expect(
      MfaResetRequestSchema.safeParse({ reason: 'abc', emailControlVerified: true }).success,
    ).toBe(true);
    expect(
      MfaResetRequestSchema.safeParse({ reason: 'abc', emailControlVerified: false }).success,
    ).toBe(false);
    expect(
      AdminDeletionRequestSchema.safeParse({ reason: 'abc', requestFromAccountEmail: true })
        .success,
    ).toBe(true);
    expect(AdminDeletionRequestSchema.safeParse({ reason: 'abc' }).success).toBe(false);
  });
  it('[FR-193] SetRoles needs unique roles (max 3) and a reason; an empty list removes all', () => {
    expect(SetRolesSchema.safeParse({ roles: [], reason: 'abc' }).success).toBe(true);
    expect(SetRolesSchema.safeParse({ roles: ['admin', 'support'], reason: 'abc' }).success).toBe(
      true,
    );
    expect(SetRolesSchema.safeParse({ roles: ['admin', 'admin'], reason: 'abc' }).success).toBe(
      false,
    );
    expect(SetRolesSchema.safeParse({ roles: ['admin'] }).success).toBe(false);
  });
});

describe('[US-066] [FR-194] audit query and page', () => {
  it('[FR-194] defaults limit to 50 and coerces the query-string number', () => {
    expect(AuditQuerySchema.parse({}).limit).toBe(50);
    expect(AuditQuerySchema.parse({ limit: '20' }).limit).toBe(20);
    expect(AuditQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(AuditQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
  });
  it('[FR-194] to - from of 31 days passes, 32 days is refused with range_too_long, inverted too', () => {
    expect(AuditQuerySchema.safeParse({ from: '2026-12-01', to: '2027-01-01' }).success).toBe(true);
    const long = AuditQuerySchema.safeParse({ from: '2026-12-01', to: '2027-01-02' });
    expect(long.success).toBe(false);
    expect(long.error?.issues[0]?.message).toBe('range_too_long');
    expect(AuditQuerySchema.safeParse({ from: '2026-12-05', to: '2026-12-01' }).success).toBe(
      false,
    );
  });
  it('[FR-194] target must look like <type>:<id>; unknown keys are refused', () => {
    expect(AuditQuerySchema.safeParse({ target: `user:${SUB}` }).success).toBe(true);
    expect(AuditQuerySchema.safeParse({ target: SUB }).success).toBe(false);
    expect(AuditQuerySchema.safeParse({ foo: 'x' }).success).toBe(false);
  });
  it('[FR-194] AuditPage parses entries with optional staff fields', () => {
    const page = {
      items: [
        {
          at: '2026-12-22T10:00:00Z',
          action: 'support.account.disabled',
          actorId: SUB,
          actorRoles: ['support'],
          targetType: 'user',
          targetId: SUB,
          reason: 'abuse report',
          correlationId: null,
        },
      ],
      nextCursor: 'abc',
    };
    expect(AuditPageSchema.parse(page)).toEqual(page);
  });
});

import { AdminMeSchema } from './admin.ts';

describe('[FR-196] [FR-212] 008 AdminMe capabilities', () => {
  it('[FR-190] the 002 payload `{ roles }` still parses', () => {
    expect(AdminMeSchema.safeParse({ roles: ['admin'] }).success).toBe(true);
  });
  it('[FR-196] capabilities are optional booleans', () => {
    const r = AdminMeSchema.safeParse({
      roles: ['admin'],
      capabilities: { aiConfig: true, feedbackInbox: true },
    });
    expect(r.success).toBe(true);
    expect(
      AdminMeSchema.safeParse({ roles: ['support'], capabilities: { feedbackInbox: true } })
        .success,
    ).toBe(true);
    expect(
      AdminMeSchema.safeParse({ roles: ['support'], capabilities: { aiConfig: 'x' } }).success,
    ).toBe(false);
    expect(
      AdminMeSchema.safeParse({ roles: ['support'], capabilities: { other: true } }).success,
    ).toBe(false);
  });
});

describe('[FR-200] 009 AdminMe capabilities.rulesCatalog', () => {
  it('[FR-200] rulesCatalog is an optional boolean; older payloads still parse', () => {
    expect(
      AdminMeSchema.safeParse({ roles: ['admin'], capabilities: { rulesCatalog: true } }).success,
    ).toBe(true);
    expect(
      AdminMeSchema.safeParse({ roles: ['admin'], capabilities: { aiConfig: true } }).success,
    ).toBe(true);
    expect(
      AdminMeSchema.safeParse({ roles: ['admin'], capabilities: { rulesCatalog: 'x' } }).success,
    ).toBe(false);
  });
});
