// Per-route document title [PLT-03] [PFR-020]: each route declares the catalogue key of its
// page name in `handle.titleKey`; the Layout renders it through `app.documentTitle`.
import { type UIMatch } from 'react-router';

/** Catalogue keys allowed as page names (typed against the shared FR catalogue). */
export type PageTitleKey =
  | 'nav.home'
  | 'nav.app'
  | 'nav.pets'
  | 'nav.admin'
  | 'nav.security'
  | 'nav.settings'
  | 'nav.calendar'
  | 'nav.trips'
  | 'nav.notifications'
  | 'records:title'
  | 'reports:form.title'
  | 'documents:title'
  | 'contacts:title'
  | 'imports:title'
  | 'imports:wizard.title'
  | 'imports:review.title'
  | 'imports:reminders.title'
  | 'dashboard:importSoon.title'
  | 'notifications:unsubscribe.title'
  | 'auth:signUp.title'
  | 'auth:verify.title'
  | 'auth:signIn.title'
  | 'auth:mfaChallenge.title'
  | 'auth:forgot.title'
  | 'auth:reset.title'
  | 'auth:consentRecovery.title'
  | 'settings:security.title'
  | 'rules:public.title'
  | 'legal:pages.terms.title'
  | 'legal:pages.privacy.title'
  | 'legal:pages.aiDisclaimer.title'
  | 'legal:pages.legalNotice.title'
  | 'legal:pages.accessibility.title'
  | 'placeholders.authCallback.title'
  | 'account:privacy.title'
  | 'account:hub.title'
  | 'account:profile.title'
  | 'account:notifications.title'
  | 'account:deletion.deletedTitle'
  | 'notFound.title'
  | 'routeError.title';

export interface RouteHandle {
  titleKey: PageTitleKey;
}

function isRouteHandle(handle: unknown): handle is RouteHandle {
  return (
    typeof handle === 'object' &&
    handle !== null &&
    typeof (handle as { titleKey?: unknown }).titleKey === 'string'
  );
}

/** Title key of the deepest matched route declaring one (home when none does). */
export function pageTitleKey(matches: readonly UIMatch[]): PageTitleKey {
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const handle = matches[i]?.handle;
    if (isRouteHandle(handle)) return handle.titleKey;
  }
  return 'nav.home';
}
