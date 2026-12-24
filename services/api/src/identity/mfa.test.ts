// Tests of POST /v1/me/mfa/setup, /enable and /disable [US-006] [FR-013] [FR-015] [NFR-009] [NFR-014].
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AdminSetUserMFAPreferenceCommand,
  AssociateSoftwareTokenCommand,
  CognitoIdentityProviderClient,
  RevokeTokenCommand,
  VerifySoftwareTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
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

import {
  MFA_DISABLE_RATE_LIMIT,
  MFA_ENABLE_RATE_LIMIT,
  postMfaDisable,
  postMfaEnable,
  postMfaSetup,
} from './mfa.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const body = { password: 'Truffe2026abc', code: '123456' };
const setupHandler = withPlatform(postMfaSetup);
const enableHandler = withPlatform(postMfaEnable);
const disableHandler = withPlatform(postMfaDisable);
const setup = (b: unknown = { password: body.password }) =>
  setupHandler(
    jwtEvent({ method: 'POST', path: '/v1/me/mfa/setup', body: JSON.stringify(b) }),
    lambdaContext(),
  );
const enable = (b: unknown = body) =>
  enableHandler(
    jwtEvent({ method: 'POST', path: '/v1/me/mfa/enable', body: JSON.stringify(b) }),
    lambdaContext(),
  );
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

afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  cognito.on(AdminListGroupsForUserCommand).resolves({ Groups: [] });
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

const securityNotification = () =>
  ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems![0]!.Put!.Item!);

describe('POST /v1/me/mfa/setup', () => {
  const happy = () => {
    setCognitoUser(false);
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ AuthenticationResult: { AccessToken: 'acc', RefreshToken: 'ref' } });
    cognito.on(AssociateSoftwareTokenCommand).resolves({ SecretCode: 'JBSWY3DPEHPK3PXP' });
    cognito.on(RevokeTokenCommand).resolves({});
  };

  it('[US-006] [FR-013] returns the secret and revokes the server tokens', async () => {
    setProfile(false);
    happy();
    expect(result(await setup())).toEqual({
      status: 200,
      body: { secretCode: 'JBSWY3DPEHPK3PXP' },
    });
    expect(cognito.commandCalls(AssociateSoftwareTokenCommand)[0]!.args[0].input).toEqual({
      AccessToken: 'acc',
    });
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input).toEqual({
      ClientId: 'serverclient',
      Token: 'ref',
    });
  });

  it('[FR-013] 409 MFA_ALREADY_ENABLED without AdminInitiateAuth', async () => {
    setProfile(true);
    happy();
    setCognitoUser(true);
    expect(result(await setup())).toMatchObject({
      status: 409,
      body: { code: 'MFA_ALREADY_ENABLED' },
    });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-009] wrong password: 400 INVALID_CREDENTIALS', async () => {
    setProfile(false);
    happy();
    cognito.on(AdminInitiateAuthCommand).rejects(named('NotAuthorizedException'));
    expect(result(await setup())).toMatchObject({
      status: 400,
      body: { code: 'INVALID_CREDENTIALS' },
    });
    expect(cognito.commandCalls(AssociateSoftwareTokenCommand)).toHaveLength(0);
  });

  it('[FR-013] an MFA challenge means MFA is on: 409, tokens never obtained', async () => {
    setProfile(false);
    happy();
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' });
    expect(result(await setup()).body).toMatchObject({ code: 'MFA_ALREADY_ENABLED' });
    expect(cognito.commandCalls(AssociateSoftwareTokenCommand)).toHaveLength(0);
  });

  it('[NFR-014] the secret is not written to the audit table', async () => {
    setProfile(false);
    happy();
    await setup();
    expect(JSON.stringify(auditItems())).not.toContain('JBSWY3DPEHPK3PXP');
  });

  it('[NFR-011] applies the mfa-enable-sub limit', async () => {
    expect(MFA_ENABLE_RATE_LIMIT).toMatchObject({
      scope: 'mfa-enable-sub',
      key: 'sub',
      limit: 5,
      windowSec: 900,
    });
    setProfile(false);
    happy();
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(result(await setup()).status).toBe(429);
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-009] 400 on a missing password, 401 without a JWT', async () => {
    setProfile(false);
    happy();
    expect(result(await setup({})).body).toMatchObject({ code: 'VALIDATION_FAILED' });
    const res = result(
      await setupHandler(
        jwtEvent({ method: 'POST', path: '/v1/me/mfa/setup', body: '{}', claims: {} }),
        lambdaContext(),
      ),
    );
    expect(res.status).toBe(401);
  });
});

