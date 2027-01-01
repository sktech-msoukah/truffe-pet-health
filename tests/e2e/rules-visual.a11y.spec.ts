// Visual and accessibility pass of the 009 screens [NFR-022] [NFR-024] [US-051] [US-055] [US-068] [US-069] (T039):
// rabies panel (5 statuses, long explanation), dashboard card, public rules page, back office overview, version view,
// draft editor, run results (with engine_incompatible), publish and verify dialogs. At 320 px (mobile-320, FR and EN)
// and 768, 1,024 and 1,280 px (chromium): no horizontal scroll, 0 axe violations, targets of at least 44 px, reduced
// motion, CLS of the card and the panel. Screenshots go to docs/quality/009-rabies-rules-engine/visual/ when
// E2E_SHOTS=1. Network mocked; synthetic data only.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { CLS_BUDGET, observeLayoutShift, readLayoutShift } from './fixtures/cls.ts';
import { addPets, signInWithHealth } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import {
  DRAFT_VERSION,
  OFFICIAL_URL,
  RULES_USED,
  VAX,
  failingRun,
  mockRabies,
  publicRules,
  rabiesStatus,
  rulesStaff,
} from './fixtures/rules-setup.ts';
import { API_ORIGIN } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, setLang } from './fixtures/screens.ts';

const SHOTS_DIR = path.resolve('docs/quality/009-rabies-rules-engine/visual');
const SHOTS = process.env.E2E_SHOTS === '1';

const isPhone = (info: TestInfo): boolean => info.project.name === 'mobile-320';
const widthsOf = (info: TestInfo): number[] => (isPhone(info) ? [320] : [768, 1024, 1280]);
const langsOf = (info: TestInfo): Lang[] => (isPhone(info) ? ['en', 'fr'] : ['en']);

