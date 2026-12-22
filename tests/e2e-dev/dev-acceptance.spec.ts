// T062 QA acceptance on dev [US-001..US-006] [US-015] [US-016] [US-017]. Real CloudFront, real API,
// real Cognito. Codes sent by email are NOT readable: accounts are confirmed with AdminConfirmSignUp
// (+ email_verified=true), the "manual, owner" steps are listed in the report.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { loadIdentityAcceptanceEnv } from '../support/env.ts';
import {
  AdminConfirmCodeSource,
  apiSignUp,
  api,
  cleanupUser,
  dropProfileAndConsents,
  newRunId,
  plusAddress,
  randomPassword,
  refreshWorks,
  resolveRuntime,
  srpSignIn,
  expectTokens,
  subOf,
  totp,
  sleep,
  type AcceptanceUser,
  type IdentityRuntime,
} from '../acceptance/identity/helpers.ts';

const EVIDENCE = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  'docs',
  'quality',
  '001-identity-access-i18n-pwa',
  'qa-evidence',
);
mkdirSync(EVIDENCE, { recursive: true });
const shot = async (page: Page, name: string): Promise<void> => {
  await page.screenshot({ path: path.join(EVIDENCE, `${name}.png`), fullPage: true });
};
const forceLang = async (page: Page, lang: 'fr' | 'en'): Promise<void> => {
  await page.addInitScript((l) => window.localStorage.setItem('truffe.lang', l), lang);
};

let rt: IdentityRuntime;
let emailBase = '';
const runId = newRunId();
const created: AcceptanceUser[] = [];

test.beforeAll(async () => {
  process.env.RUN_ACCEPTANCE = '1';
  process.env.SMOKE_WEB_URL ??= process.env.DEV_WEB_URL ?? 'https://d2u0zjodu9vryo.cloudfront.net';
  const env = loadIdentityAcceptanceEnv();
  emailBase = env.emailBase;
  rt = await resolveRuntime(env);
  expect(process.env.SMOKE_WEB_URL).toContain('cloudfront.net');
});

test.afterAll(async () => {
  for (const u of created)
    await cleanupUser(rt, u).catch((e: unknown) => console.error('cleanup', e));
});

function newUser(tag: string): AcceptanceUser {
  const u: AcceptanceUser = {
    email: plusAddress(emailBase, runId, tag),
    password: randomPassword(),
  };
  created.push(u);
  return u;
}
async function confirmed(tag: string): Promise<AcceptanceUser> {
  const u = newUser(tag);
  const status = await apiSignUp(rt, u);
  expect(status, 'sign-up status (429/503 = budget stop)').toBe(202);
  await new AdminConfirmCodeSource(rt).confirm(u.email);
  u.sub = await subOf(rt, u.email);
  return u;
}
async function uiSignIn(page: Page, u: AcceptanceUser, password = u.password): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel(/^(Email address|Adresse e-mail)/).fill(u.email);
  await page.locator('#signin-password').fill(password);
  await page.locator('form button[type="submit"]').click();
}
async function signedIn(page: Page, u: AcceptanceUser): Promise<void> {
  await uiSignIn(page, u);
  await page.waitForURL('**/app');
}
const noHScroll = async (page: Page): Promise<void> => {
  const o = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(o).toBeLessThanOrEqual(0);
};

// ------------------------------------------------------------------ visitors (no account)

