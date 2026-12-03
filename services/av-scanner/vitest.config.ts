import { defineConfig } from 'vitest/config';

// Unit tests of the AV scanner (plan D1): node environment, coverage v8 with an 80% threshold.
// No test needs AWS credentials, Docker or a real clamd (fake socket server, aws-sdk-client-mock).
// passWithNoTests: the handler logic and its tests arrive in T029 to T035.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    passWithNoTests: true,
    env: {
      APP_ENV: 'dev',
      APP_VERSION: 'local',
      POWERTOOLS_SERVICE_NAME: 'av-scanner',
      POWERTOOLS_METRICS_NAMESPACE: 'Truffe/dev/AV',
      POWERTOOLS_TRACE_ENABLED: 'false',
      POWERTOOLS_METRICS_DISABLED: 'true',
      POWERTOOLS_LOG_LEVEL: 'SILENT',
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
