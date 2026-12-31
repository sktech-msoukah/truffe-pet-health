// Network mocks for the 001 auth e2e [US-001..US-006] [US-015] [FR-001..FR-015] [FR-033] [NFR-024]:
// Cognito (`cognito-idp.eu-west-1.amazonaws.com`, JSON-RPC over `X-Amz-Target`) and the REST API
// (`/v1/...`) are intercepted with `page.route`; nothing leaves the machine.
//
// SRP seam (documented limitation): Amplify v6 runs the real SRP maths in the browser against the
// `SRP_B` / `SALT` / `SECRET_BLOCK` we return, so `InitiateAuth` (USER_SRP_AUTH) and
// `RespondToAuthChallenge` (PASSWORD_VERIFIER) are exercised end to end. The mock cannot verify the
// signature without re-implementing the SRP server, so the password verdict is a per-user switch
// (`rejectPassword`) and an unknown e-mail is always rejected, exactly like Cognito with
// "prevent user existence errors" (same NotAuthorizedException, same answer to InitiateAuth).
// Lockout (5 failures, FR-008) and the pre-auth trigger error are emulated on top of that.
//
// Out of scope here (not mockable meaningfully): real mailbox delivery, token signature checks.
import AxeBuilder from '@axe-core/playwright';
import type { AxeResults } from 'axe-core';
import {
  DEFAULT_PUBLIC_RULES,
  PUBLIC_RULES_PATH,
  RABIES_STATUS_PATH,
  defaultRabiesStatus,
} from './rules-api.ts';
import { test as base, expect, type Page, type Route } from '@playwright/test';

export { expect };

export const REGION = 'eu-west-1';
export const COGNITO_ORIGIN = `https://cognito-idp.${REGION}.amazonaws.com`;
/** Matches the `*.execute-api.eu-west-1.amazonaws.com` source of the CSP `connect-src`. */
export const API_ORIGIN = `https://e2emock.execute-api.${REGION}.amazonaws.com`;

/** 008 default `GET /v1/me/import-allowance`: 20 of 20 left, AI not paused (the 007 limits). */
export const DEFAULT_ALLOWANCE = {
  monthlyQuota: 20,
  used: 0,
  remaining: 20,
  resetsOn: (() => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
      .toISOString()
      .slice(0, 10);
  })(),
  aiPaused: false,
  pause: null,
  limits: { maxFiles: 10, maxPages: 30 },
};
export const USER_POOL_CLIENT_ID = 'e2etestclientid0000001';

export const VALID_CODE = '123456';
export const EXPIRED_CODE = '111111';
export const WRONG_CODE = '000000';
export const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
export const STRONG_PASSWORD = 'Truffe2026abc';

export type Lang = 'fr' | 'en';

export interface MockUser {
  email: string;
  password: string;
  sub: string;
  confirmed: boolean;
  mfaEnabled: boolean;
  /** Account language returned by `GET /v1/me/session`. */
  language: Lang;
  /** Failed password verifications (FR-008: 5 → locked). */
  failures: number;
  /** When true the SRP verifier answers NotAuthorizedException (wrong password). */
  rejectPassword: boolean;
  /** Set by sign-out-all / GlobalSignOut: the refresh token is revoked. */
  revoked: boolean;
  /** 002: staff roles of the token claim, display only (CL-16). */
  staffRoles: StaffRoleName[];
  /** 002: documents to accept before using the app (CL-02). */
  pendingAcceptances: { docType: 'terms' | 'privacy' | 'disc1'; seq: number }[];
  /** 002: support reset the MFA and the user has not set it up again (CL-18). */
  mfaResetPending: boolean;
  /** 002: ready export announced by the shell banner. */
  exportReady?: { exportId: string; availableUntil: string };
}

export type StaffRoleName = 'support' | 'rules-editor' | 'admin';

/**
 * Parsed body of a Cognito JSON-RPC request (`X-Amz-Target`). Only the members the mock reads are
 * typed; the index signature keeps unknown members typed as `unknown` instead of `any`.
 */
