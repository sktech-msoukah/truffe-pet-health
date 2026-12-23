// Staff guard middleware [FR-014] [FR-190] [NFR-013] (plan D8, spec CL-16).
// Runs after the session guard on every `/v1/admin/*` route. The access token's `cognito:groups` claim must hold an
// allowed role AND a live Cognito check must confirm it: `AdminGetUser` (`UserMFASettingList` contains
// `SOFTWARE_TOKEN_MFA`) and `AdminListGroupsForUser`, both read on every cache miss, positive results cached 60 s per `sub` (negative ones are re-read each call).
// Any failure or mismatch gives 404 `NOT_FOUND` (nothing tells a caller the route exists). Group grants take effect at
// the next token refresh, removals within 60 s (or at once through `invalidateStaff(sub)` on the same Lambda).
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { STAFF_GROUPS, type StaffGroup } from '@truffe-pet-health/shared/api/whoami';
import { NotFoundError } from '../errors.ts';
import type { PlatformMiddleware } from './types.ts';

/** Cognito TOTP marker in `UserMFASettingList`. */
export const SOFTWARE_TOKEN_MFA = 'SOFTWARE_TOKEN_MFA';

/** Lifetime of a cached live check. */
export const STAFF_CACHE_TTL_MS = 60_000;

/** What Cognito says right now about an account. */
export interface LiveStaff {
  readonly mfaEnabled: boolean;
  readonly groups: readonly StaffGroup[];
}

export type StaffReader = (sub: string) => Promise<LiveStaff>;

export interface StaffGuardOptions {
  /** Roles allowed on the route (any of). */
  roles: readonly StaffGroup[];
  /** Live reader (default: Cognito `AdminGetUser` + `AdminListGroupsForUser`). */
  readStaff?: StaffReader;
  /** Clock in epoch ms (tests). */
  now?: () => number;
}

interface CacheEntry {
  readonly live: LiveStaff;
  readonly expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/** Drops the cached live check of `sub` (same-Lambda changes of MFA or roles). */
export const invalidateStaff = (sub: string): void => {
  cache.delete(sub);
};

/** Empties the whole cache (tests). */
export const clearStaffCache = (): void => {
  cache.clear();
};

let client: CognitoIdentityProviderClient | undefined;

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

/** Default reader: both Cognito reads run on every call (no early exit, same work for every caller). */
export const cognitoStaffReader: StaffReader = async (sub) => {
  client ??= new CognitoIdentityProviderClient({});
  const cognito = client;
  const pool = userPoolId();
  const listGroups = async (): Promise<string[]> => {
    const names: string[] = [];
    let token: string | undefined;
    do {
      const page = await cognito.send(
        new AdminListGroupsForUserCommand({ UserPoolId: pool, Username: sub, NextToken: token }),
      );
      for (const group of page.Groups ?? []) if (group.GroupName) names.push(group.GroupName);
      token = page.NextToken;
    } while (token !== undefined);
    return names;
  };
  const [user, names] = await Promise.all([
    cognito.send(new AdminGetUserCommand({ UserPoolId: pool, Username: sub })),
    listGroups(),
  ]);
  return {
    mfaEnabled: (user.UserMFASettingList ?? []).includes(SOFTWARE_TOKEN_MFA),
    groups: STAFF_GROUPS.filter((group) => names.includes(group)),
  };
};

const notFound = (reason: string, cause?: unknown): NotFoundError =>
  // The reason stays in `cause` (logs only); the response is the plain 404.
  new NotFoundError({ cause: cause ?? new Error(reason) });

export const staffGuard = (options: StaffGuardOptions): PlatformMiddleware => {
  const now = options.now ?? Date.now;
  return {
    name: 'platform-staff-guard',
    before: async (request) => {
      const auth = request.context.auth;
      if (auth === undefined) throw notFound('no auth context');
      const claimed = auth.groups.filter((group) => options.roles.includes(group));
      if (claimed.length === 0) throw notFound('no allowed role in token');

      const nowMs = now();
      const readLive = async (): Promise<CacheEntry> => {
        try {
          const live = await (options.readStaff ?? cognitoStaffReader)(auth.sub);
          return { live, expiresAt: nowMs + STAFF_CACHE_TTL_MS };
        } catch (cause) {
          throw notFound('cognito check failed', cause);
        }
      };
      const confirmedRoles = (live: LiveStaff): StaffGroup[] =>
        live.mfaEnabled
          ? STAFF_GROUPS.filter((group) => claimed.includes(group) && live.groups.includes(group))
          : [];

      let entry = cache.get(auth.sub);
      if (entry !== undefined && entry.expiresAt <= nowMs) {
        cache.delete(auth.sub);
        entry = undefined;
      }
      let verified = entry === undefined ? [] : confirmedRoles(entry.live);
      // A cached grant only ever allows: if it does not confirm the claimed role (new role, MFA just enabled),
      // Cognito is read again before denying, so a change takes effect at once.
      if (entry === undefined || verified.length === 0) {
        entry = await readLive();
        verified = confirmedRoles(entry.live);
      }
      if (!entry.live.mfaEnabled) throw notFound('mfa not enabled');
      if (verified.length === 0) throw notFound('role not confirmed by cognito');
      // Only a confirmed grant is cached; negative results are re-checked on every call.
      cache.set(auth.sub, entry);
      request.context.staffRoles = verified;
    },
  };
};
