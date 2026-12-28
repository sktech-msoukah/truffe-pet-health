// Account metadata for the back office [US-065] [FR-191] [FR-148] [NFR-010] (spec CL-17, CL-28, data-model 002 section 3 AP-02).
// The only data a staff member sees about a user: Cognito `AdminGetUser` + `AdminListGroupsForUser`, then single-key
// `GetItem`s on `PROFILE`, `COUNTERS`, `ACTIVITY`, `CONFIG#ai` and, once the profile gave the owner's time zone,
// `QUOTA#<month>` (the month in the owner's zone, like the 007 counter, CL-28). The limit comes from the 008 runtime
// configuration resolver (strongly consistent, never cached). The Lambda role is limited to the
// partitions USER#*, DELETION#*, RATE#*, CONFIG#*, AISPEND#* with no index access (IAM LeadingKeys), so nothing here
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
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';
import { readAiRuntimeConfig } from '../ai-config/read.ts';
import { quotaMonthOf } from '../imports/quota.ts';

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
  /** Owner's time zone (PROFILE, default Europe/Paris): the quota month is computed in it (CL-28). */
  readonly timeZone: string;
}

type Item = Record<string, unknown> | undefined;

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

const validZone = (value: unknown): value is string => {
  if (typeof value !== 'string' || value === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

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
  const [roles, profile, counters, activity, config] = await Promise.all([
    listStaffRoles(sub),
    getItem(keys.userProfile(sub), '#status, emailDeliveryStatus, #lang, #tz', {
      '#status': 'status',
      '#lang': 'language',
      '#tz': 'timeZone',
    }),
    getItem(keys.userCounters(sub), 'activePets, documents, imports'),
    getItem(keys.userActivity(sub), 'lastSignInAt'),
    readAiRuntimeConfig({ consistent: true }),
  ]);
  const timeZone = validZone(profile?.timeZone) ? profile.timeZone : DEFAULT_TIME_ZONE;
  const month = quotaMonthOf(timeZone, now);
  const quota = await getItem(keys.aiQuotaUsage(sub, month), 'importsCounted, expiresAt');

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
      limit: config.monthlyImportQuota,
      month,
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
    timeZone,
  };
}

/** Contract view of an account by sub. */
export const getUserMetadata = async (
  sub: string,
  deps: UserMetadataDeps = {},
): Promise<UserMetadata> => (await loadUser(sub, deps)).metadata;
