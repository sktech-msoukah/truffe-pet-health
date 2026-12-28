// Auth flows with network mocks [US-001..US-006] [FR-001..FR-005] [FR-007..FR-010] [FR-012] [FR-013]
// [FR-015] [FR-037] [NFR-022] [NFR-024]. Cognito and the API are mocked (fixtures/mock-cognito.ts);
// scenarios needing a real mailbox are left to T062. Test names start with the requirement IDs.
import type { Page } from '@playwright/test';
import {
  EXPIRED_CODE,
  type MockBackend,
  STRONG_PASSWORD,
  TOTP_SECRET,
  VALID_CODE,
  WRONG_CODE,
  expect,
  analyzeAxe,
  signInViaUi,
  test,
} from './fixtures/mock-cognito.ts';

async function setLang(page: Page, lang: 'fr' | 'en'): Promise<void> {
  await page.addInitScript((value) => window.localStorage.setItem('truffe.lang', value), lang);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await analyzeAxe(page);
  expect(
    results.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.map((n) => n.target.join(' ')),
    })),
  ).toEqual([]);
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function fillSignUp(
  page: Page,
  values: { email: string; password: string; terms?: boolean; privacy?: boolean; age?: boolean },
): Promise<void> {
  await page.goto('/sign-up');
  await page.locator('#signup-email').fill(values.email);
  await page.locator('#signup-password').fill(values.password);
  if (values.terms !== false) await page.locator('#signup-terms').check();
  if (values.privacy !== false) await page.locator('#signup-privacy').check();
  if (values.age !== false) await page.locator('#signup-age').check();
  await page.getByRole('button', { name: /Create my account|Créer mon compte/ }).click();
}

/** `fresh: false` keeps the current page (and its router state, e.g. the `from` of RequireAuth). */
async function submitSignIn(page: Page, email: string, fresh = true): Promise<void> {
  if (fresh) await page.goto('/sign-in');
  await page.locator('#signin-email').fill(email);
  await page.locator('#signin-password').fill(STRONG_PASSWORD);
  await page.locator('form button[type="submit"]').click();
}

// ------------------------------------------------------------------ US-001 sign-up

