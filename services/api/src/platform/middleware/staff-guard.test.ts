import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import middy from '@middy/core';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authContext } from './auth-context.ts';
import { accessClaims, jwtEvent, lambdaContext } from './fixtures.test-helpers.ts';
import {
  STAFF_CACHE_TTL_MS,
  clearStaffCache,
  invalidateStaff,
  staffGuard,
  type StaffGuardOptions,
  type StaffReader,
} from './staff-guard.ts';
import type { HttpEvent, HttpResult, PlatformContext } from './types.ts';

const cognito = mockClient(CognitoIdentityProviderClient);
const SUB = '4225a474-1091-7070-d53c-2952ad3366ca';

const chain = (options: StaffGuardOptions) => {
  const seen: { roles?: readonly string[] | undefined } = {};
  const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(
    (_e: HttpEvent, ctx: PlatformContext) => {
      seen.roles = ctx.staffRoles;
      return { statusCode: 200 };
    },
  );
  handler.use(authContext()).use(staffGuard(options));
  return { handler, seen };
};
const event = (groups = '[admin]') =>
  jwtEvent({ claims: accessClaims({ sub: SUB, 'cognito:groups': groups }) });
const run = (h: ReturnType<typeof chain>['handler'], e: HttpEvent = event()) =>
  h(e, lambdaContext());
const rejection = async (p: Promise<unknown>) =>
  (await p.then(
    () => undefined,
    (e: unknown) => e,
  )) as { statusCode?: number; code?: string } | undefined;

const live = (mfa: boolean, groups: string[]) => {
  cognito.reset();
  cognito
    .on(AdminGetUserCommand)
    .resolves({ UserMFASettingList: mfa ? ['SOFTWARE_TOKEN_MFA'] : [] });
  cognito
    .on(AdminListGroupsForUserCommand)
    .resolves({ Groups: groups.map((GroupName) => ({ GroupName })) });
};

beforeEach(() => {
  process.env.USER_POOL_ID = 'eu-west-1_Example';
  clearStaffCache();
  live(true, ['admin']);
});

describe('staffGuard', () => {
  it('[FR-190] lets a staff account with TOTP and a confirmed role through and exposes the verified roles', async () => {
    const { handler, seen } = chain({ roles: ['admin', 'support'] });
    expect((await run(handler)) as { statusCode: number }).toMatchObject({ statusCode: 200 });
    expect(seen.roles).toEqual(['admin']);
    expect(cognito.commandCalls(AdminGetUserCommand)[0]?.args[0].input).toMatchObject({
      UserPoolId: 'eu-west-1_Example',
      Username: SUB,
    });
  });

  it('[FR-014] claim only: a token role that Cognito does not confirm gives 404', async () => {
    live(true, []);
    const err = await rejection(run(chain({ roles: ['admin'] }).handler));
    expect(err).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });

  it('[FR-014] live only: a Cognito role missing from the token gives 404 without any Cognito call', async () => {
    const err = await rejection(run(chain({ roles: ['admin'] }).handler, event('[]')));
    expect(err).toMatchObject({ statusCode: 404 });
    expect(cognito.calls()).toHaveLength(0);
  });

  it('[FR-014] a role the route does not allow gives 404', async () => {
    live(true, ['support']);
    const err = await rejection(run(chain({ roles: ['admin'] }).handler, event('[support]')));
    expect(err).toMatchObject({ statusCode: 404 });
  });

  it('[US-007] [NFR-013] no TOTP gives 404 even with the role', async () => {
    live(false, ['admin']);
    const err = await rejection(run(chain({ roles: ['admin'] }).handler));
    expect(err).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });

  it('[FR-014] a removed role is seen after the cache expires, not before', async () => {
    let t = 1_000;
    const { handler } = chain({ roles: ['admin'], now: () => t });
    await run(handler);
    live(true, []);
    t += STAFF_CACHE_TTL_MS - 1;
    await run(handler);
    t += 1;
    expect(await rejection(run(handler))).toMatchObject({ statusCode: 404 });
  });

  it('[FR-014] invalidateStaff applies a change at once', async () => {
    const { handler } = chain({ roles: ['admin'] });
    await run(handler);
    live(true, []);
    invalidateStaff(SUB);
    expect(await rejection(run(handler))).toMatchObject({ statusCode: 404 });
  });

  it('[NFR-013] a Cognito error is fail-closed as 404 and not cached', async () => {
    cognito.reset();
    cognito.on(AdminGetUserCommand).rejects(new Error('boom'));
    cognito.on(AdminListGroupsForUserCommand).resolves({ Groups: [{ GroupName: 'admin' }] });
    const { handler } = chain({ roles: ['admin'] });
    expect(await rejection(run(handler))).toMatchObject({ statusCode: 404 });
    live(true, ['admin']);
    expect(await run(handler)).toMatchObject({ statusCode: 200 });
  });

  it('[NFR-013] both reads run on every cache miss, and a positive hit makes none', async () => {
    const { handler } = chain({ roles: ['admin'] });
    await run(handler);
    expect(cognito.commandCalls(AdminGetUserCommand)).toHaveLength(1);
    expect(cognito.commandCalls(AdminListGroupsForUserCommand)).toHaveLength(1);
    await run(handler);
    expect(cognito.calls()).toHaveLength(2);
  });

  it('[US-007] [FR-014] a negative result is not cached: MFA enabled or a role granted is allowed at once', async () => {
    live(false, []);
    const { handler } = chain({ roles: ['admin'] });
    expect(await rejection(run(handler))).toMatchObject({ statusCode: 404 });
    live(true, []);
    expect(await rejection(run(handler))).toMatchObject({ statusCode: 404 });
    live(true, ['admin']);
    expect(await run(handler)).toMatchObject({ statusCode: 200 });
  });

  it('[FR-014] [FR-193] a cached grant that misses a newly granted role is re-read before denying', async () => {
    live(true, ['support']);
    const support = chain({ roles: ['support'] });
    await run(support.handler, event('[support]'));
    live(true, ['support', 'admin']);
    const admin = chain({ roles: ['admin'] });
    expect(await run(admin.handler, event('[admin support]'))).toMatchObject({ statusCode: 200 });
    expect(admin.seen.roles).toEqual(['admin']);
  });

  it('[FR-190] follows group pagination', async () => {
    cognito.reset();
    cognito.on(AdminGetUserCommand).resolves({ UserMFASettingList: ['SOFTWARE_TOKEN_MFA'] });
    cognito
      .on(AdminListGroupsForUserCommand)
      .resolvesOnce({ Groups: [{ GroupName: 'other' }], NextToken: 't' })
      .resolvesOnce({ Groups: [{ GroupName: 'admin' }] });
    expect(await run(chain({ roles: ['admin'] }).handler)).toMatchObject({ statusCode: 200 });
  });

  it('[FR-190] uses an injected reader and 404 without an auth context', async () => {
    const readStaff = vi
      .fn<StaffReader>()
      .mockResolvedValue({ mfaEnabled: true, groups: ['admin'] });
    expect(await run(chain({ roles: ['admin'], readStaff }).handler)).toMatchObject({
      statusCode: 200,
    });
    const bare = middy<HttpEvent, HttpResult, Error, PlatformContext>(() => ({ statusCode: 200 }));
    bare.use(staffGuard({ roles: ['admin'], readStaff }));
    expect(await rejection(bare(event(), lambdaContext()))).toMatchObject({ statusCode: 404 });
  });
});
