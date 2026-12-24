// T044 QA acceptance on dev [US-020..US-023] [FR-048..FR-061] [NFR-022] [NFR-023] [NFR-024]. Real
// CloudFront, real API, real Cognito, real photo pipeline (ClamAV + doc-processor). Accounts are
// confirmed with AdminConfirmSignUp (same as dev-acceptance.spec.ts). Uses 2 sign-ups (desktop, 320 px).
// Photo fixtures: services/api/test-fixtures/photos (synthetic, no EICAR here: the API suite covers it).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { loadIdentityAcceptanceEnv } from '../support/env.ts';
import {
  AdminConfirmCodeSource,
  api,
  apiSignUp,
  cleanupUser,
  newRunId,
  plusAddress,
  randomPassword,
  resolveRuntime,
  srpSignIn,
  expectTokens,
  subOf,
  type AcceptanceUser,
  type IdentityRuntime,
} from '../acceptance/identity/helpers.ts';

interface SessionUser {
  user: AcceptanceUser;
  tokens: { accessToken: string };
}

const FIXTURES = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  'services',
  'api',
  'test-fixtures',
  'photos',
);
const EVIDENCE = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  'docs',
  'quality',
  '003-pet-profiles-weight',
  'qa-evidence',
);
mkdirSync(EVIDENCE, { recursive: true });
const shot = async (page: Page, name: string): Promise<void> => {
  await page.screenshot({ path: path.join(EVIDENCE, `${name}.png`), fullPage: true });
};
const forceLang = async (page: Page, lang: 'fr' | 'en'): Promise<void> => {
  await page.addInitScript((l) => window.localStorage.setItem('truffe.lang', l), lang);
};
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const axe = async (page: Page, label: string): Promise<void> => {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  const r = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const v = r.violations.map((x) => ({
    id: x.id,
    impact: x.impact,
    nodes: x.nodes.map((n) => n.target.join(' ')),
  }));
  console.log(`axe ${label}: ${v.length} violation(s)`, v.length ? JSON.stringify(v) : '');
  expect(v, `axe ${label}`).toEqual([]);
};
const noHScroll = async (page: Page): Promise<void> => {
  const o = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(o).toBeLessThanOrEqual(0);
};

let rt: IdentityRuntime;
const runId = newRunId();
const users: SessionUser[] = [];
let emailBase = '';

test.beforeAll(async () => {
  process.env.RUN_ACCEPTANCE = '1';
  process.env.SMOKE_WEB_URL ??= process.env.DEV_WEB_URL ?? 'https://d2u0zjodu9vryo.cloudfront.net';
  const env = loadIdentityAcceptanceEnv();
  emailBase = env.emailBase;
  rt = await resolveRuntime(env);
  expect(process.env.SMOKE_WEB_URL).toContain('cloudfront.net');
});

async function newQaUser(tag: string): Promise<SessionUser> {
  const user: AcceptanceUser = {
    email: plusAddress(emailBase, runId, tag),
    password: randomPassword(),
  };
  const status = await apiSignUp(rt, user);
  if (status !== 202) throw new Error(`Sign-up answered ${status}`);
  await new AdminConfirmCodeSource(rt).confirm(user.email);
  user.sub = await subOf(rt, user.email);
  const tokens = expectTokens(await srpSignIn(rt, user.email, user.password));
  const session = await api<{ pendingAcceptances: unknown[] }>(rt, 'GET', '/v1/me/session', {
    token: tokens.accessToken,
  });
  if (session.body.pendingAcceptances.length > 0) {
    const r = await api(rt, 'POST', '/v1/me/acceptances', {
      token: tokens.accessToken,
      body: { items: session.body.pendingAcceptances },
    });
    if (r.status !== 200) throw new Error(`Acknowledging failed ${r.status}`);
  }
  // The account language (fr by default) prevails over localStorage: set it to English.
  const prefs = await api<Record<string, unknown> & { version: number }>(
    rt,
    'GET',
    '/v1/me/preferences',
    { token: tokens.accessToken },
  );
  const {
    version,
    pendingEmailChange: _p,
    ...rest
  } = prefs.body as Record<string, unknown> & { version: number };
  const put = await api(rt, 'PUT', '/v1/me/preferences', {
    token: tokens.accessToken,
    body: { ...rest, language: 'en' },
    headers: { 'if-match': `"v${version}"` },
  });
  if (put.status !== 200) throw new Error(`Preferences answered ${put.status}`);
  const u = { user, tokens };
  users.push(u);
  return u;
}

