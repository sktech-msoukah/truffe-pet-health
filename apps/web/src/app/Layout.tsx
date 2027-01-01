// Accessible app shell [PLT-03] [PFR-020] [NFR-022] [NFR-024]: landmarks (header, nav,
// main, footer), skip link, language switcher, focus on the page heading after each route
// change, and the document title of the active route.
import {
  useEffect,
  useId,
  Suspense,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useMatches } from 'react-router';
import { LanguageSwitcher } from '../components/LanguageSwitcher.tsx';
import { type SupportedLang } from '../i18n/index.ts';
import { Footer } from './Footer.tsx';
import { pageTitleKey } from './page-title.ts';

export const MAIN_ID = 'main';

/** Moves focus to the page `h1` inside `main`, or to `main` itself. */
function focusMainHeading(main: HTMLElement | null): void {
  if (!main) return;
  const heading = main.querySelector<HTMLElement>('h1');
  (heading ?? main).focus();
}

export interface LayoutProps {
  /** Banner slots above the header (offline, update prompt), supplied by the integration (T044). */
  banners?: ReactNode;
  /** Signed-in only: notification bell, next to the language switcher (T013, FR-100). */
  bell?: ReactNode;
  /** Extra nav items (`<li>`), for example Sign in / Sign out (T044). */
  navExtra?: ReactNode;
  /** Signed-in only: the "Send feedback" entry of the footer (008, CL-17). */
  feedback?: ReactNode;
  /** Signed-in only: persists the language choice on the account (T044, FR-033). */
  persistLanguage?: (lang: SupportedLang) => Promise<void>;
}

export function Layout({
  banners,
  bell,
  navExtra,
  feedback,
  persistLanguage,
}: LayoutProps = {}): ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);
  const navId = useId();
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const matches = useMatches();
  const mainRef = useRef<HTMLElement>(null);
  const lastPathname = useRef(pathname);
  const titleKey = pageTitleKey(matches);

  useEffect(() => {
    // Title keys may carry a namespace prefix (`auth:signIn.title`), outside the typed default namespace.
    // The page name may live in a namespace that loads per route (T021): wait for it.
    const colon = titleKey.indexOf(':');
    let cancelled = false;
    void i18n.loadNamespaces(colon > 0 ? titleKey.slice(0, colon) : 'common').then(() => {
      if (cancelled) return;
      document.title = t('app.documentTitle', { page: (t as (key: string) => string)(titleKey) });
    });
    return () => {
      cancelled = true;
    };
  }, [t, i18n, titleKey, i18n.language]);

  useEffect(() => {
    // Only after a navigation, not on the first load.
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    setMenuOpen(false);
    focusMainHeading(mainRef.current);
  }, [pathname]);

  const skipToMain = (event: MouseEvent<HTMLAnchorElement>): void => {
    // Keep the URL (and the router) unchanged; just move focus to the main content.
    event.preventDefault();
    mainRef.current?.focus();
  };

  return (
    <div className="shell">
      <a className="skip-link" href={`#${MAIN_ID}`} onClick={skipToMain}>
        {t('skipLink')}
      </a>
      {banners ? <div className="shell-banners">{banners}</div> : null}
      <header className="shell-header">
        <div className="shell-header__inner">
          <Link to="/" className="shell-brand">
            {t('app.name')}
          </Link>
          <button
            type="button"
            className="shell-menu-toggle"
            aria-expanded={menuOpen}
            aria-controls={navId}
            onClick={() => {
              setMenuOpen((open) => !open);
            }}
          >
            {menuOpen ? t('nav.menuClose') : t('nav.menuOpen')}
          </button>
          <nav
            id={navId}
            aria-label={t('nav.label')}
            className={menuOpen ? 'shell-nav shell-nav--open' : 'shell-nav'}
          >
            <ul className="shell-nav__list">
              <li>
                <NavLink to="/" end className="shell-nav__link">
                  {t('nav.home')}
                </NavLink>
              </li>
              <li>
                <NavLink to="/app" className="shell-nav__link">
                  {t('nav.app')}
                </NavLink>
              </li>
              <li>
                <NavLink to="/app/pets" className="shell-nav__link">
                  {t('nav.pets')}
                </NavLink>
              </li>
              <li>
                <NavLink to="/app/calendar" className="shell-nav__link">
                  {t('nav.calendar')}
                </NavLink>
              </li>
              <li>
                <NavLink to="/app/trips" className="shell-nav__link">
                  {t('nav.trips')}
                </NavLink>
              </li>
              <li>
                <NavLink to="/app/documents" className="shell-nav__link">
                  {t('nav.documents')}
                </NavLink>
              </li>
              <li>
                <NavLink to="/app/contacts" className="shell-nav__link">
                  {t('nav.vets')}
                </NavLink>
              </li>
              {navExtra}
            </ul>
          </nav>
          {bell}
          <LanguageSwitcher {...(persistLanguage ? { persist: persistLanguage } : {})} />
        </div>
      </header>
      <main id={MAIN_ID} ref={mainRef} tabIndex={-1} className="shell-main">
        <Suspense fallback={<RouteFallback />}>
          <Outlet />
        </Suspense>
      </main>
      <Footer {...(feedback ? { feedback } : {})} />
    </div>
  );
}

/** Suspense fallback of a route whose catalogue or code is loading: reserves the height (no CLS). */
function RouteFallback(): ReactElement {
  const { t } = useTranslation();
  return (
    <p role="status" className="shell-loading shell-loading--route">
      {t('status.loading')}
    </p>
  );
}

/** Shown while the first route (for example the lazy admin chunk) is loading. */
export function ShellLoading(): ReactElement {
  const { t } = useTranslation();
  return (
    <main className="shell-main">
      <p role="status" className="shell-loading">
        {t('status.loading')}
      </p>
    </main>
  );
}
