// Tests of the pre-sign-up trigger (CL-01) [US-001] [FR-003] [NFR-011].
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import type { PreSignUpTriggerEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../platform/secrets.ts', () => ({
  emailHmac: vi.fn(() => Promise.resolve('abc123')),
}));
const warn = vi.hoisted(() => vi.fn());
vi.mock('../../platform/logger.ts', () => ({ logger: { warn, info: vi.fn(), error: vi.fn() } }));

import { handler, REJECT_MESSAGE } from './pre-signup.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const NOW = new Date('2026-12-20T09:03:00.000Z');

const makeEvent = (
  over: Partial<PreSignUpTriggerEvent> = {},
  nonce: string | null = 'nonce-ok',
): PreSignUpTriggerEvent => ({
  version: '1',
  region: 'eu-west-1',
  userPoolId: 'pool',
  userName: 'u',
  callerContext: { awsSdkVersion: '3', clientId: 'c' },
  triggerSource: 'PreSignUp_SignUp',
  request: {
    userAttributes: { email: 'Alice@Example.com' },
    clientMetadata: nonce === null ? {} : { nonce },
  },
  response: { autoConfirmUser: false, autoVerifyEmail: false, autoVerifyPhone: false },
  ...over,
});

const pending = (over: Record<string, unknown> = {}) => ({
  Item: {
    PK: 'SIGNUP#abc123',
    SK: 'SIGNUP',
    nonce: 'nonce-ok',
    nonceIssuedAt: '2026-12-20T09:00:00.000Z',
    ...over,
  },
});

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main';
  ddb.reset();
  warn.mockClear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const expectRejected = async (event: PreSignUpTriggerEvent, reason: string) => {
  await expect(handler(event)).rejects.toThrow(REJECT_MESSAGE);
  expect(warn).toHaveBeenCalledWith('SignUpRejected', { reason });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('example.com');
};

describe('pre-signup trigger', () => {
  it('[US-001] [FR-003] accepts a matching fresh nonce, without auto-confirm or auto-verify', async () => {
    ddb.on(GetCommand).resolves(pending());
    const out = await handler(makeEvent());
    expect(out.response.autoConfirmUser).toBe(false);
    expect(out.response.autoVerifyEmail).toBe(false);
    const call = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(call.ConsistentRead).toBe(true);
    expect(call.Key).toEqual({ PK: 'SIGNUP#abc123', SK: 'SIGNUP' });
  });

  it('[US-001] [FR-003] resets any auto-confirm flag set upstream', async () => {
    ddb.on(GetCommand).resolves(pending());
    const ev = makeEvent();
    ev.response.autoConfirmUser = true;
    ev.response.autoVerifyEmail = true;
    const out = await handler(ev);
    expect(out.response.autoConfirmUser).toBe(false);
    expect(out.response.autoVerifyEmail).toBe(false);
  });

  it('[US-001] [FR-003] rejects PreSignUp_AdminCreateUser', async () => {
    await expectRejected(
      makeEvent({ triggerSource: 'PreSignUp_AdminCreateUser' }),
      'TRIGGER_SOURCE',
    );
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
  });

  it('[US-001] [FR-003] rejects PreSignUp_ExternalProvider', async () => {
    await expectRejected(
      makeEvent({ triggerSource: 'PreSignUp_ExternalProvider' }),
      'TRIGGER_SOURCE',
    );
  });

  it('[US-001] [NFR-011] rejects a missing nonce', async () => {
    await expectRejected(makeEvent({}, null), 'NO_NONCE');
  });

  it('[US-001] [NFR-011] rejects a missing email', async () => {
    const ev = makeEvent();
    ev.request.userAttributes = {};
    await expectRejected(ev, 'NO_EMAIL');
  });

  it('[US-001] [NFR-011] rejects when there is no pending sign-up', async () => {
    ddb.on(GetCommand).resolves({});
    await expectRejected(makeEvent(), 'NO_PENDING');
  });

  it('[US-001] [NFR-011] rejects a nonce older than 5 minutes', async () => {
    ddb.on(GetCommand).resolves(pending({ nonceIssuedAt: '2026-12-20T08:57:59.000Z' }));
    await expectRejected(makeEvent(), 'NONCE_EXPIRED');
  });

  it('[US-001] [NFR-011] accepts a nonce just under 5 minutes old', async () => {
    ddb.on(GetCommand).resolves(pending({ nonceIssuedAt: '2026-12-20T08:58:01.000Z' }));
    await expect(handler(makeEvent())).resolves.toBeDefined();
  });

  it('[US-001] [NFR-011] rejects a wrong nonce (same and different length)', async () => {
    ddb.on(GetCommand).resolves(pending());
    await expectRejected(makeEvent({}, 'nonce-bad'), 'NONCE_MISMATCH');
    await expectRejected(makeEvent({}, 'x'), 'NONCE_MISMATCH');
  });

  it('[US-001] [NFR-011] rejects with a generic message when DynamoDB fails', async () => {
    ddb.on(GetCommand).rejects(new Error('boom'));
    await expectRejected(makeEvent(), 'LOOKUP_ERROR');
  });
});
