// Tests of PUT /v1/admin/users/{userId}/roles [US-065] [FR-193] [NFR-014] (CL-19, CL-20).
import {
  AdminAddUserToGroupCommand,
  AdminRemoveUserFromGroupCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  CALLER,
  TARGET,
  asStructured,
  auditPuts,
  bodyOf,
  freshWorld,
  installWorld,
  lambdaContext,
  staffEvent,
  type World,
} from './fixtures.test-helpers.ts';
import { diffRoles, putRoles } from './roles.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const handler = withPlatform(putRoles);
let world: World;

const put = async (body: unknown, options: { userId?: string; groups?: string } = {}) => {
  const res = asStructured(
    await handler(
      staffEvent({
        method: 'PUT',
        path: `/v1/admin/users/${TARGET}/roles`,
        userId: TARGET,
        groups: '[admin]',
        body,
        ...options,
      }),
      lambdaContext(),
    ),
  );
  return { status: res.statusCode, body: bodyOf(res) as Record<string, unknown> };
};

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  world = freshWorld();
  world.callerGroups = ['admin'];
  installWorld(ddb, cognito, world);
});

describe('PUT roles', () => {
  it('[FR-193] diffRoles lists grants and removals in contract order', () => {
    expect(diffRoles(['support'], ['admin', 'support'])).toEqual({ grant: ['admin'], remove: [] });
    expect(diffRoles(['support', 'admin'], ['rules-editor'])).toEqual({
      grant: ['rules-editor'],
      remove: ['support', 'admin'],
    });
  });

  it('[FR-193] [US-065] grants and removes by diff, one audit entry per change', async () => {
    world.targetGroups = ['support'];
    const r = await put({ roles: ['rules-editor'], reason: 'Moves to rules team' });
    expect(r).toEqual({
      status: 200,
      body: { roles: ['rules-editor'], effectiveAfterTokenRefresh: true },
    });
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)[0]!.args[0].input).toMatchObject({
      Username: TARGET,
      GroupName: 'rules-editor',
    });
    expect(cognito.commandCalls(AdminRemoveUserFromGroupCommand)[0]!.args[0].input).toMatchObject({
      Username: TARGET,
      GroupName: 'support',
    });
    const entries = auditPuts(ddb);
    expect(entries.map((e) => e.action)).toEqual(['admin.role.granted', 'admin.role.removed']);
    expect(entries[0]).toMatchObject({
      actorId: CALLER,
      actorRoles: ['admin'],
      targetId: TARGET,
      reason: 'role=rules-editor; Moves to rules team',
    });
  });

  it('[FR-193] a removal only reports effectiveAfterTokenRefresh false; no change is a no-op', async () => {
    world.targetGroups = ['support'];
    expect((await put({ roles: [], reason: 'Left the team' })).body).toEqual({
      roles: [],
      effectiveAfterTokenRefresh: false,
    });
    cognito.resetHistory();
    expect((await put({ roles: ['support'], reason: 'Same roles' })).status).toBe(200);
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)).toHaveLength(0);
  });

  it('[FR-193] 403 self_role_change on one own account', async () => {
    const r = await put({ roles: ['admin'], reason: 'Promote myself' }, { userId: CALLER });
    expect(r).toMatchObject({ status: 403, body: { details: { reason: 'self_role_change' } } });
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)).toHaveLength(0);
  });

  it('[FR-193] [FR-190] support-only and anonymous callers get 404', async () => {
    world.callerGroups = ['support'];
    expect(
      (await put({ roles: ['admin'], reason: 'Try it' }, { groups: '[support]' })).status,
    ).toBe(404);
    expect((await put({ roles: ['admin'], reason: 'Try it' }, { groups: '[]' })).status).toBe(404);
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)).toHaveLength(0);
  });

  it('[FR-193] 400 on duplicate or unknown roles and a missing reason; 404 on an unknown user', async () => {
    expect((await put({ roles: ['admin', 'admin'], reason: 'Dup roles' })).status).toBe(400);
    expect((await put({ roles: ['owner'], reason: 'Unknown role' })).status).toBe(400);
    expect((await put({ roles: ['admin'] })).status).toBe(400);
    const unknown = '11111111-2222-4333-8444-555555555555';
    expect(
      (await put({ roles: ['admin'], reason: 'No such user' }, { userId: unknown })).status,
    ).toBe(404);
  });
});
