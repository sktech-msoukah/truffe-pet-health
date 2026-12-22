// Account metadata for the back office [US-065] [FR-191] [NFR-010] (spec CL-17, data-model 002 section 3 AP-02).
// The only data a staff member sees about a user: Cognito `AdminGetUser` + `AdminListGroupsForUser`, then single-key
// `GetItem`s on `PROFILE`, `COUNTERS`, `ACTIVITY`, `QUOTA#<month>` and `CONFIG#ai`. The Lambda role is limited to the
// partitions USER#*, DELETION#*, RATE#*, CONFIG#*, SYS#* with no index access (IAM LeadingKeys), so nothing here
// queries an index or reads another sort key (`user-metadata.test.ts` asserts the exact keys). The output goes through
// the strict `UserMetadataSchema`: no display name, pet, document or email address is ever part of it.
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  type AdminGetUserCommandOutput,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import {
  STAFF_ROLES,
  UserMetadataSchema,
  type StaffRole,
  type UserMetadata,
} from '@truffe-pet-health/shared/api/admin';
import { keys, isExpired, type Lang } from '@truffe-pet-health/shared/model/keys';
import { cognitoClient } from '../identity/cognito.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { NotFoundError } from '../platform/errors.ts';

/** Default monthly import quota when `CONFIG#ai` has no value (CL-17). */
export const DEFAULT_MONTHLY_IMPORT_QUOTA = 20;

/** Cache of the `CONFIG#ai` limit, in milliseconds (60 s, AP-02). */
export const CONFIG_CACHE_MS = 60_000;

const SOFTWARE_TOKEN_MFA = 'SOFTWARE_TOKEN_MFA';

export interface UserMetadataDeps {
  /** Clock (tests). */
  now?: () => Date;
}

/** A loaded account: the contract view plus what the actions need (never returned to the client). */
export interface UserSnapshot {
  readonly metadata: UserMetadata;
  /** Cognito username / sub of the account. */
  readonly userId: string;
  /** Address read from Cognito for emails and the Cognito calls; never logged, audited or returned. */
  readonly email: string;
  readonly language: Lang;
  /** `false` for an unconfirmed account that never got a PROFILE. */
  readonly hasProfile: boolean;
  readonly cognitoStatus: string;
}

type Item = Record<string, unknown> | undefined;

let cachedQuota: { value: number; expiresAt: number } | undefined;

/** Test helper: forgets the cached `CONFIG#ai` limit. */
export const clearUserMetadataCache = (): void => {
  cachedQuota = undefined;
};

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

/** Current UTC month as `yyyy-mm` (the QUOTA# sort key). */
export const currentMonth = (at: Date): string => at.toISOString().slice(0, 7);

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;

const attribute = (user: AdminGetUserCommandOutput, name: string): string | undefined =>
  user.UserAttributes?.find((a) => a.Name === name)?.Value;

const isUserNotFound = (error: unknown): boolean =>
  error instanceof Error && error.name === 'UserNotFoundException';

/** Staff roles currently held by `username` in Cognito (all pages). */
export const listStaffRoles = async (username: string): Promise<StaffRole[]> => {
  const names: string[] = [];
  let token: string | undefined;
  do {
    const page = await cognitoClient.send(
      new AdminListGroupsForUserCommand({
        UserPoolId: userPoolId(),
        Username: username,
        NextToken: token,
      }),
    );
    for (const group of page.Groups ?? []) if (group.GroupName) names.push(group.GroupName);
    token = page.NextToken;
  } while (token !== undefined);
  return STAFF_ROLES.filter((role) => names.includes(role));
};

const monthlyLimit = async (now: Date): Promise<number> => {
  if (cachedQuota !== undefined && cachedQuota.expiresAt > now.getTime()) return cachedQuota.value;
  const result = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.aiConfig(),
      ProjectionExpression: 'monthlyImportQuota',
    }),
  );
  const raw: unknown = result.Item?.monthlyImportQuota;
  const value =
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
      ? raw
      : DEFAULT_MONTHLY_IMPORT_QUOTA;
  cachedQuota = { value, expiresAt: now.getTime() + CONFIG_CACHE_MS };
  return value;
};

const getItem = async (
  key: { PK: string; SK: string },
  projection: string,
  names?: Record<string, string>,
): Promise<Item> => {
  const result = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: key,
      ProjectionExpression: projection,
      ...(names !== undefined && { ExpressionAttributeNames: names }),
    }),
  );
  return result.Item;
};

/**
 * Loads an account by Cognito username (the normalised email or the sub).
 * Not found in Cognito: 404 `NOT_FOUND`.
 */
export async function loadUser(
  username: string,
  deps: UserMetadataDeps = {},
): Promise<UserSnapshot> {
  const now = (deps.now ?? (() => new Date()))();
  let user: AdminGetUserCommandOutput;
  try {
    user = await cognitoClient.send(
      new AdminGetUserCommand({ UserPoolId: userPoolId(), Username: username }),
    );
  } catch (cause) {
    if (isUserNotFound(cause)) throw new NotFoundError({ cause });
    throw cause;
  }
  const sub = attribute(user, 'sub') ?? user.Username ?? username;
  const [roles, profile, counters, activity, quota, limit] = await Promise.all([
    listStaffRoles(sub),
    getItem(keys.userProfile(sub), '#status, emailDeliveryStatus, #lang', {
      '#status': 'status',
      '#lang': 'language',
    }),
    getItem(keys.userCounters(sub), 'activePets, documents, imports'),
    getItem(keys.userActivity(sub), 'lastSignInAt'),
    getItem(keys.aiQuotaUsage(sub, currentMonth(now)), 'importsCounted, expiresAt'),
    monthlyLimit(now),
  ]);

  const profileStatus: unknown = profile?.status;
  const status =
    profileStatus === 'deleting'
      ? 'deleting'
      : user.Enabled === false || profileStatus === 'disabled'
        ? 'disabled'
        : 'active';
  const lastSignInAt: unknown = activity?.lastSignInAt;
  const quotaExpiry: unknown = quota?.expiresAt;
  const expired = typeof quotaExpiry === 'number' && isExpired(quotaExpiry, now);
  const language: unknown = profile?.language;

  const metadata = UserMetadataSchema.parse({
    userId: sub,
    createdAt: (user.UserCreateDate ?? now).toISOString(),
    verification: user.UserStatus === 'CONFIRMED' ? 'confirmed' : 'unconfirmed',
    lastSignInAt: typeof lastSignInAt === 'string' ? lastSignInAt : null,
    status,
    counts: {
      pets: count(counters?.activePets),
      documents: count(counters?.documents),
      imports: count(counters?.imports),
    },
    quota: {
      used: expired ? 0 : count(quota?.importsCounted),
      limit,
      month: currentMonth(now),
    },
    emailDeliveryStatus:
      profile?.emailDeliveryStatus === 'suppressed' ? 'suppressed' : 'delivering',
    mfaEnabled: (user.UserMFASettingList ?? []).includes(SOFTWARE_TOKEN_MFA),
    roles,
  });
  return {
    metadata,
    userId: sub,
    email: attribute(user, 'email') ?? '',
    language: language === 'en' ? 'en' : 'fr',
    hasProfile: profile !== undefined,
    cognitoStatus: user.UserStatus ?? '',
  };
}

/** Contract view of an account by sub. */
export const getUserMetadata = async (
  sub: string,
  deps: UserMetadataDeps = {},
): Promise<UserMetadata> => (await loadUser(sub, deps)).metadata;
