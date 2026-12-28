import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { queryKeys } from '../api/queries.ts';
import { initI18n } from '../i18n/index.ts';
import { TimelinePage } from './TimelinePage.tsx';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const rid = (n: number): string => `01JAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`;
const item = (n: number, extra: Record<string, unknown> = {}) => ({
  recordId: rid(n),
  category: 'vaccination',
  date: '2026-11-28',
  title: `Rabies · Virbac ${n}`,
  origin: 'manual',
  hasReminder: false,
  updatedAt: '2026-11-28T10:00:00Z',
  version: 1,
  ...extra,
});

function petDetail(readOnly = false) {
  return {
    pet: { petId: PET, name: 'Rex', species: 'dog', status: 'active', version: 1 },
    derived: { readOnly, frenchCategoryApplicable: false },
    warnings: [],
  };
}

interface Page {
  items: unknown[];
  nextCursor?: string;
}
function route(pages: Page[] | ((path: string) => Page), readOnly = false) {
  api.apiRequest.mockImplementation((path: string) => {
    if (path.includes('/records')) {
      if (typeof pages === 'function') return Promise.resolve(pages(path));
      const cursor = /cursor=([^&]+)/.exec(path)?.[1];
      return Promise.resolve(pages[cursor ? Number(cursor) : 0]);
    }
    return Promise.resolve(petDetail(readOnly));
  });
}
const recordPaths = (): string[] =>
  (api.apiRequest.mock.calls as [string][]).map((c) => c[0]).filter((p) => p.includes('/records'));

