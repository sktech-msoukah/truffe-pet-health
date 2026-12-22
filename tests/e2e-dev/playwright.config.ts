// QA acceptance against the REAL dev deployment (T062). Opt-in: needs DEV_WEB_URL, DEV_API_URL,
// RUN_ACCEPTANCE=1, ACCEPTANCE_EMAIL_BASE and AWS credentials (profile with operator rights) for
// AdminConfirmSignUp / cleanup. Never run against prod. Serial: one user journey at a time.
import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.DEV_WEB_URL ?? 'https://d2u0zjodu9vryo.cloudfront.net';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  timeout: 120_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'results.json' }]],
  outputDir: 'test-results',
  use: { baseURL, trace: 'off', screenshot: 'off' },
  projects: [
    {
      name: 'chromium',
      grepInvert: /@mobile/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile-320',
      use: { ...devices['Pixel 5'], viewport: { width: 320, height: 640 } },
      grep: /@mobile/,
    },
  ],
});
