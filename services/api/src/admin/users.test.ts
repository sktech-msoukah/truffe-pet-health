// Tests of the back-office user routes [US-065] [US-007] [FR-190] [FR-191] [FR-192] [FR-195] [NFR-010] [NFR-014].
import {
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminSetUserMFAPreferenceCommand,
  CognitoIdentityProviderClient,
  ResendConfirmationCodeCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DeleteSuppressedDestinationCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  CALLER,
  TARGET,
  TARGET_EMAIL,
  asStructured,
  auditPuts,
  bodyOf,
  dataUpdates,
  freshWorld,
  installWorld,
  sessionProfile,
  lambdaContext,
  staffEvent,
  type World,
} from './fixtures.test-helpers.ts';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  startAccountDeletion: vi.fn(),
  emailHmac: vi.fn(),
}));
vi.mock('../identity/mail/mailer.ts', () => ({ getMailer: () => ({ send: mocks.send }) }));
vi.mock('../account/deletion.ts', () => ({ startAccountDeletion: mocks.startAccountDeletion }));
vi.mock('../platform/secrets.ts', () => ({ emailHmac: mocks.emailHmac }));

import {
  getUser,
  postDeletion,
  postDisable,
  postEnable,
  postMfaReset,
  postQuotaReset,
  postResendVerification,
  postSearch,
  postSuppressionClear,
} from './users.ts';
import { quotaMonthOf } from '../imports/quota.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const ses = mockClient(SESv2Client);
let world: World;

const REASON = { reason: 'User asked by email' };
const run = async (
  handler: ReturnType<typeof withPlatform>,
  path: string,
  options: { body?: unknown; userId?: string; groups?: string; method?: string } = {},
) => {
  const res = asStructured(
    await handler(staffEvent({ path, userId: TARGET, ...options }), lambdaContext()),
  );
  return { status: res.statusCode, body: bodyOf(res) as Record<string, unknown> };
};
const base = (name: string) => `/v1/admin/users/${TARGET}/${name}`;

const disable = withPlatform(postDisable);
const enable = withPlatform(postEnable);
const resend = withPlatform(postResendVerification);
const quota = withPlatform(postQuotaReset);
const suppression = withPlatform(postSuppressionClear);
const mfaReset = withPlatform(postMfaReset);
const deletion = withPlatform(postDeletion);
const search = withPlatform(postSearch);
const get = withPlatform(getUser);

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  ses.reset();
  world = freshWorld();
  installWorld(ddb, cognito, world);
  mocks.send.mockReset().mockResolvedValue('sent');
  mocks.startAccountDeletion.mockReset();
  mocks.emailHmac.mockReset().mockResolvedValue('ab'.repeat(32));
});

describe('staff gate and who acts on whom', () => {
  it('[FR-190] answers 404 to a caller without a staff role', async () => {
    const r = await run(disable, base('disable'), { body: REASON, groups: '[]' });
    expect(r.status).toBe(404);
    expect(cognito.commandCalls(AdminDisableUserCommand)).toHaveLength(0);
  });

  it('[FR-190] rules-editor cannot reach user routes (404)', async () => {
    world.callerGroups = ['rules-editor'];
    const r = await run(get, `/v1/admin/users/${TARGET}`, {
      groups: '[rules-editor]',
      method: 'GET',
    });
    expect(r.status).toBe(404);
  });

  it('[FR-192] 403 self_action when acting on oneself', async () => {
    const r = await run(disable, base('disable'), { body: REASON, userId: CALLER });
    expect(r).toMatchObject({
      status: 403,
      body: { code: 'FORBIDDEN', details: { reason: 'self_action' } },
    });
    expect(cognito.commandCalls(AdminDisableUserCommand)).toHaveLength(0);
  });

  it('[FR-192] 403 target_is_staff for a support-only caller', async () => {
    world.targetGroups = ['support'];
    const r = await run(disable, base('disable'), { body: REASON });
    expect(r).toMatchObject({ status: 403, body: { details: { reason: 'target_is_staff' } } });
  });

  it('[FR-192] an admin can act on a staff account', async () => {
    world.callerGroups = ['admin', 'support'];
    world.targetGroups = ['support'];
    const r = await run(disable, base('disable'), { body: REASON, groups: '[admin support]' });
    expect(r.status).toBe(200);
  });

  it('[FR-192] 400 on a missing or short reason, without any effect', async () => {
    for (const body of [{}, { reason: 'ab' }, { reason: 'ok reason', extra: 1 }]) {
      const r = await run(disable, base('disable'), { body });
      expect(r.status).toBe(400);
    }
    expect(cognito.commandCalls(AdminDisableUserCommand)).toHaveLength(0);
  });

  it('[FR-191] 400 on a userId that is not a GUID', async () => {
    const r = await run(disable, '/v1/admin/users/x/disable', { body: REASON, userId: 'x' });
    expect(r.status).toBe(400);
  });
});

