// Tests of the PostConfirmation trigger [FR-003] [FR-006] [FR-009] [NFR-014] [NFR-015].
import {
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { Context, PostConfirmationTriggerEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { send, writeAudit } = vi.hoisted(() => ({
  send: vi.fn(),
  writeAudit: vi.fn(),
}));
vi.mock('../mail/mailer.ts', () => ({ getMailer: () => ({ send }) }));
vi.mock('../../platform/audit.ts', () => ({ writeAudit }));
vi.mock('../../platform/secrets.ts', () => ({
  emailHmac: () => Promise.resolve('abcdef0123456789'),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

import { handler } from './post-confirmation.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const SUB = '5f0c1a2b-0000-4000-8000-000000005f60';
const ctx = { awsRequestId: 'req-1' } as Context;

const pending = {
  language: 'en',
  timeZone: 'Europe/Paris',
  consents: {
    terms: { seq: 1, versionLabel: '1', lang: 'en' },
    privacy: { seq: 2, versionLabel: '2', lang: 'en' },
    age15: { seq: 1 },
  },
  acceptedAt: '2026-12-20T09:00:00.100Z',
};

const makeEvent = (triggerSource: string): PostConfirmationTriggerEvent =>
  ({
    version: '1',
    region: 'eu-west-1',
    userPoolId: 'eu-west-1_pool',
    userName: SUB,
    triggerSource,
    callerContext: { awsSdkVersion: 'x', clientId: 'c' },
    request: { userAttributes: { sub: SUB, email: 'Ann@Example.test' } },
    response: {},
  }) as unknown as PostConfirmationTriggerEvent;

const run = (source: string) => handler(makeEvent(source), ctx, () => undefined);

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  send.mockReset().mockResolvedValue('sent');
  writeAudit.mockReset().mockResolvedValue(undefined);
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('PostConfirmation_ConfirmSignUp', () => {
  it('[FR-003] [FR-006] creates the profile and consents from the pending item and audits auth.email.verified', async () => {
    ddb.on(GetCommand).resolvesOnce({}).resolvesOnce({ Item: pending });
    ddb.on(TransactWriteCommand).resolves({});
    const out: unknown = await run('PostConfirmation_ConfirmSignUp');
    expect(out).toBeDefined();
    const items = ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems ?? [];
    expect(items).toHaveLength(6);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.email.verified',
        actorId: SUB,
        targetId: SUB,
        correlationId: 'req-1',
      }),
      { bestEffort: true },
    );
  });

  it('[FR-003] is idempotent when the profile already exists (retried invocation)', async () => {
    ddb.on(GetCommand).resolvesOnce({}).resolvesOnce({ Item: pending });
    ddb.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'x',
        $metadata: {},
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      }),
    );
    await expect(run('PostConfirmation_ConfirmSignUp')).resolves.toBeDefined();
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it('[FR-215] [CL-13] the ACTIVITY write is an unconditional upsert, so an existing ACTIVITY (post-auth first) keeps lastSignInAt and GSI2PK', async () => {
    ddb.on(GetCommand).resolvesOnce({}).resolvesOnce({ Item: pending });
    ddb.on(TransactWriteCommand).resolves({});
    await run('PostConfirmation_ConfirmSignUp');
    const items = ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems ?? [];
    const update = items.find((i) => i.Update !== undefined)?.Update;
    expect(update?.ConditionExpression).toBeUndefined();
    expect(update?.UpdateExpression).toContain('if_not_exists(lastSignInAt');
    expect(update?.UpdateExpression).toContain('if_not_exists(#gsi2pk');
  });

  it('[FR-003] [NFR-014] profile already exists: info log, no write, no audit', async () => {
    ddb.on(GetCommand).resolvesOnce({ Item: { PK: 'USER#x', language: 'en' } });
    await expect(run('PostConfirmation_ConfirmSignUp')).resolves.toBeDefined();
    expect(ddb.commandCalls(GetCommand)).toHaveLength(1);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('[FR-003] missing pending item: no profile, no audit, no throw', async () => {
    ddb.on(GetCommand).resolves({});
    await expect(run('PostConfirmation_ConfirmSignUp')).resolves.toBeDefined();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('[NFR-014] does not send an email on sign-up confirmation', async () => {
    ddb.on(GetCommand).resolvesOnce({}).resolvesOnce({ Item: pending });
    ddb.on(TransactWriteCommand).resolves({});
    await run('PostConfirmation_ConfirmSignUp');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('PostConfirmation_ConfirmForgotPassword', () => {
  const profile = { language: 'en', timeZone: 'Europe/Paris' };

  it('[FR-009] signs out everywhere, bumps tokensValidAfter, emails in the profile language and audits', async () => {
    cognito.on(AdminUserGlobalSignOutCommand).resolves({});
    ddb.on(UpdateCommand).resolves({});
    ddb.on(GetCommand).resolves({ Item: profile });
    await run('PostConfirmation_ConfirmForgotPassword');
    const so = cognito.commandCalls(AdminUserGlobalSignOutCommand)[0]?.args[0].input;
    expect(so).toMatchObject({ UserPoolId: 'eu-west-1_pool', Username: SUB });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'Ann@Example.test',
        template: 'passwordResetDone',
        lang: 'en',
        params: { date: expect.any(String) as string, time: expect.any(String) as string },
      }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password.reset', actorId: SUB }),
      { bestEffort: true },
    );
  });

  it('[NFR-015] a failing security email does not fail the trigger', async () => {
    cognito.on(AdminUserGlobalSignOutCommand).resolves({});
    ddb.on(UpdateCommand).resolves({});
    ddb.on(GetCommand).resolves({ Item: profile });
    send.mockRejectedValue(new Error('ses down'));
    await expect(run('PostConfirmation_ConfirmForgotPassword')).resolves.toBeDefined();
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it('[FR-009] still signs out and notifies when the profile is missing', async () => {
    cognito.on(AdminUserGlobalSignOutCommand).resolves({});
    const err = Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' });
    ddb.on(UpdateCommand).rejects(err);
    await run('PostConfirmation_ConfirmForgotPassword');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ lang: 'fr' }));
  });

  it('[FR-009] a sign-out failure bumps tokensValidAfter and audits first, then rethrows without email (F-4)', async () => {
    cognito.on(AdminUserGlobalSignOutCommand).rejects(new Error('boom'));
    ddb.on(UpdateCommand).resolves({});
    ddb.on(GetCommand).resolves({ Item: profile });
    await expect(run('PostConfirmation_ConfirmForgotPassword')).rejects.toThrow();
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password.reset', actorId: SUB }),
      { bestEffort: true },
    );
    expect(send).not.toHaveBeenCalled();
  });
});
