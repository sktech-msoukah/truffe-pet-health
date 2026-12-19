// Lambda `truffe-pet-health-<env>-api-identity` [US-001] [US-002] [US-003] [US-005] [US-006] [US-015] [NFR-009] [NFR-011].
// The 8 routes of contracts/openapi.yaml behind one `withPlatform` router (correlation id, no-store, error model).
// Public routes (sign-up, resend-code) carry their own rate limits; the 6 others are JWT routes with the session guard.
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { route, withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { putLanguage } from './language.ts';
import { postMfaDisable, postMfaSync } from './mfa.ts';
import { postPassword } from './password.ts';
import { resendCodeHandler, resendCodeRouteOptions } from './resend-code.ts';
import { getSession } from './session.ts';
import { postSignOutAll } from './sign-out-all.ts';
import { signUpHandler, signUpRouteOptions } from './sign-up.ts';

initRateLimitDeps();

export const SIGN_UP_PATH = '/v1/auth/sign-up';
export const RESEND_CODE_PATH = '/v1/auth/resend-code';
export const SESSION_PATH = '/v1/me/session';
export const LANGUAGE_PATH = '/v1/me/language';
export const PASSWORD_PATH = '/v1/me/password';
export const SIGN_OUT_ALL_PATH = '/v1/me/sign-out-all';
export const MFA_SYNC_PATH = '/v1/me/mfa/sync';
export const MFA_DISABLE_PATH = '/v1/me/mfa/disable';

export const routes: HttpRoute[] = [
  { method: 'POST', path: SIGN_UP_PATH, handler: route(signUpRouteOptions, signUpHandler) },
  { method: 'POST', path: RESEND_CODE_PATH, handler: route(resendCodeRouteOptions, resendCodeHandler) },
  { method: 'GET', path: SESSION_PATH, handler: getSession },
  { method: 'PUT', path: LANGUAGE_PATH, handler: putLanguage },
  { method: 'POST', path: PASSWORD_PATH, handler: postPassword },
  { method: 'POST', path: SIGN_OUT_ALL_PATH, handler: postSignOutAll },
  { method: 'POST', path: MFA_SYNC_PATH, handler: postMfaSync },
  { method: 'POST', path: MFA_DISABLE_PATH, handler: postMfaDisable },
];

export const handler = withPlatform(httpRouter(routes));
