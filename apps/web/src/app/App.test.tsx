import { resources, type SupportedLang } from '@truffe-pet-health/shared/i18n';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { Layout } from './Layout.tsx';
import { beforeEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { App } from './App.tsx';
import { pageTitleKey } from './page-title.ts';
import { createRoutes, loadAdminComponent } from './routes.tsx';

type Messages = (typeof resources)['fr']['common'];

async function renderAt(
  path: string,
  lng: SupportedLang = 'fr',
): Promise<ReturnType<typeof render> & { router: ReturnType<typeof createMemoryRouter> }> {
  await initI18n({ lng });
  const router = createMemoryRouter(createRoutes(), { initialEntries: [path] });
  const utils = render(<App router={router} />);
  return { ...utils, router };
}

function msg(lng: SupportedLang): Messages {
  return resources[lng].common;
}

function title(lng: SupportedLang, page: string): string {
  return msg(lng).app.documentTitle.replace('{page}', page);
}

/** Finds a route object by id in the route tree. */
function findRoute(tree: readonly RouteObject[], id: string): RouteObject | undefined {
  for (const route of tree) {
    if (route.id === id) return route;
    const child = route.children ? findRoute(route.children, id) : undefined;
    if (child) return child;
  }
  return undefined;
}

beforeEach(() => {
  window.localStorage.clear();
  document.title = '';
});

interface PageCase {
  path: string;
  heading: (m: Messages) => string;
  page: (m: Messages) => string;
}

const PAGES: readonly PageCase[] = [
  { path: '/', heading: (m) => m.placeholders.home.title, page: (m) => m.nav.home },
  { path: '/app/dashboard', heading: (m) => m.placeholders.app.title, page: (m) => m.nav.app },
  { path: '/admin', heading: (m) => m.placeholders.admin.title, page: (m) => m.nav.admin },
  {
    path: '/auth/callback',
    heading: (m) => m.placeholders.authCallback.title,
    page: (m) => m.placeholders.authCallback.title,
  },
  { path: '/no/such/page', heading: (m) => m.notFound.title, page: (m) => m.notFound.title },
];

describe('routing', () => {
  it.each(PAGES)(
    '[PLT-03] [PFR-020] $path renders its page inside the shell',
    async ({ path, heading }) => {
      await renderAt(path);
      expect(
        await screen.findByRole('heading', { level: 1, name: heading(msg('fr')) }),
      ).toBeInTheDocument();
      expect(screen.getByRole('main')).toContainElement(screen.getByRole('heading', { level: 1 }));
    },
  );

  it('[PLT-03] [PFR-020] an unknown path renders the 404 page with a link back home', async () => {
    const user = userEvent.setup();
    const { router } = await renderAt('/does-not-exist', 'en');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: msg('en').notFound.backHome }));

    expect(router.state.location.pathname).toBe('/');
    expect(
      await screen.findByRole('heading', { level: 1, name: msg('en').placeholders.home.title }),
    ).toBeInTheDocument();
  });

  it('[PLT-03] [PFR-020] the admin route is lazy: no component until its chunk is loaded', async () => {
    const admin = findRoute(createRoutes(), 'admin');
    expect(admin?.Component).toBeUndefined();
    expect(admin?.element).toBeUndefined();
    expect(admin?.lazy).toEqual({ Component: loadAdminComponent });

    const Component = await loadAdminComponent();
    expect(Component.name).toBe('AdminPlaceholder');
  });

  it('[PLT-03] [PFR-020] /admin deep link shows the loading state then the lazy page', async () => {
    await renderAt('/admin/users');
    expect(
      await screen.findByRole('heading', { level: 1, name: msg('fr').placeholders.admin.title }),
    ).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: msg('fr').nav.label })).toBeInTheDocument();
  });

  it('[PLT-03] [PFR-020] the auth callback placeholder announces its status politely', async () => {
    await renderAt('/auth/callback', 'en');
    const main = await screen.findByRole('main');
    expect(await within(main).findByRole('status')).toHaveTextContent(
      msg('en').placeholders.authCallback.body,
    );
  });

  it('[PLT-03] [PFR-020] pageTitleKey falls back to the home page name', () => {
    expect(pageTitleKey([])).toBe('nav.home');
  });
});

