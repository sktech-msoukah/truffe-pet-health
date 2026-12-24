// Tests of unsubscribe.ts [US-037] [FR-103] [NFR-009] [NFR-011] (CL-20).
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ValidationError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

vi.mock('../platform/secrets.ts', () => ({
  unsubscribeHmac: (data: string) => {
    // Deterministic fake HMAC: 32 bytes derived from the data.
    const out = Buffer.alloc(32);
    for (let i = 0; i < data.length; i += 1)
      out[i % 32] = (out[i % 32]! * 31 + data.charCodeAt(i)) & 255;
    return Promise.resolve(out);
  },
  subjectHash: () => Promise.resolve('cafe0123cafe0123'),
  ipPrefix: (ip: string) => ip,
  normaliseEmail: (e: string) => e,
}));

const { unsubscribeHandler, unsubscribeRouteOptions, checkUnsubscribeBody } =
  await import('./unsubscribe.ts');
const { signUnsubscribeToken } = await import('./unsubscribe-token.ts');

const ddb = mockClient(DynamoDBDocumentClient);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const ccf = (): Error => Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' });

const request = (t: string, body?: string, extra: Record<string, unknown> = {}) =>
  ({
    event: {
      body,
      requestContext: { http: { sourceIp: '203.0.113.9' } },
      ...extra,
    },
    context: { awsRequestId: 'r' },
    correlationId: 'corr-1',
    auth: undefined,
    path: undefined,
    query: { t },
    body: undefined,
  }) as never;

beforeEach(() => {
  ddb.reset();
  vi.stubEnv('MAIN_TABLE_NAME', 'main');
  vi.stubEnv('AUDIT_TABLE_NAME', 'audit');
  ddb.on(UpdateCommand).resolves({});
  ddb.on(PutCommand).resolves({});
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.unstubAllEnvs();
});

describe('unsubscribe', () => {
  it('[FR-103] [US-037] a valid token disables email reminders and audits it', async () => {
    const res = (await unsubscribeHandler(request(await signUnsubscribeToken(SUB)))) as {
      statusCode: number;
      body: string;
    };
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'unsubscribed' });
    const updates = ddb.commandCalls(UpdateCommand);
    expect(updates).toHaveLength(1);
    const input = updates[0]!.args[0].input;
    expect(input.Key).toEqual({ PK: `USER#${SUB}`, SK: 'PROFILE' });
    expect(input.UpdateExpression).toContain('ADD #v :one');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':off': false });
    const audit = ddb.commandCalls(PutCommand)[0]!.args[0].input.Item!;
    expect(audit).toMatchObject({
      action: 'account.preferences.changed',
      actorId: SUB,
      reason: 'unsubscribe',
      sourceIpHash: 'cafe0123cafe0123',
    });
    expect(JSON.stringify(audit)).not.toContain('203.0.113.9');
  });

  it('[FR-103] a profile without notify gets the defaults with emailReminders false', async () => {
    ddb.on(UpdateCommand).rejectsOnce(ccf()).resolves({});
    const res = (await unsubscribeHandler(request(await signUnsubscribeToken(SUB)))) as {
      statusCode: number;
    };
    expect(res.statusCode).toBe(200);
    const second = ddb.commandCalls(UpdateCommand)[1]!.args[0].input;
    expect(second.ConditionExpression).toContain('attribute_not_exists(#notify)');
    expect(second.ExpressionAttributeValues![':notify']).toMatchObject({
      emailReminders: false,
      sendTime: '09:00',
    });
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });

  it('[FR-103] already unsubscribed, unknown or deleted: same 200, no change, no audit', async () => {
    ddb.on(UpdateCommand).rejects(ccf());
    const res = (await unsubscribeHandler(request(await signUnsubscribeToken(SUB)))) as {
      statusCode: number;
      body: string;
    };
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'unsubscribed' });
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[FR-103] a repeated call is idempotent', async () => {
    const t = await signUnsubscribeToken(SUB);
    ddb.on(UpdateCommand).resolvesOnce({}).rejects(ccf());
    const a = (await unsubscribeHandler(request(t))) as { body: string };
    const b = (await unsubscribeHandler(request(t))) as { body: string };
    expect(a.body).toBe(b.body);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });

  it('[FR-103] a bad signature gives 400 invalid_token and writes nothing', async () => {
    const t = await signUnsubscribeToken(SUB);
    const tampered = `${t.split('.')[0]!}.${'A'.repeat(43)}`;
    const err = await unsubscribeHandler(request(tampered)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(JSON.stringify((err as ValidationError).details)).toContain('invalid_token');
    expect(ddb.calls()).toHaveLength(0);
  });

  it('[FR-103] a token signed for another key or garbage gives 400 without throwing from verify', async () => {
    const err = await unsubscribeHandler(request('abc.def')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
  });

  it('[FR-103] accepts an empty body, JSON {} and the RFC 8058 form body', async () => {
    const t = await signUnsubscribeToken(SUB);
    for (const body of [undefined, '', '{}', 'List-Unsubscribe=One-Click']) {
      const res = (await unsubscribeHandler(request(t, body))) as { statusCode: number };
      expect(res.statusCode).toBe(200);
    }
    const b64 = Buffer.from('List-Unsubscribe=One-Click').toString('base64');
    expect(() => checkUnsubscribeBody({ body: b64, isBase64Encoded: true })).not.toThrow();
  });

  it('[FR-103] rejects other bodies with 400', () => {
    for (const body of ['List-Unsubscribe=Other', '{"a":1}', '{bad', 'x=y']) {
      expect(() => checkUnsubscribeBody({ body })).toThrow(ValidationError);
    }
  });

  it('[NFR-011] the route is public, validates the query and rate-limits per IP (30 per hour)', () => {
    expect(unsubscribeRouteOptions.public).toBe(true);
    expect(unsubscribeRouteOptions.schemas?.query).toBeDefined();
    expect(unsubscribeRouteOptions.rateLimit).toMatchObject([
      { scope: 'unsubscribe-ip', key: 'ip', limit: 30, windowSec: 3600 },
    ]);
  });

  it('[NFR-014] an audit failure does not fail the unsubscribe', async () => {
    ddb.on(PutCommand).rejects(new Error('audit down'));
    const res = (await unsubscribeHandler(request(await signUnsubscribeToken(SUB)))) as {
      statusCode: number;
    };
    expect(res.statusCode).toBe(200);
  });
});
