// Playwright harness [PLT-03] [PFR-020] [PFR-026] [NFR-024]: the production build served
// by `vite preview` with a test-only runtime config.json (never part of the build).
// Projects: Chromium, Firefox and WebKit at 1280 px, plus a 320 px mobile project (SC-008).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { PREVIEW_CSP } from './support/preview-csp.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4173;
const baseURL = `http://127.0.0.1:${PORT}`;
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  // Cold WebKit on Windows is slow: 30 s is not enough under 4 workers.
  timeout: 60_000,
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 800 } },
    },
    {
      // 320 px wide (WCAG reflow); Chromium engine, touch enabled.
      name: 'mobile-320',
      use: { ...devices['Pixel 5'], viewport: { width: 320, height: 640 } },
    },
  ],
  webServer: {
    command: [
      'npm run build -w apps/web',
      'node tests/e2e/support/install-test-config.mjs',
      `npm run preview -w apps/web -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    ].join(' && '),
    cwd: repoRoot,
    env: { PREVIEW_CSP },
    url: baseURL,
    reuseExistingServer: !isCI,
    timeout: 240_000,
  },
});