interface CognitoRequestBody {
  AuthFlow?: string;
  AuthParameters?: Record<string, string | undefined>;
  ChallengeName?: string;
  ChallengeResponses?: Record<string, string>;
  Session?: string;
  ConfirmationCode?: string;
  Username?: string;
  Password?: string;
  AccessToken?: string;
  UserCode?: string;
  SoftwareTokenMfaSettings?: { Enabled?: boolean };
  RefreshToken?: string;
  [key: string]: unknown;
}

/** Parsed JSON body of a `/v1/...` REST request; only the members the mock reads are typed. */
interface RestRequestBody {
  email?: string;
  password?: string;
  locale?: Lang;
  language?: Lang;
  [key: string]: unknown;
}

export interface ApiCall {
  method: string;
  path: string;
  body: unknown;
}

let userCounter = 0;

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function jwt(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'RS256', kid: 'e2e' })}.${b64url(payload)}.${Buffer.from('sig').toString('base64url')}`;
}

function corsHeaders(route: Route): Record<string, string> {
  const request = route.request();
  return {
    'access-control-allow-origin': request.headers().origin ?? '*',
    'access-control-allow-headers':
      request.headers()['access-control-request-headers'] ??
      'authorization,content-type,x-amz-target,x-amz-user-agent,x-correlation-id,accept',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'access-control-expose-headers': 'x-amzn-errortype,x-amzn-requestid,x-correlation-id',
    'access-control-max-age': '600',
    vary: 'origin',
  };
}

/** `GET /v1/me/session` body (001 fields plus the 002 additions). */
export function sessionBody(user: MockUser): Record<string, unknown> {
  return {
    sub: user.sub,
    status: 'active',
    language: user.language,
    timeZone: 'Europe/Brussels',
    mfaEnabled: user.mfaEnabled,
    createdAt: '2026-01-01T10:00:00.000Z',
    staffRoles: user.staffRoles,
    pendingAcceptances: user.pendingAcceptances,
    mfaResetPending: user.mfaResetPending,
    emailDeliveryIssue: false, // 004 FR-105: always present
    ...(user.exportReady ? { exportReady: user.exportReady } : {}),
  };
}

export class MockBackend {
  readonly users = new Map<string, MockUser>();
  readonly apiCalls: ApiCall[] = [];
  readonly cognitoCalls: string[] = [];
  /** `GET /v1/me/session` answers 401 (revoked or expired session, FR-011). */
  sessionUnauthorized = false;
  /** `POST /v1/auth/resend-code` answers 429 from this call number on (FR-004: 5 per hour). */
  resendLimitAfter = 5;
  private resendCount = 0;
  private readonly sessions = new Map<string, string>();

  addUser(partial: Partial<MockUser> & { email: string }): MockUser {
    userCounter += 1;
    const user: MockUser = {
      password: STRONG_PASSWORD,
      sub: `00000000-0000-4000-8000-${String(userCounter).padStart(12, '0')}`,
      confirmed: true,
      mfaEnabled: false,
      language: 'en',
      failures: 0,
      rejectPassword: false,
      revoked: false,
      staffRoles: [],
      pendingAcceptances: [],
      mfaResetPending: false,
      ...partial,
      email: partial.email.toLowerCase(),
    };
    this.users.set(user.email, user);
    return user;
  }

  user(email: string): MockUser {
    const found = this.users.get(email.toLowerCase());
    if (!found) throw new Error(`mock user ${email} not found`);
    return found;
  }

  count(target: string): number {
    return this.cognitoCalls.filter((c) => c === target).length;
  }

  api(method: string, path: string): ApiCall[] {
    return this.apiCalls.filter((c) => c.method === method && c.path === path);
  }

  // ---------------------------------------------------------------- installation

  async install(page: Page): Promise<void> {
    // Public runtime config: the API must sit on an origin the CSP allows (`*.execute-api.<region>`).
    await page.route('**/config.json', async (route) => {
      const response = await route.fetch();
      const config = (await response.json()) as Record<string, unknown>;
      await route.fulfill({
        response,
        json: { ...config, apiBaseUrl: API_ORIGIN },
        headers: { ...response.headers(), 'content-length': undefined as unknown as string },
      });
    });
    await page.route(`${COGNITO_ORIGIN}/**`, (route) => this.handleCognito(route));
    await page.route(`${API_ORIGIN}/**`, (route) => this.handleApi(route));
  }

  // ---------------------------------------------------------------- tokens

  private tokensFor(user: MockUser): Record<string, unknown> {
    const now = Math.floor(Date.now() / 1000);
    const iss = `https://cognito-idp.${REGION}.amazonaws.com/eu-west-1_E2Etest01`;
    return {
      AccessToken: jwt({
        sub: user.sub,
        iss,
        client_id: USER_POOL_CLIENT_ID,
        token_use: 'access',
        scope: 'aws.cognito.signin.user.admin',
        username: user.sub,
        jti: `jti-${now}`,
        origin_jti: `origin-${user.sub}`, // makes the session revocable (Amplify signOut → RevokeToken)
        iat: now,
        auth_time: now,
        exp: now + 3600,
      }),
      IdToken: jwt({
        sub: user.sub,
        iss,
        aud: USER_POOL_CLIENT_ID,
        token_use: 'id',
        'cognito:username': user.sub,
        email: user.email,
        email_verified: true,
        iat: now,
        auth_time: now,
        exp: now + 3600,
      }),
      RefreshToken: `refresh-${user.sub}`,
      ExpiresIn: 3600,
      TokenType: 'Bearer',
    };
  }

  private userFromAccessToken(token: string | undefined): MockUser | undefined {
    if (!token) return undefined;
    const raw = token.replace(/^Bearer\s+/i, '');
    try {
      const payload = JSON.parse(Buffer.from(raw.split('.')[1] ?? '', 'base64url').toString()) as {
        sub?: string;
      };
      return [...this.users.values()].find((u) => u.sub === payload.sub);
    } catch {
      return undefined;
    }
  }

  // ---------------------------------------------------------------- Cognito

  private async handleCognito(route: Route): Promise<void> {
    const request = route.request();
    const cors = corsHeaders(route);
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    const target = (request.headers()['x-amz-target'] ?? '').split('.').pop() ?? '';
    this.cognitoCalls.push(target);
    const body = JSON.parse(request.postData() ?? '{}') as CognitoRequestBody;
    const fail = (type: string, message = type): Promise<void> =>
      route.fulfill({
        status: 400,
        headers: {
          ...cors,
          'content-type': 'application/x-amz-json-1.1',
          'x-amzn-errortype': type,
        },
        body: JSON.stringify({ __type: type, message }),
      });
    const ok = (payload: Record<string, unknown> = {}): Promise<void> =>
      route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/x-amz-json-1.1' },
        body: JSON.stringify(payload),
      });
    const lookup = (name: unknown): MockUser | undefined =>
      typeof name === 'string' ? this.users.get(name.toLowerCase()) : undefined;

    switch (target) {
      case 'InitiateAuth': {
        if (body.AuthFlow === 'REFRESH_TOKEN_AUTH') {
          const sub = String(body.AuthParameters?.REFRESH_TOKEN ?? '').replace('refresh-', '');
          const user = [...this.users.values()].find((u) => u.sub === sub);
          if (!user || user.revoked)
            return fail('NotAuthorizedException', 'Refresh Token has been revoked');
          const { RefreshToken: _unused, ...result } = this.tokensFor(user);
          return ok({ AuthenticationResult: result });
        }
        const username = String(body.AuthParameters?.USERNAME ?? '');
        const user = lookup(username);
        // Pre-auth trigger (FR-008): locked accounts are refused before the SRP challenge.
        if (user && user.failures >= 5) {
          return fail(
            'UserLambdaValidationException',
            'PreAuthentication failed with error TOO_MANY_ATTEMPTS.',
          );
        }
        const session = `session-${this.sessions.size + 1}`;
        this.sessions.set(session, username.toLowerCase());
        return ok({
          ChallengeName: 'PASSWORD_VERIFIER',
          Session: session,
          ChallengeParameters: {
            USER_ID_FOR_SRP: username,
            SALT: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
            SRP_B: 'b'.repeat(256),
            SECRET_BLOCK: Buffer.from('e2e-secret-block-0123456789').toString('base64'),
          },
        });
      }
      case 'GetTokensFromRefreshToken': {
        // Used by Amplify v6 for a forced refresh (`fetchAuthSession({ forceRefresh })`), e.g. after
        // an e-mail change (002 FR-018) to pick up the new `email` claim.
        const sub = String(body.RefreshToken ?? '').replace('refresh-', '');
        const user = [...this.users.values()].find((u) => u.sub === sub);
        if (!user || user.revoked)
          return fail('NotAuthorizedException', 'Refresh Token has been revoked');
        return ok({ AuthenticationResult: this.tokensFor(user) });
      }
      case 'RespondToAuthChallenge': {
        const responses = body.ChallengeResponses ?? {};
        const username = String(
          responses.USERNAME ?? this.sessions.get(String(body.Session)) ?? '',
        );
        const user = lookup(username);
        if (body.ChallengeName === 'PASSWORD_VERIFIER') {
          if (!user || user.rejectPassword) {
            if (user) user.failures += 1;
            return fail('NotAuthorizedException', 'Incorrect username or password.');
          }
          if (!user.confirmed) return fail('UserNotConfirmedException', 'User is not confirmed.');
          user.failures = 0;
          user.revoked = false;
          if (user.mfaEnabled) {
            return ok({
              ChallengeName: 'SOFTWARE_TOKEN_MFA',
              Session: `mfa-${String(body.Session)}`,
              ChallengeParameters: { USER_ID_FOR_SRP: username },
            });
          }
          return ok({ AuthenticationResult: this.tokensFor(user) });
        }
        if (body.ChallengeName === 'SOFTWARE_TOKEN_MFA') {
          if (!user) return fail('NotAuthorizedException');
          if (responses.SOFTWARE_TOKEN_MFA_CODE !== VALID_CODE) {
            return fail('CodeMismatchException', 'Invalid code received for user');
          }
          return ok({ AuthenticationResult: this.tokensFor(user) });
        }
        return fail(
          'InvalidParameterException',
          `unsupported challenge ${String(body.ChallengeName)}`,
        );
      }
      case 'ConfirmSignUp': {
        if (body.ConfirmationCode === EXPIRED_CODE) return fail('ExpiredCodeException');
        if (body.ConfirmationCode !== VALID_CODE) return fail('CodeMismatchException');
        const user = lookup(body.Username);
        if (!user) return fail('NotAuthorizedException');
        user.confirmed = true;
        return ok();
      }
      case 'ForgotPassword':
        // Same answer for known and unknown e-mails (FR-009, prevent-user-existence-errors).
        return ok({
          CodeDeliveryDetails: {
            Destination: 'c***@e***.com',
            DeliveryMedium: 'EMAIL',
            AttributeName: 'email',
          },
        });
      case 'ConfirmForgotPassword': {
        if (body.ConfirmationCode === EXPIRED_CODE) return fail('ExpiredCodeException');
        if (body.ConfirmationCode !== VALID_CODE) return fail('CodeMismatchException');
        const user = lookup(body.Username);
        if (user) {
          user.password = String(body.Password);
          user.failures = 0;
          user.revoked = true; // all other sessions ended (US-004)
        }
        return ok();
      }
      case 'GetUser': {
        const user = this.userFromAccessToken(body.AccessToken);
        if (!user) return fail('NotAuthorizedException');
        return ok({
          Username: user.sub,
          UserAttributes: [
            { Name: 'sub', Value: user.sub },
            { Name: 'email', Value: user.email },
            { Name: 'email_verified', Value: 'true' },
          ],
        });
      }
      case 'AssociateSoftwareToken':
        return ok({ SecretCode: TOTP_SECRET, Session: 'assoc-session' });
      case 'VerifySoftwareToken':
        return body.UserCode === VALID_CODE
          ? ok({ Status: 'SUCCESS', Session: 'verified-session' })
          : fail('EnableSoftwareTokenMFAException', 'Code mismatch');
      case 'SetUserMFAPreference': {
        const user = this.userFromAccessToken(body.AccessToken);
        if (user) user.mfaEnabled = body.SoftwareTokenMfaSettings?.Enabled === true;
        return ok();
      }
      case 'RevokeToken':
        return ok();
      case 'GlobalSignOut': {
        const user = this.userFromAccessToken(body.AccessToken);
        if (user) user.revoked = true;
        return ok();
      }
      default:
        return fail('InvalidParameterException', `mock-cognito: unhandled target ${target}`);
    }
  }

  // ---------------------------------------------------------------- API

  private async handleApi(route: Route): Promise<void> {
    const request = route.request();
    const cors = corsHeaders(route);
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    let body: unknown;
    try {
      body = request.postData() ? JSON.parse(request.postData() ?? '') : undefined;
    } catch {
      body = undefined;
    }
    this.apiCalls.push({ method, path, body });
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const empty = (): Promise<void> => route.fulfill({ status: 204, headers: cors });
    const apiError = (status: number, code: string, key: string): Promise<void> =>
      json(status, { code, message: `errors.${key}` });
    const caller = this.userFromAccessToken(request.headers().authorization);
    const input = (body ?? {}) as RestRequestBody;

    // 004: the shell bell polls this on every page; reminders-api overrides it with real state.
    if (method === 'GET' && path === '/v1/notifications/unread-count') {
      return json(200, { unread: 0 });
    }

    // 005: the /app dashboard of specs that do not install the overlay (dashboard-api.ts overrides it): empty.
    if (method === 'GET' && path === '/v1/dashboard') {
      return json(200, {
        today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date()),
        pets: [],
        hasArchivedPets: false,
        needsAttention: [],
        upcoming: [],
        trips: [],
        tripsTotal: 0,
      });
    }

    // 008: default allowance (20 of 20 left, AI not paused) and feedback creation, so every older spec keeps working
    // (governance-api.ts overrides both with real state). The admin AI and feedback routes stay 404 (account-api.ts).
    if (method === 'GET' && path === '/v1/me/import-allowance') {
      return json(200, DEFAULT_ALLOWANCE);
    }
    if (method === 'POST' && path === '/v1/feedback') {
      return json(201, {
        feedbackId: '01JFFFFFFFFFFFFFFFFFFFFF00',
        category: (body as { category?: string } | undefined)?.category ?? 'other',
        status: 'open',
        createdAt: new Date().toISOString(),
      });
    }

    // 009: default rabies status (`unknown` / `rules_unavailable`, also in pets-api.ts) and public rules
    // (`not_published`, anonymous), so every older spec keeps its texts. The admin rules routes stay 404 (account-api.ts).
    if (method === 'GET' && path === PUBLIC_RULES_PATH) return json(200, DEFAULT_PUBLIC_RULES);
    const rabiesRoute = RABIES_STATUS_PATH.exec(path);
    if (method === 'GET' && rabiesRoute) {
      return json(
        200,
        defaultRabiesStatus(decodeURIComponent(rabiesRoute[1] ?? ''), url.searchParams.get('date')),
      );
    }

    if (method === 'POST' && path === '/v1/auth/sign-up') {
      const email = String(input.email ?? '').toLowerCase();
      // Neutral answer (FR-005): a new e-mail creates a pending account, an existing one changes nothing.
      if (!this.users.has(email)) {
        this.addUser({
          email,
          password: String(input.password),
          confirmed: false,
          language: input.locale!,
        });
      }
      return json(202, { status: 'verification_pending' });
    }
    if (method === 'POST' && path === '/v1/auth/resend-code') {
      this.resendCount += 1;
      if (this.resendCount > this.resendLimitAfter)
        return apiError(429, 'RATE_LIMITED', 'rateLimited');
      return json(202, { status: 'code_sent_if_pending' });
    }
    if (!caller)
      return route.fulfill({ status: 401, headers: cors, body: '{"message":"Unauthorized"}' });
    if (method === 'GET' && path === '/v1/me/session') {
      if (this.sessionUnauthorized) {
        return route.fulfill({ status: 401, headers: cors, body: '{"message":"Unauthorized"}' });
      }
      return json(200, sessionBody(caller));
    }
    if (method === 'PUT' && path === '/v1/me/language') {
      caller.language = input.language!;
      return json(200, sessionBody(caller));
    }
    if (method === 'POST' && path === '/v1/me/password') {
      if (input.currentPassword !== caller.password) {
        return apiError(400, 'INVALID_CREDENTIALS', 'invalidCredentials');
      }
      caller.password = String(input.newPassword);
      return empty();
    }
    if (method === 'POST' && path === '/v1/me/sign-out-all') {
      caller.revoked = true;
      return empty();
    }
    if (method === 'POST' && path === '/v1/me/mfa/setup') {
      if (caller.mfaEnabled) return apiError(409, 'MFA_ALREADY_ENABLED', 'mfaAlreadyEnabled');
      if (input.password !== caller.password)
        return apiError(400, 'INVALID_CREDENTIALS', 'invalidCredentials');
      return json(200, { secretCode: TOTP_SECRET });
    }
    if (method === 'POST' && path === '/v1/me/mfa/enable') {
      if (caller.mfaEnabled) return apiError(409, 'MFA_ALREADY_ENABLED', 'mfaAlreadyEnabled');
      if (input.password !== caller.password || input.code !== VALID_CODE) {
        return apiError(400, 'INVALID_CREDENTIALS', 'invalidCredentials');
      }
      caller.mfaEnabled = true;
      return json(200, { mfaEnabled: true, changed: true });
    }
    if (method === 'POST' && path === '/v1/me/mfa/disable') {
      if (input.password !== caller.password || input.code !== VALID_CODE) {
        return apiError(400, 'INVALID_CREDENTIALS', 'invalidCredentials');
      }
      caller.mfaEnabled = false;
      return json(200, { mfaEnabled: false, changed: true });
    }
    return apiError(404, 'NOT_FOUND', 'notFound');
  }
}

interface Fixtures {
  backend: MockBackend;
}

/** `test` with a `backend` fixture: mocks installed before any navigation, service workers blocked. */
export const test = base.extend<Fixtures>({
  serviceWorkers: 'block',
  backend: async ({ page }, use) => {
    const backend = new MockBackend();
    await backend.install(page);
    await use(backend);
  },
});