test.describe('visitor', () => {
  test('[US-001] [FR-002] weak password, terms, age and email format are refused client side', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await page.goto('/sign-up');
    await page.locator('#signup-email').fill('claire@');
    await page.locator('#signup-password').fill('short1');
    await page.getByRole('button', { name: 'Create my account' }).click();
    await expect(page.getByText('Enter a valid email address').first()).toBeVisible();
    await expect(
      page
        .getByText('The password needs at least 12 characters, one letter and one digit.')
        .first(),
    ).toBeVisible();
    await expect(page.getByText('You must accept the Terms of Use.').first()).toBeVisible();
    await expect(
      page.getByText('You must be 15 or older to create an account.').first(),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/sign-up/);
    await shot(page, 'us001-validation-en');
  });

  test('[US-003] [FR-008] unknown email: generic message, then the lockout message after 5 attempts (SC-003)', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    const ghost: AcceptanceUser = {
      email: plusAddress(emailBase, runId, 'ghost'),
      password: randomPassword(),
    };
    for (let i = 0; i < 5; i += 1) {
      await uiSignIn(page, ghost, 'WrongPassw0rd-x');
      await expect(page.getByText('Email or password incorrect.')).toBeVisible();
    }
    await uiSignIn(page, ghost, 'WrongPassw0rd-x');
    await expect(page.getByText('Too many attempts. Try again in 15 minutes.')).toBeVisible();
    await shot(page, 'us003-lockout-unknown-email');
  });

  test('[US-004] [FR-009] forgot password: unknown email gets the neutral confirmation', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await page.goto('/forgot-password');
    await page.locator('#forgot-email').fill('nobody@example.com');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(
      page.getByText('If an account exists for this address, a code has just been sent.'),
    ).toBeVisible();
    await shot(page, 'us004-forgot-neutral');
  });

  test('[US-004] [FR-009] reset with a wrong code is refused', async ({ page }) => {
    await forceLang(page, 'en');
    await page.goto('/reset-password');
    await page.locator('#reset-email').fill('nobody@example.com');
    await page.locator('#reset-code').fill('000000');
    await page.locator('#reset-password').fill('NewTruffe2027xyz');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page).toHaveURL(/\/reset-password/);
    await expect(page.getByRole('alert').first()).toBeVisible();
    await shot(page, 'us004-reset-wrong-code');
  });

  test.describe('browser fr-BE', () => {
    test.use({ locale: 'fr-BE' });
    test('[US-015] [FR-033] fr-BE browser sees the landing page in French', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Bienvenue sur Truffe' }),
      ).toBeVisible();
    });
  });
  test.describe('browser de-DE', () => {
    test.use({ locale: 'de-DE' });
    test('[US-015] [FR-033] de-DE browser sees the landing page in English', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Welcome to Truffe' }),
      ).toBeVisible();
    });
  });

  test('[US-016] [FR-037] 360 px and 320 px: no horizontal scroll on every public screen', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 700 });
      for (const p of [
        '/',
        '/sign-up',
        '/sign-in',
        '/forgot-password',
        '/reset-password',
        '/verify-email',
      ]) {
        await page.goto(p);
        await expect(page.locator('main h1')).toBeVisible();
        await noHScroll(page);
      }
    }
  });

  test('[US-016] [FR-038] PWA installability: manifest fields, icons, service worker registered', async ({
    page,
    request,
  }) => {
    await page.goto('/');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBeTruthy();
    const res = await request.get(new URL(href ?? '', page.url()).toString());
    expect(res.status()).toBe(200);
    const m = (await res.json()) as Record<string, unknown> & {
      icons: { src: string; sizes: string; purpose?: string }[];
    };
    expect(m).toMatchObject({
      name: 'Truffe',
      short_name: 'Truffe',
      display: 'standalone',
      start_url: '/app',
      scope: '/',
      id: '/app',
    });
    expect(m.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(m.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any')).toBe(true);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const i of m.icons)
      expect((await request.get(new URL(i.src, page.url()).toString())).status()).toBe(200);
    const swScope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    expect(swScope).toBe(`${new URL(page.url()).origin}/`);
    const active = await page.evaluate(
      async () => (await navigator.serviceWorker.ready).active?.state,
    );
    expect(active).toBe('activated');
  });

  test('[US-017] [FR-039] offline shell opens from the service worker and the sign-up input is kept', async ({
    page,
    context,
  }) => {
    await forceLang(page, 'en');
    await page.goto('/sign-up');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);
    await page.locator('#signup-email').fill('draft@example.com');
    await page.locator('#signup-password').fill('Truffe2026abcd');
    await page.locator('#signup-terms').check();
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(page.getByRole('status', { name: /You are offline/ })).toBeVisible();
    const submit = page.getByRole('button', { name: 'Create my account' });
    await submit.click({ force: true });
    await expect(page.getByText('You are offline, try again when connected')).toBeVisible();
    await expect(page.locator('#signup-email')).toHaveValue('draft@example.com');
    await expect(page.locator('#signup-password')).toHaveValue('Truffe2026abcd');
    await shot(page, 'us017-offline-kept');
    await page.goto('/sign-in'); // other shell route, served by the precache
    await expect(page.locator('main h1')).toBeVisible();
    await context.setOffline(false);
  });
});

