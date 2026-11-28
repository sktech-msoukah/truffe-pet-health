import { defineConfig } from 'vitest/config';

// Infra assertion suite (plan D1/D6): node environment, no AWS credentials, no Docker.
// Synthesising full stacks is slow, hence the 120 s test and hook timeouts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/cdk.out/**'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    passWithNoTests: true,
  },
});