describe('POST /v1/me/mfa/enable', () => {
  const happy = () => {
    setCognitoUser(false);
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ AuthenticationResult: { AccessToken: 'acc', RefreshToken: 'ref' } });
    cognito.on(VerifySoftwareTokenCommand).resolves({ Status: 'SUCCESS' });
    cognito.on(AdminSetUserMFAPreferenceCommand).resolves({});
    cognito.on(RevokeTokenCommand).resolves({});
  };

  it('[US-006] [FR-013] [FR-015] [NFR-014] verifies, enables, revokes, audits and emails', async () => {
    setProfile(false);
    happy();
    expect(result(await enable())).toEqual({
      status: 200,
      body: { mfaEnabled: true, changed: true },
    });
    expect(cognito.commandCalls(VerifySoftwareTokenCommand)[0]!.args[0].input).toEqual({
      AccessToken: 'acc',
      UserCode: '123456',
      FriendlyDeviceName: 'Truffe',
    });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      Username: SUB,
      SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
    });
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(1);
    const update = ddb
      .commandCalls(UpdateCommand)
      .find((c) => String(c.args[0].input.UpdateExpression).includes('mfaEnabled'));
    expect(update!.args[0].input.ExpressionAttributeValues).toMatchObject({ ':m': true });
    const items = auditItems();
    expect(items.find((i) => i.action === 'auth.mfa.enabled')).toMatchObject({
      actorId: SUB,
      targetId: SUB,
    });
    expect(JSON.stringify(items)).not.toContain(body.password);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'jane@example.org', template: 'mfaEnabled', lang: 'en' }),
    );
    expect(securityNotification()).toEqual([
      expect.objectContaining({
        type: 'security_mfa_changed',
        titleKey: 'notifications.security.mfaEnabled',
      }),
    ]);
  });

  it('[NFR-014] [FR-015] a failing profile write after Cognito changed still audits, emails and answers 200 (n2)', async () => {
    setProfile(false);
    happy();
    ddb.on(UpdateCommand).callsFake((input: { UpdateExpression?: string }) => {
      if (String(input.UpdateExpression).includes('mfaEnabled')) throw new Error('ddb down');
      return { Attributes: { count: 1 } };
    });
    expect(result(await enable())).toEqual({
      status: 200,
      body: { mfaEnabled: true, changed: true },
    });
    expect(auditItems().find((i) => i.action === 'auth.mfa.enabled')).toBeDefined();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ template: 'mfaEnabled' }));
  });

  it('[US-006] wrong code: 400 INVALID_CREDENTIALS, MFA stays off', async () => {
    setProfile(false);
    happy();
    cognito.on(VerifySoftwareTokenCommand).rejects(named('EnableSoftwareTokenMFAException'));
    expect(result(await enable())).toMatchObject({
      status: 400,
      body: { code: 'INVALID_CREDENTIALS' },
    });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(1);
    expect(auditItems()).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('[US-006] a non-SUCCESS verification status is rejected', async () => {
    setProfile(false);
    happy();
    cognito.on(VerifySoftwareTokenCommand).resolves({ Status: 'ERROR' });
    expect(result(await enable()).status).toBe(400);
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
  });

  it('[NFR-009] wrong password: 400 INVALID_CREDENTIALS', async () => {
    setProfile(false);
    happy();
    cognito.on(AdminInitiateAuthCommand).rejects(named('NotAuthorizedException'));
    expect(result(await enable())).toMatchObject({
      status: 400,
      body: { code: 'INVALID_CREDENTIALS' },
    });
    expect(cognito.commandCalls(VerifySoftwareTokenCommand)).toHaveLength(0);
  });

  it('[FR-013] 409 MFA_ALREADY_ENABLED when TOTP is already on', async () => {
    setProfile(true);
    happy();
    setCognitoUser(true);
    expect(result(await enable()).body).toMatchObject({ code: 'MFA_ALREADY_ENABLED' });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[FR-015] an email failure does not fail the enable', async () => {
    setProfile(false);
    happy();
    send.mockRejectedValue(new Error('ses down'));
    expect(result(await enable()).status).toBe(200);
  });

  it('[NFR-009] 400 VALIDATION_FAILED on a malformed code, 401 without a JWT', async () => {
    setProfile(false);
    happy();
    expect(result(await enable({ password: 'x', code: '12ab' })).body).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    const res = result(
      await enableHandler(
        jwtEvent({
          method: 'POST',
          path: '/v1/me/mfa/enable',
          body: JSON.stringify(body),
          claims: {},
        }),
        lambdaContext(),
      ),
    );
    expect(res.status).toBe(401);
  });
});

