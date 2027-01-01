// Visual and accessibility pass of the 008 screens [NFR-022] [NFR-024] [US-050] [US-067] [US-072] [FR-148] [FR-149]
// [FR-211] [FR-212] (T029): allowance banners (dashboard, wizard, disabled entry points), feedback dialog and entry,
// report dialog in the review, AI configuration page, inbox, detail and page view. At 320 px (project mobile-320, FR
// and EN) and 768, 1,024 and 1,280 px (project chromium): no horizontal scroll (reflow), 0 axe violations, targets of
// at least 44 px, text that is never colour only, reduced motion, and the CLS of the dashboard banner. Screenshots are
// written to docs/quality/008-ai-governance-feedback/visual/ when E2E_SHOTS=1. Network mocked; synthetic data only.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { sampleAdminUser } from './fixtures/account-api.ts';
import { CLS_BUDGET, observeLayoutShift, readLayoutShift } from './fixtures/cls.ts';
import { iid } from './fixtures/imports-api.ts';
import { IMPORT_N, setupImports, setupReview } from './fixtures/imports-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { makePng } from './fixtures/pets-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './fixtures/screens.ts';

const SHOTS_DIR = path.resolve('docs/quality/008-ai-governance-feedback/visual');
const SHOTS = process.env.E2E_SHOTS === '1';

const isPhone = (info: TestInfo): boolean => info.project.name === 'mobile-320';
const widthsOf = (info: TestInfo): number[] => (isPhone(info) ? [320] : [768, 1024, 1280]);
const langsOf = (info: TestInfo): Lang[] => (isPhone(info) ? ['en', 'fr'] : ['en']);

/** Interactive controls of `scope` that are smaller than 44 x 44 CSS px (a checkbox or radio counts with its label). */
async function smallTargets(scope: Locator): Promise<string[]> {
  return scope.evaluate(async (root) => {
    // A dialog opens with a short scale-in (0.97 → 1): measure once it has finished, not mid-animation.
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
    const out: string[] = [];
    const nodes = root.querySelectorAll<HTMLElement>(
      'button, a[href], select, textarea, input:not([type=hidden]), [role=button], [role=tab], summary',
    );
    for (const el of Array.from(nodes)) {
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      let box = el.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      // Visually hidden inputs (file picker, 1 px) are reached through their visible control.
      if (box.width <= 1 && box.height <= 1) continue;
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        const label = el.closest('.ui-check__row, label');
        if (label) box = label.getBoundingClientRect();
        else {
          // The margin of the control is part of its hit area (the shared 44 px pattern).
          const mv = parseFloat(style.marginTop) + parseFloat(style.marginBottom);
          const mh = parseFloat(style.marginLeft) + parseFloat(style.marginRight);
          box = new DOMRect(box.x, box.y, box.width + mh, box.height + mv);
        }
      }
      // Inline links inside a sentence are exempt (WCAG 2.5.8 inline exception).
      if (el instanceof HTMLAnchorElement && el.closest('p, li')?.textContent !== el.textContent) {
        if (style.display === 'inline') continue;
      }
      if (box.width < 43.5 || box.height < 43.5) {
        out.push(
          `${el.tagName.toLowerCase()}[${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}] ${Math.round(box.width)}x${Math.round(box.height)}`,
        );
      }
    }
    return out;
  });
}

/** No animation or transition longer than 0.01 s survives `prefers-reduced-motion: reduce`. */
async function expectReducedMotion(page: Page): Promise<void> {
  const moving = await page.evaluate(() => {
    const ms = (value: string): number =>
      Math.max(
        ...value.split(',').map((v) => parseFloat(v) * (v.trim().endsWith('ms') ? 1 : 1000)),
      );
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const s = getComputedStyle(el);
      if (s.animationName !== 'none' && ms(s.animationDuration) > 10)
        out.push(`${el.tagName} animation`);
      if (ms(s.transitionDuration) > 10) out.push(`${el.tagName}.${el.className} transition`);
    }
    return out.slice(0, 10);
  });
  expect(moving).toEqual([]);
}

