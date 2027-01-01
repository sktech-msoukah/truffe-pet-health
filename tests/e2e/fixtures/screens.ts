// Shared helpers of the 002 e2e specs [NFR-022] [NFR-024]: axe on the settled page, the 320 px
// reflow check (SC-008) and the signed-in setup (language, mock users, 002 API overlay).
import type { Page } from '@playwright/test';
import { installAccountApi, type AccountApi } from './account-api.ts';
import { installContactsApi } from './contacts-api.ts';
import { installDashboardApi } from './dashboard-api.ts';
import { installDocumentsApi } from './documents-api.ts';
import { installHealthApi } from './health-api.ts';
import { installImportsApi } from './imports-api.ts';
import { installReportsApi } from './reports-api.ts';
import { installTravelApi } from './travel-api.ts';
import {
  analyzeAxe,
  expect,
  signInViaUi,
  type Lang,
  type MockBackend,
  type MockUser,
} from './mock-cognito.ts';

/** 0 axe violations (WCAG 2.1 A/AA). `pageStaysInUse` skips Firefox, where axe can crash the page. */
export async function expectNoAxeViolations(
  page: Page,
  options: { pageStaysInUse?: boolean } = {},
): Promise<void> {
  const results = await analyzeAxe(page, options);
  expect(
    results.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.map((n) => n.target.join(' ')),
    })),
  ).toEqual([]);
}

/** No horizontal scroll: WCAG 1.4.10 reflow at 320 px (trivially true at 1280 px). */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

export async function setLang(page: Page, lang: Lang): Promise<void> {
  await page.addInitScript((value) => window.localStorage.setItem('truffe.lang', value), lang);
}

export interface SignedIn {
  api: AccountApi;
  user: MockUser;
}

/**
 * Creates the user, installs the 002 overlay and signs in through the real UI (waits for `**\/app`
 * before anything else navigates). Staff users sign in without MFA (the mock would otherwise ask
 * for a TOTP code) and get `mfaEnabled` switched on afterwards, for the next page load.
 */
export async function signInAs(
  page: Page,
  backend: MockBackend,
  partial: Partial<MockUser> & { email?: string } = {},
  lang: Lang = 'en',
): Promise<SignedIn> {
  await setLang(page, lang);
  const { mfaEnabled, ...rest } = partial;
  const user = backend.addUser({ email: 'ada@example.com', language: lang, ...rest });
  const api = await installAccountApi(page, backend);
  // 005: default (empty) dashboard and health answers, so older specs landing on /app or a pet keep working.
  await installDashboardApi(page);
  await installHealthApi(page);
  // 006: empty vault and no contacts by default.
  await installDocumentsApi(page);
  await installContactsApi(page);
  // 007: no import by default (list empty, every id unknown); the dashboard answers no pending import.
  await installImportsApi(page);
  // 010: coverage available, no trip (list empty), so the dashboard and calendar trip layers stay empty.
  await installTravelApi(page);
  // 011: health summary PDF answers a minimal valid PDF.
  await installReportsApi(page);
  await signInViaUi(page, user.email);
  if (mfaEnabled !== undefined) user.mfaEnabled = mfaEnabled;
  return { api, user };
}
