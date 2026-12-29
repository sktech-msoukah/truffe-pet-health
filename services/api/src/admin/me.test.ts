// Tests of GET /v1/admin/me [US-007] [FR-014] [FR-190].
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { clearStaffCache } from '../platform/middleware/staff-guard.ts';
import { getAdminMe } from './me.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const handler = withPlatform(getAdminMe);
const call = async (groups: string) => {
  const r = asStructured(
    await handler(
      jwtEvent({
        path: '/v1/admin/me',
        claims: accessClaims({ sub: SUB, 'cognito:groups': groups }),
      }),
      lambdaContext(),
    ),
  );
  return { status: r.statusCode, body: bodyOf(r) };
};
const live = (mfa: boolean, groups: string[]) => {
  cognito
    .on(AdminGetUserCommand)
    .resolves({ UserMFASettingList: mfa ? ['SOFTWARE_TOKEN_MFA'] : [] });
  cognito
    .on(AdminListGroupsForUserCommand)
    .resolves({ Groups: groups.map((g) => ({ GroupName: g })) });
};

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  clearSessionCache();
  clearStaffCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  ddb.on(GetCommand).resolves({
    Item: {
      status: 'active',
      tokensValidAfter: '2025-01-01T00:00:00.000Z',
      consents: { terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } },
    },
  });
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
});

describe('GET /v1/admin/me', () => {
  it('[US-007] [FR-014] returns the verified roles of a staff member with TOTP', async () => {
    live(true, ['support']);
    expect(await call('[support]')).toEqual({
      status: 200,
      body: {
        roles: ['support'],
        capabilities: { aiConfig: false, feedbackInbox: true, rulesCatalog: false },
      },
    });
  });

  it('[FR-200] support-only gets no rules catalog capability', async () => {
    live(true, ['support']);
    expect((await call('[support]')).body).toMatchObject({
      capabilities: { rulesCatalog: false },
    });
  });

  it('[FR-197] [FR-212] admin gets the aiConfig and feedbackInbox capabilities', async () => {
    live(true, ['admin']);
    expect((await call('[admin]')).body).toEqual({
      roles: ['admin'],
      capabilities: { aiConfig: true, feedbackInbox: true, rulesCatalog: true },
    });
  });

  it('[FR-200] admin gets the rules catalog capability', async () => {
    live(true, ['admin']);
    expect((await call('[admin]')).body).toMatchObject({
      capabilities: { rulesCatalog: true },
    });
  });

  it('[FR-212] a rules editor gets the feedback inbox but not the AI configuration', async () => {
    live(true, ['rules-editor']);
    expect((await call('[rules-editor]')).body).toEqual({
      roles: ['rules-editor'],
      capabilities: { aiConfig: false, feedbackInbox: true, rulesCatalog: true },
    });
  });

  it('[FR-200] [FR-205] a rules editor gets the rules catalog capability', async () => {
    live(true, ['rules-editor']);
    expect((await call('[rules-editor]')).body).toMatchObject({
      capabilities: { rulesCatalog: true },
    });
  });

  it('[FR-190] a caller without a staff group gets 404', async () => {
    const out = await call('[]');
    expect(out.status).toBe(404);
    expect(out.body).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[FR-014] staff without TOTP gets 404', async () => {
    live(false, ['admin']);
    expect((await call('[admin]')).status).toBe(404);
  });

  it('[FR-190] a role the live check does not confirm gets 404', async () => {
    live(true, []);
    expect((await call('[admin]')).status).toBe(404);
  });
});
