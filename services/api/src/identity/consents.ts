// POST /v1/me/consents [US-002] [FR-003] [FR-006] [NFR-014] [NFR-015] (CL-19, N1-b/N1-c): consent recovery for a
// signed-in account that has no PROFILE (the post-confirmation write failed or the pending item expired). Same rules
// as sign-up: current legal versions, age declaration, verified email read from Cognito (`AdminGetUser`, never the
// body). One transaction writes PROFILE + the 3 consent records with `source: 'first-sign-in'`; there is no SIGNUP
// item to delete. Idempotent: an existing profile is returned as is (200, no write).
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { ConsentsRequestSchema, type ConsentsRequest } from '@truffe-pet-health/shared/api/me';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { writeAudit } from '../platform/audit.ts';
import { UnauthorizedError } from '../platform/errors.ts';
import { created, ok } from '../platform/http.ts';
import { route, type RouteOptions } from '../platform/middleware/index.ts';
import { readJwtClaims } from '../platform/middleware/auth-context.ts';
import { invalidateSession, SESSION_EXPIRED_KEY } from '../platform/middleware/session-guard.ts';
import { emailHmac, normaliseEmail } from '../platform/secrets.ts';
import { cognitoClient } from './cognito.ts';
import { getCurrentLegalVersions } from './legal-versions.ts';
import { createProfileWithConsents, getProfile, type PendingSignUpItem } from './profile.ts';
import { requireEnv } from './sign-up.ts';
import { toSessionResponse } from './session.ts';

const AGE_DECLARATION_SEQ = 1;
const SOFTWARE_TOKEN_MFA = 'SOFTWARE_TOKEN_MFA';

/** Options of the route: no PROFILE needed (CL-19), `consents-sub` limit (5 per 15 minutes). */
export const consentsRouteOptions: RouteOptions<undefined, undefined, ConsentsRequest, false> = {
  allowWithoutProfile: true,
  allowPendingAcceptances: true,
  schemas: { body: ConsentsRequestSchema },
  rateLimit: [{ scope: 'consents-sub', key: 'sub', ...IDENTITY_LIMITS.consents }],
};

const unauthorized = (reason: string): UnauthorizedError =>
  new UnauthorizedError({ messageKey: SESSION_EXPIRED_KEY, cause: new Error(reason) });

export const postConsents = route(
  consentsRouteOptions,
  async ({ auth, body, event, correlationId }) => {
    const { sub } = auth;

    const existing = await getProfile(sub);
    if (existing !== undefined)
      return ok(toSessionResponse(sub, existing, auth.groups), { correlationId });

    const claimed = readJwtClaims(event)?.username;
    const username = typeof claimed === 'string' && claimed !== '' ? claimed : sub;
    const user = await cognitoClient.send(
      new AdminGetUserCommand({ UserPoolId: requireEnv('USER_POOL_ID'), Username: username }),
    );
    const attr = (name: string): string | undefined =>
      user.UserAttributes?.find((a) => a.Name === name)?.Value;
    const email = attr('email');
    if (email === undefined || email === '' || attr('email_verified') !== 'true') {
      throw unauthorized('email missing or not verified');
    }
    const hmac = await emailHmac(normaliseEmail(email));

    const legal = await getCurrentLegalVersions(body.locale);
    const now = new Date().toISOString();
    const pending: PendingSignUpItem = {
      nonce: '',
      nonceIssuedAt: now,
      language: body.locale,
      ...(body.timeZone === undefined ? {} : { timeZone: body.timeZone }),
      consents: { terms: legal.terms, privacy: legal.privacy, age15: { seq: AGE_DECLARATION_SEQ } },
      acceptedAt: now,
    };
    const result = await createProfileWithConsents({
      sub,
      emailHmac: hmac,
      pending,
      now,
      source: 'first-sign-in',
      pendingKey: null,
      // m4: no session was ever revoked for a profile that did not exist, so the caller's current token stays valid.
      tokensValidAfter: new Date(0).toISOString(),
      mfaEnabled: user.UserMFASettingList?.includes(SOFTWARE_TOKEN_MFA) === true,
    });
    invalidateSession(sub);

    if (result === 'exists') {
      const profile = await getProfile(sub);
      if (profile === undefined) throw unauthorized('profile vanished after conditional failure');
      return ok(toSessionResponse(sub, profile, auth.groups), { correlationId });
    }

    await writeAudit({
      action: AuditAction.CONSENTS_RECORDED,
      actorId: sub,
      targetType: 'user',
      targetId: sub,
      correlationId: correlationId ?? '',
    });
    const profile = await getProfile(sub);
    if (profile === undefined) throw unauthorized('profile not readable after creation');
    return created(toSessionResponse(sub, profile, auth.groups), { correlationId });
  },
);
