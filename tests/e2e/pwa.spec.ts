// PWA behaviour [US-016] [US-017] [FR-037] [FR-038] [FR-039] [FR-040] [FR-041] (T053, plan D16).
// Runs against the production build served by `vite preview` (the service worker only exists
// there). Offline is simulated with `context.setOffline(true)`; an app update is simulated by
// serving a changed `sw.js` so the browser installs a waiting worker (real `onNeedRefresh`).
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const SW_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'apps',
  'web',
  'dist',
  'sw.js',
);
const LANG_STORAGE_KEY = 'truffe.lang';
const DRAFT_KEY = 'truffe.draft.sign-up';
const EMAIL = 'draft.user@example.test';
const PASSWORD = 'Sup3rSecretPassw0rd!';

async function setEnglish(page: Page): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [LANG_STORAGE_KEY, 'en'] as const,
  );
}

async function openSignUp(page: Page): Promise<void> {
  await setEnglish(page);
  await page.goto('/sign-up');
  await expect(page.locator('#signup-email')).toBeVisible();
}

/** Waits for the service worker to be active, then reloads so the page is controlled. */
async function installServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  // Let the NetworkFirst runtime cache write /config.json.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const names = await caches.keys();
        for (const name of names) {
          if (await (await caches.open(name)).match('/config.json')) return true;
        }
        return false;
      }),
    )
    .toBe(true);
}

async function fillSignUp(page: Page, withPassword = true): Promise<void> {
  await page.locator('#signup-email').fill(EMAIL);
  if (withPassword) await page.locator('#signup-password').fill(PASSWORD);
  await page.locator('#signup-terms').check();
}

async function setOffline(context: BrowserContext, page: Page, offline: boolean): Promise<void> {
  await context.setOffline(offline);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(!offline);
}

test.describe('[US-017] [FR-039] offline behaviour', () => {
  test('[US-017] [FR-039] sign-up form offline keeps the input, shows the message and the banner', async ({
    page,
    context,
  }) => {
    await openSignUp(page);
    await fillSignUp(page);
    await setOffline(context, page, true);

    const banner = page.getByRole('status', { name: /You are offline/ });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Your input has been kept.');

    const submit = page.getByRole('button', { name: 'Create my account' });
    await expect(submit).toHaveAttribute('aria-disabled', 'true');
    await submit.click({ force: true });
    await expect(page.getByText('You are offline, try again when connected')).toBeVisible();

    // Nothing was lost.
    await expect(page.locator('#signup-email')).toHaveValue(EMAIL);
    await expect(page.locator('#signup-password')).toHaveValue(PASSWORD);
    await expect(page.locator('#signup-terms')).toBeChecked();

    // Back online: the banner turns into the "connection restored" notice.
    await setOffline(context, page, false);
    await expect(page.getByRole('status', { name: 'Connection restored.' })).toBeVisible();
    await expect(page.locator('#signup-email')).toHaveValue(EMAIL);
  });

  test('[US-017] [FR-039] the app opens offline after a first visit (service worker)', async ({
    page,
    context,
  }) => {
    await openSignUp(page);
    await installServiceWorker(page);
    await setOffline(context, page, true);

    await page.goto('/sign-up');
    await expect(page.locator('#signup-email')).toBeVisible();
    await expect(page.getByRole('status', { name: /You are offline/ })).toBeVisible();

    // A deep link of the shell is also served from the precache.
    await page.goto('/legal/terms');
    await expect(page.locator('main h1')).toBeVisible();
  });

  test('[FR-039] sensitive fields are never stored in sessionStorage', async ({ page }) => {
    await openSignUp(page);
    await fillSignUp(page);
    await expect
      .poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), DRAFT_KEY))
      .not.toBeNull();
    const stored = await page.evaluate(() => JSON.stringify({ ...window.sessionStorage }));
    expect(stored).toContain(EMAIL);
    expect(stored).not.toContain(PASSWORD);
    expect(await page.evaluate(() => JSON.stringify({ ...window.localStorage }))).not.toContain(
      PASSWORD,
    );
  });

  test('[FR-039] the draft survives a reload without the password and is dropped when leaving the page', async ({
    page,
  }) => {
    await openSignUp(page);
    await fillSignUp(page);
    await expect
      .poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), DRAFT_KEY))
      .toContain(EMAIL);
    await page.reload();
    await expect(page.locator('#signup-email')).toHaveValue(EMAIL);
    await expect(page.locator('#signup-terms')).toBeChecked();
    await expect(page.locator('#signup-password')).toHaveValue('');

    // Below 48rem the navigation is collapsed behind the "Menu" button (001).
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('link', { name: 'Home' }).first().click();
    await expect(page.locator('#signup-email')).toHaveCount(0);
    expect(await page.evaluate((key) => window.sessionStorage.getItem(key), DRAFT_KEY)).toBeNull();
  });
});