test.describe('[US-001] sign-up', () => {
  test.describe('browser fr-FR', () => {
    test.use({ locale: 'fr-FR' });
    test('[US-001] [FR-001] [FR-003] [FR-006] successful sign-up in French records language and consents', async ({
      page,
      backend,
    }) => {
      await fillSignUp(page, { email: 'claire@example.com', password: STRONG_PASSWORD });
      await expect(page).toHaveURL(/\/verify-email$/);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Vérifiez votre e-mail' }),
      ).toBeVisible();
      const [call] = backend.api('POST', '/v1/auth/sign-up');
      expect(call?.body).toMatchObject({
        email: 'claire@example.com',
        acceptTerms: true,
        acceptPrivacy: true,
        ageConfirmed: true,
        locale: 'fr',
      });
      expect(JSON.stringify(call?.body)).toContain('timeZone');
    });
  });

  test('[US-001] [FR-002] weak password is rejected and nothing is submitted', async ({
    page,
    backend,
  }) => {
    await fillSignUp(page, { email: 'claire@example.com', password: 'short1' });
    await expect(
      page
        .getByText('The password needs at least 12 characters, one letter and one digit.')
        .first(),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/sign-up/);
    expect(backend.api('POST', '/v1/auth/sign-up')).toHaveLength(0);
  });

  test('[US-001] [FR-003] Terms not ticked flags the Terms box', async ({ page, backend }) => {
    await fillSignUp(page, {
      email: 'claire@example.com',
      password: STRONG_PASSWORD,
      terms: false,
    });
    await expect(page.getByText('You must accept the Terms of Use.').first()).toBeVisible();
    expect(backend.api('POST', '/v1/auth/sign-up')).toHaveLength(0);
  });

  test('[US-001] [FR-003] age declaration missing flags the age box', async ({ page, backend }) => {
    await fillSignUp(page, { email: 'claire@example.com', password: STRONG_PASSWORD, age: false });
    await expect(
      page.getByText('You must be 15 or older to create an account.').first(),
    ).toBeVisible();
    expect(backend.api('POST', '/v1/auth/sign-up')).toHaveLength(0);
  });

  test('[US-001] [FR-001] invalid email format shows the message and submits nothing', async ({
    page,
    backend,
  }) => {
    await fillSignUp(page, { email: 'claire@', password: STRONG_PASSWORD });
    await expect(page.getByText('Enter a valid email address').first()).toBeVisible();
    expect(backend.api('POST', '/v1/auth/sign-up')).toHaveLength(0);
  });

  test('[US-001] [FR-005] existing and new e-mail get the same neutral outcome', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'marc@example.com' });
    const outcomes: string[] = [];
    for (const email of ['marc@example.com', 'new.person@example.com']) {
      await fillSignUp(page, { email, password: STRONG_PASSWORD });
      await expect(page).toHaveURL(/\/verify-email/);
      // The URL changes before the verify page renders (seen on Firefox): wait for the sign-up heading to go.
      await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Create an account');
      outcomes.push(
        `${await page.getByRole('heading', { level: 1 }).innerText()}|${await page.getByRole('alert').or(page.locator('.ui-alert')).first().innerText()}`,
      );
    }
    expect(outcomes[0]).toBe(outcomes[1]);
    expect(backend.users.size).toBe(2); // marc + one new account, no duplicate
  });

  test('[US-001] [FR-001] [FR-002] [FR-003] keyboard-only sign-up (no pointer)', async ({
    page,
    backend,
  }) => {
    await page.goto('/sign-up');
    await page.locator('#signup-email').focus();
    await page.keyboard.type('keys@example.com');
    await page.keyboard.press('Tab');
    await expect(page.locator('#signup-password')).toBeFocused();
    await page.keyboard.type(STRONG_PASSWORD);
    for (const id of ['#signup-terms', '#signup-privacy', '#signup-age']) {
      await page.locator(id).focus();
      await page.keyboard.press('Space');
      await expect(page.locator(id)).toBeChecked();
    }
    await page.locator('#signup-password').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/verify-email/);
    expect(backend.api('POST', '/v1/auth/sign-up')).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ US-002 verification

test.describe('[US-002] e-mail verification', () => {
  const code = (page: Page) => page.getByLabel(/Verification code|Code de vérification/);

  test('[US-002] [FR-004] verification succeeds and leads to sign-in', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'claire@example.com', confirmed: false });
    await page.goto('/verify-email?email=claire%40example.com');
    await code(page).fill(VALID_CODE);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page).toHaveURL(/\/sign-in\?verified=1/);
    await expect(
      page.getByText('Your email address is verified. Sign in to continue.'),
    ).toBeVisible();
    expect(backend.user('claire@example.com').confirmed).toBe(true);
  });

  test('[US-002] [FR-004] wrong code stays on the step with an error', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'claire@example.com', confirmed: false });
    await page.goto('/verify-email?email=claire%40example.com');
    await code(page).fill(WRONG_CODE);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByText('Incorrect code. Check the code and try again.')).toBeVisible();
    await expect(page).toHaveURL(/\/verify-email/);
  });

  test('[US-002] [FR-004] expired code shows the expiry and allows a new code', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'claire@example.com', confirmed: false });
    await page.goto('/verify-email?email=claire%40example.com');
    await code(page).fill(EXPIRED_CODE);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByText('This code has expired. Request a new one.')).toBeVisible();
    await page.getByRole('button', { name: 'Resend code' }).click();
    await expect(
      page.getByText('If a code can be sent, it will arrive in a few moments.'),
    ).toBeVisible();
  });

  test('[US-002] [FR-004] resend limit: the 6th request is refused with "try again later"', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'claire@example.com', confirmed: false });
    backend.resendLimitAfter = 1;
    await page.goto('/verify-email?email=claire%40example.com');
    const resend = page.getByRole('button', { name: 'Resend code' });
    await resend.click();
    await expect(
      page.getByText('If a code can be sent, it will arrive in a few moments.'),
    ).toBeVisible();
    await resend.click();
    await expect(page.getByText('Too many codes requested. Try again later.')).toBeVisible();
  });

  test('[US-002] [FR-004] unverified user signing in is sent to the verification step', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'claire@example.com', confirmed: false });
    await submitSignIn(page, 'claire@example.com');
    await expect(page).toHaveURL(/\/verify-email/);
    await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeVisible();
  });
});

