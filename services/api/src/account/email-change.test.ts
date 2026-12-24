// Tests of POST /v1/me/email-change and /verify [US-009] [FR-018] [NFR-009] [NFR-011] [NFR-014] (CL-08).
/* eslint-disable @typescript-eslint/no-explicit-any -- JSON bodies are untyped in tests */
import {
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
  RevokeTokenCommand,
  VerifyUserAttributeCommand,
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
import type * as secrets from '../platform/secrets.ts';
import { resetEmailCapCache } from '../identity/email-cap.ts';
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
vi.mock('../identity/mail/mailer.ts', () => ({ getMailer: () => ({ send }) }));
vi.mock('../platform/secrets.ts', async (orig) => ({
  ...(await orig<typeof secrets>()),
  emailHmac: (email: string) => Promise.resolve(`hmac-${email}`),
}));

import { maskEmail, postEmailChange, postEmailChangeVerify } from './email-change.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const requestHandler = withPlatform(postEmailChange);
const verifyHandler = withPlatform(postEmailChangeVerify);
const request = (b: unknown) =>
  requestHandler(
    jwtEvent({ method: 'POST', path: '/v1/me/email-change', body: JSON.stringify(b) }),
    lambdaContext(),
  );
const verify = (b: unknown) =>
  verifyHandler(
    jwtEvent({ method: 'POST', path: '/v1/me/email-change/verify', body: JSON.stringify(b) }),
    lambdaContext(),
  );
const res = (r: unknown) => {
  const s = asStructured(r);
  return { status: s.statusCode, body: bodyOf(s) as Record<string, any> };
};
const named = (name: string) => Object.assign(new Error(name), { name });

const body = { newEmail: 'Claire.New@Example.com', password: 'Truffe2026abc' };
const verifyBody = { code: '123456', password: 'Truffe2026abc' };
const profile = {
  status: 'active',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  language: 'en',
  timeZone: 'Europe/Dublin',
};
const future = () => Math.floor(Date.now() / 1000) + 3600;

const mockCognito = (totp = false) => {
  cognito.on(AdminGetUserCommand).resolves({
    UserAttributes: [{ Name: 'email', Value: 'claire@example.com' }],
    UserMFASettingList: totp ? ['SOFTWARE_TOKEN_MFA'] : [],
  });
  cognito
    .on(AdminInitiateAuthCommand)
    .resolves({ AuthenticationResult: { AccessToken: 'acc', RefreshToken: 'ref' } });
  cognito.on(AdminUpdateUserAttributesCommand).resolves({});
  cognito.on(VerifyUserAttributeCommand).resolves({});
  cognito.on(RevokeTokenCommand).resolves({});
};
const mockTable = (pending?: Record<string, unknown>, capFlag = false) => {
  ddb.on(GetCommand).callsFake((input: { Key: { SK: string } }) => {
    if (input.Key.SK === 'EMAILCHANGE') return { Item: pending };
    if (input.Key.SK === 'PROFILE') return { Item: profile };
    return { Item: capFlag ? { expiresAt: future() } : undefined };
  });
};
const pendingItem = {
  newEmailHmac: 'hmac-claire.new@example.com',
  newEmailMasked: 'c***@example.com',
  requestedAt: '2026-12-22T10:00:00.000Z',
  expiresAt: 0,
};
const auditActions = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input.Item!)
    .filter((i) => typeof i.action === 'string')
    .map((i) => String(i.action));

afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  send.mockReset().mockResolvedValue('sent');
  clearSessionCache();
  resetEmailCapCache();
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
  ddb.on(TransactWriteCommand).resolves({});
  mockCognito();
  mockTable({ ...pendingItem, expiresAt: future() });
});

describe('maskEmail', () => {
  it('[FR-018] keeps the first character and the domain', () => {
    expect(maskEmail('claire@example.com')).toBe('c***@example.com');
  });
});