/** The whole audit of one settled screen at the current viewport. */
async function audit(
  page: Page,
  name: string,
  options: { scope?: Locator; reduced?: boolean } = {},
): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
  expect(await smallTargets(options.scope ?? page.locator('body')), `${name} @${width}`).toEqual(
    [],
  );
  if (options.reduced) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expectReducedMotion(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
  if (SHOTS && test.info().project.name !== 'firefox') {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({
      path: path.join(SHOTS_DIR, `${name}-${String(width)}.png`),
      fullPage: false,
    });
  }
}

async function atEachWidth(
  page: Page,
  info: TestInfo,
  body: (width: number) => Promise<void>,
): Promise<void> {
  for (const width of widthsOf(info)) {
    await page.setViewportSize({ width, height: width < 700 ? 700 : 900 });
    await body(width);
  }
}

/** Opens the "Menu" button on a collapsed navigation (below 48 rem). */
async function openMenu(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Menu', exact: true });
  if (await toggle.isVisible()) {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  }
}

const SPENT = { reason: 'spend_cap' } as const;

test.describe('[US-050] [US-067] [FR-148] [FR-149] [NFR-022] [NFR-024] allowance banners', () => {
  for (const lang of ['en', 'fr'] as const) {
    test(`allowance states on the wizard and the dashboard (${lang})`, async ({
      page,
      backend,
    }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      // Four states at three widths: WebKit needs more than 60 s.
      test.slow();
      const s = await setupImports(page, backend, lang);
      const t = (key: string, p?: Record<string, string | number>): string =>
        tr(lang, 'imports', key, p);
      const states: Record<string, Record<string, unknown>> = {
        remaining: { remaining: 2, used: 18 },
        exhausted: { remaining: 0, used: 20 },
        'paused-until': {
          aiPaused: true,
          pause: { ...SPENT, resumesOn: '2027-01-01' },
        },
        paused: { aiPaused: true, pause: SPENT },
      };
      for (const [name, patch] of Object.entries(states)) {
        s.imports.governance.allowance = { ...s.imports.governance.allowance, ...patch };
        await atEachWidth(page, info, async () => {
          await page.goto('/app/imports/new');
          await expect(
            page.getByRole('heading', { level: 1, name: t('wizard.title') }),
          ).toBeVisible();
          const banner = page.getByRole('status', { name: t('allowance.label') });
          await expect(banner).toBeVisible();
          // Text, not colour only: the banner states its situation in words.
          await expect(banner).not.toHaveText('');
          await audit(page, `allowance-${name}-wizard-${lang}`, { reduced: true });
        });
      }
    });
  }

  test('the banner reserves its height: CLS of the dashboard stays within budget while the allowance loads', async ({
    page,
    backend,
  }, info) => {
    test.skip(isPhone(info) === false && info.project.name !== 'chromium', 'chromium engines only');
    const s = await setupImports(page, backend, 'en');
    s.imports.governance.allowance = {
      ...s.imports.governance.allowance,
      remaining: 0,
      used: 20,
    };
    await page.route(/\/v1\/me\/import-allowance/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await route.fallback();
    });
    await observeLayoutShift(page);
    await atEachWidth(page, info, async (width) => {
      await page.goto('/app');
      // The shell header changes height once the session resolves (signed-out to signed-in navigation wraps on
      // two rows at 768 px): that shift belongs to the shell (001), not to the banner. The score is reset once
      // the shell settled; the allowance answer is held back (2 s) so the banner shift is still measured.
      await expect(page.getByRole('button', { name: /^(Sign out|Menu)$/ }).first()).toBeAttached();
      await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
      await page.evaluate(() => {
        (window as unknown as { __cls: number }).__cls = 0;
      });
      await expect(
        page.getByRole('status', { name: tr('en', 'imports', 'allowance.label') }),
      ).toContainText(/./, { timeout: 15_000 });
      const cls = await readLayoutShift(page);
      expect(cls, `CLS @${String(width)}`).toBeLessThanOrEqual(CLS_BUDGET);
      await audit(page, 'allowance-dashboard');
    });
  });

  test('entry points are disabled with their reason in words while imports are blocked', async ({
    page,
    backend,
  }, info) => {
    const s = await setupImports(page, backend, 'en');
    s.imports.governance.allowance = {
      ...s.imports.governance.allowance,
      remaining: 0,
      used: 20,
    };
    await atEachWidth(page, info, async () => {
      await page.goto('/app');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const disabled = page.locator('.imports-entry--disabled');
      await expect(disabled.first()).toBeVisible();
      await expect(disabled.first().locator('.imports-entry__reason')).not.toHaveText('');
      await audit(page, 'allowance-entry-disabled');
    });
  });
});