// ------------------------------------------------------------------ UI helpers

/** Signs in through the real UI (Amplify SRP against the mock) and waits for `/app`. */
export async function signInViaUi(
  page: Page,
  email: string,
  password = STRONG_PASSWORD,
): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel(/^(Email address|Adresse e-mail)/).fill(email);
  await page.locator('#signin-password').fill(password);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL('**/app');
}

/**
 * Settles the page for axe: entrance animations (`ui-rise`, dialog) only exist under
 * `prefers-reduced-motion: no-preference`, so emulating `reduce` removes them at once and axe
 * computes colour contrast on the final colours (mid-animation opacity gave false contrast
 * failures). Avoids `Animation.finished`, which rejects with AbortError when cancelled
 * (WebKit/Firefox) and crashed Firefox pages when evaluated.
 */
export async function settleAnimations(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/**
 * axe (WCAG 2.1 A/AA) on the settled page. Known browser bug: Playwright's Firefox crashes the
 * page ("Page crashed") while axe walks some pages, randomly and independently of the app (it also
 * happens on the CI Linux runners). On Firefox only, a crash is annotated and the check is left to
 * the Chromium and WebKit runs of the same test (same pages, same rules); any other error, and any
 * crash on another engine, still fails the test.
 */
export async function analyzeAxe(
  page: Page,
  options: { pageStaysInUse?: boolean } = {},
): Promise<{ violations: AxeResults['violations'] }> {
  const isFirefox = page.context().browser()?.browserType().name() === 'firefox';
  if (isFirefox && options.pageStaysInUse) {
    // A crashed page cannot continue the scenario: do not risk it, chromium/webkit run axe here.
    test.info().annotations.push({ type: 'known-issue', description: 'axe skipped on Firefox' });
    return { violations: [] };
  }
  await settleAnimations(page);
  try {
    return await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  } catch (error) {
    if (isFirefox && error instanceof Error && /crashed/i.test(error.message)) {
      test.info().annotations.push({
        type: 'known-issue',
        description: 'Firefox page crash during axe; covered by chromium and webkit runs',
      });
      return { violations: [] };
    }
    throw error;
  }
}
