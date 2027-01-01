// Route table [PLT-03] [PFR-020] [US-001] [US-003] [US-015] (plan D14, react-router v8, data
// mode). The CloudFront viewer-request function `spa-rewrite` serves index.html for every
// extension-less path, so these deep links work on reload.
// Chunks: `auth` (public auth screens), `settings` (security settings), `admin`, `dashboard`, `records`, `documents`, `contacts`, `imports`.
import { type ComponentType } from 'react';
import { Outlet, type RouteObject } from 'react-router';
import { RequireAuth } from '../auth/RequireAuth.tsx';
import type * as AuthPagesModule from '../pages/auth/index.ts';
import { AuthCallback } from '../pages/AuthCallback.tsx';
import { Home } from '../pages/Home.tsx';
import type { LegalSlug } from '../pages/legal/LegalPage.tsx';
import { ShellLoading } from './Layout.tsx';
import { NotFound } from './NotFound.tsx';
import { createCalendarRoutes, createUnsubscribeRoute } from '../calendar/routes.ts';
import { createDashboardIndexRoute, createDashboardRoutes } from '../dashboard/routes.ts';
import { createContactRoutes } from '../contacts/routes.ts';
import { createDocumentRoutes } from '../documents/routes.ts';
import { createImportRoutes } from '../features/imports/routes.ts';
import { createPetRoutes } from '../pets/routes.ts';
import { createRecordRoutes } from '../records/routes.ts';
import { createReportsRoutes } from '../reports/routes.ts';
import { createTravelRoutes } from '../travel/routes.ts';
import { type RouteHandle } from './page-title.ts';
import { RouteError } from './RouteError.tsx';
import { ShellRoute } from './ShellRoute.tsx';

/** Loads the back-office chunk on demand (separate bundle, PFR-020, D14). */
export async function loadAdminComponent(): Promise<ComponentType> {
  return (await import('../admin/AdminApp.tsx')).AdminApp;
}

type AuthPages = typeof AuthPagesModule;

/** Lazy loader for one auth screen; all of them share the `auth` chunk. */
export function loadAuthPage(name: keyof AuthPages): () => Promise<ComponentType> {
  return async () => (await import('../pages/auth/index.ts'))[name];
}

/** Lazy loader of the security settings (chunk `settings`), bound to the deployment env. */
export function loadSecuritySettings(env?: 'dev' | 'prod'): () => Promise<ComponentType> {
  return async () => {
    const { SecuritySettings } = await import('../pages/settings/SecuritySettings.tsx');
    return function SecuritySettingsRoute() {
      return <SecuritySettings {...(env ? { env } : {})} />;
    };
  };
}

/** Lazy loader of the privacy settings: export and account deletion (chunk `settings`). */
export async function loadPrivacySettings(): Promise<ComponentType> {
  return (await import('../pages/settings/PrivacySettings.tsx')).PrivacySettings;
}

/** Lazy loaders of the settings hub, profile and notification pages (chunk `settings`). */
export async function loadSettingsHub(): Promise<ComponentType> {
  return (await import('../pages/settings/SettingsHub.tsx')).SettingsHub;
}
export async function loadProfileSettings(): Promise<ComponentType> {
  return (await import('../pages/settings/ProfileSettings.tsx')).ProfileSettings;
}
export async function loadNotificationSettings(): Promise<ComponentType> {
  return (await import('../pages/settings/NotificationSettings.tsx')).NotificationSettings;
}

/** Lazy loader of the public account-deleted confirmation page. */
export async function loadAccountDeleted(): Promise<ComponentType> {
  return (await import('../pages/AccountDeleted.tsx')).AccountDeleted;
}

/** Lazy loader of the public "Rules and sources" page (chunk `rules`, no sign-in) [US-055]. */
export async function loadPublicRules(): Promise<ComponentType> {
  return (await import('../rules/PublicRulesPage.tsx')).PublicRulesPage;
}

/** Lazy loader of one legal document page (chunk `legal`, public). */
export function loadLegalPage(slug: LegalSlug): () => Promise<ComponentType> {
  return async () => {
    const { LegalPage } = await import('../pages/legal/LegalPage.tsx');
    return function LegalRoute() {
      return <LegalPage slug={slug} />;
    };
  };
}

