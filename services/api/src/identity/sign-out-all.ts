// POST /v1/me/sign-out-all [US-005] [FR-010] [NFR-015] [NFR-014]: ends every session of the account.
// Per-account limit `signout-all-sub` (10 per hour). Order: Cognito `AdminUserGlobalSignOut` (refresh tokens
// revoked), PROFILE.tokensValidAfter = now (the session guard then rejects every older access token), local cache
// invalidation (other Lambda instances see it within the 30-s TTL), audit `auth.signout.all`.
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { notifySecurityEvent } from '../notifications/security.ts';
import { writeAudit } from '../platform/audit.ts';
import { noContent } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { invalidateSession } from '../platform/middleware/session-guard.ts';
import { adminUserGlobalSignOut } from './cognito.ts';
import { bumpTokensValidAfter } from './profile.ts';

/** Per-account limit of the route (data-model 2.6, scope `signout-all-sub`). */
export const SIGN_OUT_ALL_RATE_LIMIT: RateLimitOptions = {
  scope: 'signout-all-sub',
  key: 'sub',
  ...IDENTITY_LIMITS.signOutAll,
};

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

export const postSignOutAll = route(
  { allowPendingAcceptances: true, rateLimit: [SIGN_OUT_ALL_RATE_LIMIT] },
  async ({ auth, correlationId }) => {
    const { sub } = auth;
    await adminUserGlobalSignOut(userPoolId(), sub);
    await bumpTokensValidAfter(sub);
    invalidateSession(sub);
    await writeAudit({
      action: AuditAction.SIGNOUT_ALL,
      actorId: sub,
      targetType: 'user',
      targetId: sub,
      correlationId: correlationId ?? '',
    });
    await notifySecurityEvent(sub, 'signedOutAll', { eventId: correlationId });
    return noContent({ correlationId });
  },
);
