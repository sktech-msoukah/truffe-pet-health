// GET /v1/me/session [US-003] [US-015] [FR-007] [FR-033] [NFR-015]: the caller's account snapshot (AP-01).
// The account language overrides the UI language on the client (FR-033). The caller is always the JWT `sub`.
import {
  ACCOUNT_STATUS_ACTIVE,
  SessionResponseSchema,
  type SessionResponse,
} from '@truffe-pet-health/shared/api/me';
import type { StaffRole } from '@truffe-pet-health/shared/api/admin';
import { pendingAcceptances } from '@truffe-pet-health/shared/legal/resolve';
import { UnauthorizedError } from '../platform/errors.ts';
import { ok, parseResponseBody } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import { SESSION_EXPIRED_KEY } from '../platform/middleware/session-guard.ts';
import { getProfile, type UserProfileItem } from './profile.ts';

const exportReadyOf = (
  profile: UserProfileItem,
  now: Date,
): { exportId: string; availableUntil: string } | undefined => {
  const ready = profile.exportReady as { exportId?: unknown; availableUntil?: unknown } | undefined;
  if (typeof ready?.exportId !== 'string' || typeof ready.availableUntil !== 'string') {
    return undefined;
  }
  const until = Date.parse(ready.availableUntil);
  return Number.isFinite(until) && until > now.getTime()
    ? { exportId: ready.exportId, availableUntil: ready.availableUntil }
    : undefined;
};

/** Projects the PROFILE item on the contract (no consent, epoch or key attribute is exposed). */
export const toSessionResponse = (
  sub: string,
  profile: UserProfileItem,
  staffRoles: readonly StaffRole[] = [],
  now: Date = new Date(),
): SessionResponse =>
  parseResponseBody(SessionResponseSchema, {
    sub,
    status: ACCOUNT_STATUS_ACTIVE, // callers go through `loadSession`, which rejects a non-active profile
    language: profile.language,
    timeZone: profile.timeZone,
    mfaEnabled: profile.mfaEnabled,
    createdAt: profile.createdAt,
    // 002 fields (T031): `staffRoles` is the token claim (display only, CL-16), `exportReady` only while not expired,
    // `mfaResetPending` when support reset MFA (`mfaResetAt`) and the user has not enabled it again (CL-18).
    staffRoles: [...staffRoles],
    pendingAcceptances: pendingAcceptances(profile.consents ?? {}, now),
    ...(exportReadyOf(profile, now) === undefined
      ? {}
      : { exportReady: exportReadyOf(profile, now) }),
    mfaResetPending: typeof profile.mfaResetAt === 'string' && profile.mfaEnabled !== true,
    // 004 FR-105 (data-model 2.9): reminder emails to the current address are suppressed (bounce or complaint).
    emailDeliveryIssue: profile.emailDeliveryStatus === 'suppressed',
  });

/**
 * Reads the caller's profile. The session guard answers 409 `CONSENT_REQUIRED` first for a missing profile (CL-19), so
 * the 401 branch is only a defensive fallback (profile deleted between the guard and this read).
 */
export const loadSession = async (
  sub: string,
  staffRoles: readonly StaffRole[] = [],
): Promise<SessionResponse> => {
  const profile = await getProfile(sub);
  if (profile === undefined) {
    throw new UnauthorizedError({
      messageKey: SESSION_EXPIRED_KEY,
      cause: new Error('profile not found'),
    });
  }
  // Same answer as the session guard for a profile that is no longer `active` (deleting: the guard's cache can be stale
  // for a few seconds after the deletion transaction): 401 `SESSION_EXPIRED`, never a 500 from the response schema.
  if (profile.status !== ACCOUNT_STATUS_ACTIVE) {
    throw new UnauthorizedError({
      messageKey: SESSION_EXPIRED_KEY,
      cause: new Error('profile is not active'),
    });
  }
  return toSessionResponse(sub, profile, staffRoles);
};

/** Protected route (JWT authorizer, auth context and session guard from `route`). */
export const getSession = route(
  { allowPendingAcceptances: true },
  async ({ auth, correlationId }) =>
    ok(await loadSession(auth.sub, auth.groups), { correlationId }),
);
