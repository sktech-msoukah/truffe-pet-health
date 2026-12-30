import { resources, type SupportedLang } from '@truffe-pet-health/shared/i18n';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { Layout } from './Layout.tsx';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const auth = vi.hoisted(() => ({
  hasSession: vi.fn(),
  signOutThisDevice: vi.fn(),
}));
vi.mock('../auth/session-core.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hasSession: auth.hasSession,
  signOutThisDevice: auth.signOutThisDevice,
}));
const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));
// The back-office screens are covered by their own tests: here the lazy chunk is a stub.
vi.mock('../admin/AdminApp.tsx', async () => {
  const { useTranslation } = await import('react-i18next');
  return {
    AdminApp: function AdminApp() {
      const { t } = useTranslation();
      return <h1 tabIndex={-1}>{t('placeholders.admin.title')}</h1>;
    },
  };
});
import { initI18n } from '../i18n/index.ts';
import { App } from './App.tsx';
import { pageTitleKey } from './page-title.ts';
import { createRoutes, loadAdminComponent } from './routes.tsx';

type Messages = (typeof resources)['fr']['common'];

interface RenderOptions {
  signedIn?: boolean;
  staff?: boolean;
}

let accountLang: SupportedLang = 'fr';
let staffRoles: string[] = [];

async function renderAt(
  path: string,
  lng: SupportedLang = 'fr',
  { signedIn = false, staff = false }: RenderOptions = {},
): Promise<ReturnType<typeof render> & { router: ReturnType<typeof createMemoryRouter> }> {
  await initI18n({ lng });
  accountLang = lng;
  staffRoles = staff ? ['support'] : [];
  auth.hasSession.mockResolvedValue(signedIn);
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
  auth.signOutThisDevice.mockResolvedValue(undefined);
  api.apiRequest.mockImplementation(
    (_path: string, options?: { method?: string; body?: { language?: SupportedLang } }) => {
      if (options?.method === 'PUT' && options.body?.language) accountLang = options.body.language;
      // The dashboard of `/app` (T020) and the pet list it joins with: empty answers.
      if (_path === '/v1/dashboard') {
        return Promise.resolve({
          today: '2027-03-01',
          pets: [],
          hasArchivedPets: false,
          needsAttention: [],
          upcoming: [],
        });
      }
      if (_path.startsWith('/v1/pets')) {
        return Promise.resolve({ items: [], limits: { activePets: 0, maxActivePets: 5 } });
      }
      return Promise.resolve({
        sub: '0b0f2f4a-1d57-4b6a-9d1e-6f1f3a7a9c11',
        status: 'ACTIVE',
        language: accountLang,
        timeZone: 'Europe/Brussels',
        mfaEnabled: false,
        staffRoles,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    },
  );
  window.localStorage.clear();
  document.title = '';
});

interface PageCase {
  path: string;
  heading: (m: Messages) => string;
  page: (m: Messages) => string;
  signedIn?: boolean;
}

const PAGES: readonly PageCase[] = [
  { path: '/', heading: (m) => m.placeholders.home.title, page: (m) => m.nav.home },
  {
    path: '/app',
    heading: (m) => m.placeholders.app.title,
    page: (m) => m.nav.app,
    signedIn: true,
  },
  { path: '/admin', heading: (m) => m.placeholders.admin.title, page: (m) => m.nav.admin },
  { path: '/no/such/page', heading: (m) => m.notFound.title, page: (m) => m.notFound.title },
];

describe('routing', () => {
  it.each(PAGES)(
    '[PLT-03] [PFR-020] $path renders its page inside the shell',
    async ({ path, heading, signedIn }) => {
      await renderAt(path, 'fr', { signedIn: signedIn === true });
      expect(
        // Lazy route chunks can take more than the 1 s default under a loaded full-suite run.
        await screen.findByRole(
          'heading',
          { level: 1, name: heading(msg('fr')) },
          { timeout: 10000 },
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole('main')).toContainElement(screen.getByRole('heading', { level: 1 }));
    },
    15000,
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
    expect(Component.name).toBe('AdminApp');
  });

  it('[PLT-03] [PFR-020] /admin deep link shows the loading state then the lazy page', async () => {
    await renderAt('/admin/users');
    expect(
      await screen.findByRole('heading', { level: 1, name: msg('fr').placeholders.admin.title }),
    ).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: msg('fr').nav.label })).toBeInTheDocument();
  });

  it('[PLT-03] [PFR-020] /auth/callback redirects to the home page', async () => {
    const { router } = await renderAt('/auth/callback', 'en');
    expect(
      await screen.findByRole('heading', { level: 1, name: msg('en').placeholders.home.title }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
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
    await renderAt('/app', 'fr', { signedIn: true });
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
    await renderAt('/', 'fr', { signedIn: true, staff: true });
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

describe('Administration link is staff-only', () => {
  it('[NFR-022] [FR-190] anonymous and signed-in non-staff users have no Administration link', async () => {
    await renderAt('/', 'en');
    await screen.findByRole('heading', { level: 1 });
    const anonNav = screen.getByRole('navigation', { name: 'Main navigation' });
    await within(anonNav).findByRole('link', { name: 'Sign in' });
    expect(within(anonNav).queryByRole('link', { name: 'Administration' })).not.toBeInTheDocument();
    cleanup();

    await renderAt('/app', 'en', { signedIn: true });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    await within(nav).findByRole('link', { name: 'Settings' });
    expect(within(nav).queryByRole('link', { name: 'Administration' })).not.toBeInTheDocument();
  });

  it('[NFR-022] [FR-190] staff have exactly one Administration link', async () => {
    await renderAt('/app', 'en', { signedIn: true, staff: true });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    await within(nav).findByRole('link', { name: 'Administration' });
    expect(within(nav).getAllByRole('link', { name: 'Administration' })).toHaveLength(1);
  });
});

describe('document title', () => {
  it.each(PAGES.flatMap((p) => (['fr', 'en'] as const).map((lng) => ({ ...p, lng }))))(
    '[PLT-03] [PFR-020] $path in $lng sets the title through app.documentTitle',
    async ({ path, page, lng, signedIn }) => {
      await renderAt(path, lng, { signedIn: signedIn === true });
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
    async ({ path, heading, lng, signedIn }) => {
      const { container } = await renderAt(path, lng, { signedIn: signedIn === true });
      await screen.findByRole('heading', { level: 1, name: heading(msg(lng)) });
      expect(await axe(container)).toHaveNoViolations();
    },
  );
});

describe('language switch', () => {
  it('[PLT-03] [PFR-020] [FR-033] switching to English re-renders the shell, title and <html lang>', async () => {
    const user = userEvent.setup();
    await renderAt('/app', 'fr', { signedIn: true });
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
    await renderAt('/', 'en', { signedIn: true });
    await screen.findByRole('heading', { level: 1 });

    const toggle = screen.getByRole('button', { name: 'Menu' });
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', nav.id);
    expect(nav).not.toHaveClass('shell-nav--open');

    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Close menu' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(nav).toHaveClass('shell-nav--open');

    await user.click(screen.getByRole('link', { name: 'My space' }));
    await screen.findByRole('heading', { level: 1, name: msg('en').placeholders.app.title });
    expect(await screen.findByRole('button', { name: 'Menu' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('[FR-037] the stylesheet collapses the menu below 48rem and avoids horizontal scroll', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/styles/layout.css', 'utf8');
    expect(css).toMatch(/\.shell-nav\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(
      /@media \(min-width: 48rem\)[\s\S]*\.shell-menu-toggle\s*\{\s*display:\s*none/,
    );
    expect(css).toMatch(/\.shell-header__inner\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it('[FR-039] [FR-041] [NFR-022] banners and extra nav items render in their slots without axe violations', async () => {
    await initI18n({ lng: 'fr' });
    const router = createMemoryRouter(
      [
        {
          element: (
            <Layout
              banners={
                <div role="status" aria-label="Hors ligne">
                  Vous �tes hors ligne
                </div>
              }
              navExtra={
                <li>
                  <a href="/x">Connexion</a>
                </li>
              }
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
    expect(
      within(screen.getByRole('navigation', { name: 'Navigation principale' })).getByRole('link', {
        name: 'Connexion',
      }),
    ).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });
  it('[US-072] [FR-211] the feedback slot renders in the footer', async () => {
    await initI18n({ lng: 'en' });
    const router = createMemoryRouter(
      [
        {
          element: <Layout feedback={<button type="button">Send feedback</button>} />,
          children: [{ path: '/', element: <h1>Home</h1> }],
        },
      ],
      { initialEntries: ['/'] },
    );
    render(<RouterProvider router={router} />);
    const footer = await screen.findByRole('contentinfo');
    expect(within(footer).getByRole('button', { name: 'Send feedback' })).toBeVisible();
  });
});

describe('001 auth routes and shell integration (T044)', () => {
  it('[US-003] [FR-011] a signed-out visitor on /app is redirected to /sign-in and the target is kept', async () => {
    const { router } = await renderAt('/app/settings/security', 'en');
    await waitFor(
      () => {
        expect(router.state.location.pathname).toBe('/sign-in');
      },
      { timeout: 5000 },
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Sign in' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect((router.state.location.state as { from: { pathname: string } }).from.pathname).toBe(
      '/app/settings/security',
    );
  });

  it.each([
    ['/sign-up', 'Create an account'],
    ['/sign-in', 'Sign in'],
    ['/forgot-password', 'Forgot your password'],
    ['/reset-password', 'New password'],
    ['/verify-email?email=a%40b.be', 'Check your email'],
    ['/sign-in/mfa', 'Two-step verification'],
  ])(
    '[US-001] [US-003] %s is a public lazy route with its own heading and page title',
    async (path, heading) => {
      await renderAt(path, 'en');
      expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      await waitFor(() => {
        expect(document.title).toBe(title('en', heading));
      });
    },
  );

  it('[US-001] [US-003] the home page offers Create account and Sign in, the nav offers Sign in / Create account', async () => {
    await renderAt('/', 'en');
    await screen.findByRole('heading', { level: 1 });
    const main = screen.getByRole('main');
    await waitFor(() => {
      expect(within(main).getByRole('link', { name: 'Create account' })).toHaveAttribute(
        'href',
        '/sign-up',
      );
    });
    expect(within(main).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/sign-in');
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(nav).getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Create account' })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('[US-003] [US-015] signed in: the nav shows Settings and Sign out, and Sign out returns to the home page', async () => {
    const user = userEvent.setup();
    const { router } = await renderAt('/app', 'en', { signedIn: true });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    expect(await within(nav).findByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/app/settings',
    );
    expect(within(nav).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: 'Sign out' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/');
    });
    expect(auth.signOutThisDevice).toHaveBeenCalledOnce();
    expect(await within(nav).findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('[US-005] [US-016] /app/settings/security renders the lazy security settings for a signed-in user', async () => {
    await renderAt('/app/settings/security', 'en', { signedIn: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Security' })).toBeInTheDocument();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    await waitFor(() => {
      expect(document.title).toBe(title('en', 'Security'));
    });
  });

  it('[US-008] [NFR-024] /app/settings renders the lazy settings hub with its section links', async () => {
    await renderAt('/app/settings', 'en', { signedIn: true });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Account settings' }),
    ).toBeInTheDocument();
    for (const name of ['Profile', 'Notifications', 'Security', 'Privacy and data']) {
      // The shell bell is also named Notifications: look inside the page only.
      expect(within(screen.getByRole('main')).getByRole('link', { name })).toBeInTheDocument();
    }
    await waitFor(() => {
      expect(document.title).toBe(title('en', 'Account settings'));
    });
  });

  it('[US-003] /app/unknown is a 404 inside the guarded area', async () => {
    await renderAt('/app/unknown', 'en', { signedIn: true });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeInTheDocument();
  });

  it.each([
    ['/legal/terms', 'Terms of Use'],
    ['/legal/privacy', 'Privacy Policy'],
  ])('[FR-001] [FR-028] %s renders the legal document', async (path, heading) => {
    await renderAt(path, 'en');
    expect(
      await screen.findByRole('heading', { level: 1, name: heading }, { timeout: 10000 }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe(title('en', heading));
    });
  });

  it('[US-055] [FR-168] /rules is public and renders the rules page without signing in', async () => {
    await renderAt('/rules', 'en');
    expect(
      await screen.findByRole(
        'heading',
        { level: 1, name: 'Rules and sources' },
        { timeout: 10000 },
      ),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe(title('en', 'Rules and sources'));
    });
  });

  it('[FR-039] [FR-041] the offline banner is mounted in the shell and appears when the browser goes offline', async () => {
    await renderAt('/', 'en');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByText(/offline/i)).toBeInTheDocument();
  });

  it('[US-015] [FR-033] signed in: switching language saves it on the account (PUT /v1/me/language)', async () => {
    const user = userEvent.setup();
    await renderAt('/app', 'fr', { signedIn: true });
    await screen.findByRole('heading', { level: 1, name: msg('fr').placeholders.app.title });

    await user.click(screen.getByRole('button', { name: 'English' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: msg('en').placeholders.app.title }),
    ).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/language',
      expect.objectContaining({ method: 'PUT', body: { language: 'en' } }),
    );
  });

  it('[US-015] [FR-033] signed out: switching language does not call the API', async () => {
    const user = userEvent.setup();
    await renderAt('/', 'fr');
    await screen.findByRole('heading', { level: 1 });
    await user.click(screen.getByRole('button', { name: 'English' }));
    await screen.findByRole('heading', { level: 1, name: msg('en').placeholders.home.title });
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[FR-037] [NFR-024] the auth and settings screens are separate lazy chunks', () => {
    const routes = createRoutes();
    const pages = findRoute(routes, 'pages');
    const lazyPaths = (pages?.children ?? []).filter((r) => r.lazy).map((r) => r.path);
    expect(lazyPaths).toEqual(
      expect.arrayContaining([
        'sign-up',
        'verify-email',
        'sign-in',
        'sign-in/mfa',
        'forgot-password',
        'reset-password',
        'admin/*',
      ]),
    );
    expect(findRoute(routes, 'settings')?.lazy).toBeDefined();
    expect(findRoute(routes, 'settings')?.Component).toBeUndefined();
  });
});
