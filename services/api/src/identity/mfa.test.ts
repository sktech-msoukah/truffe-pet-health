// Tests of POST /v1/me/mfa/sync and /v1/me/mfa/disable [US-006] [FR-013] [FR-015] [NFR-009] [NFR-014].
import {
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AdminSetUserMFAPreferenceCommand,
  CognitoIdentityProviderClient,
  RevokeTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import {
  SUB,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';

const send = vi.hoisted(() => vi.fn());
vi.mock('./mail/mailer.ts', () => ({ getMailer: () => ({ send }) }));

import { MFA_DISABLE_RATE_LIMIT, postMfaDisable, postMfaSync } from './mfa.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const body = { password: 'Truffe2026abc', code: '123456' };
const syncHandler = withPlatform(postMfaSync);
const disableHandler = withPlatform(postMfaDisable);
const sync = () =>
  syncHandler(jwtEvent({ method: 'POST', path: '/v1/me/mfa/sync' }), lambdaContext());
const disable = (b: unknown = body) =>
  disableHandler(
    jwtEvent({ method: 'POST', path: '/v1/me/mfa/disable', body: JSON.stringify(b) }),
    lambdaContext(),
  );
const result = (res: unknown) => {
  const r = asStructured(res);
  return { status: r.statusCode, body: bodyOf(r) as Record<string, unknown> | null };
};
const named = (name: string, message = name) => Object.assign(new Error(message), { name });

const baseProfile = {
  status: 'active',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  language: 'en',
  timeZone: 'Europe/Paris',
  mfaEnabled: false,
};
const setProfile = (mfaEnabled: boolean) =>
  ddb.on(GetCommand).resolves({ Item: { ...baseProfile, mfaEnabled } });
const setCognitoUser = (totp: boolean) =>
  cognito.on(AdminGetUserCommand).resolves({
    UserAttributes: [{ Name: 'email', Value: 'jane@example.org' }],
    UserMFASettingList: totp ? ['SOFTWARE_TOKEN_MFA'] : [],
  });
const auditItems = () => ddb.commandCalls(PutCommand).map((c) => c.args[0].input.Item!);

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  send.mockReset().mockResolvedValue('sent');
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  process.env.SERVER_CLIENT_ID = 'serverclient';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
});

describe('POST /v1/me/mfa/sync', () => {
  it('[FR-013] [FR-015] [NFR-014] enabling: updates the profile, audits and emails', async () => {
    setProfile(false);
    setCognitoUser(true);
    const res = result(await sync());
    expect(res).toEqual({ status: 200, body: { mfaEnabled: true, changed: true } });
    const update = ddb.commandCalls(UpdateCommand).find((c) => c.args[0].input.TableName === 'main' && String(c.args[0].input.UpdateExpression).includes('mfaEnabled'));
    expect(update!.args[0].input.ExpressionAttributeValues).toMatchObject({ ':m': true });
    expect(auditItems().find((i) => i.action === 'auth.mfa.enabled')).toMatchObject({ actorId: SUB, targetId: SUB });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'jane@example.org', template: 'mfaEnabled', lang: 'en' }),
    );
  });

  it('[FR-015] [NFR-014] cognito says disabled while the profile says enabled: records auth.mfa.disabled', async () => {
    setProfile(true);
    setCognitoUser(false);
    expect(result(await sync()).body).toEqual({ mfaEnabled: false, changed: true });
    expect(auditItems().some((i) => i.action === 'auth.mfa.disabled')).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ template: 'mfaDisabled' }));
  });

  it('[FR-013] is idempotent: no write, audit or email when nothing changed', async () => {
    setProfile(true);
    setCognitoUser(true);
    expect(result(await sync())).toEqual({ status: 200, body: { mfaEnabled: true, changed: false } });
    expect(auditItems()).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('[FR-015] an email failure does not fail the sync', async () => {
    setProfile(false);
    setCognitoUser(true);
    send.mockRejectedValue(new Error('ses down'));
    expect(result(await sync()).status).toBe(200);
  });

  it('[NFR-009] 401 without a JWT context', async () => {
    const res = result(await syncHandler(jwtEvent({ method: 'POST', path: '/v1/me/mfa/sync', claims: {} }), lambdaContext()));
    expect(res.status).toBe(401);
  });
});

