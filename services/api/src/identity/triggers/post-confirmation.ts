// Cognito PostConfirmation trigger (plan CL-02) [FR-003] [FR-006] [FR-009] [NFR-014] [NFR-015].
// - ConfirmSignUp: pending SIGNUP# item -> UserProfile + 3 consents (idempotent), audit `auth.email.verified`.
// - ConfirmForgotPassword: global sign-out, `tokensValidAfter` bump, "password reset" security email, audit.
import type {
  Context,
  PostConfirmationTriggerEvent,
  PostConfirmationTriggerHandler,
} from 'aws-lambda';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { isSupportedLang } from '@truffe-pet-health/shared/i18n';
import { NotFoundError } from '../../platform/errors.ts';
import { logger, metrics } from '../../platform/logger.ts';
import { writeAudit } from '../../platform/audit.ts';
import { emailHmac, normaliseEmail } from '../../platform/secrets.ts';
import { adminUserGlobalSignOut } from '../cognito.ts';
import { getMailer } from '../mail/mailer.ts';
import {
  bumpTokensValidAfter,
  createProfileWithConsents,
  DEFAULT_TIME_ZONE,
  getPendingSignUp,
  getProfile,
  type UserProfileItem,
} from '../profile.ts';

/** Production metric (EMF): global sign-out failed after a password reset. */
export const RESET_SIGN_OUT_FAILED_METRIC = 'ResetSignOutFailed';

const formatInstant = (
  at: Date,
  lang: string,
  timeZone: string,
): { date: string; time: string } => {
  const locale = lang === 'en' ? 'en-GB' : 'fr-FR';
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat(locale, { timeZone: tz });
  } catch {
    tz = DEFAULT_TIME_ZONE;
  }
  return {
    date: new Intl.DateTimeFormat(locale, { timeZone: tz, dateStyle: 'long' }).format(at),
    time: new Intl.DateTimeFormat(locale, { timeZone: tz, timeStyle: 'short' }).format(at),
  };
};

const audit = (action: AuditAction, sub: string, correlationId: string): Promise<void> =>
  writeAudit(
    { action, actorId: sub, targetType: 'user', targetId: sub, correlationId },
    { bestEffort: true },
  );

const confirmSignUp = async (sub: string, email: string, correlationId: string): Promise<void> => {
  if ((await getProfile(sub)) !== undefined) {
    // N1-a: already created on an earlier invocation (retry) or by the consent recovery path.
    logger.info('ProfileAlreadyExists', { correlationId });
    return;
  }
  const hmac = await emailHmac(normaliseEmail(email));
  const pending = await getPendingSignUp(hmac);
  if (pending === undefined) {
    // Already confirmed on an earlier invocation, or the record expired: never block the confirmation.
    logger.warn('SIGNUP_RECORD_MISSING', { correlationId });
    return;
  }
  const result = await createProfileWithConsents({ sub, emailHmac: hmac, pending });
  logger.info('PROFILE_CREATION_DONE', { result, correlationId });
  await audit(AuditAction.EMAIL_VERIFIED, sub, correlationId);
};

const confirmForgotPassword = async (
  event: PostConfirmationTriggerEvent,
  sub: string,
  email: string,
  correlationId: string,
): Promise<void> => {
  // F-4: the epoch bump (session guard) comes first, the audit entry is written either way, then the global
  // sign-out; if it fails we log, emit a metric and rethrow (fail behaviour unchanged).
  let profile: UserProfileItem | undefined;
  try {
    await bumpTokensValidAfter(sub);
    profile = await getProfile(sub);
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
    logger.warn('PROFILE_MISSING_ON_RESET', { correlationId });
  }
  await audit(AuditAction.PASSWORD_RESET, sub, correlationId);
  try {
    await adminUserGlobalSignOut(event.userPoolId, event.userName);
  } catch (err) {
    logger.error('RESET_SIGN_OUT_FAILED', {
      correlationId,
      errorName: err instanceof Error ? err.name : 'unknown',
    });
    metrics.addMetric(RESET_SIGN_OUT_FAILED_METRIC, 'Count', 1);
    metrics.publishStoredMetrics();
    throw err;
  }
  const attrLang = event.request.userAttributes.locale;
  const lang = profile?.language ?? (isSupportedLang(attrLang) ? attrLang : 'fr');
  const { date, time } = formatInstant(new Date(), lang, profile?.timeZone ?? DEFAULT_TIME_ZONE);
  try {
    await getMailer().send({
      to: email,
      template: 'passwordResetDone',
      lang,
      params: { date, time },
    });
  } catch {
    logger.warn('SECURITY_EMAIL_FAILED', { correlationId });
  }
};

export const handler: PostConfirmationTriggerHandler = async (
  event: PostConfirmationTriggerEvent,
  context?: Context,
) => {
  const correlationId = context?.awsRequestId ?? 'unknown';
  const { sub, email } = event.request.userAttributes;
  if (sub === undefined || email === undefined) {
    logger.error('TRIGGER_ATTRIBUTES_MISSING', { correlationId });
    return event;
  }
  if (event.triggerSource === 'PostConfirmation_ConfirmSignUp') {
    await confirmSignUp(sub, email, correlationId);
  } else if (event.triggerSource === 'PostConfirmation_ConfirmForgotPassword') {
    await confirmForgotPassword(event, sub, email, correlationId);
  }
  return event;
};
