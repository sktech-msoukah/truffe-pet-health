// Privacy by default [FR-030] [NFR-021] [NFR-033] [US-012]: no third-party request, no cookie and
// no consent banner anywhere, signed out or signed in. Every request origin is the app, the API or
// Cognito; `context.cookies()` stays empty; no dialog or banner asks for tracking consent.
import type { Page } from '@playwright/test';
import { API_ORIGIN, COGNITO_ORIGIN, expect, test } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, setLang, signInAs } from './fixtures/screens.ts';

function collectOrigins(page: Page): Set<string> {
  const origins = new Set<string>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    // data: / blob: / about: never leave the browser.
    if (/^https?:$/.test(url.protocol)) origins.add(url.origin);
  });
  return origins;
}

async function expectNoConsentBanner(page: Page): Promise<void> {
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  // Text is not checked: the privacy policy itself talks about cookies.
  await expect(page.getByRole('region', { name: /cookie|consent|tracking/i })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /accept (all )?cookies|tout accepter/i }),
  ).toHaveCount(0);
}

test('[FR-030] [NFR-021] signed out: only the app origin, no cookie, no consent banner', async ({
  page,
  baseURL,
}) => {
  const origins = collectOrigins(page);
  await setLang(page, 'en');
  for (const path of ['/', '/sign-in', '/sign-up', '/legal/terms', '/legal/privacy']) {
    await page.goto(path);
    await expect(page.locator('main h1')).toBeVisible();
    await expectNoConsentBanner(page);
  }
  await expectNoAxeViolations(page);
  expect([...origins]).toEqual([new URL(baseURL ?? '').origin]);
  expect(await page.context().cookies()).toEqual([]);
});

test('[FR-030] [NFR-021] [NFR-033] signed in: origins limited to the app, the API and Cognito', async ({
  page,
  backend,
  baseURL,
}) => {
  const origins = collectOrigins(page);
  await signInAs(page, backend);
  for (const path of [
    '/app',
    '/app/settings',
    '/app/settings/profile',
    '/app/settings/notifications',
    '/app/settings/security',
    '/app/settings/privacy',
  ]) {
    await page.goto(path);
    await expect(page.locator('main h1')).toBeVisible();
    await expectNoConsentBanner(page);
  }
  const allowed = new Set([new URL(baseURL ?? '').origin, API_ORIGIN, COGNITO_ORIGIN]);
  expect([...origins].filter((origin) => !allowed.has(origin))).toEqual([]);
  expect(origins.has(API_ORIGIN)).toBe(true);
  expect(await page.context().cookies()).toEqual([]);
});
