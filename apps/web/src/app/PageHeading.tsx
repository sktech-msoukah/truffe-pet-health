import { type ReactElement, type ReactNode } from 'react';

/**
 * The single `h1` of a page [PLT-03] [NFR-022]. Programmatically focusable
 * (`tabIndex={-1}`, not in the Tab order) so the Layout can move focus to it after
 * a route change.
 */
export function PageHeading({ children }: { children: ReactNode }): ReactElement {
  return (
    <h1 className="page-heading" tabIndex={-1}>
      {children}
    </h1>
  );
}
