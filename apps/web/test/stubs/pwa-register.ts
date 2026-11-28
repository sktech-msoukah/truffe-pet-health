// Test stub of `virtual:pwa-register` [PFR-020] (T060). The virtual module only exists
// when vite-plugin-pwa runs (vite build/dev); vitest.config.ts aliases it here so modules
// importing src/pwa/register-sw.ts can be transformed. Tests mock it with vi.mock.
import type { RegisterSWOptions } from 'vite-plugin-pwa/types';

export type { RegisterSWOptions };

export function registerSW(_options?: RegisterSWOptions): (reloadPage?: boolean) => Promise<void> {
  return () => Promise.resolve();
}
