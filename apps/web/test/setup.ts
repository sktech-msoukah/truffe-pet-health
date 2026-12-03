// Vitest setup [PFR-020]: Testing Library DOM matchers, vitest-axe matcher, DOM cleanup.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, expect } from 'vitest';
import { type AxeMatchers } from 'vitest-axe/matchers';
import * as axeMatchers from 'vitest-axe/matchers';

expect.extend(axeMatchers);

afterEach(() => {
  cleanup();
});

// vitest-axe 0.1 only augments the legacy global `Vi` namespace; register the matcher
// on the current `vitest` interfaces.
declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars
  interface Matchers<R, T> extends AxeMatchers {}
}
