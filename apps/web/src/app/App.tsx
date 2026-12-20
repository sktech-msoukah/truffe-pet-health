// Root component [PLT-03] [PFR-020]: i18n provider > query provider > auth provider >
// data router (react-router v8). Rendered by bootstrap() once the runtime config is valid,
// Amplify is configured and i18n is initialised.
import { useState, type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { QueryProvider } from '../api/QueryProvider.tsx';
import { AuthProvider } from '../auth/AuthProvider.tsx';
import { getI18n } from '../i18n/index.ts';
import { createRoutes } from './routes.tsx';

export type AppRouter = ReturnType<typeof createBrowserRouter>;

export interface AppProps {
  /** Overrides the browser router (tests pass `createMemoryRouter(createRoutes(), ...)`). */
  router?: AppRouter;
  /** Deployment environment from the runtime config (TOTP issuer). */
  env?: 'dev' | 'prod';
}

export function App({ router, env }: AppProps = {}): ReactElement {
  const [appRouter] = useState<AppRouter>(
    () => router ?? createBrowserRouter(createRoutes(env ? { env } : {})),
  );
  return (
    <I18nextProvider i18n={getI18n()}>
      <QueryProvider>
        <AuthProvider>
          <RouterProvider router={appRouter} />
        </AuthProvider>
      </QueryProvider>
    </I18nextProvider>
  );
}
