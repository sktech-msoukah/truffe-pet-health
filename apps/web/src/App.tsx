import { type ReactElement } from 'react';

/**
 * Placeholder root component of the scaffold (T056, PFR-020). The real shell
 * (routes, layout, i18n, runtime config) replaces it in T057-T059.
 */
export function App(): ReactElement {
  return (
    <main>
      <h1>Truffe</h1>
    </main>
  );
}
