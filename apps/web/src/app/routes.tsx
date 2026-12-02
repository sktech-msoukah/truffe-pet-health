// Route table [PLT-03] [PFR-020] (react-router v8, data mode). The CloudFront
// viewer-request function `spa-rewrite` serves index.html for every extension-less path, so
// these deep links work on reload.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { AppPlaceholder } from '../pages/AppPlaceholder.tsx';
import { AuthCallback } from '../pages/AuthCallback.tsx';
import { Home } from '../pages/Home.tsx';
import { Layout, ShellLoading } from './Layout.tsx';
import { NotFound } from './NotFound.tsx';
import { type RouteHandle } from './page-title.ts';
import { RouteError } from './RouteError.tsx';

/** Loads the admin placeholder chunk on demand (separate bundle, PFR-020). */
export async function loadAdminComponent(): Promise<ComponentType> {
  return (await import('../admin/AdminPlaceholder.tsx')).AdminPlaceholder;
}

const handle = (titleKey: RouteHandle['titleKey']): RouteHandle => ({ titleKey });

/**
 * Builds a fresh route table. A factory, not a shared constant: the router mutates the
 * `lazy` definitions once resolved, so each router (app, tests) needs its own objects.
 */
export function createRoutes(): RouteObject[] {
  return [
    {
      id: 'shell',
      Component: Layout,
      HydrateFallback: ShellLoading,
      children: [
        {
          // Pathless boundary: page errors render inside the shell.
          id: 'pages',
          ErrorBoundary: RouteError,
          handle: handle('routeError.title'),
          children: [
            { index: true, Component: Home, handle: handle('nav.home') },
            { path: 'app/*', Component: AppPlaceholder, handle: handle('nav.app') },
            {
              id: 'admin',
              path: 'admin/*',
              handle: handle('nav.admin'),
              lazy: { Component: loadAdminComponent },
            },
            {
              path: 'auth/callback',
              Component: AuthCallback,
              handle: handle('placeholders.authCallback.title'),
            },
            { path: '*', Component: NotFound, handle: handle('notFound.title') },
          ],
        },
      ],
    },
  ];
}
