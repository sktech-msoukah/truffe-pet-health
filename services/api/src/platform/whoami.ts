// GET /v1/platform/whoami [PLT-04] [PFR-013] [NFR-009]: the caller identity, from the JWT claims only.
// Contract: components.schemas.WhoAmIResponse `{ sub, groups, tokenUse: 'access' }`. Reads no table.
// ID tokens and malformed claims are rejected with 401 by the auth-context middleware.
import {
  TOKEN_USE_ACCESS,
  WhoAmIResponseSchema,
  type WhoAmIResponse,
} from '@truffe-pet-health/shared/api/whoami';
import { ok, parseResponseBody } from './http.ts';
import { route, type AuthContext } from './middleware/index.ts';

/** Projects the auth context on the contract (client id and token times are not exposed). */
export const buildWhoAmI = (auth: AuthContext): WhoAmIResponse =>
  parseResponseBody(WhoAmIResponseSchema, {
    sub: auth.sub,
    groups: [...auth.groups],
    tokenUse: TOKEN_USE_ACCESS,
  });

/** Protected route (JWT authorizer + auth context). */
export const getWhoAmI = route({}, ({ auth, correlationId }) =>
  ok(buildWhoAmI(auth), { correlationId }),
);