// ------------------------------------------------------------------ US-003 sign-in

test.describe('[US-003] sign-in', () => {
  test('[US-003] [FR-007] successful sign-in lands on the dashboard', async ({ page, backend }) => {
    backend.addUser({ email: 'ada@example.com' });
    await submitSignIn(page, 'ada@example.com');
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole('heading', { level: 1, name: 'My space' })).toBeVisible();
    expect(backend.count('InitiateAuth')).toBe(1);
    expect(backend.count('RespondToAuthChallenge')).toBe(1);
  });

  test('[US-003] [FR-007] keyboard-only sign-in (no pointer)', async ({ page, backend }) => {
    backend.addUser({ email: 'ada@example.com' });
    await page.goto('/sign-in');
    await page.locator('#signin-email').focus();
    await page.keyboard.type('ada@example.com');
    await page.keyboard.press('Tab');
    await expect(page.locator('#signin-password')).toBeFocused();
    await page.keyboard.type(STRONG_PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app$/);
  });

  test('[US-003] [FR-008] wrong password and unknown e-mail show the same generic message', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com', rejectPassword: true });
    const message = 'Email or password incorrect.';
    await submitSignIn(page, 'ada@example.com');
    await expect(page.getByText(message)).toBeVisible();
    await submitSignIn(page, 'nobody@example.com');
    await expect(page.getByText(message)).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('[US-003] [FR-008] five failures lock the account even with the right password', async ({
    page,
    backend,
  }) => {
    const user = backend.addUser({ email: 'ada@example.com', rejectPassword: true });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await submitSignIn(page, 'ada@example.com');
      await expect(page.getByText('Email or password incorrect.')).toBeVisible();
    }
    user.rejectPassword = false;
    await submitSignIn(page, 'ada@example.com');
    await expect(page.getByText('Too many attempts. Try again in 15 minutes.')).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('[US-003] [FR-011] expired or revoked session sends the user back to sign-in with a notice', async ({
    page,
    backend,
  }) => {
    const user = backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    user.revoked = true; // refresh token no longer accepted
    backend.sessionUnauthorized = true; // access token rejected by the authorizer
    await page.reload();
    await expect(page).toHaveURL(/\/sign-in\?expired=1/);
    await expect(page.getByText('Your session has expired. Sign in again.')).toBeVisible();
  });

  test('[US-003] [FR-011] a protected route redirects a signed-out visitor to sign-in', async ({
    page,
  }) => {
    await page.goto('/app/settings/security');
    await expect(page).toHaveURL(/\/sign-in/);
  });
});

// ------------------------------------------------------------------ US-004 password reset

test.describe('[US-004] password reset', () => {
  test('[US-004] [FR-009] unknown e-mail gets the same confirmation as a known one', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com' });
    const texts: string[] = [];
    for (const email of ['ada@example.com', 'nobody@example.com']) {
      await page.goto('/forgot-password');
      await page.locator('#forgot-email').fill(email);
      await page.getByRole('button', { name: 'Send code' }).click();
      const sent = page.getByText(
        'If an account exists for this address, a code has just been sent.',
      );
      await expect(sent).toBeVisible();
      texts.push(await sent.innerText());
    }
    expect(texts[0]).toBe(texts[1]);
    expect(backend.count('ForgotPassword')).toBe(2);
  });

  test('[US-004] [FR-009] [FR-002] reset with a valid code changes the password and returns to sign-in', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com' });
    await page.goto('/reset-password');
    await page.locator('#reset-email').fill('ada@example.com');
    await page.locator('#reset-code').fill(VALID_CODE);
    await page.locator('#reset-password').fill('NewTruffe2027xyz');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    expect(backend.user('ada@example.com').password).toBe('NewTruffe2027xyz');
    expect(backend.user('ada@example.com').revoked).toBe(true); // other sessions ended
  });

  test('[US-004] [FR-009] after a reset the sign-in page confirms the password change', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com' });
    await page.goto('/reset-password');
    await page.locator('#reset-email').fill('ada@example.com');
    await page.locator('#reset-code').fill(VALID_CODE);
    await page.locator('#reset-password').fill('NewTruffe2027xyz');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('Password changed. Sign in with the new one.')).toBeVisible();
  });

  test('[US-004] [FR-009] expired reset code is refused and a new code can be requested', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com' });
    await page.goto('/reset-password');
    await page.locator('#reset-email').fill('ada@example.com');
    await page.locator('#reset-code').fill(EXPIRED_CODE);
    await page.locator('#reset-password').fill('NewTruffe2027xyz');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('This code has expired. Request a new one.').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Request a new code' })).toBeVisible();
    await expect(page).toHaveURL(/\/reset-password/);
  });

  test('[US-004] [FR-002] weak new password on reset is refused client side', async ({
    page,
    backend,
  }) => {
    await page.goto('/reset-password');
    await page.locator('#reset-email').fill('ada@example.com');
    await page.locator('#reset-code').fill(VALID_CODE);
    await page.locator('#reset-password').fill('short1');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(
      page
        .getByText('The password needs at least 12 characters, one letter and one digit.')
        .first(),
    ).toBeVisible();
    expect(backend.count('ConfirmForgotPassword')).toBe(0);
  });
});