describe('search and view', () => {
  it('[FR-191] [US-065] finds an account by exact email and audits with actor roles', async () => {
    const r = await run(search, '/v1/admin/users/search', {
      body: { email: ' Claire@Example.org ' },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ userId: TARGET, status: 'active' });
    const [entry] = auditPuts(ddb);
    expect(entry).toMatchObject({
      action: 'support.user.searched',
      actorId: CALLER,
      actorRoles: ['support'],
      targetType: 'email',
      targetId: 'ab'.repeat(32),
      details: { foundUserId: TARGET },
    });
    expect(JSON.stringify(entry)).not.toContain('claire');
  });

  it('[FR-191] 400 for a partial address; 404 for an unknown one (still audited)', async () => {
    expect(
      (await run(search, '/v1/admin/users/search', { body: { email: 'claire' } })).status,
    ).toBe(400);
    const r = await run(search, '/v1/admin/users/search', {
      body: { email: 'nobody@example.org' },
    });
    expect(r.status).toBe(404);
    expect(auditPuts(ddb)).toHaveLength(1);
  });

  it('[FR-191] gets metadata by id and audits the view', async () => {
    const r = await run(get, `/v1/admin/users/${TARGET}`, { method: 'GET' });
    expect(r.status).toBe(200);
    expect(auditPuts(ddb)[0]).toMatchObject({ action: 'support.user.viewed', targetId: TARGET });
  });

  it('[NFR-011] answers 429 when the search limit is exceeded', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 61 } });
    const r = await run(search, '/v1/admin/users/search', { body: { email: TARGET_EMAIL } });
    expect(r.status).toBe(429);
  });
});

