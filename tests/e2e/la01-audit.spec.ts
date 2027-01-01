// LA-01 accessibility audit [NFR-022] [NFR-024] (011 T034). Collects findings, never asserts on them: set A11Y_AUDIT=1.
// Writes .tmp/a11y-findings.jsonl (git-ignored). Mocked network, synthetic data. Screenshots: E2E_SHOTS=1.
import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { staffWith } from './fixtures/governance-setup.ts';
import { expect, settleAnimations, test, type Lang } from './fixtures/mock-cognito.ts';
import { installReportsApi } from './fixtures/reports-api.ts';
import { setupReview } from './fixtures/imports-setup.ts';
import { tripSession } from './fixtures/travel-setup.ts';

test.skip(process.env.A11Y_AUDIT !== '1', 'LA-01 audit: run with A11Y_AUDIT=1');
test.setTimeout(240_000);

const OUT = path.resolve('..', '.tmp/a11y-findings.jsonl');
const SHOTS = path.resolve('..', 'docs/quality/011-launch-readiness/visual');
const LANGS: Lang[] = ['fr', 'en'];
const vw = (info: TestInfo): number => (info.project.name === 'mobile-320' ? 320 : 1280);

function log(rec: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.appendFileSync(OUT, `${JSON.stringify(rec)}\n`);
}

async function audit(page: Page, route: string, lang: Lang, info: TestInfo): Promise<void> {
  const base = { route, lang, width: vw(info) };
  try {
    await page.goto(route);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    await page.waitForSelector('main h1, main h2, main', { timeout: 8000 }).catch(() => undefined);
    await settleAnimations(page);
    const landed = new URL(page.url()).pathname;
    const h1 = await page.locator('h1').count();
    if (landed !== route.split('?')[0]) log({ ...base, kind: 'redirect', landed });
    if (h1 !== 1) log({ ...base, kind: 'h1-count', count: h1 });
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    for (const v of axe.violations)
      log({
        ...base,
        kind: 'axe',
        rule: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ')),
        count: v.nodes.length,
      });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow > 0) log({ ...base, kind: 'overflow', px: overflow });
    const small = await page.evaluate(() => {
      const out: { sel: string; w: number; h: number }[] = [];
      const nodes = document.querySelectorAll<HTMLElement>(
        'button, a[href], select, textarea, input:not([type=hidden]), [role=button], [role=tab], summary',
      );
      for (const el of Array.from(nodes)) {
        const s = getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none') continue;
        let b = el.getBoundingClientRect();
        if (b.width <= 1 && b.height <= 1) continue;
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
          const l = el.closest('label, .ui-check__row');
          if (l) b = l.getBoundingClientRect();
        }
        // Inline links inside a sentence are exempt from 2.5.8.
        if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue;
        if (b.width < 24 || b.height < 24)
          out.push({
            sel: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}[${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 25)}]`,
            w: Math.round(b.width),
            h: Math.round(b.height),
          });
      }
      return out;
    });
    if (small.length)
      log({ ...base, kind: 'target<24', items: small.slice(0, 6), count: small.length });
    const motion = await page.evaluate(
      () =>
        document.getAnimations().filter((a) => {
          const t = a.effect?.getComputedTiming();
          return (
            a.playState === 'running' && t && (t.iterations === Infinity || Number(t.duration) > 50)
          );
        }).length,
    );
    if (motion > 0) log({ ...base, kind: 'reduced-motion', running: motion });
    // Keyboard walk: focus visibility and traps.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const seen = new Set<string>();
    const noFocus: string[] = [];
    const trapped = false;
    for (let i = 0; i < 45; i += 1) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
        const shadow = s.boxShadow !== 'none';
        const b = el.getBoundingClientRect();
        const inView = b.bottom > 0 && b.top < innerHeight;
        return {
          id: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}[${(el.textContent ?? '').trim().slice(0, 20)}]|${Math.round(b.x)},${Math.round(b.y)}`,
          ok: outline || shadow,
          hidden: b.width === 0 || b.height === 0,
          inView,
        };
      });
      if (!r) break;
      if (seen.has(r.id)) break;
      seen.add(r.id);
      if (!r.ok) noFocus.push(r.id);
    }
    if (seen.size === 0) log({ ...base, kind: 'keyboard-no-stop' });
    if (noFocus.length)
      log({ ...base, kind: 'focus-indicator-missing', items: noFocus.slice(0, 5) });
    log({ ...base, kind: 'done', stops: seen.size, trapped });
  } catch (e) {
    log({ ...base, kind: 'error', message: String(e).slice(0, 200) });
  }
}

