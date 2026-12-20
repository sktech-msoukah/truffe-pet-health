// Asynchronous replay of a sign-up for an existing UNCONFIRMED account [FR-005] [NFR-009] [NFR-011] (CL-03 amendment,
// CL-04 re-amendment 2, D19). Invoked with `InvocationType: Event` by `sign-up.ts` after the neutral 202 is on its way.
// Order: still UNCONFIRMED? -> AdminDeleteUser -> SignUp with the same nonce (the pending item was already written).
// The event carries the password: it is never logged and never persisted (no destination, no DLQ). Logs hold the error name only.
import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { SignUpReplayEventSchema } from '@truffe-pet-health/shared/api/auth';
import { logger } from '../platform/logger.ts';
import { normaliseEmail } from '../platform/secrets.ts';
import { cognitoClient, signUp } from './cognito.ts';
import { setEmailCap } from './email-cap.ts';

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'UnknownError');

const isNamed = (err: unknown, name: string): boolean => {
  const own = (err as { name?: unknown } | null)?.name;
  const cause = (err as { cause?: { name?: unknown } } | null)?.cause?.name;
  return own === name || cause === name;
};

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`Missing environment variable ${name}`);
  return value;
};

/** Lambda entry point of `identity-signup-replay`. */
export const handler = async (event: unknown): Promise<void> => {
  try {
    const input = SignUpReplayEventSchema.parse(event);
    const email = normaliseEmail(input.email);
    const userPoolId = requireEnv('USER_POOL_ID');

    let status: string | undefined;
    try {
      const user = await cognitoClient.send(
        new AdminGetUserCommand({ UserPoolId: userPoolId, Username: email }),
      );
      status = user.UserStatus;
    } catch (err) {
      if (!isNamed(err, 'UserNotFoundException')) throw err;
      logger.info('SIGNUP_REPLAY_SKIPPED', { reason: 'user_not_found' });
      return;
    }
    if (status !== 'UNCONFIRMED') {
      logger.info('SIGNUP_REPLAY_SKIPPED', { reason: 'not_unconfirmed' });
      return;
    }

    await cognitoClient.send(
      new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: email }),
    );
    await signUp({
      clientId: requireEnv('WEB_CLIENT_ID'),
      email,
      password: input.password,
      language: input.locale,
      clientMetadata: { nonce: input.nonce },
    });
    logger.info('Sign-up replayed');
  } catch (err) {
    if (isNamed(err, 'LimitExceededException')) {
      await setEmailCap().catch((flagErr: unknown) => {
        logger.error('EMAIL_CAP_FLAG_WRITE_FAILED', { errorName: errorName(flagErr) });
      });
    }
    logger.error('SIGNUP_REPLAY_FAILED', { errorName: errorName(err) });
    throw err;
  }
};
