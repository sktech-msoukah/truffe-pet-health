// Public resend of the verification code [US-002] [FR-004] [FR-005] [NFR-011] (CL-04, CL-06).
// `POST /v1/auth/resend-code`: Cognito `ResendConfirmationCode` is called only when a pending sign-up exists (its TTL
// is refreshed). Same 202 body and latency floor in every case, so existence is not revealed.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  RESEND_ACCEPTED_STATUS,
  ResendCodeRequestSchema,
  type ResendCodeRequest,
} from '@truffe-pet-health/shared/api/auth';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { ATTR, keys, TTL_SECONDS } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { EmailDeliveryUnavailableError, RateLimitedError } from '../platform/errors.ts';
import type { HttpResponse } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import type { HttpRequest, RouteOptions } from '../platform/middleware/index.ts';
import { emailHmac, normaliseEmail } from '../platform/secrets.ts';
import { resendConfirmationCode } from './cognito.ts';
import { assertEmailCapNotSet, setEmailCap } from './email-cap.ts';
import { getPendingSignUp } from './profile.ts';
import { acceptedResponse, isCognitoError, requireEnv, waitForFloor } from './sign-up.ts';

export const resendCodeRouteOptions: RouteOptions<undefined, undefined, ResendCodeRequest, true> = {
  public: true,
  schemas: { body: ResendCodeRequestSchema },
  rateLimit: [
    { scope: 'resend-ip', key: 'ip', ...IDENTITY_LIMITS.resendPerIp, failOpen: false },
    { scope: 'resend-email', key: 'email', ...IDENTITY_LIMITS.resendPerEmail, failOpen: false },
  ],
};

type ResendHttpRequest = HttpRequest<undefined, undefined, ResendCodeRequest, true>;

/** `POST /v1/auth/resend-code`. */
export const resendCodeHandler = async (request: ResendHttpRequest): Promise<HttpResponse> => {
  const startedAt = Date.now();
  // F-3: the global email-cap flag is checked before any per-email branching.
  try {
    await assertEmailCapNotSet();
  } catch (err) {
    await waitForFloor(startedAt);
    throw err;
  }
  const email = normaliseEmail(request.body.email);
  const hmac = await emailHmac(email);
  const pending = await getPendingSignUp(hmac);

  if (pending !== undefined) {
    try {
      await resendConfirmationCode(requireEnv('WEB_CLIENT_ID'), email);
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.pendingSignUp(hmac),
          UpdateExpression: 'SET #ttl = :ttl',
          ConditionExpression: 'attribute_exists(PK) AND #ttl > :nowSec',
          ExpressionAttributeNames: { '#ttl': ATTR.TTL },
          ExpressionAttributeValues: {
            ':ttl': Math.floor(Date.now() / 1000) + TTL_SECONDS.pendingSignUp,
            ':nowSec': Math.floor(Date.now() / 1000),
          },
        }),
      );
    } catch (err) {
      if (err instanceof RateLimitedError && isCognitoError(err, 'LimitExceededException')) {
        await setEmailCap().catch((flagErr: unknown) => {
          logger.error('EMAIL_CAP_FLAG_WRITE_FAILED', {
            errorName: flagErr instanceof Error ? flagErr.name : 'unknown',
          });
        });
        await waitForFloor(startedAt);
        throw new EmailDeliveryUnavailableError({ cause: err });
      }
      if (err instanceof RateLimitedError) throw err;
      // Unknown user, already confirmed, item expired meanwhile: stay neutral.
      logger.info('Resend skipped', { errorName: err instanceof Error ? err.name : 'unknown' });
    }
  }

  await waitForFloor(startedAt);
  return acceptedResponse({ status: RESEND_ACCEPTED_STATUS }, request.correlationId);
};
