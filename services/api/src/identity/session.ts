// GET /v1/me/session [US-003] [US-015] [FR-007] [FR-033] [NFR-015]: the caller's account snapshot (AP-01).
// The account language overrides the UI language on the client (FR-033). The caller is always the JWT `sub`.
import {
  ACCOUNT_STATUS_ACTIVE,
  SessionResponseSchema,
  type SessionResponse,
} from '@truffe-pet-health/shared/api/me';
import { pendingAcceptances, type ConsentsMap } from '@truffe-pet-health/shared/legal/resolve';
import { UnauthorizedError } from '../platform/errors.ts';
import { ok, parseResponseBody } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import { SESSION_EXPIRED_KEY } from '../platform/middleware/session-guard.ts';
import { getProfile, type UserProfileItem } from './profile.ts';

/** Projects the PROFILE item on the contract (no consent, epoch or key attribute is exposed). */
export const toSessionResponse = (sub: string, profile: UserProfileItem): SessionResponse =>
  parseResponseBody(SessionResponseSchema, {
    sub,
    status: profile.status === ACCOUNT_STATUS_ACTIVE ? profile.status : undefined,
    language: profile.language,
    timeZone: profile.timeZone,
    mfaEnabled: profile.mfaEnabled,
    createdAt: profile.createdAt,
    // 002 fields: `pendingAcceptances` from the manifest gate (T012); T031 fills staffRoles, exportReady, mfaResetPending.
    staffRoles: [],
    pendingAcceptances: pendingAcceptances((profile.consents ?? {}) as ConsentsMap, new Date()),
    mfaResetPending: false,
  });

/**
 * Reads the caller's profile. The session guard answers 409 `CONSENT_REQUIRED` first for a missing profile (CL-19), so
 * the 401 branch is only a defensive fallback (profile deleted between the guard and this read).
 */
export const loadSession = async (sub: string): Promise<SessionResponse> => {
  const profile = await getProfile(sub);
  if (profile === undefined) {
    throw new UnauthorizedError({
      messageKey: SESSION_EXPIRED_KEY,
      cause: new Error('profile not found'),
    });
  }
  return toSessionResponse(sub, profile);
};

/** Protected route (JWT authorizer, auth context and session guard from `route`). */
export const getSession = route(
  { allowPendingAcceptances: true },
  async ({ auth, correlationId }) => ok(await loadSession(auth.sub), { correlationId }),
);
