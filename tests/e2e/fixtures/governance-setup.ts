// Shared data of the 008 behaviour specs [US-067] [US-072] [FR-196] [FR-212] (T031): a signed-in staff member with the
// opt-in AI configuration and feedback inbox mocks, plus helpers for keyboard-only paths. Synthetic data only.
import type { Locator, Page } from '@playwright/test';
import { sampleAdminUser } from './account-api.ts';
import type { Lang, MockBackend } from './mock-cognito.ts';
import { signInAs } from './screens.ts';

export const STAFF_USER = sampleAdminUser();
export const FID = '01JFFFFFFFFFFFFFFFFFFFFF01';
export const FID2 = '01JFFFFFFFFFFFFFFFFFFFFF02';
export const FID3 = '01JFFFFFFFFFFFFFFFFFFFFF03';
export const NOVA = 'eu.amazon.nova-2-lite-v1:0';
export const OTHER = 'eu.example.other-v1:0';
export const UNAPPROVED = 'eu.example.unapproved-v1:0';

const SETTINGS = { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 };

/** `AiConfigView` with two approved models and one that is not approved. */
export function aiConfigView(): Record<string, unknown> {
  return {
    version: 3,
    processor: { displayName: 'Amazon Bedrock', region: 'eu' },
    activeModelId: NOVA,
    effectiveModelId: NOVA,
    monthlyImportQuota: 20,
    spendCapUsd: 10,
    fileLimits: { maxFiles: 10, maxPages: 30 },
    models: [
      {
        modelId: NOVA,
        label: 'Nova 2 Lite',
        pricesUsdPer1M: { input: 0.3, output: 2.5 },
        approval: { reportRef: 'BENCH-2026-11', passedOn: '2026-11-20', synthetic: false },
        active: true,
        isDeployDefault: true,
        settings: SETTINGS,
      },
      {
        modelId: OTHER,
        label: 'Other approved model',
        pricesUsdPer1M: { input: 1, output: 5 },
        approval: { reportRef: 'BENCH-2026-12', passedOn: '2026-12-02', synthetic: false },
        active: false,
        settings: SETTINGS,
      },
      {
        modelId: UNAPPROVED,
        label: 'Unapproved model',
        pricesUsdPer1M: { input: 2, output: 8 },
        approval: null,
        active: false,
        settings: SETTINGS,
      },
    ],
    bounds: { spendCapMaxUsd: 200 },
    spend: { month: '2026-12', spentUsd: 2, percentOfCap: 20, aiPaused: false },
    history: [
      {
        changedAt: '2026-12-01T10:00:00Z',
        by: STAFF_USER.userId,
        fromVersion: 2,
        toVersion: 3,
        changed: ['spendCapUsd', 'monthlyImportQuota'],
        reason: 'Raise the cap for the pilot month',
      },
    ],
  };
}

/** `FeedbackDetail` of an open report with an import reference and an active page permission. */
export function feedbackItem(
  id: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    userId: STAFF_USER.userId,
    feedbackId: id,
    category: 'extraction_problem',
    status: 'open',
    createdAt: '2026-12-20T10:00:00Z',
    text: 'The batch number was misread on the second page of the vaccination booklet',
    importRef: {
      importId: '01JBBBBBBBBBBBBBBBBBBBBB01',
      proposalId: '01JCCCCCCCCCCCCCCCCCCCCC01',
      field: 'batch',
      page: 2,
    },
    pagePermission: { state: 'active', until: '2026-12-30T10:00:00Z' },
    canResolve: true,
    canViewPage: true,
    version: 1,
    ...extra,
  };
}

/** Three items: a report with a page, a rule error and a plain idea. */
export function feedbackItems(): Record<string, unknown>[] {
  return [
    feedbackItem(FID),
    feedbackItem(FID2, {
      category: 'rule_error',
      text: 'The rabies booster interval looks wrong for puppies',
      importRef: undefined,
      pagePermission: { state: 'none' },
    }),
    feedbackItem(FID3, {
      category: 'idea',
      text: 'An idea about the calendar',
      importRef: undefined,
      pagePermission: { state: 'none' },
    }),
  ];
}

/** Signs a staff member in with both 008 opt-ins filled (AI configuration and feedback inbox). */
export async function staffWith(
  page: Page,
  backend: MockBackend,
  staffRoles: ('admin' | 'support' | 'rules-editor')[],
  lang: Lang = 'en',
): ReturnType<typeof signInAs> {
  const session = await signInAs(
    page,
    backend,
    { email: 'staff@example.com', staffRoles, mfaEnabled: true },
    lang,
  );
  session.api.aiConfig = aiConfigView();
  session.api.feedback = feedbackItems();
  return session;
}

/** Presses Tab until `target` has the focus (at most `max` presses). */
export async function tabTo(page: Page, target: Locator, max = 60): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Tab never reached the expected control');
}
