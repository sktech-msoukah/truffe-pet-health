import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ApiErrorSchema } from '@truffe-pet-health/shared/errors';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ok } from '../http.ts';
import { createLogger } from '../logger.ts';
import {
  SUB,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from './fixtures.test-helpers.ts';
import { httpHandler } from './index.ts';
import { captureLogs, type LogCapture } from './log-capture.test-helpers.ts';
import {
  consume,
  rateLimit,
  setDefaultRateLimitDeps,
  type RateLimitDeps,
  type RateLimitOptions,
} from './rate-limit.ts';

const ddbMock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' }));

// 2026-11-28T10:00:00Z = 1_795_860_000 s; window start for 3,600 s is 1_795_856_400... computed below.
const NOW_MS = Date.UTC(2026, 10, 28, 10, 20, 30);
const NOW_SEC = Math.floor(NOW_MS / 1000);
const HASHED = (key: string, raw: string): string => `h-${key}-${raw}`;

const deps = (overrides: Partial<RateLimitDeps> = {}): RateLimitDeps => ({
  client,
  tableName: 'truffe-pet-health-dev-main',
  subjectHash: HASHED,
  now: () => NOW_MS,
  ...overrides,
});

const countReply = (count: number) => ({ Attributes: { count } });

const lastUpdate = () => {
  const calls = ddbMock.commandCalls(UpdateCommand);
  return calls[calls.length - 1]!.args[0].input;
};

describe('consume', () => {
  beforeEach(() => ddbMock.reset());

  it('[NFR-011] [FR-004] counts in a fixed window item with TTL window end + 1 h', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(1));
    const windowStart = Math.floor(NOW_SEC / 3600) * 3600;

    const result = await consume({
      deps: deps(),
      scope: 'resend-email',
      subjectHash: 'abc',
      limit: 5,
      windowSec: 3600,
    });

    const input = lastUpdate();
    expect(input.TableName).toBe('truffe-pet-health-dev-main');
    expect(input.Key).toEqual(keys.rateLimitWindow('resend-email', 'abc', windowStart));
    expect(input.UpdateExpression).toContain('ADD #count :one');
    expect(input.ExpressionAttributeValues?.[':ttl']).toBe(windowStart + 3600 + 3600);
    expect(result).toEqual({
      allowed: true,
      count: 1,
      limit: 5,
      retryAfter: windowStart + 3600 - NOW_SEC,
    });
  });

  it('[NFR-011] allows the hit that reaches the limit and refuses the next one', async () => {
    ddbMock.on(UpdateCommand).resolvesOnce(countReply(5)).resolvesOnce(countReply(6));
    const input = {
      deps: deps(),
      scope: 'resend-user',
      subjectHash: 'u',
      limit: 5,
      windowSec: 3600,
    };

    expect((await consume(input)).allowed).toBe(true);
    expect((await consume(input)).allowed).toBe(false);
  });

  it('[NFR-011] a new window starts a new item (window start in the sort key)', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(1));
    const base = { scope: 's', subjectHash: 'x', limit: 1, windowSec: 900 };

    await consume({ ...base, deps: deps({ now: () => 900_000 }) });
    await consume({ ...base, deps: deps({ now: () => 1_800_000 }) });

    const sks = ddbMock.commandCalls(UpdateCommand).map((c) => c.args[0].input.Key?.SK as string);
    expect(sks[0]).not.toBe(sks[1]);
  });

  it('[NFR-011] retryAfter is at least 1 second on the last second of the window', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(9));
    const result = await consume({
      deps: deps({ now: () => 899_999 }),
      scope: 's',
      subjectHash: 'x',
      limit: 1,
      windowSec: 900,
    });
    expect(result.retryAfter).toBe(1);
  });

  it('[NFR-011] propagates DynamoDB errors to the caller', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('boom'));
    await expect(
      consume({ deps: deps(), scope: 's', subjectHash: 'x', limit: 1, windowSec: 60 }),
    ).rejects.toThrow('boom');
  });
});