// ------------------------------------------------------------------ US-005 account security

test.describe('[US-005] sessions and password', () => {
  test('[US-005] [FR-010] sign out of all devices ends the session everywhere', async ({
    page,
    backend,
  }) => {
    const user = backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    await page.goto('/app/settings/security');
    await page.getByRole('button', { name: 'Sign out of all devices' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign out of all devices?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Sign out everywhere' }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    expect(backend.api('POST', '/v1/me/sign-out-all')).toHaveLength(1);
    expect(user.revoked).toBe(true); // other devices cannot refresh any more
  });

  test('[US-005] [FR-010] the confirmation dialog closes with Escape and returns focus', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    await page.goto('/app/settings/security');
    const opener = page.getByRole('button', { name: 'Sign out of all devices' });
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(backend.api('POST', '/v1/me/sign-out-all')).toHaveLength(0);
  });

  test('[US-005] [FR-010] sign out of this device revokes the local session only', async ({
    page,
    backend,
  }) => {
    const user = backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    await page.goto('/app/settings/security');
    await page.getByRole('button', { name: 'Sign out of this device' }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect.poll(() => backend.count('RevokeToken')).toBe(1);
    expect(user.revoked).toBe(false);
  });

  test('[US-005] [FR-012] change password requires the right current password', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    await page.goto('/app/settings/security');
    await page.locator('#pw-current').fill('WrongCurrent2026');
    await page.locator('#pw-new').fill('NewTruffe2027xyz');
    await page.locator('#pw-confirm').fill('NewTruffe2027xyz');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('The current password is incorrect.').first()).toBeVisible();
    await page.locator('#pw-current').fill(STRONG_PASSWORD);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(
      page.getByText('Password changed. A security email has been sent to you.'),
    ).toBeVisible();
    expect(backend.user('ada@example.com').password).toBe('NewTruffe2027xyz');
  });

  test('[US-005] [FR-012] [FR-002] mismatching confirmation is refused before any request', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    await page.goto('/app/settings/security');
    await page.locator('#pw-current').fill(STRONG_PASSWORD);
    await page.locator('#pw-new').fill('NewTruffe2027xyz');
    await page.locator('#pw-confirm').fill('Different2027xyz');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('The passwords do not match.').first()).toBeVisible();
    expect(backend.api('POST', '/v1/me/password')).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ US-006 MFA

async function signInWithMfa(page: Page, email: string, code: string, fresh = true): Promise<void> {
  await submitSignIn(page, email, fresh);
  await expect(page).toHaveURL(/\/sign-in\/mfa/);
  await page.locator('#mfa-code').fill(code);
  await page.getByRole('button', { name: /^(Confirm|Valider)$/ }).click();
}

test.describe('[US-006] two-factor authentication', () => {
  test('[US-006] [FR-013] enable MFA then the next sign-in asks for a code', async ({
    page,
    backend,
  }) => {
    const user = backend.addUser({ email: 'ada@example.com' });
    await signInViaUi(page, 'ada@example.com');
    await page.goto('/app/settings/security');
    await page.getByLabel('Enter your password to start.').fill(user.password);
    await page.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(
      page.getByRole('img', { name: 'QR code to scan with your authenticator app' }),
    ).toBeVisible();
    await expect(page.getByText(TOTP_SECRET)).toBeVisible();
    await page.getByLabel('Authenticator app code').fill(WRONG_CODE);
    await page.getByRole('button', { name: 'Verify and enable' }).click();
    await expect(page.getByText('Incorrect code. Try again with the current code.')).toBeVisible();
    await page.getByLabel('Authenticator app code').fill(VALID_CODE);
    await page.getByRole('button', { name: 'Verify and enable' }).click();
    // The setup form is replaced by the "Disable" control once the session says MFA is on.
    await expect(page.getByText('Enabled', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Disable', exact: true })).toBeVisible();
    expect(user.mfaEnabled).toBe(true);
    expect(backend.api('POST', '/v1/me/mfa/enable')).toHaveLength(2);
    await page.getByRole('button', { name: 'Sign out of this device' }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    // Same page, no reload: Firefox/WebKit drop the router state of `from` on a fresh goto.
    await signInWithMfa(page, 'ada@example.com', VALID_CODE, false);
    // Back to the page the user was on (returnTo kept through the MFA step).
    await expect(page).toHaveURL(/\/app\/settings\/security$/);
  });

  test('[US-006] [FR-013] a wrong code at sign-in refuses access', async ({ page, backend }) => {
    backend.addUser({ email: 'ada@example.com', mfaEnabled: true });
    await signInWithMfa(page, 'ada@example.com', WRONG_CODE);
    await expect(page.getByText('Incorrect code. Check the code and try again.')).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in\/mfa/);
    await page.goto('/app');
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('[US-006] [FR-013] a wrong code can be retried and the right one signs in', async ({
    page,
    backend,
  }) => {
    backend.addUser({ email: 'ada@example.com', mfaEnabled: true });
    await signInWithMfa(page, 'ada@example.com', WRONG_CODE);
    await expect(page.getByText('Incorrect code. Check the code and try again.')).toBeVisible();
    await page.locator('#mfa-code').fill(VALID_CODE);
    await page.getByRole('button', { name: /^(Confirm|Valider)$/ }).click();
    await expect(page).toHaveURL(/\/app$/);
  });

  test('[US-006] [FR-015] disable MFA with password and valid code', async ({ page, backend }) => {
    const user = backend.addUser({ email: 'ada@example.com', mfaEnabled: true });
    await signInWithMfa(page, 'ada@example.com', VALID_CODE);
    // Let the challenge answer finish: navigating away would abort it and leave a signed-out page.
    await page.waitForURL('**/app');
    await page.goto('/app/settings/security');
    await expect(page.getByText('Enabled', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Disable', exact: true }).click();
    const form = page.getByRole('form', { name: 'Disable two-factor authentication' });
    await form.locator('input[type="password"]').fill(STRONG_PASSWORD);
    await form.locator('input[inputmode="numeric"]').fill(VALID_CODE);
    await form.getByRole('button', { name: 'Disable authentication' }).click();
    await expect(page.getByText('Disabled', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();
    expect(user.mfaEnabled).toBe(false);
  });

  test('[US-006] [FR-015] disabling without a valid code is refused and MFA stays enabled', async ({
    page,
    backend,
  }) => {
    const user = backend.addUser({ email: 'ada@example.com', mfaEnabled: true });
    await signInWithMfa(page, 'ada@example.com', VALID_CODE);
    // Let the challenge answer finish: navigating away would abort it and leave a signed-out page.
    await page.waitForURL('**/app');
    await page.goto('/app/settings/security');
    await page.getByRole('button', { name: 'Disable', exact: true }).click();
    const form = page.getByRole('form', { name: 'Disable two-factor authentication' });
    await form.locator('input[type="password"]').fill(STRONG_PASSWORD);
    await form.getByRole('button', { name: 'Disable authentication' }).click();
    await expect(page.getByText('Enter the 6-digit code.').first()).toBeVisible();
    expect(backend.api('POST', '/v1/me/mfa/disable')).toHaveLength(0);
    await form.locator('input[inputmode="numeric"]').fill(WRONG_CODE);
    await form.getByRole('button', { name: 'Disable authentication' }).click();
    await expect(page.getByText('Email or password incorrect.')).toBeVisible();
    expect(user.mfaEnabled).toBe(true);
  });
});

// ------------------------------------------------------------------ accessibility and reflow

interface Screen {
  name: string;
  path: string;
  signedIn: boolean;
  mfa?: boolean;
}

const SCREENS: Screen[] = [
  { name: 'sign-up', path: '/sign-up', signedIn: false },
  { name: 'verify-email', path: '/verify-email?email=claire%40example.com', signedIn: false },
  { name: 'sign-in', path: '/sign-in', signedIn: false },
  { name: 'sign-in/mfa', path: '/sign-in/mfa', signedIn: false },
  { name: 'forgot-password', path: '/forgot-password', signedIn: false },
  { name: 'reset-password', path: '/reset-password', signedIn: false },
  { name: 'app', path: '/app', signedIn: true },
  { name: 'settings/security (MFA off)', path: '/app/settings/security', signedIn: true },
  { name: 'settings/security (MFA on)', path: '/app/settings/security', signedIn: true, mfa: true },
];

async function openScreen(page: Page, backend: MockBackend, screen: Screen) {
  if (screen.signedIn) {
    backend.addUser({ email: 'ada@example.com', mfaEnabled: screen.mfa === true });
    if (screen.mfa) {
      await signInWithMfa(page, 'ada@example.com', VALID_CODE);
      await page.waitForURL('**/app');
    } else {
      await signInViaUi(page, 'ada@example.com');
    }
  }
  await page.goto(screen.path);
  await expect(page.locator('main h1')).toBeVisible();
  if (screen.path.includes('settings')) {
    await expect(
      page.getByText(screen.mfa ? 'Enabled' : 'Disabled', { exact: true }),
    ).toBeVisible();
  }
}

for (const lang of ['fr', 'en'] as const) {
  for (const screen of SCREENS) {
    test(`[NFR-022] [NFR-024] [FR-037] axe: ${screen.name} has 0 WCAG 2.1 A/AA violations [${lang}]`, async ({
      page,
      backend,
    }) => {
      await setLang(page, lang);
      await openScreen(page, backend, screen);
      await expectNoAxeViolations(page);
    });
  }
}

test('[NFR-022] axe: sign-up with validation errors displayed has 0 violations', async ({
  page,
}) => {
  await page.goto('/sign-up');
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page.getByText('You must accept the Terms of Use.').first()).toBeVisible();
  await expectNoAxeViolations(page);
});

test('[NFR-022] axe: sign-in with the generic error displayed has 0 violations', async ({
  page,
  backend,
}) => {
  backend.addUser({ email: 'ada@example.com', rejectPassword: true });
  await submitSignIn(page, 'ada@example.com');
  await expect(page.getByText('Email or password incorrect.')).toBeVisible();
  await expectNoAxeViolations(page);
});

test('[NFR-022] axe: sign-out-all dialog open has 0 violations', async ({ page, backend }) => {
  backend.addUser({ email: 'ada@example.com' });
  await signInViaUi(page, 'ada@example.com');
  await page.goto('/app/settings/security');
  await page.getByRole('button', { name: 'Sign out of all devices' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectNoAxeViolations(page);
});

for (const width of [320, 360]) {
  for (const screen of SCREENS) {
    test(`[FR-037] [NFR-024] ${width} px: ${screen.name} has no horizontal scroll`, async ({
      page,
      backend,
    }) => {
      await page.setViewportSize({ width, height: 640 });
      await openScreen(page, backend, screen);
      await expectNoHorizontalScroll(page);
    });
  }
}
