import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit and component tests of the web app (plan D1): jsdom, Testing Library,
// vitest-axe; coverage v8 with a 70% line threshold.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    setupFiles: ['./test/setup.ts'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/main.tsx'],
      thresholds: { lines: 70 },
    },
  },
});
