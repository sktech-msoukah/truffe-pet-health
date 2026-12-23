import { defineConfig } from 'vitest/config';

// Acceptance suite [PFR-026]: opt-in, requires RUN_ACCEPTANCE=1 and a deployed dev environment.
export default defineConfig({
  test: {
    name: 'acceptance',
    environment: 'node',
    include: ['acceptance/**/*.test.ts'],
    globalSetup: ['support/global-setup-acceptance.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    passWithNoTests: true,
  },
});
