import { defineConfig } from 'vitest/config';

// Unit tests of the API service (plan D1): node environment, coverage v8 with an 80% threshold.
// POWERTOOLS_DEV pretty-prints logs locally; tests set the Powertools env vars they rely on.
export default defineConfig({
  test: {
    environment: 'node',
    // Installs a permissive session-guard profile reader (unit tests never reach DynamoDB through the guard).
    setupFiles: ['src/test-setup.ts'],
    include: ['src/**/*.test.ts', 'test-fixtures/**/*.test.ts'],
    env: {
      APP_ENV: 'dev',
      APP_VERSION: 'local',
      POWERTOOLS_SERVICE_NAME: 'api-platform',
      POWERTOOLS_METRICS_NAMESPACE: 'Truffe/dev/Platform',
      POWERTOOLS_TRACE_ENABLED: 'false',
      POWERTOOLS_METRICS_DISABLED: 'true',
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
