// Audit actions written by 001 (data-model.md §2.7) [NFR-014].
export const AuditAction = {
  SIGNUP_REQUESTED: 'auth.signup.requested',
  SIGNUP_EXISTING: 'auth.signup.existing',
  EMAIL_VERIFIED: 'auth.email.verified',
  SIGNIN_ATTEMPT: 'auth.signin.attempt',
  SIGNIN_LOCKED: 'auth.signin.locked',
  SIGNIN_SUCCESS: 'auth.signin.success',
  PASSWORD_RESET: 'auth.password.reset',
  PASSWORD_CHANGED: 'auth.password.changed',
  SIGNOUT_ALL: 'auth.signout.all',
  MFA_ENABLED: 'auth.mfa.enabled',
  MFA_DISABLED: 'auth.mfa.disabled',
  MFA_DISABLE_FAILED: 'auth.mfa.disable.failed',
  CONSENTS_RECORDED: 'auth.consents.recorded',
  LANGUAGE_CHANGED: 'account.language.changed',
} as const;

export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];

export const AUDIT_ACTIONS = Object.values(AuditAction) as [AuditAction, ...AuditAction[]];

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && (AUDIT_ACTIONS as readonly string[]).includes(value);
}