test.describe('[US-072] [FR-211] [NFR-022] [NFR-024] feedback dialog and report dialog', () => {
  for (const lang of ['en', 'fr'] as const) {
    test(`feedback dialog: empty, over the limit, thanks (${lang})`, async ({
      page,
      backend,
    }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      // Several axe audits at three widths: WebKit needs 65 to 100 s (measured alone, --workers=1).
      test.slow();
      await signInAs(page, backend, {}, lang);
      const t = (key: string, p?: Record<string, string | number>): string =>
        tr(lang, 'feedback', key, p);
      await atEachWidth(page, info, async () => {
        await page.goto('/app');
        await openMenu(page);
        await page
          .getByRole('button', { name: t('entry.label') })
          .first()
          .click();
        const dialog = page.getByRole('dialog', { name: t('dialog.title') });
        await expect(dialog).toBeVisible();
        await audit(page, `feedback-dialog-${lang}`, { scope: dialog, reduced: true });
        // Submitting empty shows the errors as text.
        await dialog.getByRole('button', { name: t('dialog.submit') }).click();
        await expect(dialog.getByRole('alert').first()).toBeVisible();
        await audit(page, `feedback-dialog-errors-${lang}`, { scope: dialog });
        // Over the limit: the counter and the limit message are text.
        await dialog.getByRole('radio').first().check({ force: true });
        await dialog.getByRole('textbox').fill('x'.repeat(2001));
        await expect(dialog.getByRole('alert').filter({ hasText: /2,000|2\s?000/ })).toBeVisible();
        await audit(page, `feedback-dialog-over-${lang}`, { scope: dialog });
        await dialog.getByRole('textbox').fill('A short remark');
        await dialog.getByRole('button', { name: t('dialog.submit') }).click();
        await expect(dialog.getByRole('status')).toBeVisible();
        await audit(page, `feedback-dialog-thanks-${lang}`, { scope: dialog });
        await dialog.getByRole('button', { name: t('thanks.close') }).click();
        await expect(dialog).toBeHidden();
      });
    });
  }

  test('report a problem dialog in the review', async ({ page, backend }, info) => {
    await setupReview(page, backend, 'en');
    const t = (key: string, p?: Record<string, string | number>): string =>
      tr('en', 'feedback', key, p);
    await atEachWidth(page, info, async (width) => {
      await page.goto(`/app/imports/${iid(IMPORT_N)}/review`);
      await expect(
        page.getByRole('article', { name: /Rabies vaccination, 2025-03-01/ }),
      ).toBeVisible();
      if (width < 1024)
        await page.getByRole('tab', { name: tr('en', 'imports', 'review.tabProposals') }).click();
      await page
        .getByRole('article', { name: /Rabies vaccination, 2025-03-01/ })
        .getByRole('button', { name: /Report a problem/ })
        .first()
        .click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await audit(page, 'report-dialog', { scope: dialog, reduced: true });
      await expect(dialog.getByRole('checkbox')).not.toBeChecked();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });
    void t;
  });
});

