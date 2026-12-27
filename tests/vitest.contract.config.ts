import { defineConfig } from 'vitest/config';

// Contract suite [PFR-026]: static checks (OpenAPI vs Zod, workflows). Needs no AWS and no deploy.
export default defineConfig({
  test: {
    name: 'contract',
    environment: 'node',
    include: ['contract/**/*.test.ts', 'guards/**/*.test.ts'],
    passWithNoTests: true,
  },
});