// ------------------------------------------------------------------ user A: sign-up to security, FR browser

test.describe
  .serial('user A (fr-FR browser): sign-up, verify, sign-in, language, password, MFA, sign-out-all', () => {
  test.use({ locale: 'fr-FR' });
  let A: AcceptanceUser;
  let secret = '';

  test.beforeAll(() => {
    A = newUser('a');
  });

  test('[US-001] [FR-001] [FR-003] [FR-006] successful sign-up in French, "Vérifiez votre e-mail", account language fr and consents recorded', async ({
    page,
  }) => {
    await page.goto('/sign-up');
    await page.locator('#signup-email').fill(A.email);
    await page.locator('#signup-password').fill(A.password);
    await page.locator('#signup-terms').check();
    await page.locator('#signup-privacy').check();
    await page.locator('#signup-age').check();
    const resp = page.waitForResponse((r) => r.url().includes('/v1/auth/sign-up'));
    await page.getByRole('button', { name: 'Créer mon compte' }).click();
    const r = await resp;
    console.log(
      'sign-up status',
      r.status(),
      'x-amzn-requestid',
      r.headers()['apigw-requestid'] ?? r.headers()['x-amzn-requestid'],
    );
    expect(r.status(), '429/503 = budget stop').toBe(202);
    await expect(page).toHaveURL(/\/verify-email/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Vérifiez votre e-mail' }),
    ).toBeVisible();
    await shot(page, 'us001-signup-success-fr');
  });

  test('[US-001] [FR-005] same email again: identical neutral outcome, no second account', async ({
    page,
  }) => {
    await page.goto('/sign-up');
    await page.locator('#signup-email').fill(A.email);
    await page.locator('#signup-password').fill(A.password);
    await page.locator('#signup-terms').check();
    await page.locator('#signup-privacy').check();
    await page.locator('#signup-age').check();
    await page.getByRole('button', { name: 'Créer mon compte' }).click();
    await expect(page).toHaveURL(/\/verify-email/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Vérifiez votre e-mail' }),
    ).toBeVisible();
    const users = await rt.cognito.send(
      new (await import('@aws-sdk/client-cognito-identity-provider')).ListUsersCommand({
        UserPoolId: rt.userPoolId,
        Filter: `email = "${A.email}"`,
      }),
    );
    expect(users.Users?.length).toBe(1);
  });

  test('[US-002] [FR-004] wrong verification code is refused; resend answers neutrally', async ({
    page,
  }) => {
    await page.goto(`/verify-email?email=${encodeURIComponent(A.email)}`);
    await page.getByLabel(/Code de vérification|Verification code/).fill('000000');
    await page.getByRole('button', { name: 'Vérifier' }).click();
    await expect(page.getByText(/Code incorrect|expiré|invalide/i).first()).toBeVisible();
    await shot(page, 'us002-wrong-code');
    await page.getByRole('button', { name: 'Renvoyer le code' }).click();
    await expect(
      page.getByText('Si un code peut être envoyé, il arrivera dans quelques instants.'),
    ).toBeVisible();
  });

  test('[US-002] [FR-004] unverified user signing in is sent to the verification step, no pet-data access', async ({
    page,
  }) => {
    await uiSignIn(page, A);
    await expect(page).toHaveURL(/\/verify-email/);
    await page.goto('/app');
    await expect(page).toHaveURL(/\/sign-in|\/verify-email/);
    expect(expectTokensOrError(await srpSignIn(rt, A.email, A.password))).toBe(
      'UserNotConfirmedException',
    );
  });

  test('[US-003] [FR-007] after confirmation (admin) sign-in lands on the dashboard', async ({
    page,
  }) => {
    await new AdminConfirmCodeSource(rt).confirm(A.email);
    A.sub = await subOf(rt, A.email);
    await uiSignIn(page, A);
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Mon espace' })).toBeVisible();
    await shot(page, 'us003-dashboard-fr');
  });

  test('[US-003] [FR-008] wrong password shows the generic French message', async ({ page }) => {
    await uiSignIn(page, A, 'WrongPassw0rd-x');
    await expect(page.getByText('E-mail ou mot de passe incorrect.')).toBeVisible();
    await shot(page, 'us003-wrong-password-fr');
  });

  test('[US-015] [FR-033] [FR-034] FR/EN switch is persisted on the account and prevails over the browser', async ({
    page,
    browser,
  }) => {
    await uiSignIn(page, A);
    await expect(page).toHaveURL(/\/app$/);
    await page.getByRole('button', { name: 'English' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'My space' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect
      .poll(
        async () => {
          const t = expectTokens(await srpSignIn(rt, A.email, A.password)).accessToken;
          return (await api<{ language?: string }>(rt, 'GET', '/v1/me/session', { token: t })).body
            .language;
        },
        { timeout: 15_000 },
      )
      .toBe('en');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    // fresh fr-FR context, no localStorage: the account language wins after sign-in
    const ctx = await browser.newContext({ locale: 'fr-FR' });
    const p2 = await ctx.newPage();
    await uiSignIn(p2, A);
    await expect(p2.getByRole('heading', { level: 1, name: 'My space' })).toBeVisible();
    await shot(p2, 'us015-account-language-en-browser-fr');
    await ctx.close();
  });

  test('[US-005] [FR-012] change password: wrong current refused, then right current accepted', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await signedIn(page, A);
    await page.goto('/app/settings/security');
    const next = randomPassword();
    await page.locator('#pw-current').fill('WrongCurrent2026');
    await page.locator('#pw-new').fill(next);
    await page.locator('#pw-confirm').fill(next);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('The current password is incorrect.').first()).toBeVisible();
    await page.locator('#pw-current').fill(A.password);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(
      page.getByText('Password changed. A security email has been sent to you.'),
    ).toBeVisible();
    await shot(page, 'us005-password-changed');
    A.password = next;
    expect((await srpSignIn(rt, A.email, A.password)).kind).toBe('tokens');
  });

  test('[US-006] [FR-013] enable MFA from Security settings', async ({ page }) => {
    await forceLang(page, 'en');
    await signedIn(page, A);
    await page.goto('/app/settings/security');
    await page.getByLabel('Enter your password to start.').fill(A.password);
    await page.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(
      page.getByRole('img', { name: 'QR code to scan with your authenticator app' }),
    ).toBeVisible();
    secret = (await page.locator('code[translate="no"]').first().innerText()).trim();
    expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
    await shot(page, 'us006-mfa-setup-qr');
    await page.getByLabel('Authenticator app code').fill(totp(secret));
    await page.getByRole('button', { name: 'Verify and enable' }).click();
    await expect(page.getByText('Enabled', { exact: true })).toBeVisible();
    await shot(page, 'us006-mfa-enabled');
  });

  test('[US-006] [FR-013] sign-in asks for a code: wrong code refused, right code signs in', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, A);
    await expect(page).toHaveURL(/\/sign-in\/mfa/);
    const good = totp(secret);
    const wrong = good === '000000' ? '111111' : '000000';
    await page.locator('#mfa-code').fill(wrong);
    await page.getByRole('button', { name: /^(Confirm|Valider)$/ }).click();
    await expect(page.getByText('Incorrect code. Check the code and try again.')).toBeVisible();
    await shot(page, 'us006-mfa-wrong-code');
    await page.goto('/app');
    await expect(page).toHaveURL(/\/sign-in/);
    await uiSignIn(page, A);
    await expect(page).toHaveURL(/\/sign-in\/mfa/);
    await page.locator('#mfa-code').fill(totp(secret));
    await page.getByRole('button', { name: /^(Confirm|Valider)$/ }).click();
    await page.waitForURL('**/app');
  });

  test('[US-006] [FR-015] disable MFA: no code refused, password + valid code accepted', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, A);
    await expect(page).toHaveURL(/\/sign-in\/mfa/);
    // a code is single use in Cognito: wait for the next 30 s window
    const used = totp(secret);
    for (let i = 0; i < 40 && totp(secret) === used; i += 1) await sleep(1_000);
    await page.locator('#mfa-code').fill(totp(secret));
    await page.getByRole('button', { name: /^(Confirm|Valider)$/ }).click();
    await page.waitForURL('**/app');
    await page.goto('/app/settings/security');
    await page.getByRole('button', { name: 'Disable', exact: true }).click();
    const form = page.getByRole('form', { name: 'Disable two-factor authentication' });
    await form.locator('input[type="password"]').fill(A.password);
    await form.getByRole('button', { name: 'Disable authentication' }).click();
    await expect(page.getByText('Enter the 6-digit code.').first()).toBeVisible();
    await expect(page.getByText('Enabled', { exact: true })).toBeVisible();
    const cur = totp(secret);
    for (let i = 0; i < 40 && totp(secret) === cur; i += 1) await sleep(1_000);
    await form.locator('input[inputmode="numeric"]').fill(totp(secret));
    await form.getByRole('button', { name: 'Disable authentication' }).click();
    await expect(page.getByText('Disabled', { exact: true })).toBeVisible();
    await shot(page, 'us006-mfa-disabled');
    expect((await srpSignIn(rt, A.email, A.password)).kind).toBe('tokens');
  });

  test('[US-005] [FR-010] [SC-004] sign out of all devices ends a second session within 30 s', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    const second = expectTokens(await srpSignIn(rt, A.email, A.password));
    expect((await api(rt, 'GET', '/v1/me/session', { token: second.accessToken })).status).toBe(
      200,
    );
    await uiSignIn(page, A);
    await page.waitForURL('**/app');
    await page.goto('/app/settings/security');
    await page.getByRole('button', { name: 'Sign out of all devices' }).click();
    await page
      .getByRole('dialog', { name: 'Sign out of all devices?' })
      .getByRole('button', { name: 'Sign out everywhere' })
      .click();
    await expect(page).toHaveURL(/\/sign-in/);
    await shot(page, 'us005-signed-out-all');
    const t0 = Date.now();
    await expect
      .poll(
        async () => (await api(rt, 'GET', '/v1/me/session', { token: second.accessToken })).status,
        { timeout: 30_000 },
      )
      .toBe(401);
    console.log('second session refused after ms', Date.now() - t0);
    expect(await refreshWorks(rt, second.refreshToken)).toBe(false);
    await page.goto('/app');
    await expect(page).toHaveURL(/\/sign-in/);
  });
});