/** Interactive controls of `scope` smaller than 44 x 44 CSS px (a checkbox or radio counts with its label). */
async function smallTargets(scope: Locator): Promise<string[]> {
  return scope.evaluate(async (root) => {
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
      if (box.width <= 1 && box.height <= 1) continue;
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        const label = el.closest('.ui-check__row, label');
        if (label) box = label.getBoundingClientRect();
        else {
          const mv = parseFloat(style.marginTop) + parseFloat(style.marginBottom);
          const mh = parseFloat(style.marginLeft) + parseFloat(style.marginRight);
          box = new DOMRect(box.x, box.y, box.width + mh, box.height + mv);
        }
      }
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

async function audit(
  page: Page,
  name: string,
  options: { scope?: Locator; reduced?: boolean; full?: boolean } = {},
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
      fullPage: options.full ?? false,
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

const STATUSES = ['valid', 'not_yet_valid', 'expired', 'invalid', 'unknown'] as const;

/** Rabies status with a long explanation: six vaccinations, one that does not count, a long classification. */
function longExplanation(petId: string): Record<string, unknown> {
  const checks: unknown[] = [
    {
      ruleCode: 'RULE-ID-1',
      status: 'pass',
      explanationKey: 'check.RULE-ID-1.pass_microchip',
      params: { identificationDate: '2025-12-01' },
    },
  ];
  for (let i = 1; i <= 6; i += 1) {
    const id = `01HZZZZZZZZZZZZZZZZZZZZZ0${String(i)}`;
    checks.push({
      ruleCode: 'RULE-RAB-3',
      status: i === 4 ? 'fail' : 'pass',
      explanationKey: i === 4 ? 'check.RULE-RAB-4.overridden' : 'check.RULE-RAB-3.pass',
      params:
        i === 4
          ? { previousValidUntil: '2026-01-15' }
          : {
              waitingDays: 21,
              validFrom: `2026-0${String(i)}-22`,
              vaccinationDate: `2026-0${String(i)}-01`,
            },
      vaccinationId: id,
      counts: i !== 4,
    });
  }
  return rabiesStatus(petId, 'valid', {
    checks,
    classification: { value: 'booster', source: 'user', overriddenByRule: true },
    rules: {
      ...RULES_USED,
      stale: true,
      staleRules: ['RULE-RAB-3', 'RULE-ECH-1'],
      legalBasis: [
        {
          ruleCode: 'RULE-RAB-3',
          citations: [
            'Regulation (EU) 576/2013, Annex III, Part 1, point 2(b) and Delegated Regulation 2013/1152',
          ],
          links: [
            {
              label: 'EUR-Lex 576/2013 consolidated version with all later amendments',
              url: OFFICIAL_URL,
            },
          ],
        },
      ],
    },
  });
}

for (const lang of ['en', 'fr'] as const) {
  const r = (key: string, p?: Record<string, string | number>): string => tr(lang, 'rules', key, p);

  test.describe(`[US-051] [NFR-022] [NFR-024] rabies panel and dashboard card (${lang})`, () => {
    test(`panel: the five statuses and a long explanation`, async ({ page, backend }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      test.slow();
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      const petId = rex?.petId ?? '';
      let current: (typeof STATUSES)[number] | 'long' = 'valid';
      await mockRabies(page, (id) =>
        current === 'long' ? longExplanation(id) : rabiesStatus(id, current),
      );
      await atEachWidth(page, info, async () => {
        for (const status of [...STATUSES, 'long'] as const) {
          current = status;
          await page.goto(`/app/pets/${petId}`);
          const panel = page.locator('#rabies');
          await expect(
            panel.getByRole('heading', { level: 2, name: r('panel.title') }),
          ).toBeVisible();
          if (status !== 'long')
            await expect(panel.locator('.rules-panel__badge')).toHaveText(
              r(`status.${status}.short`),
            );
          else await expect(panel.getByRole('status').first()).toBeVisible();
          await audit(page, `panel-${status}-${lang}`, { reduced: status === 'valid', full: true });
        }
      });
    });

    test(`card: the dashboard card with the three slots`, async ({ page, backend }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      const session = await signInWithHealth(page, backend, lang);
      const [rex, miso, furet] = addPets(session, 3);
      const base = { overdueCount: 0, next: [] };
      session.dashboard.dashboard = {
        today: session.today,
        hasArchivedPets: false,
        pets: [
          {
            petId: rex?.petId,
            rabies: { status: 'valid', validUntil: '2027-02-28', daysLeft: 92 },
            ...base,
          },
          { petId: miso?.petId, rabies: { status: 'expired', endedOn: '2026-11-01' }, ...base },
          {
            petId: furet?.petId,
            rabies: { status: 'unknown', missing: ['rules_unavailable'] },
            ...base,
          },
        ],
        needsAttention: [],
        upcoming: [],
        pendingImports: [],
        pendingImportsTotal: 0,
      };
      await atEachWidth(page, info, async () => {
        await page.goto('/app');
        await expect(page.locator('article.dashboard-card')).toHaveCount(3);
        await expect(page.locator('.dashboard-card__rabies').first()).toBeVisible();
        await audit(page, `card-${lang}`, { reduced: true, full: true });
      });
    });
  });

  test.describe(`[US-055] [NFR-022] [NFR-024] public rules page (${lang})`, () => {
    test(`signed out: current and upcoming versions, stale rule, national note`, async ({
      page,
      backend,
    }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      void backend;
      await setLang(page, lang);
      const origin = API_ORIGIN.replace(/[.]/g, '[.]');
      await page.route(new RegExp(`^${origin}/v1/public/rules([?].*)?$`), (route) =>
        route.fulfill({
          status: 200,
          headers: {
            'access-control-allow-origin': route.request().headers().origin ?? '*',
            'content-type': 'application/json',
          },
          body: JSON.stringify(publicRules(lang)),
        }),
      );
      await atEachWidth(page, info, async () => {
        await page.goto('/rules');
        await expect(
          page.getByRole('heading', { level: 1, name: r('public.title') }),
        ).toBeVisible();
        await expect(page.locator('section.rules-page__rule').first()).toBeVisible();
        await audit(page, `public-rules-${lang}`, { reduced: true, full: true });
      });
    });
  });

  test.describe(`[US-068] [US-069] [NFR-022] [NFR-024] back office rules (${lang})`, () => {
    test(`overview, version view, verify dialog`, async ({ page, backend }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      // Several axe audits at three widths: WebKit needs 65 to 100 s (measured alone, --workers=1).
      test.slow();
      await rulesStaff(page, backend, ['rules-editor'], lang, { withDraft: true });
      await atEachWidth(page, info, async () => {
        await page.goto('/admin/rules');
        await expect(
          page.getByRole('heading', { level: 1, name: r('admin.overview.title') }),
        ).toBeVisible();
        await expect(page.getByRole('table', { name: r('admin.overview.history') })).toBeVisible();
        await audit(page, `admin-overview-${lang}`, { reduced: true, full: true });

        await page.goto('/admin/rules/versions/2026.1');
        await expect(page.getByText(r('admin.version.readOnly'))).toBeVisible();
        await audit(page, `admin-version-${lang}`, { full: true });

        await page.getByRole('button', { name: r('admin.version.markVerified') }).click();
        const dialog = page.getByRole('dialog', { name: r('admin.verify.title') });
        await expect(dialog).toBeVisible();
        await audit(page, `admin-verify-${lang}`, { scope: dialog, reduced: true });
        await dialog.getByRole('button', { name: r('admin.verify.submit') }).click();
        await expect(dialog.getByText(r('admin.verify.selectOne'))).toBeVisible();
        await audit(page, `admin-verify-error-${lang}`, { scope: dialog });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      });
    });

    test(`draft editor, run results, engine_incompatible, publish dialog`, async ({
      page,
      backend,
    }, info) => {
      test.skip(!langsOf(info).includes(lang), 'FR is checked at 320 px only');
      test.slow();
      const s = await rulesStaff(page, backend, ['rules-editor'], lang, {
        withDraft: true,
        run: failingRun(),
      });
      await atEachWidth(page, info, async () => {
        await page.goto(`/admin/rules/drafts/${DRAFT_VERSION}`);
        const waiting = page.getByLabel(r('param.waitingDays'));
        await expect(waiting).toHaveValue('21');
        await audit(page, `admin-editor-${lang}`, { reduced: true, full: true });

        await waiting.fill('999');
        await page.getByRole('button', { name: r('admin.editor.save') }).click();
        await expect(waiting).toHaveAttribute('aria-invalid', 'true');
        await audit(page, `admin-editor-errors-${lang}`, { full: true });

        await page.goto(`/admin/rules/drafts/${DRAFT_VERSION}`);
        s.rules.nextAnswer = {
          status: 409,
          body: {
            code: 'RESOURCE_READ_ONLY',
            message: 'errors.resourceReadOnly',
            details: { reason: 'engine_incompatible' },
          },
        };
        await page.getByRole('button', { name: r('admin.run.start') }).click();
        await expect(page.getByText(tr(lang, 'errors', 'reason.engineIncompatible'))).toBeVisible();
        await audit(page, `admin-run-engine-incompatible-${lang}`, { full: true });

        await page.getByRole('button', { name: r('admin.run.start') }).click();
        const results = page.getByRole('region', { name: r('admin.run.cases') });
        await expect(results).toContainText(r('admin.run.comparedWith', { version: '2026.1' }));
        await audit(page, `admin-run-results-${lang}`, { full: true });

        await page.getByRole('button', { name: r('admin.publish.open') }).click();
        const dialog = page.getByRole('dialog', {
          name: r('admin.publish.title', { version: DRAFT_VERSION }),
        });
        await expect(dialog).toBeVisible();
        await audit(page, `admin-publish-${lang}`, { scope: dialog, reduced: true });
        await dialog.getByRole('button', { name: r('admin.publish.submit'), exact: true }).click();
        await expect(dialog.getByText(r('admin.publish.justificationError'))).toBeVisible();
        await audit(page, `admin-publish-error-${lang}`, { scope: dialog });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      });
    });
  });
}

test.describe('[NFR-022] CLS of the dashboard card and the rabies panel', () => {
  test('the card and the panel reserve their height while their data loads', async ({
    page,
    backend,
  }, info) => {
    test.skip(isPhone(info) === false && info.project.name !== 'chromium', 'chromium engines only');
    const session = await signInWithHealth(page, backend, 'en');
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    session.dashboard.dashboard = {
      today: session.today,
      hasArchivedPets: false,
      pets: [
        {
          petId,
          rabies: { status: 'valid', validUntil: '2027-02-28', daysLeft: 92 },
          overdueCount: 0,
          next: [],
        },
      ],
      needsAttention: [],
      upcoming: [],
      pendingImports: [],
      pendingImportsTotal: 0,
    };
    await mockRabies(page, (id) => longExplanation(id));
    const delay = (re: RegExp) =>
      page.route(re, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.fallback();
      });
    await delay(/\/v1\/dashboard/);
    await delay(/\/rabies-status/);
    await observeLayoutShift(page);
    await atEachWidth(page, info, async (width) => {
      for (const [url, ready] of [
        ['/app', page.locator('.dashboard-card__rabies').first()],
        [`/app/pets/${petId}`, page.locator('#rabies .rules-panel__badge')],
      ] as const) {
        await page.goto(url);
        await expect(
          page.getByRole('button', { name: /^(Sign out|Menu)$/ }).first(),
        ).toBeAttached();
        await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
        await page.evaluate(() => {
          (window as unknown as { __cls: number }).__cls = 0;
        });
        await expect(ready).toBeVisible({ timeout: 15_000 });
        const cls = await readLayoutShift(page);
        expect(cls, `CLS ${url} @${String(width)}`).toBeLessThanOrEqual(CLS_BUDGET);
      }
    });
    void VAX;
  });
});