describe('rateLimit middleware', () => {
  let logs: LogCapture;

  beforeEach(() => {
    ddbMock.reset();
    logs = captureLogs();
  });

  afterEach(() => {
    logs.restore();
  });

  const SIGN_UP_BODY = z.strictObject({ email: z.string() });
  const IP_LIMIT: RateLimitOptions = {
    scope: 'signup-ip',
    key: 'ip',
    limit: 10,
    windowSec: 3600,
    deps: deps(),
  };
  const EMAIL_LIMIT: RateLimitOptions = {
    scope: 'signup-email',
    key: 'email',
    limit: 3,
    windowSec: 3600,
    deps: deps(),
  };

  const publicHandler = (limits: RateLimitOptions[]) =>
    httpHandler(
      { logger: createLogger(), public: true, schemas: { body: SIGN_UP_BODY }, rateLimit: limits },
      () => ok({ accepted: true }),
    );
  const signUp = (handler: ReturnType<typeof publicHandler>) =>
    handler(
      publicEvent({
        method: 'POST',
        path: '/v1/auth/sign-up',
        body: JSON.stringify({ email: 'Jane@Example.org' }),
      }),
      lambdaContext(),
    );

  it('[NFR-011] [FR-004] lets requests under the limits through and hashes IP and email subjects', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(1));

    const result = await signUp(publicHandler([IP_LIMIT, EMAIL_LIMIT]));

    expect(asStructured(result).statusCode).toBe(200);
    const pks = ddbMock.commandCalls(UpdateCommand).map((c) => c.args[0].input.Key?.PK as string);
    expect(pks).toEqual([
      keys.rateLimitWindow('signup-ip', 'h-ip-203.0.113.7', 0).PK,
      keys.rateLimitWindow('signup-email', 'h-email-Jane@Example.org', 0).PK,
    ]);
  });

  it('[NFR-011] [FR-004] answers 429 RATE_LIMITED with retry-after and details.retryAfter', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(4));

    const result = asStructured(await signUp(publicHandler([EMAIL_LIMIT])));

    expect(result.statusCode).toBe(429);
    const body = ApiErrorSchema.parse(bodyOf(result));
    expect(body.code).toBe('RATE_LIMITED');
    const retryAfter = (body.details as { retryAfter: number }).retryAfter;
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3600);
    expect(result.headers['retry-after']).toBe(String(retryAfter));
    expect(result.headers['content-type']).toBe('application/json');
    expect(result.body).not.toContain('Jane');
  });

  it('[NFR-011] stops at the first exceeded limit', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(11));

    const result = asStructured(await signUp(publicHandler([IP_LIMIT, EMAIL_LIMIT])));

    expect(result.statusCode).toBe(429);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(1);
  });

  it('[NFR-011] per-account limit keys on the JWT sub', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(6));
    const handler = httpHandler(
      {
        logger: createLogger(),
        session: {
          readProfile: () =>
            Promise.resolve({
              status: 'active',
              tokensValidAfter: '2020-01-01T00:00:00.000Z',
              consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
            }),
        },
        rateLimit: [{ scope: 'password-sub', key: 'sub', limit: 5, windowSec: 900, deps: deps() }],
      },
      () => ok({}),
    );

    const result = asStructured(
      await handler(jwtEvent({ method: 'POST', path: '/v1/me/password' }), lambdaContext()),
    );

    expect(result.statusCode).toBe(429);
    expect(lastUpdate().Key?.PK).toBe(keys.rateLimitWindow('password-sub', `h-sub-${SUB}`, 0).PK);
  });

  it('[NFR-011] no counter is touched when the body fails validation (400 first)', async () => {
    const result = asStructured(
      await publicHandler([EMAIL_LIMIT])(
        publicEvent({ method: 'POST', path: '/v1/auth/sign-up', body: JSON.stringify({}) }),
        lambdaContext(),
      ),
    );
    expect(result.statusCode).toBe(400);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[NFR-011] fails open and logs a warning without the subject when DynamoDB fails', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'));

    const result = await signUp(publicHandler([EMAIL_LIMIT]));

    expect(asStructured(result).statusCode).toBe(200);
    const text = logs.raw();
    expect(text).toContain('Rate limit check failed');
    expect(text).not.toContain('Jane');
    expect(text).not.toContain('203.0.113.7');
  });

  it('[NFR-011] failOpen=false turns a DynamoDB failure into 503 rate_limit_store_unavailable', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'));
    const handler = httpHandler(
      { logger: createLogger(), public: true, schemas: { body: SIGN_UP_BODY } },
      () => ok({}),
    );
    handler.use(rateLimit([EMAIL_LIMIT], { failOpen: false }));

    const result = asStructured(
      await handler(
        publicEvent({
          method: 'POST',
          path: '/v1/auth/sign-up',
          body: JSON.stringify({ email: 'a@b.co' }),
        }),
        lambdaContext(),
      ),
    );
    expect(result.statusCode).toBe(503);
    expect(result.headers?.['retry-after']).toBe('5');
    expect((JSON.parse(result.body ?? '{}') as { details?: unknown }).details).toEqual({
      reason: 'rate_limit_store_unavailable',
    });
  });

  it('[NFR-011] a per-scope failOpen=true overrides the middleware default', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'));
    const handler = httpHandler(
      { logger: createLogger(), public: true, schemas: { body: SIGN_UP_BODY } },
      () => ok({}),
    );
    handler.use(rateLimit([{ ...EMAIL_LIMIT, failOpen: true }], { failOpen: false }));
    const result = asStructured(
      await handler(
        publicEvent({
          method: 'POST',
          path: '/v1/auth/sign-up',
          body: JSON.stringify({ email: 'a@b.co' }),
        }),
        lambdaContext(),
      ),
    );
    expect(result.statusCode).toBe(200);
  });

  it('[NFR-011] uses the default dependencies when a limit does not carry its own', async () => {
    ddbMock.on(UpdateCommand).resolves(countReply(1));
    setDefaultRateLimitDeps(() => deps({ tableName: 'default-table' }));
    const { deps: _omit, ...withoutDeps } = EMAIL_LIMIT;

    const result = await signUp(publicHandler([withoutDeps]));

    expect(asStructured(result).statusCode).toBe(200);
    expect(lastUpdate().TableName).toBe('default-table');
  });
});