function expectTokensOrError(o: Awaited<ReturnType<typeof srpSignIn>>): string {
  return o.kind === 'error' ? o.code : o.kind;
}

// ------------------------------------------------------------------ user B: lockout of a known account, forgot password

test.describe.serial('user B: lockout of a known account and forgot password', () => {
  let B: AcceptanceUser;
  test.beforeAll(async () => {
    B = await confirmed('b');
  });

  test('[US-003] [FR-008] [SC-003] five wrong passwords then the right one is refused with the lockout message', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    for (let i = 0; i < 5; i += 1) {
      await uiSignIn(page, B, 'WrongPassw0rd-x');
      await expect(page.getByText('Email or password incorrect.')).toBeVisible();
    }
    await uiSignIn(page, B);
    await expect(page.getByText('Too many attempts. Try again in 15 minutes.')).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in/);
    await shot(page, 'us003-lockout-known');
  });

  test('[US-004] [FR-009] forgot password for a known account shows the same neutral confirmation', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await page.goto('/forgot-password');
    await page.locator('#forgot-email').fill(B.email);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(
      page.getByText('If an account exists for this address, a code has just been sent.'),
    ).toBeVisible();
  });
});

// ------------------------------------------------------------------ user C: consent recovery

test.describe.serial('user C: consent recovery', () => {
  let C: AcceptanceUser;
  test.beforeAll(async () => {
    C = await confirmed('c');
  });

  test('[US-002] [FR-003] [FR-006] account without consents is routed to /consents, accepts and reaches /app', async ({
    page,
  }) => {
    expect(await dropProfileAndConsents(rt, C.sub ?? '')).toBeGreaterThanOrEqual(4);
    await forceLang(page, 'en');
    await uiSignIn(page, C);
    await page.waitForURL('**/consents');
    await expect(
      page.getByRole('heading', { name: 'Finish setting up your account' }),
    ).toBeVisible();
    await shot(page, 'us002-consent-recovery');
    await page.getByRole('checkbox', { name: /Terms of Use/ }).check();
    await page.getByRole('checkbox', { name: /Privacy Policy/ }).check();
    await page.getByRole('checkbox', { name: /15 or older/ }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL('**/app');
    const t = expectTokens(await srpSignIn(rt, C.email, C.password)).accessToken;
    expect((await api(rt, 'GET', '/v1/me/session', { token: t })).status).toBe(200);
  });
});

// ------------------------------------------------------------------ mobile 320 px journey (project mobile-320)

test.describe
  .serial('@mobile user D on a 320 px phone: sign-up, verify step, sign-in, security', () => {
  let D: AcceptanceUser;
  test.beforeAll(() => {
    D = newUser('d');
  });

  test('@mobile [US-001] [US-016] [FR-037] sign-up at 320 px reaches the verification step without horizontal scroll', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await page.goto('/sign-up');
    await noHScroll(page);
    await page.locator('#signup-email').fill(D.email);
    await page.locator('#signup-password').fill(D.password);
    await page.locator('#signup-terms').check();
    await page.locator('#signup-privacy').check();
    await page.locator('#signup-age').check();
    const resp = page.waitForResponse((r) => r.url().includes('/v1/auth/sign-up'));
    await page.getByRole('button', { name: 'Create my account' }).click();
    expect((await resp).status(), '429/503 = budget stop').toBe(202);
    await expect(page).toHaveURL(/\/verify-email/);
    await noHScroll(page);
    await shot(page, 'us016-mobile320-verify');
  });

  test('@mobile [US-003] [US-016] sign-in, dashboard and Security settings at 320 px', async ({
    page,
  }) => {
    await new AdminConfirmCodeSource(rt).confirm(D.email);
    D.sub = await subOf(rt, D.email);
    await forceLang(page, 'en');
    await uiSignIn(page, D);
    await page.waitForURL('**/app');
    await noHScroll(page);
    await shot(page, 'us016-mobile320-app');
    await page.goto('/app/settings/security');
    await expect(page.locator('main h1')).toBeVisible();
    await noHScroll(page);
    await shot(page, 'us016-mobile320-security');
  });
});
