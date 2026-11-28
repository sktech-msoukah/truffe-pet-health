import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit and component tests of the web app (plan D1): jsdom, Testing Library,
// vitest-axe; coverage v8 with a 70% line threshold.
export default defineConfig({
  plugins: [react()],
  resolve: {
    // vite-plugin-pwa virtual module, only provided by the Vite build (T060).
    alias: {
      'virtual:pwa-register': fileURLToPath(
        new URL('./test/stubs/pwa-register.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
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
