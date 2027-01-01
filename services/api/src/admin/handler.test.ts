// Admin router [US-007] [US-065] [US-066] [FR-190] [NFR-009] [NFR-011].
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { contractRoutes } from '../account/handler.test.ts';
import {
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { clearStaffCache } from '../platform/middleware/staff-guard.ts';
import { handler, routes } from './handler.ts';

mockClient(DynamoDBDocumentClient);

const concrete = (path: string): string =>
  path.replace('{userId}', '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60');

beforeEach(() => {
  clearSessionCache();
  clearStaffCache();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('admin router', () => {
  it('[FR-190] declares the 12 /v1/admin routes of the 002 contract, the 2 AI configuration routes of 008 and the metrics route of 011', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(15);
    expect(table).toEqual(
      [
        ...contractRoutes('/v1/admin/'),
        'GET /v1/admin/ai-config',
        'PUT /v1/admin/ai-config',
        'GET /v1/admin/metrics',
      ].sort(),
    );
  });

  it('[FR-197] the AI configuration routes are admin only: a support-only caller gets 404', async () => {
    for (const method of ['GET', 'PUT']) {
      const res = asStructured(
        await handler(
          jwtEvent({
            method,
            path: '/v1/admin/ai-config',
            body: '{}',
            claims: accessClaims({ 'cognito:groups': '[support]' }),
          }),
          lambdaContext(),
        ),
      );
      expect(res.statusCode).toBe(404);
    }
  });

  it('[NFR-009] answers 404 on an unknown path and 405 on a known path with another method', async () => {
    const unknown = asStructured(
      await handler(jwtEvent({ path: '/v1/admin/unknown' }), lambdaContext()),
    );
    expect(unknown.statusCode).toBe(404);
    expect(unknown.headers['cache-control']).toBe('no-store');
    const wrong = asStructured(
      await handler(jwtEvent({ method: 'DELETE', path: '/v1/admin/me' }), lambdaContext()),
    );
    expect(wrong.statusCode).toBe(405);
    expect(bodyOf(wrong)).toMatchObject({ code: 'METHOD_NOT_ALLOWED' });
  });

  it.each(routes.map(({ method, path }) => [method, concrete(path)] as const))(
    '[FR-190] %s %s without an authorizer context is 401',
    async (method, path) => {
      const res = asStructured(await handler(publicEvent({ method, path }), lambdaContext()));
      expect(res.statusCode).toBe(401);
    },
  );

  it.each(routes.map(({ method, path }) => [method, concrete(path)] as const))(
    '[FR-190] %s %s for a caller without a staff group claim is 404, never 403',
    async (method, path) => {
      const res = asStructured(
        await handler(
          jwtEvent({
            method,
            path,
            body: '{}',
            claims: accessClaims({ 'cognito:groups': '' }),
          }),
          lambdaContext(),
        ),
      );
      expect(res.statusCode).toBe(404);
      expect(res.headers['cache-control']).toBe('no-store');
    },
  );
});
