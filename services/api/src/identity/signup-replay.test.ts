// Tests of signup-replay.ts [FR-005] [NFR-009] [NFR-011] (CL-03 amendment, D19).
import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEmailCapCache } from './email-cap.ts';
import { logger } from '../platform/logger.ts';

vi.mock('../platform/secrets.ts', () => ({
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

const { handler } = await import('./signup-replay.ts');

const cognito = mockClient(CognitoIdentityProviderClient);
const ddb = mockClient(DynamoDBDocumentClient);

const event = {
  email: ' Jane@Example.org ',
  password: 'Truffe2026abc',
  locale: 'fr',
  timeZone: 'Europe/Paris',
  nonce: 'n-1',
};

const spyInfo = () => vi.spyOn(logger, 'info');
const spyError = () => vi.spyOn(logger, 'error');
let info: ReturnType<typeof spyInfo>;
let error: ReturnType<typeof spyError>;

beforeEach(() => {
  cognito.reset();
  ddb.reset();
  resetEmailCapCache();
  ddb.on(PutCommand).resolves({});
  vi.stubEnv('USER_POOL_ID', 'pool');
  vi.stubEnv('WEB_CLIENT_ID', 'client');
  vi.stubEnv('MAIN_TABLE_NAME', 'main');
  info = spyInfo();
  error = spyError();
  cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'UNCONFIRMED' });
  cognito.on(AdminDeleteUserCommand).resolves({});
  cognito.on(SignUpCommand).resolves({ UserSub: 's' });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const logged = (): string => JSON.stringify([...info.mock.calls, ...error.mock.calls]);

describe('identity-signup-replay worker', () => {
  it('[FR-005] [CL-03] UNCONFIRMED: AdminDeleteUser then SignUp with the same nonce, in that order', async () => {
    await handler(event);
    const order = cognito.calls().map((c) => c.args[0].constructor.name);
    expect(order).toEqual(['AdminGetUserCommand', 'AdminDeleteUserCommand', 'SignUpCommand']);
    expect(cognito.commandCalls(AdminDeleteUserCommand)[0]?.args[0].input).toEqual({
      UserPoolId: 'pool',
      Username: 'jane@example.org',
    });
    const su = cognito.commandCalls(SignUpCommand)[0]?.args[0].input;
    expect(su).toMatchObject({
      ClientId: 'client',
      Username: 'jane@example.org',
      Password: 'Truffe2026abc',
      ClientMetadata: { nonce: 'n-1' },
    });
  });

  it('[FR-005] [CL-03] CONFIRMED meanwhile: no delete, no sign-up, SIGNUP_REPLAY_SKIPPED', async () => {
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'CONFIRMED' });
    await handler(event);
    expect(cognito.commandCalls(AdminDeleteUserCommand)).toHaveLength(0);
    expect(cognito.commandCalls(SignUpCommand)).toHaveLength(0);
    expect(info).toHaveBeenCalledWith('SIGNUP_REPLAY_SKIPPED', expect.anything());
  });

  it('[FR-005] [CL-03] user not found: no-op, SIGNUP_REPLAY_SKIPPED, no throw', async () => {
    cognito
      .on(AdminGetUserCommand)
      .rejects(Object.assign(new Error('x'), { name: 'UserNotFoundException' }));
    await expect(handler(event)).resolves.toBeUndefined();
    expect(cognito.commandCalls(AdminDeleteUserCommand)).toHaveLength(0);
    expect(cognito.commandCalls(SignUpCommand)).toHaveLength(0);
    expect(info).toHaveBeenCalledWith('SIGNUP_REPLAY_SKIPPED', expect.anything());
  });

  it('[FR-005] [NFR-011] LimitExceededException: email-cap flag written, SIGNUP_REPLAY_FAILED logged, error rethrown', async () => {
    cognito
      .on(SignUpCommand)
      .rejects(Object.assign(new Error('cap'), { name: 'LimitExceededException' }));
    await expect(handler(event)).rejects.toBeDefined();
    const flag = ddb
      .commandCalls(PutCommand)
      .map((c) => c.args[0].input.Item)
      .find((i) => i?.PK === 'SYSTEM#EMAIL_CAP');
    expect(flag).toBeDefined();
    expect(error).toHaveBeenCalledWith('SIGNUP_REPLAY_FAILED', { errorName: 'RateLimitedError' });
  });

  it('[FR-005] [NFR-011] any failure logs SIGNUP_REPLAY_FAILED with errorName only and rethrows; no flag', async () => {
    cognito
      .on(AdminDeleteUserCommand)
      .rejects(Object.assign(new Error('nope'), { name: 'InternalErrorException' }));
    await expect(handler(event)).rejects.toThrow('nope');
    expect(error).toHaveBeenCalledWith('SIGNUP_REPLAY_FAILED', {
      errorName: 'InternalErrorException',
    });
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[NFR-011] an invalid event is rejected (SIGNUP_REPLAY_FAILED) without calling Cognito', async () => {
    await expect(handler({ ...event, password: 'x' })).rejects.toBeDefined();
    expect(cognito.calls()).toHaveLength(0);
    expect(error).toHaveBeenCalledWith('SIGNUP_REPLAY_FAILED', { errorName: 'ZodError' });
  });

  it('[NFR-011] the logger never receives the password or the email, on success or failure', async () => {
    await handler(event);
    cognito.on(SignUpCommand).rejects(new Error('boom Truffe2026abc jane@example.org'));
    await expect(handler(event)).rejects.toThrow();
    const out = logged();
    expect(out).not.toContain('Truffe2026abc');
    expect(out.toLowerCase()).not.toContain('jane@example.org');
  });
});
