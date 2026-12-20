// Cognito CustomMessage trigger (CL-06, CL-10) [FR-004] [FR-009] [FR-032] [FR-034].
// Renders the FR/EN code emails from the shared catalogue. Cognito substitutes the code through the `{####}`
// placeholder (`event.request.codeParameter`), which must appear in the final message exactly once.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { isSupportedLang } from '@truffe-pet-health/shared/i18n';
import { keys } from '@truffe-pet-health/shared/model/keys';
import type { CustomMessageTriggerEvent, CustomMessageTriggerHandler } from 'aws-lambda';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { RateLimitedError } from '../../platform/errors.ts';
import { logger } from '../../platform/logger.ts';
import { consume, type RateLimitDeps } from '../../platform/middleware/rate-limit.ts';
import { initRateLimitDeps, rateLimitSubjectHash } from '../../platform/rate-limit-deps.ts';
import { renderEmail, type EmailTemplateName } from '../mail/templates.ts';

initRateLimitDeps();

/** `resend-user`: 5 per rolling hour per user (data-model.md 2.6, FR-004 hard cap). */
export const RESEND_USER_LIMIT = { scope: 'resend-user', limit: 5, windowSec: 3600 } as const;

const TEMPLATE_BY_TRIGGER: Readonly<Record<string, EmailTemplateName>> = {
  CustomMessage_SignUp: 'verification',
  CustomMessage_ResendCode: 'resend',
  CustomMessage_ForgotPassword: 'resetCode',
  CustomMessage_UpdateUserAttribute: 'attributeVerification',
  CustomMessage_VerifyUserAttribute: 'attributeVerification',
};

const resolveLanguage = async (
  sub: string | undefined,
  locale: string | undefined,
): Promise<string> => {
  if (sub !== undefined && sub !== '') {
    try {
      const out = await getDocClient().send(
        new GetCommand({
          TableName: mainTableName(),
          Key: keys.userProfile(sub),
          ConsistentRead: true,
        }),
      );
      const language: unknown = out.Item?.language;
      if (typeof language === 'string' && isSupportedLang(language)) return language;
    } catch {
      logger.warn('CUSTOM_MESSAGE_PROFILE_LOOKUP_FAILED');
    }
  }
  return locale !== undefined && isSupportedLang(locale) ? locale : 'fr';
};

const enforceResendCap = async (sub: string): Promise<void> => {
  const deps: RateLimitDeps = {
    client: getDocClient(),
    tableName: mainTableName(),
    subjectHash: rateLimitSubjectHash,
  };
  let result;
  try {
    result = await consume({
      deps,
      scope: RESEND_USER_LIMIT.scope,
      subjectHash: await rateLimitSubjectHash('sub', sub),
      limit: RESEND_USER_LIMIT.limit,
      windowSec: RESEND_USER_LIMIT.windowSec,
    });
  } catch {
    // The API route has its own limits: a counter outage must not block every code email.
    logger.warn('RESEND_USER_LIMIT_UNAVAILABLE');
    return;
  }
  if (!result.allowed) {
    logger.warn('RESEND_USER_LIMIT_EXCEEDED');
    throw new RateLimitedError({ details: { retryAfter: result.retryAfter } });
  }
};

export const handler: CustomMessageTriggerHandler = async (event: CustomMessageTriggerEvent) => {
  const template = TEMPLATE_BY_TRIGGER[event.triggerSource];
  if (template === undefined) return event;

  const attributes = event.request.userAttributes;
  if (event.triggerSource === 'CustomMessage_ResendCode') {
    const sub = attributes.sub;
    if (sub !== undefined && sub !== '') await enforceResendCap(sub);
  }

  const language = await resolveLanguage(attributes.sub, attributes.locale);
  const rendered = renderEmail(template, language, { code: event.request.codeParameter });

  event.response.emailSubject = rendered.subject;
  event.response.emailMessage = rendered.html;
  return event;
};
