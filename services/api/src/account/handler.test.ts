// Account router [US-008] [US-009] [US-010] [US-011] [US-013] [US-014] [NFR-009] [NFR-011].
import { readFileSync } from 'node:fs';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import type * as materialise from '../notifications/materialise.ts';
import { handler, routes } from './handler.ts';
import { onNotifyPreferencesChanged } from './registry.ts';

const replan = vi.hoisted(() => vi.fn());
vi.mock('../notifications/materialise.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof materialise>()),
  replanUser: replan,
}));

const ddb = mockClient(DynamoDBDocumentClient);

export const contractRoutes = (prefix: string): string[] => {
  const text = readFileSync(
    new URL(
      '../../../../specs/002-account-privacy-backoffice/contracts/openapi.yaml',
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
    if (m?.[1] !== undefined && path.startsWith(prefix)) out.push(`${m[1].toUpperCase()} ${path}`);
  }
  return out.sort();
};

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('account router', () => {
  it('[FR-098] importing the router registers the re-plan listener of 004', async () => {
    replan.mockReset().mockResolvedValue(undefined);
    await onNotifyPreferencesChanged({ sub: 's', changed: ['timeZone'] });
    expect(replan).toHaveBeenCalledWith('s', expect.any(Date));
  });

  it('[NFR-009] declares exactly the 10 /v1/me routes of the 002 contract (minus the 001 session route)', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(10);
    expect(table).toEqual(contractRoutes('/v1/me/').filter((r) => !r.endsWith('/v1/me/session')));
  });

  it('[NFR-009] answers 404 NOT_FOUND on an unknown path, with no-store', async () => {
    const res = asStructured(await handler(jwtEvent({ path: '/v1/me/unknown' }), lambdaContext()));
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(bodyOf(res)).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[NFR-009] answers 405 on a known path with another method', async () => {
    const res = asStructured(
      await handler(jwtEvent({ method: 'DELETE', path: '/v1/me/exports' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(405);
    expect(bodyOf(res)).toMatchObject({ code: 'METHOD_NOT_ALLOWED' });
  });

  it.each(routes.map(({ method, path }) => [method, path.replace('{exportId}', 'abc')] as const))(
    '[NFR-009] %s %s without an authorizer context is 401, no-store',
    async (method, path) => {
      const res = asStructured(await handler(publicEvent({ method, path }), lambdaContext()));
      expect(res.statusCode).toBe(401);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
    },
  );
});
