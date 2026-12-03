import { defineConfig } from 'vitest/config';

// Smoke suite [PFR-026]: runs against a deployed environment (`npm run test:smoke -w tests`).
// The global setup fails fast with a clear message when SMOKE_API_URL / SMOKE_WEB_URL are missing.
export default defineConfig({
  test: {
    name: 'smoke',
    environment: 'node',
    include: ['smoke/**/*.test.ts'],
    globalSetup: ['support/global-setup-smoke.ts'],
    testTimeout: 30_000,
    passWithNoTests: true,
  },
});
