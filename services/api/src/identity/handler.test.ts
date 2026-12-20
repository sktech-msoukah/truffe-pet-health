// Identity router [US-001] [US-002] [US-003] [US-005] [US-006] [US-015] [NFR-009] [NFR-011].
import { readFileSync } from 'node:fs';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { handler, routes } from './handler.ts';

const ddb = mockClient(DynamoDBDocumentClient);

const contractRoutes = (): string[] => {
  const text = readFileSync(
    new URL(
      '../../../../specs/001-identity-access-i18n-pwa/contracts/openapi.yaml',
      import.meta.url,
    ),
    'utf8',
  );
  const out: string[] = [];
  let path = '';
  for (const line of text.split(/\r?\n/)) {
    const p = /^ {2}(\/v1\/\S+):\s*$/.exec(line);
    if (p?.[1] !== undefined) path = p[1];
    const m = /^ {4}(get|post|put|delete|patch):\s*$/.exec(line);
    if (m?.[1] !== undefined && path !== '') out.push(`${m[1].toUpperCase()} ${path}`);
  }
  return out.sort();
};

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('identity router', () => {
  it('[NFR-009] declares exactly the 10 routes of the contract (0.3.0)', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(10);
    expect(table).toEqual(contractRoutes());
  });

  it('[NFR-009] answers 404 NOT_FOUND on an unknown path, with no-store', async () => {
    const res = asStructured(await handler(jwtEvent({ path: '/v1/me/unknown' }), lambdaContext()));
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(bodyOf(res)).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[NFR-009] answers 405 on a known path with another method', async () => {
    const res = asStructured(
      await handler(jwtEvent({ method: 'DELETE', path: '/v1/me/session' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(405);
    expect(bodyOf(res)).toMatchObject({ code: 'METHOD_NOT_ALLOWED' });
  });

  it.each([
    '/v1/me/session',
    '/v1/me/sign-out-all',
    '/v1/me/mfa/setup',
    '/v1/me/mfa/enable',
    '/v1/me/consents',
  ])('[US-003] [NFR-009] %s without an authorizer context is 401, no-store', async (path) => {
    const method = path === '/v1/me/session' ? 'GET' : 'POST';
    const res = asStructured(await handler(publicEvent({ method, path }), lambdaContext()));
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
  });

  it.each(['/v1/auth/sign-up', '/v1/auth/resend-code'])(
    '[US-001] [NFR-011] public route %s needs no auth context (an invalid body is a 400, not a 401)',
    async (path) => {
      const res = asStructured(
        await handler(publicEvent({ method: 'POST', path, body: '{}' }), lambdaContext()),
      );
      expect(res.statusCode).not.toBe(401);
      expect(res.headers['cache-control']).toBe('no-store');
    },
  );
});