const STAFF_USER = sampleAdminUser();
const FID = '01JFFFFFFFFFFFFFFFFFFFFF01';
const FID2 = '01JFFFFFFFFFFFFFFFFFFFFF02';
const NOVA = 'eu.amazon.nova-2-lite-v1:0';

function aiConfigView(): Record<string, unknown> {
  const settings = { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 };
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
        settings,
      },
      {
        modelId: 'eu.example.other-v1:0',
        label: 'Other model with a rather long display label to test wrapping',
        pricesUsdPer1M: { input: 1, output: 5 },
        approval: null,
        active: false,
        settings,
      },
    ],
    bounds: { spendCapMaxUsd: 200 },
    spend: { month: '2026-12', spentUsd: 8.5, percentOfCap: 85, aiPaused: false },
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

function feedbackItem(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    userId: STAFF_USER.userId,
    feedbackId: id,
    category: 'extraction_problem',
    status: 'open',
    createdAt: '2026-12-20T10:00:00Z',
    text: 'The batch number was misread on the second page of the vaccination booklet, and a very_long_unbroken_token_to_check_wrapping_behaviour_at_three_hundred_twenty_pixels',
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

async function staff(
  page: Page,
  backend: Parameters<typeof signInAs>[1],
  lang: Lang,
): ReturnType<typeof signInAs> {
  const session = await signInAs(
    page,
    backend,
    { email: 'staff@example.com', staffRoles: ['support', 'admin'], mfaEnabled: true },
    lang,
  );
  session.api.aiConfig = aiConfigView();
  session.api.feedback = [
    feedbackItem(FID),
    feedbackItem(FID2, { category: 'other', importRef: undefined }),
  ];
  return session;
}

test.describe('[US-067] [FR-196] [NFR-022] [NFR-024] back office AI configuration', () => {
  for (const lang of ['en', 'fr'] as const) {
    test(`AI configuration page (${lang})`, async ({ page, backend }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      await staff(page, backend, lang);
      await atEachWidth(page, info, async () => {
        await page.goto('/admin/ai');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.getByText('Nova 2 Lite').first()).toBeVisible();
        await audit(page, `admin-ai-${lang}`, { reduced: true });
      });
    });
  }
});

test.describe('[US-072] [FR-212] [NFR-022] [NFR-024] back office feedback inbox', () => {
  for (const lang of ['en', 'fr'] as const) {
    test(`inbox, detail and page view (${lang})`, async ({ page, backend }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      // Several axe audits at three widths: WebKit needs 65 to 100 s (measured alone, --workers=1).
      test.slow();
      const s = await staff(page, backend, lang);
      const png = makePng();
      await page.route(
        /^https:\/\/truffe-e2e-feedback[^/]*\.s3\.[^/]+\.amazonaws\.com\//,
        (route) => route.fulfill({ status: 200, contentType: 'image/png', body: png }),
      );
      await page.route(/\/v1\/admin\/feedback\/[^/]+\/[^/]+\/page$/, (route) =>
        route.fulfill({
          status: 200,
          headers: {
            'access-control-allow-origin': route.request().headers().origin ?? '*',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            url: 'https://truffe-e2e-feedback.s3.eu-west-1.amazonaws.com/page-1.png?sig=a',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        }),
      );
      void s;
      await atEachWidth(page, info, async () => {
        await page.goto('/admin/feedback');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(
          page
            .getByRole('link')
            .filter({ hasText: /misread/ })
            .first(),
        ).toBeVisible();
        await audit(page, `admin-inbox-${lang}`, { reduced: true });

        await page.goto(`/admin/feedback/${STAFF_USER.userId}/${FID}`);
        await expect(page.getByText(/misread/).first()).toBeVisible();
        await audit(page, `admin-detail-${lang}`);

        const view = page.getByRole('button', { name: tr(lang, 'feedback', 'page.view') });
        await view.click();
        const frame = page.locator('.admin-fb__frame');
        await expect(frame).toBeVisible();
        await expect(frame.getByRole('img')).toBeVisible();
        await audit(page, `admin-page-view-${lang}`);
      });
    });
  }
});
