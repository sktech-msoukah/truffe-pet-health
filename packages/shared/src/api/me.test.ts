import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, isAuditAction } from '../identity/audit-actions.ts';
import { IDENTITY_LIMITS, NEUTRAL_RESPONSE_FLOOR_MS } from '../identity/limits.ts';
import {
  ChangePasswordRequestSchema,
  LanguageRequestSchema,
  ConsentsRequestSchema,
  MfaDisableRequestSchema,
  MfaEnableRequestSchema,
  MfaSetupRequestSchema,
  MfaSetupResponseSchema,
  MfaStateResponseSchema,
  SessionResponseSchema,
  TotpCodeSchema,
} from './me.ts';

const session = {
  sub: '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60',
  status: 'active',
  language: 'en',
  timeZone: 'Europe/Paris',
  mfaEnabled: false,
  createdAt: '2026-12-19T10:00:00.000Z',
  staffRoles: [],
  pendingAcceptances: [],
  mfaResetPending: false,
  emailDeliveryIssue: false,
};

describe('SessionResponseSchema', () => {
  it('[US-003] [FR-033] parses the session snapshot', () => {
    expect(SessionResponseSchema.parse(session)).toEqual(session);
  });
  it('[US-003] accepts a real Cognito sub that is not an RFC 9562 UUID', () => {
    expect(
      SessionResponseSchema.safeParse({ ...session, sub: '4225a474-1091-7070-d53c-2952ad3366ca' })
        .success,
    ).toBe(true);
  });
  it('[US-003] rejects non-active status, bad sub, bad language, extra keys', () => {
    for (const bad of [
      { ...session, status: 'locked' },
      { ...session, sub: 'abc' },
      { ...session, language: 'de' },
      { ...session, extra: 1 },
      { ...session, createdAt: 'yesterday' },
    ]) {
      expect(SessionResponseSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('[US-007] [US-013] [US-065] SessionResponseSchema 002 fields', () => {
  it('[US-013] [FR-029] carries staffRoles, pendingAcceptances, exportReady and mfaResetPending', () => {
    const full = {
      ...session,
      sub: '4225a474-1091-7070-d53c-2952ad3366ca',
      staffRoles: ['support', 'admin'],
      pendingAcceptances: [
        { docType: 'terms', seq: 2 },
        { docType: 'disc1', seq: 1 },
      ],
      exportReady: {
        exportId: '01JFA2B3C4D5E6F7G8H9J0K1L2',
        availableUntil: '2026-12-29T10:05:00Z',
      },
      mfaResetPending: true,
    };
    expect(SessionResponseSchema.parse(full)).toEqual(full);
  });
  it('[US-007] rejects unknown roles, unacceptable doc types and a missing mfaResetPending', () => {
    for (const bad of [
      { ...session, staffRoles: ['root'] },
      { ...session, pendingAcceptances: [{ docType: 'privacy', seq: 0 }] },
      { ...session, pendingAcceptances: [{ docType: 'ai-disclaimer', seq: 1 }] },
      { ...session, mfaResetPending: undefined },
    ]) {
      expect(SessionResponseSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('LanguageRequestSchema', () => {
  it('[US-015] [FR-033] accepts fr and en only', () => {
    expect(LanguageRequestSchema.safeParse({ language: 'fr' }).success).toBe(true);
    expect(LanguageRequestSchema.safeParse({ language: 'en' }).success).toBe(true);
    expect(LanguageRequestSchema.safeParse({ language: 'es' }).success).toBe(false);
    expect(LanguageRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('ChangePasswordRequestSchema', () => {
  it('[US-005] [FR-012] accepts a valid change', () => {
    expect(
      ChangePasswordRequestSchema.safeParse({
        currentPassword: 'x',
        newPassword: 'Truffe2027xyzw',
      }).success,
    ).toBe(true);
  });
  it('[US-005] [FR-002] applies the password rule to the new password only', () => {
    const weak = ChangePasswordRequestSchema.safeParse({
      currentPassword: 'old',
      newPassword: 'weak',
    });
    expect(weak.success).toBe(false);
    if (!weak.success) expect(weak.error.issues[0]?.message).toBe('password_rule');
    expect(
      ChangePasswordRequestSchema.safeParse({ currentPassword: '', newPassword: 'Truffe2027xyzw' })
        .success,
    ).toBe(false);
  });
});

describe('MFA schemas', () => {
  it('[US-006] [FR-015] TotpCodeSchema accepts exactly six digits', () => {
    expect(TotpCodeSchema.safeParse('123456').success).toBe(true);
    for (const bad of ['12345', '1234567', 'abcdef', '12 456', '']) {
      expect(TotpCodeSchema.safeParse(bad).success).toBe(false);
    }
  });
  it('[US-006] [FR-015] MfaDisableRequestSchema requires password and code', () => {
    expect(MfaDisableRequestSchema.safeParse({ password: 'p', code: '123456' }).success).toBe(true);
    expect(MfaDisableRequestSchema.safeParse({ password: '', code: '123456' }).success).toBe(false);
    expect(MfaDisableRequestSchema.safeParse({ password: 'p' }).success).toBe(false);
  });
  it('[US-006] [FR-015] MFA setup and enable schemas', () => {
    expect(MfaSetupRequestSchema.safeParse({ password: 'p' }).success).toBe(true);
    expect(MfaSetupRequestSchema.safeParse({ password: '' }).success).toBe(false);
    expect(MfaSetupResponseSchema.safeParse({ secretCode: 'JBSWY3DPEHPK3PXP' }).success).toBe(true);
    expect(MfaSetupResponseSchema.safeParse({ secretCode: 'jbswy3dpehpk3pxp' }).success).toBe(
      false,
    );
    expect(MfaSetupResponseSchema.safeParse({ secretCode: 'ABC' }).success).toBe(false);
    expect(MfaEnableRequestSchema.safeParse({ password: 'p', code: '123456' }).success).toBe(true);
    expect(MfaEnableRequestSchema.safeParse({ password: 'p', code: '12345' }).success).toBe(false);
  });
  it('[US-002] [FR-003] ConsentsRequestSchema reuses the sign-up consent rules', () => {
    const ok = { acceptTerms: true, acceptPrivacy: true, ageConfirmed: true, locale: 'fr' };
    expect(ConsentsRequestSchema.safeParse(ok).success).toBe(true);
    expect(ConsentsRequestSchema.safeParse({ ...ok, timeZone: 'Europe/Paris' }).success).toBe(true);
    expect(ConsentsRequestSchema.safeParse({ ...ok, timeZone: 'Nope/Zone' }).success).toBe(false);
    const bad = ConsentsRequestSchema.safeParse({ ...ok, acceptTerms: false });
    expect(bad.success ? '' : bad.error.issues[0]?.message).toBe('required');
    expect(ConsentsRequestSchema.safeParse({ ...ok, email: 'a@b.fr' }).success).toBe(false);
  });
  it('[US-006] MfaStateResponseSchema parses the state', () => {
    expect(MfaStateResponseSchema.parse({ mfaEnabled: true, changed: false })).toEqual({
      mfaEnabled: true,
      changed: false,
    });
    expect(MfaStateResponseSchema.safeParse({ mfaEnabled: true }).success).toBe(false);
  });
});

describe('identity constants', () => {
  it('[NFR-011] [FR-004] limits match the spec (CL-04, CL-06, CL-07)', () => {
    expect(IDENTITY_LIMITS.lockout).toEqual({ limit: 5, windowSec: 900 });
    expect(IDENTITY_LIMITS.resendPerEmail).toEqual({ limit: 5, windowSec: 3600 });
    expect(IDENTITY_LIMITS.signUpPerIp).toEqual({ limit: 10, windowSec: 3600 });
    expect(IDENTITY_LIMITS.signUpPerEmail).toEqual({ limit: 3, windowSec: 3600 });
    expect(IDENTITY_LIMITS.changePassword).toEqual({ limit: 5, windowSec: 900 });
    expect(IDENTITY_LIMITS.mfaDisable).toEqual({ limit: 5, windowSec: 900 });
    expect(IDENTITY_LIMITS.signOutAll).toEqual({ limit: 10, windowSec: 3600 });
    expect(IDENTITY_LIMITS.mfaEnable).toEqual({ limit: 5, windowSec: 900 });
    expect(IDENTITY_LIMITS.consents).toEqual({ limit: 5, windowSec: 900 });
    expect(NEUTRAL_RESPONSE_FLOOR_MS).toBe(1500);
  });
  it('[NFR-014] [FR-194] 001 audit actions (14) plus the 26 of 002 , 2 of 003, 4 of 008 and 6 of 009', () => {
    expect(AUDIT_ACTIONS).toHaveLength(14 + 26 + 2 + 4 + 6);
    expect(isAuditAction('auth.signin.locked')).toBe(true);
    expect(isAuditAction('auth.unknown')).toBe(false);
    expect(new Set(AUDIT_ACTIONS).size).toBe(14 + 26 + 2 + 4 + 6);
  });
});
