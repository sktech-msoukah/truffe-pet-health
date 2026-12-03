// Root component [PLT-03] [PFR-020]: i18n provider + data router (react-router v8).
// Rendered by bootstrap() once the runtime config is valid, Amplify is configured and
// i18n is initialised.
import { useState, type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { getI18n } from '../i18n/index.ts';
import { createRoutes } from './routes.tsx';

export type AppRouter = ReturnType<typeof createBrowserRouter>;

export interface AppProps {
  /** Overrides the browser router (tests pass `createMemoryRouter(createRoutes(), ...)`). */
  router?: AppRouter;
}

export function App({ router }: AppProps = {}): ReactElement {
  const [appRouter] = useState<AppRouter>(() => router ?? createBrowserRouter(createRoutes()));
  return (
    <I18nextProvider i18n={getI18n()}>
      <RouterProvider router={appRouter} />
    </I18nextProvider>
  );
}
