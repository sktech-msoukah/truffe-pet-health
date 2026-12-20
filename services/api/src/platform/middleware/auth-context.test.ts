import middy from '@middy/core';
import { describe, expect, it } from 'vitest';
import { UnauthorizedError } from '../errors.ts';
import {
  authContext,
  parseGroups,
  readAuthContext,
  readJwtClaims,
  toAuthContext,
} from './auth-context.ts';
import {
  CLIENT_ID,
  SUB,
  accessClaims,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from './fixtures.test-helpers.ts';
import type { HttpEvent, HttpResult, PlatformContext } from './types.ts';

describe('auth context from JWT claims', () => {
  it('[PFR-015] [NFR-009] accepts a real Cognito sub that is not an RFC 9562 UUID (variant nibble d)', () => {
    const event = jwtEvent();
    const claims = event.requestContext.authorizer.jwt.claims as Record<string, unknown>;
    claims.sub = '4225a474-1091-7070-d53c-2952ad3366ca';
    expect(readAuthContext(event).sub).toBe('4225a474-1091-7070-d53c-2952ad3366ca');
  });

  it('[PLT-04] [PFR-015] [NFR-009] builds a typed context from the authorizer claims', () => {
    expect(readAuthContext(jwtEvent())).toEqual({
      sub: SUB,
      groups: ['admin', 'support'],
      tokenUse: 'access',
      clientId: CLIENT_ID,
      authTime: 1764324000,
      issuedAt: 1764324000,
    });
  });

  it('[PFR-015] does not copy other claims (username) into the context', () => {
    expect(Object.keys(readAuthContext(jwtEvent())).sort()).toEqual([
      'authTime',
      'clientId',
      'groups',
      'issuedAt',
      'sub',
      'tokenUse',
    ]);
  });

  it.each([
    ['array', ['support', 'admin'], ['admin', 'support']],
    ['bracket string', '[admin support]', ['admin', 'support']],
    ['bracket string with commas', '[rules-editor, admin]', ['admin', 'rules-editor']],
    ['JSON array string', '["support","rules-editor"]', ['support', 'rules-editor']],
    ['single group string', 'admin', ['admin']],
    ['empty brackets', '[]', []],
    ['empty string', '', []],
    ['unknown and duplicate groups', ['admin', 'admin', 'owners', 42], ['admin']],
    ['missing', undefined, []],
    ['malformed JSON in brackets', '["admin"', []],
  ])('[PFR-015] [NFR-009] parses cognito:groups given as %s', (_, value, expected) => {
    expect(parseGroups(value)).toEqual(expected);
  });

  it('[PFR-015] parses numeric claims given as numbers and ignores malformed ones', () => {
    const auth = toAuthContext(accessClaims({ auth_time: 1764324001, iat: 'yesterday' }));
    expect(auth.authTime).toBe(1764324001);
    expect(auth.issuedAt).toBeUndefined();
  });

  it.each([
    ['no claims', undefined],
    ['no sub', { ...accessClaims(), sub: '' }],
    ['a non-UUID sub', accessClaims({ sub: 'not-a-uuid' })],
    ['an id token', accessClaims({ token_use: 'id' })],
    ['no token_use', { ...accessClaims(), token_use: false }],
    ['no client_id', accessClaims({ client_id: ' ' })],
  ])('[PLT-04] [PFR-015] [NFR-009] rejects %s with UNAUTHORIZED', (_, claims) => {
    expect(() => toAuthContext(claims)).toThrow(UnauthorizedError);
  });

  it('[PFR-015] returns no claims for a public route event', () => {
    expect(readJwtClaims(publicEvent())).toBeUndefined();
    expect(() => readAuthContext(publicEvent())).toThrow(UnauthorizedError);
  });
});

describe('authContext middleware', () => {
  const run = async (event: HttpEvent, options?: { public?: boolean }) => {
    let seen: PlatformContext | undefined;
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(
      (_: HttpEvent, context: PlatformContext) => {
        seen = context;
        return Promise.resolve({ statusCode: 204 });
      },
    ).use(authContext(options));
    await handler(event, lambdaContext());
    return seen;
  };

  it('[PLT-04] [PFR-015] sets context.auth on a protected route', async () => {
    const context = await run(jwtEvent());
    expect(context?.auth?.sub).toBe(SUB);
  });

  it('[PLT-04] [PFR-015] [NFR-009] throws UNAUTHORIZED before the handler when claims are missing', async () => {
    await expect(run(publicEvent())).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      statusCode: 401,
    });
  });

  it('[PLT-04] [PFR-013] reads no claims on a public route', async () => {
    const context = await run(publicEvent(), { public: true });
    expect(context?.auth).toBeUndefined();
  });
});
