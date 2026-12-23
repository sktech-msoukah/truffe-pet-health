// Shared fixtures of the back-office handler tests (Cognito + DynamoDB mocks, rate-limit deps, events).
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  type CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  type UpdateCommandInput,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { clearStaffCache } from '../platform/middleware/staff-guard.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { accessClaims, jwtEvent } from '../platform/middleware/fixtures.test-helpers.ts';
import { clearUserMetadataCache } from './user-metadata.ts';

export {
  SUB as CALLER,
  asStructured,
  bodyOf,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';

export const TARGET = '0b5e1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
export const TARGET_EMAIL = 'claire@example.org';
export const TOTP = 'SOFTWARE_TOKEN_MFA';

export interface World {
  callerGroups: string[];
  targetGroups: string[];
  targetEnabled: boolean;
  targetStatus: string;
  targetMfa: boolean;
  /** Items of the main table by sort key. */
  items: Record<string, Record<string, unknown> | undefined>;
}

const sessionProfile = (status: string): Record<string, unknown> => ({
  status,
  language: 'en',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
});

export const freshWorld = (): World => ({
  callerGroups: ['support'],
  targetGroups: [],
  targetEnabled: true,
  targetStatus: 'CONFIRMED',
  targetMfa: true,
  items: { PROFILE: sessionProfile('active') },
});

export const installWorld = (
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  cognito: AwsClientStub<CognitoIdentityProviderClient>,
  world: World,
): void => {
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  process.env.WEB_CLIENT_ID = 'webclient';
  clearStaffCache();
  clearSessionCache();
  clearUserMetadataCache();
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  const isTarget = (name: string | undefined): boolean => name === TARGET || name === TARGET_EMAIL;
  cognito.on(AdminGetUserCommand).callsFake((input: { Username?: string }) => {
    if (isTarget(input.Username)) {
      return {
        Username: TARGET,
        Enabled: world.targetEnabled,
        UserStatus: world.targetStatus,
        UserCreateDate: new Date('2026-01-02T03:04:05.000Z'),
        UserMFASettingList: world.targetMfa ? [TOTP] : [],
        UserAttributes: [
          { Name: 'sub', Value: TARGET },
          { Name: 'email', Value: TARGET_EMAIL },
        ],
      };
    }
    if (input.Username === 'caller' || input.Username?.startsWith('5f0c')) {
      return {
        Username: input.Username,
        Enabled: true,
        UserStatus: 'CONFIRMED',
        UserMFASettingList: [TOTP],
        UserAttributes: [{ Name: 'sub', Value: input.Username }],
      };
    }
    throw Object.assign(new Error('nope'), { name: 'UserNotFoundException' });
  });
  cognito.on(AdminListGroupsForUserCommand).callsFake((input: { Username?: string }) => ({
    Groups: (isTarget(input.Username) ? world.targetGroups : world.callerGroups).map((g) => ({
      GroupName: g,
    })),
  }));
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => ({
    // The caller always has a healthy PROFILE (session guard); the target uses the world.
    Item: input.Key.PK.startsWith('USER#5f0c')
      ? sessionProfile('active')
      : world.items[input.Key.SK.startsWith('QUOTA#') ? 'QUOTA' : input.Key.SK],
  }));
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
};

export const staffEvent = (options: {
  method?: string;
  path: string;
  body?: unknown;
  userId?: string;
  query?: Record<string, string>;
  groups?: string;
}): ReturnType<typeof jwtEvent> =>
  jwtEvent({
    method: options.method ?? 'POST',
    path: options.path,
    claims: accessClaims({ 'cognito:groups': options.groups ?? '[support]' }),
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    ...(options.userId !== undefined && { pathParameters: { userId: options.userId } }),
    ...(options.query !== undefined && { queryStringParameters: options.query }),
  });

/** Audit entries written so far (PutItem on the audit table). */
export const auditPuts = (ddb: AwsClientStub<DynamoDBDocumentClient>): Record<string, unknown>[] =>
  ddb
    .commandCalls(PutCommand)
    .filter((c) => c.args[0].input.TableName === 'audit')
    .map((c) => c.args[0].input.Item as Record<string, unknown>);

/** Non-rate-limit UpdateItem calls on the main table. */
export const dataUpdates = (ddb: AwsClientStub<DynamoDBDocumentClient>): UpdateCommandInput[] =>
  ddb
    .commandCalls(UpdateCommand)
    .map((c) => c.args[0].input)
    .filter((i) => !String((i.Key as { PK: string }).PK).startsWith('RATE#'));

export { sessionProfile };