describe('POST /v1/me/email-change', () => {
  it('[US-009] [FR-018] re-authenticates, asks Cognito, stores EMAILCHANGE, mails the old address, audits', async () => {
    const r = res(await request(body));
    expect(r.status).toBe(202);
    expect(r.body.status).toBe('code_sent_if_possible');
    expect(Date.parse(String(r.body.expiresAt))).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      Username: SUB,
      UserAttributes: [{ Name: 'email', Value: 'claire.new@example.com' }],
    });
    const stored = ddb
      .commandCalls(PutCommand)
      .map((c) => c.args[0].input.Item!)
      .find((i) => i.SK === 'EMAILCHANGE')!;
    expect(stored).toMatchObject({
      PK: `USER#${SUB}`,
      entityType: 'PendingEmailChange',
      newEmailHmac: 'hmac-claire.new@example.com',
      newEmailMasked: 'c***@example.com',
    });
    expect(stored.expiresAt).toBeGreaterThan(Date.now() / 1000 + 23 * 3600);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'claire@example.com',
        template: 'emailChangeRequested',
        lang: 'en',
      }),
    );
    expect(auditActions()).toEqual(['account.email.change.requested']);
    expect(
      JSON.stringify(ddb.commandCalls(PutCommand).map((c) => c.args[0].input.Item)),
    ).not.toContain('Truffe2026abc');
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input).toMatchObject({
      Token: 'ref',
    });
  });

  it('[FR-018] 400 same-email validation, before any re-authentication', async () => {
    const r = res(await request({ ...body, newEmail: 'CLAIRE@example.com' }));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('VALIDATION_FAILED');
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-009] 400 INVALID_CREDENTIALS on a wrong password, nothing changed or stored', async () => {
    cognito.on(AdminInitiateAuthCommand).rejects(named('NotAuthorizedException'));
    const r = res(await request(body));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INVALID_CREDENTIALS');
    expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)).toHaveLength(0);
    expect(auditActions()).toEqual([]);
  });

  it('[FR-018] 400 INVALID_CREDENTIALS reason mfa_code_required when TOTP is on and no code is given', async () => {
    mockCognito(true);
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' });
    const r = res(await request(body));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      details: { reason: 'mfa_code_required' },
    });
    expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)).toHaveLength(0);
  });

  it('[FR-018] answers the TOTP challenge with mfaCode and revokes the tokens', async () => {
    mockCognito(true);
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' });
    cognito
      .on(AdminRespondToAuthChallengeCommand)
      .resolves({ AuthenticationResult: { AccessToken: 'a2', RefreshToken: 'r2' } });
    const r = res(await request({ ...body, mfaCode: '654321' }));
    expect(r.status).toBe(202);
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input).toMatchObject({
      Token: 'r2',
    });
  });

  it('[FR-018] neutral 202 and conflict audit when the address belongs to another account', async () => {
    cognito.on(AdminUpdateUserAttributesCommand).rejects(named('AliasExistsException'));
    const r = res(await request(body));
    expect(r.status).toBe(202);
    expect(r.body.status).toBe('code_sent_if_possible');
    expect(
      ddb.commandCalls(PutCommand).filter((c) => c.args[0].input.Item?.SK === 'EMAILCHANGE'),
    ).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(['account.email.change.conflict']);
  });

  it('[FR-005] [FR-018] LimitExceededException gives 503 and raises the email-cap flag', async () => {
    cognito.on(AdminUpdateUserAttributesCommand).rejects(named('LimitExceededException'));
    const r = res(await request(body));
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('EMAIL_DELIVERY_UNAVAILABLE');
    expect(
      ddb.commandCalls(PutCommand).some((c) => c.args[0].input.Item?.entityType === 'EmailCapFlag'),
    ).toBe(true);
  });

  it('[FR-018] 503 at once while the email-cap flag is set', async () => {
    mockTable(undefined, true);
    const r = res(await request(body));
    expect(r.status).toBe(503);
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[US-009] a failing notice to the old address does not fail the request', async () => {
    send.mockRejectedValue(new Error('ses down'));
    expect(res(await request(body)).status).toBe(202);
  });

  it('[FR-018] 400 on an invalid body (bad email, unknown field)', async () => {
    expect(res(await request({ ...body, newEmail: 'nope' })).status).toBe(400);
    expect(res(await request({ ...body, extra: 1 })).status).toBe(400);
  });

  it('[NFR-011] 429 beyond the email-change-sub limit', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(res(await request(body)).status).toBe(429);
  });

  it('[NFR-009] 401 without an authenticated caller', async () => {
    const r = res(
      await requestHandler(
        jwtEvent({
          method: 'POST',
          path: '/v1/me/email-change',
          body: JSON.stringify(body),
          claims: {},
        }),
        lambdaContext(),
      ),
    );
    expect(r.status).toBe(401);
  });
});

