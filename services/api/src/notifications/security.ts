// In-app notifications of security events [FR-017] [FR-100] (CL-17): password, email, MFA and sign-out-everywhere.
// The instant is captured ONCE by the request, together with the event id, and passed to `writeNotification` as `at`
// (data-model 2.5, F-03), so a repeated call with the same event id is a no-op. Best effort: the security change is
// already done, so a failure is logged (no content) and never fails the request.
import { randomUUID } from 'node:crypto';
import { logger } from '../platform/logger.ts';
import { writeNotification } from './write.ts';

export const SECURITY_EVENTS = {
  passwordChanged: {
    type: 'security_password_changed',
    titleKey: 'notifications.security.passwordChanged',
  },
  emailChanged: { type: 'security_email_changed', titleKey: 'notifications.security.emailChanged' },
  mfaEnabled: { type: 'security_mfa_changed', titleKey: 'notifications.security.mfaEnabled' },
  mfaDisabled: { type: 'security_mfa_changed', titleKey: 'notifications.security.mfaDisabled' },
  signedOutAll: {
    type: 'security_signed_out_all',
    titleKey: 'notifications.security.signedOutAll',
  },
} as const;
export type SecurityEvent = keyof typeof SECURITY_EVENTS;

export const SECURITY_LINK = '/app/settings/security';

export interface SecurityNotificationOptions {
  /** Event id captured by the request (defaults to a fresh UUID). Reuse it to make a retry a no-op. */
  eventId?: string | undefined;
  /** Event instant captured by the request (defaults to now). */
  at?: Date | undefined;
}

/** Writes the notification of a security event; returns true when it was written or already existed. */
export async function notifySecurityEvent(
  sub: string,
  event: SecurityEvent,
  options: SecurityNotificationOptions = {},
): Promise<boolean> {
  const { type, titleKey } = SECURITY_EVENTS[event];
  const at = options.at ?? new Date();
  try {
    await writeNotification({
      sub,
      type,
      at: at.toISOString(),
      dedupeKey: `security#${event}#${options.eventId ?? randomUUID()}`,
      titleKey,
      params: {},
      link: SECURITY_LINK,
      now: at,
    });
    return true;
  } catch (error) {
    logger.warn('SecurityNotificationFailed', {
      event: 'SecurityNotificationFailed',
      securityEvent: event,
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return false;
  }
}
