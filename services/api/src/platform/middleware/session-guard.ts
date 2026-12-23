// Session guard middleware [FR-010] [FR-011] [NFR-015] (plan D6, spec CL-08).
// Runs after `authContext` on every protected route. It reads `USER#<sub> / PROFILE` (AP-01, eventually
// consistent, 30-s in-memory cache keyed by `sub`) and answers 401 `UNAUTHORIZED` (`errors.sessionExpired`)
// when `status !== 'active'`, or the token was issued before
// `tokensValidAfter` (`iat < floor(Date.parse(tokensValidAfter) / 1000)`, second precision because the JWT `iat` is in whole seconds). Sign-out-all, password reset and the
// deletion flow of 002 bump `tokensValidAfter`; handlers of the same Lambda call `invalidateSession(sub)` so
// the change is seen at once (other Lambda instances see it within the 30-s TTL).
// Acceptance gate (002 CL-02, D7): `pendingAcceptances(consents, now)` from the legal manifest; a non-empty list gives
// 409 `TERMS_ACCEPTANCE_REQUIRED` (`reason: 'acceptance_pending'`, `pending`) unless the route sets
// `allowPendingAcceptances`. The check runs on every request (the manifest clock moves, the profile is cached).
// A missing profile gives 409 `TERMS_ACCEPTANCE_REQUIRED` (`details.reason = 'consents_missing'`), except on a route
// flagged `allowWithoutProfile`. A DynamoDB failure is fail-closed (503); nothing about the profile or the token reaches logs or responses.
import { type DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { pendingAcceptances, type ConsentsMap } from '@truffe-pet-health/shared/legal/resolve';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../ddb.ts';
import {
  ServiceUnavailableError,
  TermsAcceptanceRequiredError,
  UnauthorizedError,
} from '../errors.ts';
import type { PlatformMiddleware } from './types.ts';

/** i18n key of the 401 returned by the guard (the client signs the user out and shows it). */
export const SESSION_EXPIRED_KEY = 'errors.sessionExpired';

/** `details.reason` of the 409 `TERMS_ACCEPTANCE_REQUIRED` returned when the profile is missing. */
export const CONSENTS_MISSING_REASON = 'consents_missing';

/** `details.reason` of the 409 `TERMS_ACCEPTANCE_REQUIRED` returned when a material document is not accepted (CL-02). */
export const ACCEPTANCE_PENDING_REASON = 'acceptance_pending';

/** Lifetime of a cached profile summary. */
export const SESSION_CACHE_TTL_MS = 30_000;

/** The fields of the PROFILE item the guard needs. */
export interface SessionProfile {
  readonly status: string;
  readonly tokensValidAfter: string;
  /** `PROFILE.consents` (accepted seq per document type); empty when absent. */
  readonly consents?: ConsentsMap;
}

export type ProfileReader = (sub: string) => Promise<SessionProfile | undefined>;

export interface SessionGuardOptions {
  /** Public route: the guard does nothing. */
  public?: boolean;
  /** Route that works without a PROFILE (only `POST /v1/me/consents`, CL-19): a missing profile lets the request through. */
  allowWithoutProfile?: boolean;
  /** Allow-list route (session, acceptances, consents, language, sign-out-all, exports, deletion): no acceptance gate. */
  allowPendingAcceptances?: boolean;
  /** Profile reader (default: DynamoDB `GetItem` on `MAIN_TABLE_NAME`). */
  readProfile?: ProfileReader;
  /** Clock in epoch ms (tests). */
  now?: () => number;
}

interface CacheEntry {
  readonly profile: SessionProfile;
  readonly expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/** Drops the cached profile of `sub` (same-Lambda writes: sign-out-all, language, password reset). */
export const invalidateSession = (sub: string): void => {
  cache.delete(sub);
};

/** Empties the whole cache (tests). */
export const clearSessionCache = (): void => {
  cache.clear();
};

/** Default reader: `GetItem` of the PROFILE item with a projection of the two fields. */
export const dynamoProfileReader =
  (client?: DynamoDBDocumentClient, tableName?: string): ProfileReader =>
  async (sub) => {
    const table = tableName ?? mainTableName();
    const result = await (client ?? getDocClient()).send(
      new GetCommand({
        TableName: table,
        Key: keys.userProfile(sub),
        ProjectionExpression: '#s, tokensValidAfter, consents',
        ExpressionAttributeNames: { '#s': 'status' },
      }),
    );
    const item = result.Item;
    if (item === undefined) return undefined;
    const status: unknown = item.status;
    const tokensValidAfter: unknown = item.tokensValidAfter;
    const consents: unknown = item.consents;
    return {
      status: typeof status === 'string' ? status : '',
      tokensValidAfter: typeof tokensValidAfter === 'string' ? tokensValidAfter : '',
      consents: typeof consents === 'object' && consents !== null ? consents : {},
    };
  };

let defaultReader: ProfileReader | undefined;

/** Replaces the default reader (test setup only: `src/test-setup.ts`). `undefined` restores DynamoDB. */
export const setDefaultProfileReader = (readProfile: ProfileReader | undefined): void => {
  defaultReader = readProfile;
};

const sessionExpired = (reason: string): UnauthorizedError =>
  // The reason stays in `cause` (logs only) and holds no claim or profile value.
  new UnauthorizedError({ messageKey: SESSION_EXPIRED_KEY, cause: new Error(reason) });

export const sessionGuard = (options: SessionGuardOptions = {}): PlatformMiddleware => {
  const now = options.now ?? Date.now;
  return {
    name: 'platform-session-guard',
    before: async (request) => {
      if (options.public === true) return;
      const auth = request.context.auth;
      if (auth === undefined) throw new UnauthorizedError();

      const nowMs = now();
      let entry = cache.get(auth.sub);
      if (entry !== undefined && entry.expiresAt <= nowMs) {
        cache.delete(auth.sub);
        entry = undefined;
      }
      if (entry === undefined) {
        let profile: SessionProfile | undefined;
        try {
          profile = await (options.readProfile ?? defaultReader ?? dynamoProfileReader())(auth.sub);
        } catch (cause) {
          throw new ServiceUnavailableError({ cause });
        }
        if (profile === undefined) {
          // CL-08/CL-19: valid token but no PROFILE = consents never recorded; the client shows the recovery screen.
          if (options.allowWithoutProfile === true) return;
          throw new TermsAcceptanceRequiredError({ details: { reason: CONSENTS_MISSING_REASON } });
        }
        entry = { profile, expiresAt: nowMs + SESSION_CACHE_TTL_MS };
        cache.set(auth.sub, entry);
      }

      const { status, tokensValidAfter } = entry.profile;
      if (status !== 'active') throw sessionExpired('profile is not active');
      const validAfter = Date.parse(tokensValidAfter);
      if (Number.isNaN(validAfter)) throw sessionExpired('tokensValidAfter is not a date');
      if (auth.issuedAt === undefined) throw sessionExpired('missing iat claim');
      if (auth.issuedAt < Math.floor(validAfter / 1000))
        throw sessionExpired('token issued before tokensValidAfter');

      if (options.allowPendingAcceptances === true) return;
      const pending = pendingAcceptances(entry.profile.consents ?? {}, new Date(nowMs));
      if (pending.length > 0) {
        throw new TermsAcceptanceRequiredError({
          details: { reason: ACCEPTANCE_PENDING_REASON, pending },
        });
      }
    },
  };
};