describe('POST /v1/me/mfa/disable', () => {
  const happyCognito = () => {
    setCognitoUser(true);
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 'sess' });
    cognito.on(AdminRespondToAuthChallengeCommand).resolves({
      AuthenticationResult: { RefreshToken: 'refresh', AccessToken: 'a', IdToken: 'i' },
    });
    cognito.on(RevokeTokenCommand).resolves({});
    cognito.on(AdminSetUserMFAPreferenceCommand).resolves({});
  };

  it('[FR-014] [US-007] staff (live group) get 409 STAFF_MFA_REQUIRED before any re-authentication', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(AdminListGroupsForUserCommand).resolves({ Groups: [{ GroupName: 'support' }] });
    const out = result(await disable());
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ code: 'STAFF_MFA_REQUIRED' });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
  });

  it('[FR-014] a non-staff group does not block disabling MFA', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(AdminListGroupsForUserCommand).resolves({ Groups: [{ GroupName: 'beta' }] });
    expect(result(await disable()).status).toBe(200);
  });

  it('[US-006] [FR-015] [NFR-014] re-authenticates on the server client, revokes, disables, audits and emails', async () => {
    setProfile(true);
    happyCognito();
    expect(result(await disable())).toEqual({
      status: 200,
      body: { mfaEnabled: false, changed: true },
    });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      ClientId: 'serverclient',
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: 'jane@example.org', PASSWORD: body.password },
    });
    expect(
      cognito.commandCalls(AdminRespondToAuthChallengeCommand)[0]!.args[0].input,
    ).toMatchObject({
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
    const update = ddb
      .commandCalls(UpdateCommand)
      .find((c) => String(c.args[0].input.UpdateExpression).includes('mfaEnabled'));
    expect(update!.args[0].input.ExpressionAttributeValues).toMatchObject({ ':m': false });
    const items = auditItems();
    expect(items.find((i) => i.action === 'auth.mfa.disabled')).toMatchObject({ actorId: SUB });
    expect(JSON.stringify(items)).not.toContain(body.password);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ template: 'mfaDisabled', to: 'jane@example.org' }),
    );
    expect(securityNotification()).toEqual([
      expect.objectContaining({
        type: 'security_mfa_changed',
        titleKey: 'notifications.security.mfaDisabled',
      }),
    ]);
  });

  it('[NFR-014] [FR-015] a failing profile write after Cognito disabled MFA still audits, emails and answers 200 (n2)', async () => {
    setProfile(true);
    happyCognito();
    ddb.on(UpdateCommand).callsFake((input: { UpdateExpression?: string }) => {
      if (String(input.UpdateExpression).includes('mfaEnabled')) throw new Error('ddb down');
      return { Attributes: { count: 1 } };
    });
    expect(result(await disable()).status).toBe(200);
    expect(auditItems().find((i) => i.action === 'auth.mfa.disabled')).toBeDefined();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ template: 'mfaDisabled' }));
  });

  it('[FR-015] 409 MFA_NOT_ENABLED when MFA is off in Cognito, without calling Cognito auth', async () => {
    setProfile(false);
    happyCognito();
    setCognitoUser(false);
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
    expect(result(await disable())).toMatchObject({
      status: 400,
      body: { code: 'INVALID_CREDENTIALS' },
    });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
    expect(auditItems().some((i) => i.action === 'auth.mfa.disable.failed')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('[US-006] [NFR-014] wrong TOTP code: 400 INVALID_CREDENTIALS, MFA kept, failure audited', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(AdminRespondToAuthChallengeCommand).rejects(named('CodeMismatchException'));
    expect(result(await disable())).toMatchObject({
      status: 400,
      body: { code: 'INVALID_CREDENTIALS' },
    });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
    expect(auditItems().some((i) => i.action === 'auth.mfa.disable.failed')).toBe(true);
  });

  it('[NFR-009] [NFR-011] locked account (pre-auth TOO_MANY_ATTEMPTS): 429 RATE_LIMITED, not audited as failure', async () => {
    setProfile(true);
    happyCognito();
    cognito
      .on(AdminInitiateAuthCommand)
      .rejects(
        named(
          'UserLambdaValidationException',
          'PreAuthentication failed with error TOO_MANY_ATTEMPTS.',
        ),
      );
    expect(result(await disable())).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(0);
  });

  it('[NFR-009] 400 VALIDATION_FAILED on a malformed code or extra field', async () => {
    setProfile(true);
    happyCognito();
    expect(result(await disable({ password: 'x', code: '12ab' })).body).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(result(await disable({ ...body, extra: 1 })).status).toBe(400);
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-011] applies the mfa-disable-sub limit of 5 per 15 minutes', async () => {
    expect(MFA_DISABLE_RATE_LIMIT).toMatchObject({
      scope: 'mfa-disable-sub',
      key: 'sub',
      limit: 5,
      windowSec: 900,
    });
    setProfile(true);
    happyCognito();
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(result(await disable())).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-009] 401 without a JWT context', async () => {
    const res = result(
      await disableHandler(
        jwtEvent({
          method: 'POST',
          path: '/v1/me/mfa/disable',
          body: JSON.stringify(body),
          claims: {},
        }),
        lambdaContext(),
      ),
    );
    expect(res.status).toBe(401);
  });

  it('[FR-015] a failing refresh-token revocation does not block the disable', async () => {
    setProfile(true);
    happyCognito();
    cognito.on(RevokeTokenCommand).rejects(named('InternalErrorException'));
    expect(result(await disable()).status).toBe(200);
  });
});

