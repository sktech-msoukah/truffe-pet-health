// Import allowance and DISC-2 notice with mocked network [US-050] [US-067] [FR-148] [FR-149] [FR-150] [NFR-022]
// [NFR-024] (T031, CL-06, CL-16): "2 imports left", exhausted with the reset date and manual entry, paused with and
// without a date, the 409 LIMIT_REACHED mapping from create, the DISC-2 "updated notice" at seq 2 naming the region,
// the disabled entry points and the "Imported with AI" label. FR and EN; axe at the project width. Visual and
// reflow checks are in governance-visual.a11y.spec.ts. Synthetic data only.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { timelineItem } from './fixtures/health-api.ts';
import { addPets, signInWithHealth } from './fixtures/health-setup.ts';
import { iid } from './fixtures/imports-api.ts';
import { setupImports, type ImportsSession } from './fixtures/imports-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { makePng } from './fixtures/pets-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const png = (name: string) => ({ name, mimeType: 'image/png', buffer: makePng(64, 48) });
const picker = (page: Page) => page.getByTestId('filepicker-files');

function allowanceOf(s: ImportsSession, patch: Record<string, unknown>): void {
  s.imports.governance.allowance = { ...s.imports.governance.allowance, ...patch };
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const t = (key: string, p?: Record<string, string | number>): string =>
    tr(lang, 'imports', key, p);
  const banner = (page: Page) => page.getByRole('status', { name: t('allowance.label') });

  test.describe(`[US-050] [FR-148] allowance on the wizard (${lang})`, () => {
    test(`2 imports left is shown before any file is chosen, and a start is possible`, async ({
      page,
      backend,
    }) => {
      const s = await setupImports(page, backend, lang);
      allowanceOf(s, { remaining: 2, used: 18 });
      await page.goto('/app/imports/new');
      await expect(page.getByRole('heading', { level: 1, name: t('wizard.title') })).toBeVisible();
      await expect(banner(page)).toContainText(
        lang === 'en' ? '2 imports left this month' : /2 imports? restants?/,
      );
      await expect(page.getByRole('link', { name: t('allowance.manualEntry') })).toHaveCount(0);
      await expect(page.getByRole('button', { name: t('wizard.submit') })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await checkPage(page);
    });

    test(`exhausted shows the reset date and "Enter a record manually"; start is disabled with its reason`, async ({
      page,
      backend,
    }) => {
      const s = await setupImports(page, backend, lang);
      allowanceOf(s, { remaining: 0, used: 20, resetsOn: '2027-01-01' });
      await page.goto('/app/imports/new');
      await expect(banner(page)).toContainText('2027');
      await expect(
        banner(page).getByRole('link', { name: t('allowance.manualEntry') }),
      ).toBeVisible();
      const start = page.getByRole('button', { name: t('wizard.submit') });
      await expect(start).toHaveAttribute('aria-disabled', 'true');
      await expect(start).toHaveAccessibleDescription(/2027/);
      // A click on the disabled start sends nothing.
      await picker(page).setInputFiles([png('page-1.png')]);
      await start.click({ force: true });
      expect(s.imports.writes).toEqual([]);
      await checkPage(page);
    });

    test(`paused with a resume date, and paused without a date`, async ({ page, backend }) => {
      const s = await setupImports(page, backend, lang);
      allowanceOf(s, { aiPaused: true, pause: { reason: 'spend_cap', resumesOn: '2027-01-01' } });
      await page.goto('/app/imports/new');
      await expect(banner(page)).toContainText('2027');
      await expect(
        banner(page).getByRole('link', { name: t('allowance.manualEntry') }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: t('wizard.submit') })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await checkPage(page);

      allowanceOf(s, { aiPaused: true, pause: { reason: 'spend_cap' } });
      await page.reload();
      await expect(banner(page)).toHaveText(new RegExp(t('allowance.paused').slice(0, 20)));
      await expect(banner(page)).not.toContainText('2027');
      await expect(page.getByRole('button', { name: t('wizard.submit') })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await checkPage(page);
    });

    test(`a 409 LIMIT_REACHED from create shows the same texts and updates the banner (monthly_imports, then ai_spend_cap)`, async ({
      page,
      backend,
    }) => {
      const s = await setupImports(page, backend, lang);
      // The cached allowance says 20 left, the server disagrees: the 409 wins.
      let refuse: Record<string, unknown> = {
        limit: 'monthly_imports',
        max: 20,
        used: 20,
        resetsOn: '2027-01-01',
      };
      s.imports.onWrite = (w) =>
        w.method === 'POST' && w.path === '/v1/imports'
          ? {
              status: 409,
              body: { code: 'LIMIT_REACHED', message: 'errors.limitReached', details: refuse },
            }
          : undefined;
      await page.goto('/app/imports/new');
      await picker(page).setInputFiles([png('page-1.png')]);
      await page.getByRole('button', { name: t('wizard.submit') }).click();
      await expect(page.getByRole('alert').filter({ hasText: /\(20\)/ })).toBeVisible();
      await expect(banner(page)).toContainText('2027');
      await expect(
        banner(page).getByRole('link', { name: t('allowance.manualEntry') }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: t('wizard.submit') })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await checkPage(page);

      // Another server answer: the AI spend cap is reached.
      refuse = { limit: 'ai_spend_cap' };
      s.imports.governance.allowance = {
        ...s.imports.governance.allowance,
        remaining: 20,
        used: 0,
      };
      await page.reload();
      await picker(page).setInputFiles([png('page-2.png')]);
      await page.getByRole('button', { name: t('wizard.submit') }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: t('allowance.paused') }),
      ).toBeVisible();
      await expect(banner(page)).toContainText(t('allowance.paused'));
      await checkPage(page);
    });
  });

  test.describe(`[US-050] [FR-149] entry points (${lang})`, () => {
    test(`the dashboard banner and the import entries follow the allowance`, async ({
      page,
      backend,
    }) => {
      const s = await setupImports(page, backend, lang);
      allowanceOf(s, { remaining: 2, used: 18 });
      await page.goto('/app');
      await expect(banner(page)).toContainText(
        lang === 'en' ? '2 imports left' : /2 imports? restants?/,
      );
      await expect(page.locator('.imports-entry--disabled')).toHaveCount(0);

      allowanceOf(s, { remaining: 0, used: 20, resetsOn: '2027-01-01' });
      await page.goto('/app');
      await expect(banner(page)).toContainText('2027');
      const disabled = page.locator('.imports-entry--disabled').first();
      await expect(disabled).toBeVisible();
      await expect(disabled.locator('.imports-entry__reason')).toContainText('2027');
      await expect(disabled.getByRole('button')).toHaveAttribute('aria-disabled', 'true');
      await checkPage(page);
    });
  });

  test(`[US-044] [FR-124] [FR-150] DISC-2 at seq 2 is an "updated notice" naming the region and records seq 2 (${lang})`, async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend, lang);
    let create = 0;
    s.imports.onWrite = (w) => {
      if (w.method !== 'POST' || w.path !== '/v1/imports') return undefined;
      create += 1;
      const acknowledged = s.session.api.calls.some((c) => c.path === '/v1/me/acceptances');
      if (acknowledged)
        return { status: 500, body: { code: 'INTERNAL', message: 'errors.internal' } };
      return {
        status: 409,
        body: {
          code: 'ACKNOWLEDGEMENT_REQUIRED',
          message: 'errors.acknowledgementRequired',
          details: { docType: 'disc2', seq: 2 },
        },
      };
    };
    await page.goto('/app/imports/new');
    await picker(page).setInputFiles([png('page-1.png')]);
    await page.getByRole('button', { name: t('wizard.submit') }).click();
    const dialog = page.getByRole('dialog', { name: tr(lang, 'legal', 'disc2Gate.updatedTitle') });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(tr(lang, 'legal', 'regions.eu'));
    await expect(dialog).toContainText(tr(lang, 'legal', 'disc2Gate.updatedIntro'));
    await checkPage(page);
    await dialog.getByRole('button', { name: tr(lang, 'legal', 'disc2Gate.acknowledge') }).click();
    await expect(dialog).toBeHidden();
    const acceptances = s.session.api.calls.filter((c) => c.path === '/v1/me/acceptances');
    expect(acceptances).toHaveLength(1);
    expect(acceptances[0]?.body).toEqual({ items: [{ docType: 'disc2', seq: 2 }] });
    expect(create).toBeGreaterThanOrEqual(1);
    void iid;
  });
}

test('[US-047] [FR-143] the "Imported with AI" label shows on the timeline for an imported record only', async ({
  page,
  backend,
}) => {
  const session = await signInWithHealth(page, backend);
  const [rex] = addPets(session, 1);
  const petId = rex?.petId ?? '';
  session.health.timeline.set(petId, [
    timelineItem(1, 'condition', 'Food allergy', { status: 'active', origin: 'ai-import' }),
    timelineItem(2, 'antiparasitic', 'Internal (dewormer): Drontal'),
  ]);
  await page.goto(`/app/pets/${petId}/records`);
  await expect(page.getByRole('link', { name: 'Food allergy' })).toBeVisible();
  await expect(page.getByText('Imported with AI')).toHaveCount(1);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
});