function Where(): React.ReactElement {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

async function show(url = `/app/pets/${PET}/records`, lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.session, {
    sub: 'u',
    status: 'active',
    language: lng,
    timeZone: 'Europe/Paris',
    mfaEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    staffRoles: [],
    pendingAcceptances: [],
    mfaResetPending: false,
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/app/pets/:petId/records" element={<TimelinePage />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('TimelinePage', () => {
  it('[US-030] [FR-080] lists the records newest first as links with category, date, title and badges; axe clean', async () => {
    route([
      {
        items: [
          item(1, {
            category: 'visit',
            status: 'planned',
            title: 'Check-up: <b>annual</b>',
            time: '09:30',
            hasReminder: true,
          }),
          item(2, { origin: 'ai-import', subtitle: 'Dr Martin · Clinic' }),
        ],
      },
    ]);
    const { container } = await show();
    const list = await screen.findByRole('list', { name: 'Health timeline' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const first = within(rows[0]!);
    expect(first.getByRole('link', { name: 'Check-up: <b>annual</b>' })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/${rid(1)}`,
    );
    expect(first.getByText('Planned')).toBeInTheDocument();
    expect(first.getByText('Has a reminder')).toBeInTheDocument();
    expect(first.getByText('Vet visit')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Imported with AI')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Dr Martin · Clinic')).toHaveAttribute('translate', 'no');
    expect(screen.getByRole('heading', { level: 1, name: 'Health timeline' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['vaccination', {}],
    ['antiparasitic', {}],
    ['medication', {}],
    ['visit', { status: 'planned' }],
    ['condition', { status: 'active' }],
  ] as const)(
    '[US-050] [FR-150] [CL-08] an AI-imported %s record shows the "Imported with AI" badge',
    async (category, extra) => {
      route([
        {
          items: [
            item(1, { category, origin: 'ai-import', title: `Record ${category}`, ...extra }),
          ],
        },
      ]);
      const { container } = await show();
      const list = await screen.findByRole('list', { name: 'Health timeline' });
      const row = within(within(list).getAllByRole('listitem')[0]!);
      expect(row.getByText('Imported with AI')).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it('[US-030] [FR-080] shows a loading skeleton, then an announcement of the count', async () => {
    route([{ items: [item(1)] }]);
    await show();
    expect(screen.getByText('Loading the health record…')).toBeInTheDocument();
    await screen.findByRole('list', { name: 'Health timeline' });
    await waitFor(() => {
      expect(screen.getByText('1 record found.')).toBeInTheDocument();
    });
  });

  it('[US-030] [FR-080] no record at all: "No health record yet" with "Add a record"', async () => {
    route([{ items: [] }]);
    const { container } = await show();
    expect(
      await screen.findByRole('heading', { name: 'No health record yet' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Add a record' })[0]).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/new`,
    );
    expect(screen.queryByText('No record matches these filters')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-030] [FR-080] a read-only pet gets no "Add a record" link', async () => {
    route([{ items: [] }], true);
    await show();
    await screen.findByRole('heading', { name: 'No health record yet' });
    expect(screen.queryByRole('link', { name: 'Add a record' })).toBeNull();
    expect(screen.getByText(/archived/)).toBeInTheDocument();
  });

  it('[US-030] [FR-080] filters live in the URL, are sent to the API, and "Clear filters" resets them', async () => {
    route((path) => (path.includes('categories') ? { items: [] } : { items: [item(1)] }));
    const user = userEvent.setup();
    await show(`/app/pets/${PET}/records`);
    await screen.findByRole('list', { name: 'Health timeline' });

    await user.click(screen.getByRole('button', { name: 'Vaccination' }));
    expect(
      await screen.findByRole('heading', { name: 'No record matches these filters' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('?categories=vaccination');
    expect(recordPaths().at(-1)).toContain('categories=vaccination');
    expect(screen.queryByRole('heading', { name: 'No health record yet' })).toBeNull();

    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'sterilisation');
    await user.type(screen.getByLabelText('From'), '2026-01-01');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent('q=sterilisation');
    });
    expect(screen.getByTestId('where')).toHaveTextContent('from=2026-01-01');
    expect(recordPaths().at(-1)).toContain('q=sterilisation');

    await user.click(screen.getAllByRole('button', { name: 'Clear filters' }).at(-1)!);
    await screen.findByRole('list', { name: 'Health timeline' });
    expect(screen.getByTestId('where')).toHaveTextContent(`/app/pets/${PET}/records`);
    expect(screen.getByTestId('where').textContent).not.toContain('?');
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('');
  });

  it('[US-030] [FR-080] filters of the URL are applied on arrival (chips pressed, fields filled)', async () => {
    route([{ items: [item(1)] }]);
    await show(
      `/app/pets/${PET}/records?categories=visit,medication&from=2026-02-01&to=2026-03-01&q=vet`,
    );
    await screen.findByRole('list', { name: 'Health timeline' });
    expect(screen.getByRole('button', { name: 'Vet visit' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Medication' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Vaccination' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByLabelText('From')).toHaveValue('2026-02-01');
    expect(recordPaths()[0]).toContain('categories=medication%2Cvisit');
    expect(recordPaths()[0]).toContain('q=vet');
  });

  it('[FR-080] an inverted range is flagged and cannot be applied', async () => {
    route([{ items: [item(1)] }]);
    const user = userEvent.setup();
    await show();
    await screen.findByRole('list', { name: 'Health timeline' });
    await user.type(screen.getByLabelText('From'), '2026-05-01');
    await user.type(screen.getByLabelText('To'), '2026-04-01');
    expect(
      screen.getByText('The end date must be on or after the start date.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });

  it('[US-030] [FR-080] more than one page: "Show more" follows the signed cursor', async () => {
    route([{ items: [item(1)], nextCursor: '1' }, { items: [item(2)] }]);
    const user = userEvent.setup();
    await show();
    await screen.findByRole('list', { name: 'Health timeline' });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => {
      expect(screen.getAllByRole('listitem')).toHaveLength(2);
    });
    expect(recordPaths().at(-1)).toContain('cursor=1');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('[US-030] a failed load shows an error with "Try again"', async () => {
    let fail = true;
    api.apiRequest.mockImplementation((path: string) => {
      if (!path.includes('/records')) return Promise.resolve(petDetail());
      return fail ? Promise.reject(new Error('boom')) : Promise.resolve({ items: [item(1)] });
    });
    const user = userEvent.setup();
    const { container } = await show();
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Health timeline' })).toBeInTheDocument();
  });

  it('[US-030] French wording and dates', async () => {
    route([{ items: [item(1)] }]);
    await show(`/app/pets/${PET}/records`, 'fr');
    expect(await screen.findByRole('list')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Appliquer' })).toBeInTheDocument();
    expect(screen.getByText(/28\/11\/2026|28 nov/)).toBeInTheDocument();
  });
});
