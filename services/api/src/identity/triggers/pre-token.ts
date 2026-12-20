// Cognito pre-token-generation trigger V2 [FR-012] [FR-013] [FR-015] [NFR-009] (CL-20, ADR-0010 amendment 2).
// Removes the `aws.cognito.signin.user.admin` scope from the access token of every app client except the server
// client, on sign-in AND on refresh, so a web token cannot call Cognito self-service APIs directly.
// Fail-closed: if the server client id cannot be read, the scope is suppressed. Never throws, logs no PII.
// Groups are left untouched (`groupOverrideDetails` is never set).
import { getParameter } from '@aws-lambda-powertools/parameters/ssm';
import type { PreTokenGenerationV2TriggerEvent } from 'aws-lambda';
import { logger } from '../../platform/logger.ts';

export const ADMIN_SCOPE = 'aws.cognito.signin.user.admin';
/** Cache duration of the SSM parameter, in seconds (5 min). */
export const CLIENT_ID_CACHE_SECONDS = 300;

/** Upper bound of the SSM lookup, far below the 5 s Cognito trigger timeout (n4). */
export const SSM_LOOKUP_TIMEOUT_MS = 800;

class LookupTimeoutError extends Error {
  override name = 'LookupTimeoutError';
}

const loadServerClientId = async (): Promise<string | undefined> => {
  const name = process.env.SERVER_CLIENT_ID_PARAM;
  if (!name) throw new Error('Missing environment variable SERVER_CLIENT_ID_PARAM');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new LookupTimeoutError('SSM lookup timed out')),
      SSM_LOOKUP_TIMEOUT_MS,
    );
  });
  try {
    const value = await Promise.race([
      getParameter(name, { maxAge: CLIENT_ID_CACHE_SECONDS }),
      timeout,
    ]);
    return value === undefined || value === '' ? undefined : value;
  } finally {
    clearTimeout(timer);
  }
};

export const handler = async (
  event: PreTokenGenerationV2TriggerEvent,
): Promise<PreTokenGenerationV2TriggerEvent> => {
  let serverClientId: string | undefined;
  try {
    serverClientId = await loadServerClientId();
  } catch (error) {
    logger.error('PreTokenLookupFailed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  }

  if (serverClientId !== undefined && event.callerContext?.clientId === serverClientId)
    return event;

  const details = event.response?.claimsAndScopeOverrideDetails ?? {};
  event.response = {
    ...event.response,
    claimsAndScopeOverrideDetails: {
      ...details,
      accessTokenGeneration: {
        ...details.accessTokenGeneration,
        scopesToSuppress: [
          ...new Set([...(details.accessTokenGeneration?.scopesToSuppress ?? []), ADMIN_SCOPE]),
        ],
      },
    },
  };
  return event;
};