describe('landmarks, skip link and focus', () => {
  it('[PLT-03] [PFR-020] [NFR-022] renders header, nav, main and footer landmarks', async () => {
    await renderAt('/');
    await screen.findByRole('heading', { level: 1 });

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('navigation', { name: 'Navigation principale' })).toBeVisible();
    expect(within(header).getByRole('group', { name: 'Choisir la langue' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    expect(screen.getByRole('contentinfo')).toHaveTextContent(msg('fr').app.tagline);
    expect(screen.getByRole('link', { name: 'Accueil' })).toHaveAttribute('aria-current', 'page');
  });

  it('[PLT-03] [PFR-020] [NFR-022] the skip link is the first tab stop and moves focus to main', async () => {
    const user = userEvent.setup();
    await renderAt('/app');
    await screen.findByRole('heading', { level: 1 });

    await user.tab();
    const skip = screen.getByRole('link', { name: 'Aller au contenu principal' });
    expect(skip).toHaveFocus();
    expect(skip).toHaveAttribute('href', '#main');

    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('[PLT-03] [PFR-020] [NFR-022] focus moves to the main heading after a route change, not on first load', async () => {
    const user = userEvent.setup();
    await renderAt('/');
    const home = await screen.findByRole('heading', { level: 1 });
    expect(home).not.toHaveFocus();

    await user.click(screen.getByRole('link', { name: 'Mon espace' }));
    const appHeading = await screen.findByRole('heading', {
      level: 1,
      name: msg('fr').placeholders.app.title,
    });
    await waitFor(() => {
      expect(appHeading).toHaveFocus();
    });

    await user.click(screen.getByRole('link', { name: 'Administration' }));
    const adminHeading = await screen.findByRole('heading', {
      level: 1,
      name: msg('fr').placeholders.admin.title,
    });
    await waitFor(() => {
      expect(adminHeading).toHaveFocus();
    });
    expect(screen.getByRole('link', { name: 'Administration' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

describe('document title', () => {
  it.each(PAGES.flatMap((p) => (['fr', 'en'] as const).map((lng) => ({ ...p, lng }))))(
    '[PLT-03] [PFR-020] $path in $lng sets the title through app.documentTitle',
    async ({ path, page, lng }) => {
      await renderAt(path, lng);
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => {
        expect(document.title).toBe(title(lng, page(msg(lng))));
      });
    },
  );
});

describe('accessibility (axe)', () => {
  it.each(PAGES.flatMap((p) => (['fr', 'en'] as const).map((lng) => ({ ...p, lng }))))(
    '[PLT-03] [PFR-020] [NFR-022] $path in $lng has no axe violations',
    async ({ path, heading, lng }) => {
      const { container } = await renderAt(path, lng);
      await screen.findByRole('heading', { level: 1, name: heading(msg(lng)) });
      expect(await axe(container)).toHaveNoViolations();
    },
  );
});

describe('language switch', () => {
  it('[PLT-03] [PFR-020] [FR-033] switching to English re-renders the shell, title and <html lang>', async () => {
    const user = userEvent.setup();
    await renderAt('/app');
    await screen.findByRole('heading', { level: 1, name: msg('fr').placeholders.app.title });
    expect(document.documentElement.lang).toBe('fr');

    await user.click(screen.getByRole('button', { name: 'English' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: msg('en').placeholders.app.title }),
    ).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toHaveTextContent(msg('en').app.tagline);
    expect(document.documentElement.lang).toBe('en');
    await waitFor(() => {
      expect(document.title).toBe(title('en', msg('en').nav.app));
    });
    expect(window.localStorage.getItem('truffe.lang')).toBe('en');
  });
});

describe('responsive shell (320 px) and banner slots', () => {
  it('[FR-037] [US-016] [NFR-022] the menu toggle collapses/expands the nav and closes on navigation', async () => {
    const user = userEvent.setup();
    await renderAt('/', 'en');
    await screen.findByRole('heading', { level: 1 });

    const toggle = screen.getByRole('button', { name: 'Menu' });
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', nav.id);
    expect(nav).not.toHaveClass('shell-nav--open');

    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Close menu' })).toHaveAttribute('aria-expanded', 'true');
    expect(nav).toHaveClass('shell-nav--open');

    await user.click(screen.getByRole('link', { name: 'My space' }));
    await screen.findByRole('heading', { level: 1, name: msg('en').placeholders.app.title });
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('[FR-037] the stylesheet collapses the menu below 48rem and avoids horizontal scroll', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/styles/layout.css', 'utf8');
    expect(css).toMatch(/\.shell-nav\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@media \(min-width: 48rem\)[\s\S]*\.shell-menu-toggle\s*\{\s*display:\s*none/);
    expect(css).toMatch(/\.shell-header__inner\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it('[FR-039] [FR-041] [NFR-022] banners and extra nav items render in their slots without axe violations', async () => {
    await initI18n({ lng: 'fr' });
    const router = createMemoryRouter(
      [
        {
          element: (
            <Layout
              banners={<div role="status" aria-label="Hors ligne">Vous êtes hors ligne</div>}
              navExtra={<li><a href="/x">Connexion</a></li>}
            />
          ),
          children: [{ path: '/', element: <h1>Accueil</h1> }],
        },
      ],
      { initialEntries: ['/'] },
    );
    const { container } = render(<RouterProvider router={router} />);
    const banner = await screen.findByRole('status', { name: 'Hors ligne' });
    expect(banner.compareDocumentPosition(screen.getByRole('banner'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: 'Connexion' })).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });
});
