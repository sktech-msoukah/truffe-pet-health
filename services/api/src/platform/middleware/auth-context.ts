// Auth context middleware [PFR-015] [NFR-009].
// Reads the caller identity from `requestContext.authorizer.jwt.claims` (HTTP API v2 JWT authorizer). The
// authorizer has already checked signature, issuer, expiry and client id; this layer only builds a typed,
// strict view of the claims. On a protected route, missing or unexpected claims give 401 `UNAUTHORIZED`.
// Claims are never logged (they hold the Cognito username and, for id tokens, the email).
import { z } from 'zod';
import {
  STAFF_GROUPS,
  StaffGroupSchema,
  type StaffGroup,
} from '@truffe-pet-health/shared/api/whoami';
import { UnauthorizedError } from '../errors.ts';
import type { AuthContext, HttpEvent, PlatformMiddleware } from './types.ts';

export type JwtClaims = Readonly<Record<string, unknown>>;

// Cognito subs are 8-4-4-4-12 hex GUIDs but not always RFC 9562 (variant nibble), so z.uuid() rejects real ones.
const SubSchema = z.guid();

/** Returns the JWT claims of an HTTP API v2 event, or `undefined` when the route had no authorizer. */
export const readJwtClaims = (event: HttpEvent): JwtClaims | undefined => {
  const requestContext = event.requestContext as { authorizer?: { jwt?: { claims?: unknown } } };
  const claims = requestContext.authorizer?.jwt?.claims;
  return typeof claims === 'object' && claims !== null ? (claims as JwtClaims) : undefined;
};

const splitGroupList = (value: string): string[] => {
  const trimmed = value.trim();
  if (trimmed === '') return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    // JSON array (`["admin","support"]`) or the HTTP API rendering of a list claim (`[admin support]`).
    if (trimmed.includes('"')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed))
          return parsed.filter((item): item is string => typeof item === 'string');
      } catch {
        // fall through to the bracket form
      }
    }
    return trimmed
      .slice(1, -1)
      .split(/[\s,]+/)
      .filter((item) => item !== '');
  }
  return trimmed.split(/[\s,]+/).filter((item) => item !== '');
};

/**
 * Parses `cognito:groups`, which arrives as an array or as a string such as `[admin support]`.
 * Unknown groups are dropped (they grant nothing); the result is unique and in contract order.
 */
export const parseGroups = (value: unknown): StaffGroup[] => {
  const raw = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim())
    : typeof value === 'string'
      ? splitGroupList(value)
      : [];
  const known = new Set<StaffGroup>();
  for (const item of raw) {
    const parsed = StaffGroupSchema.safeParse(item);
    if (parsed.success) known.add(parsed.data);
  }
  return STAFF_GROUPS.filter((group) => known.has(group));
};

/** Epoch-seconds claim: a number or a numeric string (HTTP API coerces claims to strings). */
const parseEpochSeconds = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d{1,12}$/.test(value)) return Number(value);
  return undefined;
};

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

const unauthorized = (reason: string): UnauthorizedError =>
  // The reason stays in `cause` (logs only, never in the response); it holds no claim value.
  new UnauthorizedError({ cause: new Error(reason) });

/** Builds the typed auth context from JWT claims, or throws `UnauthorizedError`. */
export const toAuthContext = (claims: JwtClaims | undefined): AuthContext => {
  if (claims === undefined) throw unauthorized('missing JWT claims');
  const sub = SubSchema.safeParse(claims.sub);
  if (!sub.success) throw unauthorized('missing or malformed sub claim');
  if (claims.token_use !== 'access') throw unauthorized('token_use is not access');
  const clientId = nonEmptyString(claims.client_id);
  if (clientId === undefined) throw unauthorized('missing client_id claim');
  return {
    sub: sub.data,
    groups: parseGroups(claims['cognito:groups']),
    tokenUse: 'access',
    clientId,
    authTime: parseEpochSeconds(claims.auth_time),
    issuedAt: parseEpochSeconds(claims.iat),
  };
};

/** Reads the auth context of an event, or throws `UnauthorizedError`. */
export const readAuthContext = (event: HttpEvent): AuthContext =>
  toAuthContext(readJwtClaims(event));

export interface AuthContextOptions {
  /** Public route (`PUBLIC_ROUTES`): no claims are read and `context.auth` stays undefined. */
  public?: boolean;
}

export const authContext = (options: AuthContextOptions = {}): PlatformMiddleware => ({
  name: 'platform-auth-context',
  before: (request) => {
    if (options.public === true) {
      delete request.context.auth;
      return;
    }
    request.context.auth = readAuthContext(request.event);
  },
});