describe('POST /v1/me/email-change/verify', () => {
  it('[US-009] [FR-018] VerifyUserAttribute sends the server-client access token from the password re-auth, never the web token', async () => {
    await verify(verifyBody);
    const auth = cognito.commandCalls(AdminInitiateAuthCommand)[0]!.args[0].input;
    expect(auth.ClientId).toBe('serverclient');
    expect(auth.AuthFlow).toBe('ADMIN_USER_PASSWORD_AUTH');
    const sent = cognito.commandCalls(VerifyUserAttributeCommand)[0]!.args[0].input.AccessToken;
    expect(sent).toBe('acc');
    expect(sent).not.toMatch(/^Bearer|^eyJ/);
  });

  it('[US-009] [FR-018] verifies on the server token, moves GSI2, deletes EMAILCHANGE, mails and audits', async () => {
    const r = res(await verify(verifyBody));
    expect(r).toEqual({ status: 200, body: { status: 'email_changed' } });
    expect(cognito.commandCalls(VerifyUserAttributeCommand)[0]!.args[0].input).toEqual({
      AccessToken: 'acc',
      AttributeName: 'email',
      Code: '123456',
    });
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx[0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':g1': 'EMAIL#hmac-claire.new@example.com',
      ':g2': 'PROFILE',
    });
    expect(tx[0]!.Update!.UpdateExpression).toContain('ADD #v :one');
    expect(tx[1]!.Delete!.Key).toEqual({ PK: `USER#${SUB}`, SK: 'EMAILCHANGE' });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'claire@example.com', template: 'emailChanged' }),
    );
    expect(auditActions()).toEqual(['account.email.changed']);
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(1);
  });

  it('[FR-105] a verified change resets the delivery status to delivering and clears the suppression', async () => {
    await verify(verifyBody);
    const update =
      ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems![0]!.Update!;
    expect(update.UpdateExpression).toContain('#eds = :delivering');
    expect(update.UpdateExpression).toContain('REMOVE #esa, #esr');
    expect(update.ExpressionAttributeNames).toMatchObject({
      '#eds': 'emailDeliveryStatus',
      '#esa': 'emailSuppressedAt',
      '#esr': 'emailSuppressedReason',
    });
    expect(update.ExpressionAttributeValues).toMatchObject({ ':delivering': 'delivering' });
  });

  it('[FR-017] [FR-100] a verified change writes a security_email_changed notification (best effort)', async () => {
    await verify(verifyBody);
    const txs = ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
    expect(txs).toHaveLength(2);
    expect(txs[1]![0]!.Put!.Item).toMatchObject({
      type: 'security_email_changed',
      titleKey: 'notifications.security.emailChanged',
      params: {},
    });
    expect(JSON.stringify(txs[1])).not.toContain('example.com');
  });

  it('[FR-017] a failing notification write never fails the verified change', async () => {
    ddb.on(TransactWriteCommand).resolvesOnce({}).rejects(new Error('boom'));
    expect(res(await verify(verifyBody)).status).toBe(200);
  });

  it('[FR-018] 400 INVALID_VERIFICATION_CODE reason mismatch', async () => {
    cognito.on(VerifyUserAttributeCommand).rejects(named('CodeMismatchException'));
    const r = res(await verify(verifyBody));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({
      code: 'INVALID_VERIFICATION_CODE',
      details: { reason: 'mismatch' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(1);
  });

  it('[FR-018] 400 INVALID_VERIFICATION_CODE reason expired', async () => {
    cognito.on(VerifyUserAttributeCommand).rejects(named('ExpiredCodeException'));
    const r = res(await verify(verifyBody));
    expect(r.body).toMatchObject({
      code: 'INVALID_VERIFICATION_CODE',
      details: { reason: 'expired' },
    });
  });

  it('[FR-018] 404 when there is no pending change, or it expired', async () => {
    mockTable(undefined);
    expect(res(await verify(verifyBody)).status).toBe(404);
    mockTable({ ...pendingItem, expiresAt: 1000 });
    expect(res(await verify(verifyBody)).status).toBe(404);
    expect(cognito.commandCalls(AdminInitiateAuthCommand)).toHaveLength(0);
  });

  it('[NFR-009] 400 INVALID_CREDENTIALS on a wrong password; the code is not tried', async () => {
    cognito.on(AdminInitiateAuthCommand).rejects(named('NotAuthorizedException'));
    const r = res(await verify(verifyBody));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INVALID_CREDENTIALS');
    expect(cognito.commandCalls(VerifyUserAttributeCommand)).toHaveLength(0);
  });

  it('[FR-018] mfa_code_required when TOTP is on and no mfaCode is given', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' });
    const r = res(await verify(verifyBody));
    expect(r.body).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      details: { reason: 'mfa_code_required' },
    });
  });

  it('[FR-005] [FR-018] LimitExceededException gives 503 and raises the email-cap flag', async () => {
    cognito.on(VerifyUserAttributeCommand).rejects(named('LimitExceededException'));
    const r = res(await verify(verifyBody));
    expect(r.status).toBe(503);
    expect(
      ddb.commandCalls(PutCommand).some((c) => c.args[0].input.Item?.entityType === 'EmailCapFlag'),
    ).toBe(true);
  });

  it('[NFR-009] a server token without admin scope is a 503, not a code error', async () => {
    cognito.on(VerifyUserAttributeCommand).rejects(named('NotAuthorizedException'));
    expect(res(await verify(verifyBody)).status).toBe(503);
  });

  it('[FR-018] 400 on a malformed code', async () => {
    expect(res(await verify({ ...verifyBody, code: '12' })).status).toBe(400);
  });

  it('[NFR-011] 429 beyond the email-verify-sub limit', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(res(await verify(verifyBody)).status).toBe(429);
  });
});
