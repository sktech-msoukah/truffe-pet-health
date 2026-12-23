import { vi } from 'vitest';
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Context, PostAuthenticationTriggerEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDocClient } from '../../platform/ddb.ts';
const getParameter = vi.hoisted(() => vi.fn());
vi.mock('@aws-lambda-powertools/parameters/ssm', () => ({ getParameter }));

import { handler } from './post-auth.ts';

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const ddb = mockClient(getDocClient());

const event = (userAttributes: Record<string, string> = { sub: SUB, email: 'x@example.com' }) =>
  ({
    version: '1',
    triggerSource: 'PostAuthentication_Authentication',
    region: 'eu-west-1',
    userPoolId: 'eu-west-1_TEST',
    userName: SUB,
    callerContext: { awsSdkVersion: 'test', clientId: 'client' },
    request: { userAttributes, newDeviceUsed: false },
    response: {},
  }) as unknown as PostAuthenticationTriggerEvent;

const context = { awsRequestId: 'req-91f2c3' } as unknown as Context;

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  process.env.AUDIT_TABLE_NAME = 'audit-table';
  ddb.reset();
  delete process.env.SERVER_CLIENT_ID_PARAM;
  getParameter.mockReset().mockResolvedValue('serverclient');
  ddb.on(DeleteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(PutCommand).resolves({});
});

describe('post-auth trigger', () => {
  it('[FR-008] deletes the known-user lockout item USER#<sub>/LOCKOUT', async () => {
    await handler(event(), context);
    const calls = ddb.commandCalls(DeleteCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input).toEqual({
      TableName: 'main-table',
      Key: { PK: `USER#${SUB}`, SK: 'LOCKOUT' },
    });
  });

  it('[FR-007] updates USER#<sub>/ACTIVITY with lastSignInAt and the INACTIVE month bucket', async () => {
    await handler(event(), context);
    const calls = ddb.commandCalls(UpdateCommand);
    expect(calls).toHaveLength(1);
    const input = calls[0]!.args[0].input;
    expect(input.Key).toEqual({ PK: `USER#${SUB}`, SK: 'ACTIVITY' });
    const now = input.ExpressionAttributeValues![':now'] as string;
    expect(now).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':gsi2pk': `INACTIVE#${now.slice(0, 7)}`,
      ':gsi2sk': SUB,
    });
    expect(input.ExpressionAttributeValues).toMatchObject({ ':et': 'UserActivity' });
    expect(input.ExpressionAttributeNames).toMatchObject({
      '#et': 'entityType',
      '#gsi2pk': 'GSI2PK',
      '#gsi2sk': 'GSI2SK',
    });
  });

  it('[NFR-014] writes an auth.signin.success audit entry for the user, with the request id as correlation id', async () => {
    await handler(event(), context);
    const calls = ddb.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    const item = calls[0]!.args[0].input.Item as Record<string, unknown>;
    expect(calls[0]!.args[0].input.TableName).toBe('audit-table');
    expect(item).toMatchObject({
      action: 'auth.signin.success',
      actorId: SUB,
      targetType: 'user',
      targetId: SUB,
      correlationId: 'req-91f2c3',
    });
    expect(JSON.stringify(item)).not.toContain('example.com');
  });

  it('[FR-215] [US-011] clears the inactivity markers and audits account.inactivity.cancelled when a purge was pending', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { purgeDueOn: '2027-01-01', noticeAttempts: 1 } });
    await handler(event(), context);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.UpdateExpression).toContain(
      'REMOVE inactivityWarnedAt, purgeDueOn, noticeAttempts',
    );
    expect(input.ReturnValues).toBe('UPDATED_OLD');
    const actions = ddb
      .commandCalls(PutCommand)
      .map((c) => (c.args[0].input.Item as Record<string, unknown>).action);
    expect(actions).toContain('account.inactivity.cancelled');
  });

  it('[FR-215] no cancellation audit when nothing was pending', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { lastSignInAt: '2026-11-01T00:00:00.000Z' } });
    await handler(event(), context);
    const actions = ddb
      .commandCalls(PutCommand)
      .map((c) => (c.args[0].input.Item as Record<string, unknown>).action);
    expect(actions).not.toContain('account.inactivity.cancelled');
  });

  it('[FR-215] [US-011] an ACTIVITY without GSI2PK (deleting account): conditional write refused, no audit, sign-in allowed', async () => {
    ddb
      .on(UpdateCommand)
      .rejects(Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException' }));
    const input = event();
    await expect(handler(input, context)).resolves.toBe(input);
    const update = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(update.ConditionExpression).toBe(
      'attribute_not_exists(PK) OR attribute_exists(#gsi2pk)',
    );
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[FR-215] a pre-002 account without ACTIVITY gets it created by the same upsert', async () => {
    await handler(event(), context);
    const update = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(update.Key).toEqual({ PK: `USER#${SUB}`, SK: 'ACTIVITY' });
    expect(update.ConditionExpression).toContain('attribute_not_exists(PK)');
  });

  it('[FR-007] returns the event unchanged so the sign-in proceeds', async () => {
    const input = event();
    await expect(handler(input, context)).resolves.toBe(input);
  });

  it('[FR-007] never blocks a valid sign-in when the lockout delete fails', async () => {
    ddb.on(DeleteCommand).rejects(new Error('ProvisionedThroughputExceeded'));
    const input = event();
    await expect(handler(input, context)).resolves.toBe(input);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });

  it('[FR-007] never blocks a valid sign-in when the activity update fails', async () => {
    ddb.on(UpdateCommand).rejects(new Error('ValidationException'));
    const input = event();
    await expect(handler(input, context)).resolves.toBe(input);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });

  it('[NFR-014] never blocks a valid sign-in when the audit write fails', async () => {
    ddb.on(PutCommand).rejects(new Error('ServiceUnavailable'));
    const input = event();
    await expect(handler(input, context)).resolves.toBe(input);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
  });

  it('[FR-007] skips the DynamoDB writes and returns the event when the sub claim is missing', async () => {
    const input = event({ email: 'x@example.com' });
    await expect(handler(input, context)).resolves.toBe(input);
    expect(ddb.calls()).toHaveLength(0);
  });

  it('[NFR-014] falls back to a constant correlation id when no Lambda context is given', async () => {
    await handler(event(), undefined as unknown as Context);
    const calls = ddb.commandCalls(PutCommand);
    expect((calls[0]!.args[0].input.Item as Record<string, unknown>).correlationId).toBe(
      'post-auth',
    );
  });
});