describe('actions', () => {
  it('[FR-192] disable: Cognito, PROFILE, audit with reason', async () => {
    const r = await run(disable, base('disable'), { body: REASON });
    expect(r.status).toBe(200);
    expect(cognito.commandCalls(AdminDisableUserCommand)[0]!.args[0].input).toMatchObject({
      Username: TARGET,
    });
    const [update] = dataUpdates(ddb);
    expect(update!.Key).toEqual({ PK: `USER#${TARGET}`, SK: 'PROFILE' });
    expect(update!.UpdateExpression).toContain('tokensValidAfter');
    expect(auditPuts(ddb)[0]).toMatchObject({
      action: 'support.account.disabled',
      targetId: TARGET,
      reason: REASON.reason,
      actorRoles: ['support'],
    });
  });

  it('[FR-192] disable twice: 409 already_disabled', async () => {
    world.targetEnabled = false;
    const r = await run(disable, base('disable'), { body: REASON });
    expect(r).toMatchObject({
      status: 409,
      body: { code: 'ACCOUNT_STATE_CONFLICT', details: { reason: 'already_disabled' } },
    });
  });

  it('[FR-192] enable: Cognito, PROFILE active, audit; already enabled gives 409', async () => {
    expect((await run(enable, base('enable'), { body: REASON })).body).toMatchObject({
      code: 'ACCOUNT_STATE_CONFLICT',
      details: { reason: 'already_enabled' },
    });
    world.targetEnabled = false;
    world.items.PROFILE = sessionProfile('disabled');
    expect((await run(enable, base('enable'), { body: REASON })).status).toBe(200);
    expect(cognito.commandCalls(AdminEnableUserCommand)).toHaveLength(1);
    expect(auditPuts(ddb)[0]).toMatchObject({ action: 'support.account.enabled' });
  });

  it('[FR-192] every action on a deleting account is 409 deleting', async () => {
    world.items.PROFILE = sessionProfile('deleting');
    const r = await run(disable, base('disable'), { body: REASON });
    expect(r).toMatchObject({ status: 409, body: { details: { reason: 'deleting' } } });
  });

  it('[FR-192] resend-verification only for unconfirmed accounts', async () => {
    expect((await run(resend, base('resend-verification'), { body: REASON })).body).toMatchObject({
      details: { reason: 'already_verified' },
    });
    world.targetStatus = 'UNCONFIRMED';
    world.items.PROFILE = undefined;
    const r = await run(resend, base('resend-verification'), { body: REASON });
    expect(r.status).toBe(200);
    expect(cognito.commandCalls(ResendConfirmationCodeCommand)[0]!.args[0].input).toMatchObject({
      ClientId: 'webclient',
      Username: TARGET_EMAIL,
    });
    expect(auditPuts(ddb)[0]).toMatchObject({ action: 'support.verification.resent' });
  });

  it('[FR-192] quota-reset on an absent QUOTA item writes entityType, a TTL and importsCounted 0 (F-08)', async () => {
    const r = await run(quota, base('quota-reset'), { body: REASON });
    expect(r.status).toBe(200);
    const update = dataUpdates(ddb).find((i) =>
      String((i.Key as { SK: string }).SK).startsWith('QUOTA#'),
    )!;
    expect(update.Key).toEqual({
      PK: `USER#${TARGET}`,
      SK: `QUOTA#${quotaMonthOf('Europe/Paris', new Date())}`,
    });
    expect(update.UpdateExpression).toContain('#et = :t');
    expect(update.UpdateExpression).toContain('if_not_exists(#ttl, :ttl)');
    expect(update.ExpressionAttributeNames).toMatchObject({
      '#et': 'entityType',
      '#ttl': 'expiresAt',
    });
    expect(update.ExpressionAttributeValues).toMatchObject({
      ':t': 'AiQuotaUsage',
      ':zero': 0,
      ':staff': CALLER,
    });
    expect(typeof update.ExpressionAttributeValues![':ttl']).toBe('number');
    expect(auditPuts(ddb)[0]).toMatchObject({ action: 'support.quota.reset' });
  });

  it('[FR-192] [CL-28] quota-reset hits the owner-zone month: Europe/Paris on 2026-11-30T23:30Z resets QUOTA#2026-12', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T23:30:00.000Z'));
    world.items.PROFILE = { ...world.items.PROFILE, timeZone: 'Europe/Paris' };
    world.items.QUOTA = { importsCounted: 20 };
    const r = await run(quota, base('quota-reset'), { body: REASON });
    vi.useRealTimers();
    expect(r.status).toBe(200);
    const update = dataUpdates(ddb).find((i) =>
      String((i.Key as { SK: string }).SK).startsWith('QUOTA#'),
    )!;
    expect(update.Key).toEqual({ PK: `USER#${TARGET}`, SK: 'QUOTA#2026-12' });
    expect(r.body).toMatchObject({ quota: { month: '2026-12' } });
  });

  it('[FR-192] quota-reset keeps an existing TTL (if_not_exists)', async () => {
    world.items.QUOTA = { importsCounted: 9, expiresAt: 4_000_000_000 };
    await run(quota, base('quota-reset'), { body: REASON });
    const update = dataUpdates(ddb).find((i) =>
      String((i.Key as { SK: string }).SK).startsWith('QUOTA#'),
    )!;
    expect(update.UpdateExpression).toMatch(/#ttl = if_not_exists\(#ttl, :ttl\)/);
    expect(update.UpdateExpression).not.toMatch(/SET[^,]*#ttl = :ttl/);
  });

  it('[FR-192] suppression-clear: SES removal, not found is fine, PROFILE flag', async () => {
    ses
      .on(DeleteSuppressedDestinationCommand)
      .rejects(Object.assign(new Error('x'), { name: 'NotFoundException' }));
    const r = await run(suppression, base('suppression-clear'), { body: REASON });
    expect(r.status).toBe(200);
    expect(ses.commandCalls(DeleteSuppressedDestinationCommand)[0]!.args[0].input).toEqual({
      EmailAddress: TARGET_EMAIL,
    });
    expect(dataUpdates(ddb)[0]!.UpdateExpression).toContain('emailDeliveryStatus');
    expect(auditPuts(ddb)[0]).toMatchObject({ action: 'support.suppression.cleared' });
  });

  it('[FR-192] suppression-clear surfaces another SES failure', async () => {
    ses.on(DeleteSuppressedDestinationCommand).rejects(new Error('boom'));
    expect((await run(suppression, base('suppression-clear'), { body: REASON })).status).toBe(500);
    expect(auditPuts(ddb)).toHaveLength(0);
  });

  it('[FR-192] mfa-reset: TOTP disabled, mfaResetAt, email to the user, audit', async () => {
    const r = await run(mfaReset, base('mfa-reset'), {
      body: { ...REASON, emailControlVerified: true },
    });
    expect(r.status).toBe(200);
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)[0]!.args[0].input).toMatchObject({
      Username: TARGET,
      SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    });
    expect(dataUpdates(ddb)[0]!.UpdateExpression).toContain('mfaResetAt');
    expect(mocks.send).toHaveBeenCalledWith({
      to: TARGET_EMAIL,
      template: 'mfaResetBySupport',
      lang: 'en',
    });
    expect(auditPuts(ddb)[0]).toMatchObject({ action: 'support.mfa.reset' });
  });

  it('[FR-192] mfa-reset needs the attestation; 409 when MFA is off', async () => {
    expect((await run(mfaReset, base('mfa-reset'), { body: REASON })).status).toBe(400);
    expect(
      (await run(mfaReset, base('mfa-reset'), { body: { ...REASON, emailControlVerified: false } }))
        .status,
    ).toBe(400);
    world.targetMfa = false;
    const r = await run(mfaReset, base('mfa-reset'), {
      body: { ...REASON, emailControlVerified: true },
    });
    expect(r.body).toMatchObject({ details: { reason: 'mfa_not_enabled' } });
  });
});