// The update scenarios rewrite the shared `sw.js` build artifact. Playwright runs the four
// projects in separate worker processes, so an in-memory mutex is not enough: an atomic
// directory lock in the OS temp dir serialises them across processes (FU5-05 / FU4-01).
const SW_LOCK_DIR = path.join(os.tmpdir(), 'truffe-pwa-sw-update.lock');
const SW_LOCK_POLL_MS = 200;
const SW_LOCK_STALE_MS = 150_000;

async function acquireSwLock(): Promise<void> {
  for (;;) {
    try {
      await mkdir(SW_LOCK_DIR);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const { mtimeMs } = await stat(SW_LOCK_DIR);
        if (Date.now() - mtimeMs > SW_LOCK_STALE_MS) {
          // Left behind by a crashed worker: reclaim it.
          await rm(SW_LOCK_DIR, { recursive: true, force: true });
          continue;
        }
      } catch {
        // Released between the mkdir attempt and the stat: retry immediately.
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, SW_LOCK_POLL_MS));
    }
  }
}

async function releaseSwLock(): Promise<void> {
  await rm(SW_LOCK_DIR, { recursive: true, force: true });
}

async function updateScenario(page: Page, withPassword: boolean): Promise<void> {
  await acquireSwLock();
  try {
    await updateScenarioUnlocked(page, withPassword);
  } finally {
    await releaseSwLock();
  }
}

async function updateScenarioUnlocked(page: Page, withPassword: boolean): Promise<void> {
  await openSignUp(page);
  await installServiceWorker(page);
  await fillSignUp(page, withPassword);
  await expect
    .poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), DRAFT_KEY))
    .toContain(EMAIL);

  // Serve a byte-different service worker script (Playwright cannot route service worker
  // script requests): the browser installs it and, in `prompt` mode, leaves it waiting,
  // which fires the app's `onNeedRefresh`. The original file is restored afterwards.
  const original = await readFile(SW_FILE, 'utf8');
  try {
    await writeFile(
      SW_FILE,
      `${original}
// e2e update ${Date.now()}
`,
    );
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });

    const prompt = page.getByRole('status', { name: 'A new version is available, reload' });
    await expect(prompt).toBeVisible({ timeout: 20_000 });
    await expect(prompt).toContainText('Your unsaved input will be restored after reloading.');

    // Listen before clicking: the reload can finish before a later waitForEvent is registered (flake, T037).
    const reloaded = page.waitForEvent('load', { timeout: 15_000 });
    if (withPassword) {
      // A sensitive field holds input (never stored): the user must confirm first.
      await prompt.getByRole('button', { name: 'Reload' }).click();
      const confirm = page.getByRole('alert', { name: 'A new version is available, reload' });
      await expect(confirm).toContainText('Sensitive fields (password, code) are not kept');
      await confirm.getByRole('button', { name: 'Reload anyway' }).click();
    } else {
      await prompt.getByRole('button', { name: 'Reload' }).click();
    }

    await reloaded;
    await expect(page.locator('#signup-email')).toHaveValue(EMAIL);
    await expect(page.locator('#signup-terms')).toBeChecked();
    await expect(page.locator('#signup-password')).toHaveValue('');
  } finally {
    await writeFile(SW_FILE, original);
  }
}

test.describe('[US-017] [FR-041] update prompt', () => {
  // Waiting for the cross-process lock counts towards the test timeout.
  test.setTimeout(240_000);

  test('[US-017] [FR-041] a new version shows the prompt and keeps the draft after reload', async ({
    page,
  }) => {
    await updateScenario(page, false);
  });

  test('[FR-041] a new version asks for confirmation when a sensitive field holds input', async ({
    page,
  }) => {
    await updateScenario(page, true);
  });
});

test.describe('[US-016] [FR-037] [FR-038] installability', () => {
  test('[US-016] [FR-038] the manifest carries the installability fields (id and start_url /app)', async ({
    page,
    request,
  }) => {
    await page.goto('/');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBeTruthy();
    const response = await request.get(href ?? '');
    expect(response.ok()).toBe(true);
    const manifest = (await response.json()) as Record<string, unknown> & {
      icons: { sizes: string; purpose?: string }[];
    };
    expect(manifest.id).toBe('/app');
    expect(manifest.start_url).toBe('/app');
    expect(manifest.display).toBe('standalone');
    expect(manifest.name).toBe('Truffe');
    expect(manifest.scope).toBe('/');
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
    await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
  });

  test('[FR-037] the service worker registers and controls the app', async ({ page }) => {
    await openSignUp(page);
    await installServiceWorker(page);
    const scope = await page.evaluate(
      async () => (await navigator.serviceWorker.getRegistration())?.scope,
    );
    expect(scope).toBe('http://127.0.0.1:4173/');
  });
});

test.describe('[US-016] [FR-040] file picker', () => {
  // FilePicker is a shared component not yet mounted by any route of slice 001, and no
  // test-only route or fixture exists, so there is nothing to drive in the browser.
  test.fixme('[FR-040] FilePicker offers "Take photo" and "Choose files" on the mobile project', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Take photo' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose files' })).toBeVisible();
  });
});