describe('post-auth trigger: server re-authentication (m3)', () => {
  const serverEvent = () => {
    const e = event();
    (e.callerContext as { clientId: string }).clientId = 'serverclient';
    return e;
  };

  it('[NFR-014] [FR-007] a server-client re-authentication writes no audit entry and no activity bump', async () => {
    process.env.SERVER_CLIENT_ID_PARAM = '/p/server-client-id';
    await handler(serverEvent(), context);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('[NFR-014] a web-client sign-in is still audited', async () => {
    process.env.SERVER_CLIENT_ID_PARAM = '/p/server-client-id';
    await handler(event(), context);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
  });

  it('[NFR-014] an SSM failure keeps the sign-in audit (never lost)', async () => {
    process.env.SERVER_CLIENT_ID_PARAM = '/p/server-client-id';
    getParameter.mockRejectedValue(new Error('ssm'));
    await handler(serverEvent(), context);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });
});

describe('post-auth trigger: bounded SSM lookup (n4)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('[NFR-014] a hanging SSM lookup is cut at 800 ms and the caller is treated as a normal client', async () => {
    vi.useFakeTimers();
    process.env.SERVER_CLIENT_ID_PARAM = '/p/server-client-id';
    getParameter.mockReturnValue(new Promise(() => undefined));
    const input = event();
    const pending = handler(input, context);
    await vi.advanceTimersByTimeAsync(799);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    await expect(pending).resolves.toBe(input);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });
});
