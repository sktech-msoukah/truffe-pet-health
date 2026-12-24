// Pets router [US-020] [US-021] [US-022] [US-023] [NFR-009]: the 19 operations of the 003 contract are routed.
import { readFileSync, readdirSync } from 'node:fs';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { handler, routes } from './handler.ts';
import { onPetStatusChanged } from './hooks.ts';

const cancelForPet = vi.hoisted(() => vi.fn());
vi.mock('../reminders/series.ts', () => ({ cancelSeriesForPet: cancelForPet }));

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));

const contractRoutes = (): string[] => {
  const text = readFileSync(
    new URL('../../../../specs/003-pet-profiles-weight/contracts/openapi.yaml', import.meta.url),
    'utf8',
  );
  const out: string[] = [];
  let path = '';
  for (const line of text.split(/\r?\n/)) {
    const p = /^ {2}(\/v1\/\S+):\s*$/.exec(line);
    if (p?.[1] !== undefined) path = p[1];
    const m = /^ {4}(get|post|put|delete|patch):\s*$/.exec(line);
    if (m?.[1] !== undefined) out.push(`${m[1].toUpperCase()} ${path}`);
  }
  return out.sort();
};

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('pets router', () => {
  it('[FR-099] [US-022] importing the router registers the reminder cancellation listener', async () => {
    cancelForPet.mockReset().mockResolvedValue({ cancelledSeries: 0 });
    await onPetStatusChanged({ sub: 's', petId: 'p', from: 'active', to: 'deceased' });
    expect(cancelForPet).toHaveBeenCalledWith('s', 'p');
  });

  it('[NFR-009] routes exactly the 19 operations of the 003 contract (method + path)', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(19);
    expect(table).toEqual(contractRoutes());
  });

  it('[NFR-009] no pets route uses allowPendingAcceptances', () => {
    const dir = new URL('./', import.meta.url);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.includes('.test.'))) {
      const code = readFileSync(new URL(file, dir), 'utf8')
        .split(/\r?\n/)
        .filter((l) => !l.trimStart().startsWith('//'))
        .join('\n');
      expect(code, file).not.toContain('allowPendingAcceptances');
    }
  });

  it('[NFR-009] answers 404 NOT_FOUND on an unknown path, with no-store', async () => {
    const res = asStructured(
      await handler(jwtEvent({ path: '/v1/pets/x/unknown' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(bodyOf(res)).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[NFR-009] answers 405 on a known path with another method', async () => {
    const res = asStructured(
      await handler(jwtEvent({ method: 'PUT', path: '/v1/pets/abc/status' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(405);
  });

  it.each(routes.map(({ method, path }) => [method, path.replace(/\{\w+\}/g, 'abc')] as const))(
    '[NFR-009] %s %s without an authorizer context is 401',
    async (method, path) => {
      const res = asStructured(await handler(publicEvent({ method, path }), lambdaContext()));
      expect(res.statusCode).toBe(401);
      expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
    },
  );
});