const profileWrites = () =>
  ddb
    .commandCalls(UpdateCommand)
    .filter((c) => String(c.args[0].input.UpdateExpression).includes('mfaEnabled'))
    .map((c) => c.args[0].input.ExpressionAttributeValues!);

describe('MFA state: Cognito is the source of truth [FR-015] [FR-013] (M1)', () => {
  const authOk = () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ AuthenticationResult: { AccessToken: 'acc', RefreshToken: 'ref' } });
    cognito.on(VerifySoftwareTokenCommand).resolves({ Status: 'SUCCESS' });
    cognito.on(AdminSetUserMFAPreferenceCommand).resolves({});
    cognito.on(RevokeTokenCommand).resolves({});
  };

  it('[FR-015] disable works when Cognito has TOTP on but the profile says off, and repairs the profile', async () => {
    setProfile(false);
    setCognitoUser(true);
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 'sess' });
    cognito
      .on(AdminRespondToAuthChallengeCommand)
      .resolves({ AuthenticationResult: { RefreshToken: 'r', AccessToken: 'a' } });
    cognito.on(RevokeTokenCommand).resolves({});
    cognito.on(AdminSetUserMFAPreferenceCommand).resolves({});
    expect(result(await disable())).toEqual({
      status: 200,
      body: { mfaEnabled: false, changed: true },
    });
    expect(cognito.commandCalls(AdminSetUserMFAPreferenceCommand)).toHaveLength(1);
  });

  it('[FR-013] enable with a failed profile write answers 200 (n2); the retry gets 409 and the profile is repaired to true', async () => {
    setProfile(false);
    setCognitoUser(false);
    authOk();
    ddb.on(UpdateCommand).callsFake((input: { UpdateExpression?: string }) => {
      if (String(input.UpdateExpression).includes('mfaEnabled'))
        throw named('ProvisionedThroughputExceededException');
      return { Attributes: { count: 1 } };
    });
    expect(result(await enable()).status).toBe(200);
    // Cognito now has TOTP on; the retry gets 409 and heals the profile.
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
    setCognitoUser(true);
    expect(result(await enable())).toMatchObject({
      status: 409,
      body: { code: 'MFA_ALREADY_ENABLED' },
    });
    expect(profileWrites()).toContainEqual(expect.objectContaining({ ':m': true }));
  });

  it('[FR-013] setup 409 repairs a profile that says off while Cognito says on', async () => {
    setProfile(false);
    setCognitoUser(true);
    expect(result(await setup()).body).toMatchObject({ code: 'MFA_ALREADY_ENABLED' });
    expect(profileWrites()).toContainEqual(expect.objectContaining({ ':m': true }));
  });

  it('[FR-015] disable retry after a failed profile write: 409 and the profile is repaired to false', async () => {
    setProfile(true);
    setCognitoUser(false);
    expect(result(await disable()).body).toMatchObject({ code: 'MFA_NOT_ENABLED' });
    expect(profileWrites()).toContainEqual(expect.objectContaining({ ':m': false }));
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[FR-015] no repair write when profile and Cognito agree', async () => {
    setProfile(true);
    setCognitoUser(true);
    expect(result(await setup()).body).toMatchObject({ code: 'MFA_ALREADY_ENABLED' });
    expect(profileWrites()).toHaveLength(0);
  });

  it('[FR-013] a repair failure does not change the 409 answer', async () => {
    setProfile(false);
    setCognitoUser(true);
    ddb.on(UpdateCommand).rejects(named('InternalServerError'));
    expect(result(await enable()).status).toBe(409);
  });

  it('[FR-013] NotAuthorizedException from AssociateSoftwareToken is a 503, not "wrong password" (m9)', async () => {
    setProfile(false);
    setCognitoUser(false);
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ AuthenticationResult: { AccessToken: 'acc', RefreshToken: 'ref' } });
    cognito.on(AssociateSoftwareTokenCommand).rejects(named('NotAuthorizedException'));
    cognito.on(RevokeTokenCommand).resolves({});
    expect(result(await setup()).status).toBe(503);
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(1);
  });
});