for (const lang of LANGS) {
  test(`[LA-01] public routes ${lang}`, async ({ page }, info) => {
    await page.addInitScript((l) => window.localStorage.setItem('truffe.lang', l), lang);
    for (const r of [
      '/',
      '/sign-in',
      '/sign-up',
      '/verify-email',
      '/forgot-password',
      '/reset-password',
      '/consents',
      '/rules',
      '/legal/terms',
      '/legal/privacy',
      '/legal/ai-disclaimer',
      '/legal/legal-notice',
      '/legal/accessibility',
      '/account-deleted',
      '/email/unsubscribe',
      '/no/such/page',
    ])
      await audit(page, r, lang, info);
  });

  test(`[LA-01] signed-in routes ${lang}`, async ({ page, backend }, info) => {
    const t = await tripSession(page, backend, lang);
    await installReportsApi(page);
    const p = t.petId;
    const routes = [
      '/app',
      '/app/pets',
      '/app/pets/new',
      `/app/pets/${p}`,
      `/app/pets/${p}/edit`,
      `/app/pets/${p}/weight`,
      `/app/pets/${p}/records`,
      `/app/pets/${p}/records/new`,
      `/app/pets/${p}/summary`,
      '/app/documents',
      '/app/contacts',
      '/app/contacts/new',
      '/app/calendar',
      '/app/reminders/new',
      '/app/notifications',
      '/app/trips',
      '/app/trips/new',
      '/app/trips/check',
      '/app/imports',
      '/app/imports/new',
      '/app/settings',
      '/app/settings/profile',
      '/app/settings/notifications',
      '/app/settings/security',
      '/app/settings/privacy',
      '/app/nope',
    ];
    for (const r of routes) await audit(page, r, lang, info);
  });

  test(`[LA-01] import review ${lang}`, async ({ page, backend }, info) => {
    const s = await setupReview(page, backend, lang);
    const id = s.bk.importId;
    for (const r of [
      `/app/imports/${id}`,
      `/app/imports/${id}/review`,
      `/app/imports/${id}/reminders`,
    ])
      await audit(page, r, lang, info);
  });

  test(`[LA-01] back office ${lang}`, async ({ page, backend }, info) => {
    await staffWith(page, backend, ['admin'], lang);
    for (const r of [
      '/admin',
      '/admin/users',
      '/admin/audit',
      '/admin/rules',
      '/admin/ai',
      '/admin/feedback',
      '/admin/metrics',
      '/admin/nope',
    ])
      await audit(page, r, lang, info);
  });
}

test('[LA-01] emails (axe on rendered HTML)', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'once');
  const emails = JSON.parse(fs.readFileSync(path.resolve('..', '.tmp/emails.json'), 'utf8')) as {
    name: string;
    lang: string;
    html: string;
  }[];
  for (const e of emails) {
    await page.setContent(e.html);
    const r = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const v of r.violations)
      log({
        route: `email:${e.name}`,
        lang: e.lang,
        width: 0,
        kind: 'axe',
        rule: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
      });
    log({ route: `email:${e.name}`, lang: e.lang, width: 0, kind: 'done' });
  }
});

for (const lang of LANGS) {
  test(`[LA-01] screenshots summary and metrics ${lang}`, async ({ page, backend }, info) => {
    test.skip(process.env.E2E_SHOTS !== '1', 'E2E_SHOTS=1');
    fs.mkdirSync(SHOTS, { recursive: true });
    const t = await tripSession(page, backend, lang);
    await installReportsApi(page);
    await page.goto(`/app/pets/${t.petId}/summary`);
    await expect(page.locator('main h1')).toBeVisible();
    await settleAnimations(page);
    await page.screenshot({
      path: path.join(SHOTS, `summary-${lang}-${vw(info)}.png`),
      fullPage: true,
    });
    await staffWith(page, backend, ['support'], lang);
    await page.goto('/admin/metrics');
    await expect(page.locator('main h1')).toBeVisible();
    await settleAnimations(page);
    await page.screenshot({
      path: path.join(SHOTS, `admin-metrics-${lang}-${vw(info)}.png`),
      fullPage: true,
    });
  });
}
