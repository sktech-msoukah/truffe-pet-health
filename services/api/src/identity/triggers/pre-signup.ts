// Cognito pre-sign-up trigger (CL-01) [US-001] [FR-003] [NFR-011].
// Accepts only `PreSignUp_SignUp` whose `clientMetadata.nonce` equals, in constant time, the nonce of the fresh
// (<= 5 min) PendingSignUp item of the email HMAC. Never auto-confirms nor auto-verifies. Generic error message.
import { timingSafeEqual } from 'node:crypto';
import type { PreSignUpTriggerEvent } from 'aws-lambda';
import { logger } from '../../platform/logger.ts';
import { emailHmac } from '../../platform/secrets.ts';
import { getPendingSignUp, type PendingSignUpItem } from '../profile.ts';

/** Maximum age of the pending item's nonce. */
export const NONCE_MAX_AGE_MS = 5 * 60 * 1000;

/** Generic message returned to Cognito (and so to the caller) for every rejection. */
export const REJECT_MESSAGE = 'Sign-up not allowed';

export type RejectReason =
  | 'TRIGGER_SOURCE'
  | 'NO_EMAIL'
  | 'NO_NONCE'
  | 'NO_PENDING'
  | 'NONCE_EXPIRED'
  | 'NONCE_MISMATCH'
  | 'LOOKUP_ERROR';

const reject = (reason: RejectReason): never => {
  logger.warn('SignUpRejected', { reason });
  throw new Error(REJECT_MESSAGE);
};

const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};

export const handler = async (event: PreSignUpTriggerEvent): Promise<PreSignUpTriggerEvent> => {
  if (event.triggerSource !== 'PreSignUp_SignUp') return reject('TRIGGER_SOURCE');

  const email = event.request.userAttributes?.email;
  if (!email) return reject('NO_EMAIL');
  const nonce = event.request.clientMetadata?.nonce;
  if (!nonce) return reject('NO_NONCE');

  let item: PendingSignUpItem | undefined;
  try {
    item = await getPendingSignUp(await emailHmac(email));
  } catch {
    return reject('LOOKUP_ERROR');
  }
  if (!item || typeof item.nonce !== 'string') return reject('NO_PENDING');

  const issuedAt = typeof item.nonceIssuedAt === 'string' ? Date.parse(item.nonceIssuedAt) : NaN;
  if (
    Number.isNaN(issuedAt) ||
    Date.now() - issuedAt > NONCE_MAX_AGE_MS ||
    issuedAt - Date.now() > 60_000
  ) {
    return reject('NONCE_EXPIRED');
  }
  if (!safeEqual(nonce, item.nonce)) return reject('NONCE_MISMATCH');

  event.response.autoConfirmUser = false;
  event.response.autoVerifyEmail = false;
  event.response.autoVerifyPhone = false;
  return event;
};