const LEGAL_ROUTES: readonly (readonly [LegalSlug, RouteHandle['titleKey']])[] = [
  ['terms', 'legal:pages.terms.title'],
  ['privacy', 'legal:pages.privacy.title'],
  ['ai-disclaimer', 'legal:pages.aiDisclaimer.title'],
  ['legal-notice', 'legal:pages.legalNotice.title'],
  ['accessibility', 'legal:pages.accessibility.title'],
];

const handle = (titleKey: RouteHandle['titleKey']): RouteHandle => ({ titleKey });

/** Signed-out visitors are redirected to the sign-in page (plan D14, FR-011). */
function ProtectedArea() {
  return (
    <RequireAuth>
      <Outlet />
    </RequireAuth>
  );
}

export interface RoutesOptions {
  /** Deployment environment from the runtime config (TOTP issuer `Truffe` / `Truffe dev`). */
  env?: 'dev' | 'prod';
}

/**
 * Builds a fresh route table. A factory, not a shared constant: the router mutates the
 * `lazy` definitions once resolved, so each router (app, tests) needs its own objects.
 */
export function createRoutes(options: RoutesOptions = {}): RouteObject[] {
  const authRoute = (
    path: string,
    name: keyof AuthPages,
    titleKey: RouteHandle['titleKey'],
  ): RouteObject => ({
    path,
    handle: handle(titleKey),
    lazy: { Component: loadAuthPage(name) },
  });
  return [
    {
      id: 'shell',
      Component: ShellRoute,
      HydrateFallback: ShellLoading,
      children: [
        {
          // Pathless boundary: page errors render inside the shell.
          id: 'pages',
          ErrorBoundary: RouteError,
          handle: handle('routeError.title'),
          children: [
            { index: true, Component: Home, handle: handle('nav.home') },
            authRoute('sign-up', 'SignUp', 'auth:signUp.title'),
            authRoute('verify-email', 'VerifyEmail', 'auth:verify.title'),
            authRoute('sign-in', 'SignIn', 'auth:signIn.title'),
            authRoute('sign-in/mfa', 'SignInMfa', 'auth:mfaChallenge.title'),
            authRoute('forgot-password', 'ForgotPassword', 'auth:forgot.title'),
            authRoute('reset-password', 'ResetPassword', 'auth:reset.title'),
            authRoute('consents', 'ConsentRecovery', 'auth:consentRecovery.title'),
            {
              id: 'app',
              path: 'app',
              Component: ProtectedArea,
              children: [
                createDashboardIndexRoute(),
                ...createPetRoutes(),
                ...createRecordRoutes(),
                ...createDocumentRoutes(),
                ...createImportRoutes(),
                ...createContactRoutes(),
                ...createDashboardRoutes(),
                ...createCalendarRoutes(),
                ...createTravelRoutes(),
                ...createReportsRoutes(),
                {
                  id: 'settings-hub',
                  path: 'settings',
                  handle: handle('account:hub.title'),
                  lazy: { Component: loadSettingsHub },
                },
                {
                  path: 'settings/profile',
                  handle: handle('account:profile.title'),
                  lazy: { Component: loadProfileSettings },
                },
                {
                  path: 'settings/notifications',
                  handle: handle('account:notifications.title'),
                  lazy: { Component: loadNotificationSettings },
                },
                {
                  id: 'settings',
                  path: 'settings/security',
                  handle: handle('settings:security.title'),
                  lazy: { Component: loadSecuritySettings(options.env) },
                },
                {
                  id: 'privacy',
                  path: 'settings/privacy',
                  handle: handle('account:privacy.title'),
                  lazy: { Component: loadPrivacySettings },
                },
                { path: '*', Component: NotFound, handle: handle('notFound.title') },
              ],
            },
            createUnsubscribeRoute(),
            {
              path: 'account-deleted',
              handle: handle('account:deletion.deletedTitle'),
              lazy: { Component: loadAccountDeleted },
            },
            {
              id: 'admin',
              path: 'admin/*',
              handle: handle('nav.admin'),
              lazy: { Component: loadAdminComponent },
            },
            ...LEGAL_ROUTES.map(([slug, titleKey]): RouteObject => ({
              path: `legal/${slug}`,
              handle: handle(titleKey),
              lazy: { Component: loadLegalPage(slug) },
            })),
            {
              path: 'rules',
              handle: handle('rules:public.title'),
              lazy: { Component: loadPublicRules },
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
