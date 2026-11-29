// Accessible app shell [PLT-03] [PFR-020] [NFR-022] [NFR-024]: landmarks (header, nav,
// main, footer), skip link, language switcher, focus on the page heading after each route
// change, and the document title of the active route.
import { useEffect, useRef, type MouseEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useMatches } from 'react-router';
import { LanguageSwitcher } from '../components/LanguageSwitcher.tsx';
import { pageTitleKey } from './page-title.ts';

export const MAIN_ID = 'main';

/** Moves focus to the page `h1` inside `main`, or to `main` itself. */
function focusMainHeading(main: HTMLElement | null): void {
  if (!main) return;
  const heading = main.querySelector<HTMLElement>('h1');
  (heading ?? main).focus();
}

export function Layout(): ReactElement {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const matches = useMatches();
  const mainRef = useRef<HTMLElement>(null);
  const lastPathname = useRef(pathname);
  const titleKey = pageTitleKey(matches);

  useEffect(() => {
    document.title = t('app.documentTitle', { page: t(titleKey) });
  }, [t, titleKey, i18n.language]);

  useEffect(() => {
    // Only after a navigation, not on the first load.
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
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
      <header className="shell-header">
        <div className="shell-header__inner">
          <Link to="/" className="shell-brand">
            {t('app.name')}
          </Link>
          <nav aria-label={t('nav.label')} className="shell-nav">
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
                <NavLink to="/admin" className="shell-nav__link">
                  {t('nav.admin')}
                </NavLink>
              </li>
            </ul>
          </nav>
          <LanguageSwitcher />
        </div>
      </header>
      <main id={MAIN_ID} ref={mainRef} tabIndex={-1} className="shell-main">
        <Outlet />
      </main>
      <footer className="shell-footer">
        <p>
          {t('app.name')} · {t('app.tagline')}
        </p>
      </footer>
    </div>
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
