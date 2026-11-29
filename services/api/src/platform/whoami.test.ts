// Unit tests of buildWhoAmI / getWhoAmI (T048) [PLT-04] [PFR-013] [NFR-009].
import { WhoAmIResponseSchema } from '@truffe-pet-health/shared/api/whoami';
import { describe, expect, it } from 'vitest';
import { WHOAMI_PATH } from './handler.ts';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from './middleware/fixtures.test-helpers.ts';
import { toAuthContext } from './middleware/index.ts';
import { buildWhoAmI, getWhoAmI } from './whoami.ts';

describe('buildWhoAmI', () => {
  it('[PLT-04] [PFR-013] projects sub, groups and tokenUse from the claims, nothing else', () => {
    const auth = toAuthContext(accessClaims());
    const body = buildWhoAmI(auth);
    expect(WhoAmIResponseSchema.parse(body)).toEqual({
      sub: SUB,
      groups: ['admin', 'support'],
      tokenUse: 'access',
    });
    expect(Object.keys(body).sort()).toEqual(['groups', 'sub', 'tokenUse']);
  });

  it('[PLT-04] [PFR-013] returns a copy of the groups, not the auth context array', () => {
    const auth = toAuthContext(accessClaims());
    expect(buildWhoAmI(auth).groups).not.toBe(auth.groups);
  });

  it('[PLT-04] [NFR-009] does not echo extra claims (email, username, client id)', () => {
    const auth = toAuthContext(accessClaims({ email: 'jane.doe@example.org', username: 'jane' }));
    const serialized = JSON.stringify(buildWhoAmI(auth));
    expect(serialized).not.toContain('jane');
    expect(serialized).not.toContain('example.org');
  });
});

describe('getWhoAmI', () => {
  it('[PLT-04] [PFR-013] answers 200 from the JWT claims of the event', async () => {
    const result = asStructured(await getWhoAmI(jwtEvent({ path: WHOAMI_PATH }), lambdaContext()));
    expect(result.statusCode).toBe(200);
    expect(bodyOf(result)).toEqual({ sub: SUB, groups: ['admin', 'support'], tokenUse: 'access' });
  });

  it('[PLT-04] [NFR-009] rejects an ID token with an UNAUTHORIZED error (mapped to 401 by the handler)', async () => {
    await expect(
      getWhoAmI(jwtEvent({ claims: accessClaims({ token_use: 'id' }) }), lambdaContext()),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
  });
});
