// Label helpers of the back office [US-065] [FR-192]: typed access to dynamic catalogue keys.
import type { AdminUserAction } from '../api/admin.ts';

export type Translate = (key: string, options?: Record<string, unknown>) => string;

const ACTION_KEYS: Record<AdminUserAction, string> = {
  disable: 'disable',
  enable: 'enable',
  'resend-verification': 'resendVerification',
  'quota-reset': 'resetQuota',
  'suppression-clear': 'clearSuppression',
  'mfa-reset': 'resetMfa',
  deletion: 'deleteAccount',
};

export function actionLabel(t: Translate, action: AdminUserAction): string {
  return t(`admin:actions.${ACTION_KEYS[action]}`);
}

/** Label of an audit action code; unknown codes are returned as-is. */
export function auditActionLabel(t: Translate, code: string): string {
  const key = `audit.actions.${code.replaceAll('.', '_')}`;
  return t(`admin:${key}`, { defaultValue: code });
}