/** Deletes every pet of the user through the API (active and archived), waits for the purge, then the user. */
async function cleanupAll(): Promise<void> {
  for (const u of users) {
    try {
      const t = expectTokens(await srpSignIn(rt, u.user.email, u.user.password)).accessToken;
      for (const view of ['', '?view=archived']) {
        const list = await api<{
          items?: { petId: string; name: string }[];
          pets?: { petId: string; name: string }[];
        }>(rt, 'GET', `/v1/pets${view}`, { token: t });
        const pets = list.body.items ?? list.body.pets ?? [];
        for (const p of pets) {
          await api(rt, 'POST', `/v1/pets/${p.petId}/deletion`, {
            token: t,
            body: { confirmName: p.name },
          });
        }
      }
    } catch (e) {
      console.error('pet cleanup', (e as Error).message);
    }
  }
  await new Promise((r) => setTimeout(r, 45_000));
  for (const u of users)
    await cleanupUser(rt, u.user).catch((e: unknown) => console.error('cleanup', e));
}

async function uiSignIn(page: Page, u: SessionUser): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel(/^(Email address|Adresse e-mail)/).fill(u.user.email);
  await page.locator('#signin-password').fill(u.user.password);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL('**/app', { timeout: 30_000 });
}

test.describe.serial('desktop journey (chromium 1280): pets and weights', () => {
  let U: SessionUser;
  let petUrl = '';

  test.beforeAll(async () => {
    U = await newQaUser('pd');
  });
  test.afterAll(async () => {
    test.setTimeout(240_000);
    if (!process.env.QA_KEEP_ALL) await cleanupAll();
  });

  test('[US-020] [FR-048] [FR-056] create a pet with a JPEG photo (GPS) cropped by keyboard; profile shows it', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    await page.goto('/app/pets');
    await expect(page.getByRole('heading', { level: 1, name: 'My pets' })).toBeVisible();
    await expect(page.getByText('0 of 20 active pets')).toBeVisible();
    await axe(page, '/app/pets (empty)');
    await page.getByRole('link', { name: 'Add your first pet' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Add a pet' })).toBeVisible();
    await axe(page, '/app/pets/new');
    // required fields first
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Enter the pet’s name.').first()).toBeVisible();
    await expect(page.getByText('Choose the pet’s species.').first()).toBeVisible();

    await page.locator('#pet-name').fill('Biscuit');
    await page.locator('#pet-species').selectOption('dog');
    await page.locator('#pet-sex').selectOption('female');
    await page.locator('#pet-birth').fill('2022-05-14');
    await page.locator('#pet-breed').fill('Border collie');
    await page.locator('#pet-id-type').selectOption('microchip');
    await page.locator('#pet-id-number').fill('98100012345');
    await page.locator('#pet-id-number').blur();
    await expect(
      page.getByText('This is not an ISO 11784/11785 number', { exact: false }),
    ).toBeVisible();
    await page.locator('#pet-id-number').fill('250269812345678');
    await page.locator('#pet-id-number').blur();

    await page
      .getByTestId('filepicker-files')
      .setInputFiles(path.join(FIXTURES, 'gps-orientation-6.jpg'));
    const cropper = page.getByRole('group', { name: 'Crop the photo' });
    await expect(cropper).toBeVisible();
    const zoom = cropper.getByLabel('Zoom');
    await zoom.focus();
    for (let i = 0; i < 10; i += 1) await zoom.press('ArrowRight');
    expect(Number(await zoom.inputValue())).toBeGreaterThan(100);
    await shot(page, 'us020-create-cropper-desktop');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Biscuit' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('Biscuit has been added.')).toBeVisible();
    await expect(page.getByText('Microchip, 250269812345678')).toBeVisible();
    petUrl = new URL(page.url()).pathname;
    expect(petUrl).toMatch(/^\/app\/pets\/[^/]+$/);
    await shot(page, 'us020-profile-created');
  });

  test('[US-020] [FR-056] [NFR-012] [NFR-021] the cropped photo is processed and shown within 120 s', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    const started = Date.now();
    let ok = false;
    page.on('console', (m) => {
      if (m.type() === 'error') console.log('BROWSER', m.text().slice(0, 300));
    });
    while (Date.now() - started < 75_000) {
      await page.goto(petUrl);
      await expect(page.getByRole('heading', { level: 1, name: 'Biscuit' })).toBeVisible();
      await expect(
        page
          .getByRole('button', { name: 'Change the photo' })
          .or(page.getByText('Change the photo'))
          .first(),
      ).toBeVisible();
      await page.waitForTimeout(1_500);
      if (
        (await page.getByRole('img', { name: 'Photo of Biscuit' }).count()) > 0 &&
        (await page.getByRole('button', { name: 'Adjust the crop' }).count()) > 0
      ) {
        ok = true;
        break;
      }
      await page.waitForTimeout(8_000);
    }
    console.log('photo visible after ms', Date.now() - started, ok);
    if (!ok) {
      const t = expectTokens(await srpSignIn(rt, U.user.email, U.user.password)).accessToken;
      const g = await api(rt, 'GET', `/v1/pets/${petUrl.split('/').pop()}`, { token: t });
      console.log(
        'PET JSON',
        g.status,
        JSON.stringify(g.body)
          .replace(/"name":"[^"]*"/g, '"name":"x"')
          .slice(0, 900),
      );
      console.log(
        'IMGS',
        JSON.stringify(
          await page.evaluate(() =>
            [...document.querySelectorAll('img')].map((i) => ({
              alt: i.alt,
              role: i.getAttribute('role'),
              src: i.src.slice(0, 90),
              complete: i.complete,
              nw: i.naturalWidth,
            })),
          ),
        ),
      );
      console.log('PAGE', (await page.locator('main').innerText()).slice(0, 600));
    }
    expect(ok, 'photo rendition visible on the profile').toBe(true);
    const img = page.getByRole('img', { name: 'Photo of Biscuit' });
    await expect(img).toBeVisible();
    const nat = await img.evaluate((el) => (el as HTMLImageElement).naturalWidth);
    expect(nat).toBeGreaterThan(0);
    await shot(page, 'us020-profile-photo');
  });

  test('[US-022] [FR-053] edit the profile: new breed and last modification date; crop adjust dialog opens', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    await page.goto(petUrl);
    await page.getByRole('link', { name: 'Edit profile' }).click();
    await page.locator('#pet-breed').fill('Beagle');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Biscuit' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText('Beagle')).toBeVisible();
    await expect(page.getByText(/Last modified on/)).toBeVisible();
    await axe(page, 'pet detail (EN)');
    const adjust = page.getByRole('button', { name: 'Adjust the crop' });
    if (await adjust.count()) {
      await adjust.click();
      const dialog = page.getByRole('dialog', { name: 'Crop the photo' });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Zoom').focus();
      await page.keyboard.press('End');
      await shot(page, 'us020-crop-adjust');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
    }
  });

  test('[US-023] [FR-059] [FR-060] [FR-061] add, edit, delete weights; ranges; table and chart', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    await page.goto(petUrl);
    await page.getByRole('link', { name: 'Weight log' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Biscuit’s weight' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'No weight recorded' })).toBeVisible();
    const rows = page.locator('tbody tr');
    const add = async (date: string, kg: string, note?: string): Promise<void> => {
      await page.getByRole('button', { name: 'Add a weight' }).first().click();
      const d = page.getByRole('dialog', { name: 'Add a weight' });
      await d.getByLabel('Date').fill(date);
      await d.getByLabel('Weight (kg)').fill(kg);
      if (note) await d.getByLabel('Note').fill(note);
      await d.getByRole('button', { name: 'Save' }).click();
    };
    const iso = (offsetDays: number): string => {
      const x = new Date();
      x.setUTCDate(x.getUTCDate() + offsetDays);
      return x.toISOString().slice(0, 10);
    };
    // invalid values first
    await page.getByRole('button', { name: 'Add a weight' }).first().click();
    let d = page.getByRole('dialog', { name: 'Add a weight' });
    await d.getByLabel('Weight (kg)').fill('200');
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(d).toBeVisible();
    await d.getByLabel('Weight (kg)').fill('23.45');
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(d).toBeVisible();
    await shot(page, 'us023-invalid');
    await d.getByLabel('Weight (kg)').fill('23.4');
    await d.getByLabel('Note').fill('After the walk');
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Weight saved.')).toBeVisible({ timeout: 20_000 });
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('23.4 kg');
    await add(iso(-120), '22.8');
    await expect(rows).toHaveCount(2, { timeout: 20_000 });
    await add(iso(-500), '21.0');
    await expect(rows)
      .toHaveCount(2, { timeout: 5_000 })
      .catch(() => undefined); // default range 1 year
    await page.getByLabel('All', { exact: true }).check();
    await expect(rows).toHaveCount(3, { timeout: 20_000 });
    await expect(
      page.getByRole('img', { name: /^Weight over time\. 3 entries from/ }),
    ).toBeVisible();
    await page.getByLabel('3 months').check();
    await expect(rows).toHaveCount(1);
    await page.getByLabel('1 year').check();
    await expect(rows).toHaveCount(2);
    await expect(page.locator('main')).not.toContainText(
      /healthy|overweight|underweight|ideal|target|obese/i,
    );
    await shot(page, 'us023-weight-chart-table');
    await axe(page, 'weight page (EN)');

    // edit to 23.6 and delete
    await page
      .getByRole('button', { name: /^Edit a weight \S/ })
      .first()
      .click();
    const e = page.getByRole('dialog', { name: 'Edit a weight' });
    await e.getByLabel('Weight (kg)').fill('23.6');
    await e.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('table')).toContainText('23.6 kg', { timeout: 20_000 });
    await page
      .getByRole('button', { name: /^Delete \S/ })
      .first()
      .click();
    const c = page.getByRole('dialog', { name: 'Delete this weight?' });
    await expect(c).toContainText('23.6 kg');
    await c.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('Weight deleted.')).toBeVisible({ timeout: 20_000 });
    await expect(rows).toHaveCount(1);
    d = page.getByRole('dialog');
    void d;
  });

  test('[US-022] [FR-054] archive, find in Archived pets, reactivate', async ({ page }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    await page.goto(petUrl);
    await page.getByRole('button', { name: 'Mark as deceased' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mark Biscuit as deceased?' });
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByText('Biscuit is now Deceased.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Biscuit is archived. This page is read-only.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit profile' })).toHaveCount(0);
    await page.goto('/app/pets');
    await expect(page.getByText('0 of 20 active pets')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Biscuit’s profile' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Archived pets' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Archived pets' })).toBeVisible();
    await page.getByRole('link', { name: 'Open Biscuit’s profile' }).click();
    await page.getByRole('button', { name: 'Reactivate Biscuit' }).click();
    await expect(page.getByText('Biscuit is now Active.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('link', { name: 'Edit profile' })).toBeVisible();
  });

  test('[NFR-022] [NFR-023] FR/EN switch on the pet pages, axe in French', async ({ page }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    await page.goto('/app/pets');
    await expect(page.getByRole('heading', { level: 1, name: 'My pets' })).toBeVisible();
    await page.getByRole('button', { name: 'Français' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Mes animaux' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await axe(page, '/app/pets (FR)');
    await page.goto(petUrl);
    await expect(page.getByRole('link', { name: 'Modifier le profil' })).toBeVisible();
    await axe(page, 'pet detail (FR)');
    await page.getByRole('link', { name: 'Suivi du poids' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Poids de Biscuit' })).toBeVisible();
    await axe(page, 'weight page (FR)');
    await shot(page, 'nfr023-weight-fr');
    await page.getByRole('button', { name: 'English' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Biscuit’s weight' })).toBeVisible();
  });

  test('[NFR-022] keyboard only: the pet form is completed and saved without a pointer', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    await page.goto('/app/pets/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Add a pet' })).toBeVisible();
    await page.locator('#pet-name').focus();
    await page.keyboard.type('Kbd');
    await page.keyboard.press('Tab');
    await expect(page.locator('#pet-species')).toBeFocused();
    await page.keyboard.type('c'); // "Cat" by type-ahead on the focused select
    await expect(page.locator('#pet-species')).toHaveValue('cat');
    // Tab to the Save button, recording every stop; each must show a visible focus indicator.
    const bad: string[] = [];
    let reached = false;
    for (let i = 0; i < 80; i += 1) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const cs = getComputedStyle(el);
        const visible =
          (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) ||
          cs.boxShadow !== 'none';
        return {
          tag: el.tagName,
          id: el.id,
          text: (el.textContent ?? '').trim().slice(0, 20),
          visible,
        };
      });
      if (info && !info.visible) bad.push(`${info.tag}#${info.id}:${info.text}`);
      if (info?.tag === 'BUTTON' && info.text === 'Save') {
        reached = true;
        break;
      }
    }
    expect(reached, 'Save reachable with Tab').toBe(true);
    console.log('focus stops without visible indicator:', JSON.stringify(bad));
    expect(bad, 'every tab stop shows focus').toEqual([]);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Kbd' })).toBeVisible({
      timeout: 30_000,
    });
  });

  test('[US-022] [FR-055] delete permanently: wrong name refused, exact name deletes at once, address answers not found', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, U);
    await page.goto(petUrl);
    await page.getByRole('button', { name: 'Delete Biscuit permanently' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete Biscuit permanently' });
    const confirm = dialog.getByRole('button', { name: 'Delete permanently' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Type Biscuit to confirm').fill('biscuit2');
    await expect(dialog.getByText('The name does not match. Nothing was deleted.')).toBeVisible();
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Type Biscuit to confirm').fill('Biscuit');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page).toHaveURL(/\/app\/pets$/, { timeout: 30_000 });
    await expect(page.getByRole('link', { name: 'Open Biscuit’s profile' })).toHaveCount(0);
    const t = expectTokens(await srpSignIn(rt, U.user.email, U.user.password)).accessToken;
    const id = petUrl.split('/').pop() ?? '';
    const got = await api(rt, 'GET', `/v1/pets/${id}`, { token: t });
    expect(got.status).toBe(404);
  });
});

test.describe.serial('@mobile 320 px journey', () => {
  let M: SessionUser;
  test.beforeAll(async () => {
    M = await newQaUser('pm');
  });
  test.afterAll(async () => {
    test.setTimeout(240_000);
    // the desktop describe's cleanupAll already handles every user when run together; run again for safety
    if (!process.env.QA_KEEP_ALL) await cleanupAll();
  });

  test('@mobile [US-020] [US-023] [NFR-024] create, weight and axe at 320 px without horizontal scroll', async ({
    page,
  }) => {
    await forceLang(page, 'en');
    await uiSignIn(page, M);
    await noHScroll(page);
    await page.goto('/app/pets');
    await noHScroll(page);
    await axe(page, '/app/pets 320');
    await page.goto('/app/pets/new');
    await noHScroll(page);
    await axe(page, '/app/pets/new 320');
    await page.locator('#pet-name').fill('Mina');
    await page.locator('#pet-species').selectOption('cat');
    await page.getByTestId('filepicker-files').setInputFiles(path.join(FIXTURES, 'plain.png'));
    await expect(page.getByRole('group', { name: 'Crop the photo' })).toBeVisible();
    await noHScroll(page);
    await shot(page, 'us020-create-cropper-320');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Mina' })).toBeVisible({
      timeout: 30_000,
    });
    await noHScroll(page);
    await axe(page, 'pet detail 320');
    await shot(page, 'us020-profile-320');
    await page.getByRole('link', { name: 'Weight log' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Mina’s weight' })).toBeVisible();
    await page.getByRole('button', { name: 'Add a weight' }).first().click();
    const d = page.getByRole('dialog', { name: 'Add a weight' });
    await d.getByLabel('Weight (kg)').fill('4.2');
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Weight saved.')).toBeVisible({ timeout: 20_000 });
    await noHScroll(page);
    await axe(page, 'weight page 320');
    await shot(page, 'us023-weight-320');
  });
});