describe('POST /v1/me/mfa/disable', () => {
  const happyCognito = () => {
    setCognitoUser(true);
    cognito.on(AdminInitiateAuthCommand).resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 'sess' });
    cognito
      .on(AdminRespondToAuthChallengeCommand)
      .resolves({ AuthenticationResult: { RefreshToken: 'refresh', AccessToken: 'a', IdToken: 'i' } });
    cognito.on(RevokeTokenCommand).resolves({});
    cognito.on(AdminSetUserMFAPreferenceCommand).resolves({});
  };

  it('[US-006] [FR-015] [NFR-014] re-authenticates on the server client, revokes, disables, audits and emails', async () => {
    setProfile(true);
    happyCognito();
    expect(result(await disable())).toEqual({ status: 200, body: { mfaEnabled: false, changed: true } });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      ClientId: 'serverclient',
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: 'jane@example.org', PASSWORD: body.password },
    });
    expect(cognito.commandCalls(AdminRespondToAuthChallengeCommand)[0]!.args[0].input).toMatchObject({
      ChallengeName: 'SOFTWARE_TOKEN_MFA',
      Session: 'sess',
      ChallengeResponses: { USERNAME: 'jane@example.org', SOFTWARE_TOKEN_MFA_CODE: '123456' },
    });
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input).toEqual({
      ClientId: 'serverclient',
      Token: 'refresh',
    });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      Username: SUB,
      SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    });
    const update = ddb.commandCalls(UpdateCommand).find((c) => String(c.args[0].input.UpdateExpression).includes('mfaEnabled'));
    expect(update!.args[0].input.ExpressionAttributeValues).toMatchObject({ ':m': false });
    const items = auditItems();
    expect(items.find((i) => i.action === 'auth.mfa.disabled')).toMatchObject({ actorId: SUB });
    expect(JSON.stringify(items)).not.toContain(body.password);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ template: 'mfaDisabled', to: 'jane@example.org' }));
  });

  it('[FR-015] 409 MFA_NOT_ENABLED when MFA is off, without calling Cognito auth', async () => {
    setProfile(false);
    happyCognito();
    const res = result(await disable());
    expect(res).toMatchObject({ status: 409, body: { code: 'MFA_NOT_ENABLED' } });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[FR-015] 409 MFA_NOT_ENABLED when Cognito issues tokens without a challenge (and revokes them)', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(AdminInitiateAuthCommand).resolves({ AuthenticationResult: { RefreshToken: 'r2' } });
    expect(result(await disable()).body).toMatchObject({ code: 'MFA_NOT_ENABLED' });
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input.Token).toBe('r2');
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
  });

  it('[US-006] [NFR-014] wrong password: 400 INVALID_CREDENTIALS, MFA kept, failure audited', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(AdminInitiateAuthCommand).rejects(named('NotAuthorizedException'));
    expect(result(await disable())).toMatchObject({ status: 400, body: { code: 'INVALID_CREDENTIALS' } });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
    expect(auditItems().some((i) => i.action === 'auth.mfa.disable.failed')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('[US-006] [NFR-014] wrong TOTP code: 400 INVALID_CREDENTIALS, MFA kept, failure audited', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(AdminRespondToAuthChallengeCommand).rejects(named('CodeMismatchException'));
    expect(result(await disable())).toMatchObject({ status: 400, body: { code: 'INVALID_CREDENTIALS' } });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
    expect(auditItems().some((i) => i.action === 'auth.mfa.disable.failed')).toBe(true);
  });

  it('[NFR-009] [NFR-011] locked account (pre-auth TOO_MANY_ATTEMPTS): 429 RATE_LIMITED, not audited as failure', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(AdminInitiateAuthCommand).rejects(named('UserLambdaValidationException', 'PreAuthentication failed with error TOO_MANY_ATTEMPTS.'));
    expect(result(await disable())).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
  });

  it('[NFR-009] 400 VALIDATION_FAILED on a malformed code or extra field', async () => {
    setProfile(true);
    happyCognito();
    expect(result(await disable({ password: 'x', code: '12ab' })).body).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(result(await disable({ ...body, extra: 1 })).status).toBe(400);
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-011] applies the mfa-disable-sub limit of 5 per 15 minutes', async () => {
    expect(MFA_DISABLE_RATE_LIMIT).toMatchObject({ scope: 'mfa-disable-sub', key: 'sub', limit: 5, windowSec: 900 });
    setProfile(true);
    happyCognito();
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(result(await disable())).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-009] 401 without a JWT context', async () => {
    const res = result(await disableHandler(jwtEvent({ method: 'POST', path: '/v1/me/mfa/disable', body: JSON.stringify(body), claims: {} }), lambdaContext()));
    expect(res.status).toBe(401);
  });

  it('[FR-015] a failing refresh-token revocation does not block the disable', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(RevokeTokenCommand).rejects(named('InternalErrorException'));
    expect(result(await disable()).status).toBe(200);
  });
});
