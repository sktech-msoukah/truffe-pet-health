// Rabies status panel of the pet profile and dashboard card with mocked network [US-051] [FR-152] [FR-154] [FR-155]
// [FR-170] [FR-042] [NFR-022] [NFR-024] (T041, CL-11, CL-12): the five statuses with their sentence, the explanation
// (checks per vaccination, "does not count", classification), the FR-155 prompt for missing information with its
// actions, the stale rules warning (DISC-4 source links), the "status on another date" field (request carries `date`,
// out-of-range refused before any request, reset, keyboard), rules not published, and the dashboard card. FR and EN; axe.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { tabTo } from './fixtures/governance-setup.ts';
import { addPets, signInWithHealth } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { OFFICIAL_URL, RULES_USED, VAX, mockRabies, rabiesStatus } from './fixtures/rules-setup.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const STATUSES = ['valid', 'not_yet_valid', 'expired', 'invalid', 'unknown'] as const;

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const r = (key: string, p?: Record<string, string | number>): string => tr(lang, 'rules', key, p);

  test.describe(`[US-051] [FR-152] rabies panel (${lang})`, () => {
    test(`each of the five statuses shows its label and sentence, the version used and DISC-4; the owner token is sent`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      const petId = rex?.petId ?? '';
      let current: (typeof STATUSES)[number] = 'valid';
      const mock = await mockRabies(page, (id) => rabiesStatus(id, current));
      for (const status of STATUSES) {
        current = status;
        await page.goto(`/app/pets/${petId}`);
        const panel = page.locator('#rabies');
        await expect(
          panel.getByRole('heading', { level: 2, name: r('panel.title') }),
        ).toBeVisible();
        await expect(panel.locator('.rules-panel__badge')).toHaveText(r(`status.${status}.short`));
        if (status === 'valid') await expect(panel).toContainText(/2027/);
        if (status === 'valid')
          await expect(panel.locator('.rules-panel__status')).toContainText('92');
        if (status === 'expired')
          await expect(panel.locator('.rules-panel__status')).toContainText(/2026/);
        if (status === 'invalid') {
          await expect(panel.locator('.rules-panel__status')).toContainText('RULE-RAB-2');
          await expect(panel).toContainText(r('status.invalid.advice.RULE-RAB-2'));
        }
        await expect(panel).toContainText(r('versionUsed', { version: '2026.1' }));
        // DISC-4: the notice names the version and links to the public rules page.
        const notice = panel.getByRole('complementary');
        await expect(notice).toContainText('2026.1');
        await expect(notice.getByRole('link', { name: r('disc4.rulesLink') })).toHaveAttribute(
          'href',
          '/rules',
        );
        if (status === 'valid' || status === 'unknown') await checkPage(page);
      }
      expect(mock.requests.length).toBeGreaterThanOrEqual(STATUSES.length);
      expect(mock.requests.every((u) => !u.searchParams.has('date'))).toBe(true);
      expect(mock.auth.every((a) => a?.startsWith('Bearer '))).toBe(true);
    });

    test(`rules not published: "Rules being verified" and no result`, async ({ page, backend }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      await page.goto(`/app/pets/${rex?.petId ?? ''}`);
      const panel = page.locator('#rabies');
      await expect(panel.getByText(r('unavailable'))).toBeVisible();
      await expect(panel.getByText(r('unavailableBody'))).toBeVisible();
      await expect(panel.locator('.rules-panel__badge')).toHaveCount(0);
      await checkPage(page);
    });

    test(`the explanation groups the checks per vaccination, marks one that does not count and states the classification`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      await mockRabies(page, (id) =>
        rabiesStatus(id, 'invalid', {
          classification: { value: 'booster', source: 'user', overriddenByRule: true },
          checks: [
            ...(rabiesStatus(id, 'invalid').checks as unknown[]),
            {
              ruleCode: 'RULE-RAB-4',
              status: 'fail',
              explanationKey: 'check.RULE-RAB-4.overridden',
              params: { previousValidUntil: '2026-01-15' },
              vaccinationId: VAX,
            },
          ],
        }),
      );
      await page.goto(`/app/pets/${rex?.petId ?? ''}`);
      const panel = page.locator('#rabies');
      await expect(
        panel.getByRole('heading', { level: 3, name: r('check.title') }).first(),
      ).toBeVisible();
      const group = panel.locator('.rules-checks__group').filter({ has: page.locator('h4') });
      await expect(group).toHaveCount(1);
      await expect(group.locator('h4')).toContainText(r('checkStatus.doesNotCount'));
      await expect(group.locator('h4')).toContainText(/2026/);
      // Status words are text, never colour alone.
      await expect(group).toContainText(r('checkStatus.fail'));
      await expect(
        panel.getByText(r('classification.label'), { exact: false }).first(),
      ).toBeVisible();
      await expect(panel).toContainText(r('classification.value.booster').split('{')[0] ?? '');
      await checkPage(page);
    });

    test(`[FR-155] missing information is listed with actions: links where the data is entered, plain text for the vet`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      const petId = rex?.petId ?? '';
      await mockRabies(page, (id) =>
        rabiesStatus(id, 'unknown', {
          missing: ['identification', 'birth_date', 'valid_until'],
          actions: [
            'add_identification',
            'add_birth_date',
            'add_vaccination',
            'import_passport',
            'enter_valid_until',
            'discuss_with_vet',
          ],
        }),
      );
      await page.goto(`/app/pets/${petId}`);
      const panel = page.locator('#rabies');
      await expect(
        panel.getByRole('heading', { level: 3, name: r('missing.title') }),
      ).toBeVisible();
      await expect(panel).toContainText(r('missing.identification'));
      await expect(panel).toContainText(r('missing.valid_until'));
      await expect(panel).toContainText(r('missing.valid_until_note'));
      const link = (action: string) => panel.getByRole('link', { name: r(`actions.${action}`) });
      await expect(link('add_identification')).toHaveAttribute('href', `/app/pets/${petId}/edit`);
      await expect(link('add_birth_date')).toHaveAttribute('href', `/app/pets/${petId}/edit`);
      await expect(link('add_vaccination')).toHaveAttribute(
        'href',
        `/app/pets/${petId}/records/new`,
      );
      await expect(link('enter_valid_until')).toHaveAttribute(
        'href',
        `/app/pets/${petId}/records?categories=vaccination`,
      );
      await expect(link('import_passport')).toHaveAttribute(
        'href',
        `/app/imports/new?petId=${petId}`,
      );
      // Talking to the vet is not an app action: text, not a link.
      await expect(panel.getByText(r('actions.discuss_with_vet'))).toBeVisible();
      await expect(link('discuss_with_vet')).toHaveCount(0);
      await checkPage(page);
    });

    test(`[FR-170] a stale rule shows the warning with the official source of that rule`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      await mockRabies(page, (id) =>
        rabiesStatus(id, 'valid', {
          rules: { ...RULES_USED, stale: true, staleRules: ['RULE-RAB-3'] },
        }),
      );
      await page.goto(`/app/pets/${rex?.petId ?? ''}`);
      const warning = page
        .locator('#rabies')
        .getByRole('status')
        .filter({ hasText: r('stale.warning') });
      await expect(warning).toBeVisible();
      const source = warning.getByRole('link', {
        name: r('stale.link', { rule: r('ruleLabel.RULE-RAB-3') }),
      });
      await expect(source).toHaveAttribute('href', OFFICIAL_URL);
      await expect(source).toHaveAttribute('target', '_blank');
      await expect(source).toHaveAttribute('rel', /noopener/);
      await checkPage(page);
    });

    test(`status on another date: the request carries the date, an out-of-range date is refused before any request, reset goes back to today`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      const mock = await mockRabies(page, (id, date) =>
        date
          ? rabiesStatus(id, 'expired', { date, endedOn: '2027-03-01' })
          : rabiesStatus(id, 'valid'),
      );
      await page.goto(`/app/pets/${rex?.petId ?? ''}`);
      const panel = page.locator('#rabies');
      await expect(panel.locator('.rules-panel__badge')).toHaveText(r('status.valid.short'));
      const field = panel.getByLabel(r('panel.otherDate.label'));

      await field.fill('1999-01-01');
      await expect(panel.getByText(r('panel.otherDate.invalid'))).toBeVisible();
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(mock.requests).toHaveLength(1);

      await field.fill('2027-03-15');
      await expect(panel.locator('.rules-panel__badge')).toHaveText(r('status.expired.short'));
      await expect(panel.locator('.rules-panel__other')).toContainText(/2027/);
      expect(mock.requests.at(-1)?.searchParams.get('date')).toBe('2027-03-15');
      await expect(panel.getByText(r('panel.otherDate.invalid'))).toHaveCount(0);
      await checkPage(page);

      const before = mock.requests.length;
      await panel.getByRole('button', { name: r('panel.otherDate.reset') }).click();
      await expect(panel.locator('.rules-panel__badge')).toHaveText(r('status.valid.short'));
      await expect(field).toHaveValue('');
      // Back to today shows the status of today again (a cached answer needs no new request, never one with a date).
      await expect(panel.locator('.rules-panel__other')).toHaveCount(0);
      expect(mock.requests.slice(before).every((u) => !u.searchParams.has('date'))).toBe(true);
    });

    test(`keyboard only: after choosing a date, Tab reaches "Back to today" and Enter restores today`, async ({
      page,
      backend,
    }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      const mock = await mockRabies(page, (id, date) =>
        date ? rabiesStatus(id, 'not_yet_valid', { date }) : rabiesStatus(id, 'valid'),
      );
      await page.goto(`/app/pets/${rex?.petId ?? ''}`);
      const panel = page.locator('#rabies');
      await expect(panel.locator('.rules-panel__badge')).toHaveText(r('status.valid.short'));
      const field = panel.getByLabel(r('panel.otherDate.label'));
      await field.fill('2027-01-10');
      await expect(panel.locator('.rules-panel__badge')).toHaveText(
        r('status.not_yet_valid.short'),
      );
      await field.focus();
      const reset = panel.getByRole('button', { name: r('panel.otherDate.reset') });
      await tabTo(page, reset, 12);
      await expect(reset).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(panel.locator('.rules-panel__badge')).toHaveText(r('status.valid.short'));
      await expect(panel.locator('.rules-panel__other')).toHaveCount(0);
      expect(mock.requests.some((u) => u.searchParams.get('date') === '2027-01-10')).toBe(true);
    });

    test(`an error shows a retry that asks again`, async ({ page, backend }) => {
      const session = await signInWithHealth(page, backend, lang);
      const [rex] = addPets(session, 1);
      let fail = true;
      const mock = await mockRabies(page, (id) => rabiesStatus(id, 'valid'));
      await page.route(/\/v1\/pets\/[^/]+\/rabies-status/, (route) => {
        if (!fail || route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 503,
          headers: {
            'access-control-allow-origin': route.request().headers().origin ?? '*',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            code: 'SERVICE_UNAVAILABLE',
            message: 'errors.serviceUnavailable',
          }),
        });
      });
      await page.goto(`/app/pets/${rex?.petId ?? ''}`);
      const panel = page.locator('#rabies');
      // The query retries a failing request with a back-off before it shows the error.
      await expect(panel.getByText(r('panel.error'))).toBeVisible({ timeout: 25_000 });
      fail = false;
      await panel.getByRole('button', { name: r('panel.retry') }).click();
      await expect(panel.locator('.rules-panel__badge')).toHaveText(r('status.valid.short'));
      expect(mock.requests.length).toBeGreaterThanOrEqual(1);
    });
  });

  test.describe(`[US-051] [FR-042] dashboard card (${lang})`, () => {
    test(`the card shows the rabies slot in text with its date, links to the panel and to the rules`, async ({
      page,
      backend,
    }) => {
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
      await page.goto('/app');
      const cards = page.locator('article.dashboard-card');
      await expect(cards).toHaveCount(3);
      const d = (key: string): string => tr(lang, 'dashboard', key);
      const card = (name: string) => cards.filter({ has: page.getByRole('heading', { name }) });
      const rexCard = card('Rex');
      await expect(rexCard.locator('.dashboard-card__rabies')).toContainText(/2027/);
      await expect(rexCard.locator('.dashboard-card__rabies')).toContainText('92');
      await expect(card('Miso').locator('.dashboard-card__rabies')).toContainText(/2026/);
      await expect(card('Furet').locator('.dashboard-card__rabies')).toContainText(
        d('pet.rabies.rulesUnavailable'),
      );
      await expect(rexCard.getByRole('link', { name: d('pet.rabies.link') })).toHaveAttribute(
        'href',
        `/app/pets/${rex?.petId ?? ''}#rabies`,
      );
      await expect(rexCard.getByRole('link', { name: r('disc4.rulesLink') })).toHaveAttribute(
        'href',
        '/rules',
      );
      await checkPage(page);
    });
  });
}