describe('support deletion', () => {
  const body = { ...REASON, requestFromAccountEmail: true };

  it('[FR-195] [US-065] starts the standard deletion with trigger support and answers 202', async () => {
    mocks.startAccountDeletion.mockResolvedValue({
      started: true,
      deletionId: 'D1',
      requestedAt: '2026-12-22T10:00:00.000Z',
    });
    const r = await run(deletion, base('deletion'), { body });
    expect(r).toEqual({
      status: 202,
      body: { status: 'deletion_requested', requestedAt: '2026-12-22T10:00:00.000Z' },
    });
    expect(mocks.startAccountDeletion).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({
        trigger: 'support',
        actorId: CALLER,
        reason: REASON.reason,
        email: TARGET_EMAIL,
        lang: 'en',
      }),
    );
    expect(auditPuts(ddb)[0]).toMatchObject({
      action: 'support.account.deletion',
      actorRoles: ['support'],
    });
  });

  it('[FR-195] needs the attestation, refuses oneself and a deleting account', async () => {
    expect((await run(deletion, base('deletion'), { body: REASON })).status).toBe(400);
    expect((await run(deletion, base('deletion'), { body, userId: CALLER })).status).toBe(403);
    mocks.startAccountDeletion.mockResolvedValue({ started: false, reason: 'already_deleting' });
    const r = await run(deletion, base('deletion'), { body });
    expect(r).toMatchObject({ status: 409, body: { details: { reason: 'deleting' } } });
    expect(auditPuts(ddb)).toHaveLength(0);
  });
});
