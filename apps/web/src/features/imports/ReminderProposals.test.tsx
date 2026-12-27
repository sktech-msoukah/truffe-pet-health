import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { initI18n } from '../../i18n/index.ts';
import { ReminderProposals } from './ReminderProposals.tsx';

const IMP = '01JIIIIIIIIIIIIIIIIIIIIIII';
const PET = '01JPPPPPPPPPPPPPPPPPPPPPPP';
const REC = '01JRRRRRRRRRRRRRRRRRRRRRRR';
const P1 = '01JAAAAAAAAAAAAAAAAAAAAAAA';
const P2 = '01JBBBBBBBBBBBBBBBBBBBBBBB';

const base = {
  petId: PET,
  recordId: REC,
  leadDays: [7, 1],
  decision: 'undecided',
};
const create = {
  ...base,
  reminderProposalId: P1,
  kind: 'booster',
  action: 'create',
  title: 'Rabies booster',
  dueDate: '2027-06-01',
};
const update = {
  ...base,
  reminderProposalId: P2,
  kind: 'booster',
  action: 'update',
  title: 'Rabies booster',
  dueDate: '2027-07-01',
  existing: { seriesId: '01JSSSSSSSSSSSSSSSSSSSSSSS', title: 'Old booster', dueDate: '2027-05-01' },
};

function serve(items: unknown[] | Error): void {
  api.apiRequest.mockImplementation(
    (path: string, options: { method?: string; body?: unknown } = {}) => {
      if (options.method === 'POST') {
        const body = options.body as { decision: string; edits?: Record<string, unknown> };
        const source = [create, update].find((p) => path.endsWith(p.reminderProposalId));
        return Promise.resolve({ ...source, ...(body.edits ?? {}), decision: body.decision });
      }
      if (path.endsWith('/reminder-proposals')) {
        return items instanceof Error ? Promise.reject(items) : Promise.resolve({ items });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    },
  );
}

async function show(lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/app/imports/${IMP}/reminders`]}>
          <Routes>
            <Route path="/app/imports/:importId/reminders" element={<ReminderProposals />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const posts = (): { path: string; body: Record<string, unknown> }[] =>
  api.apiRequest.mock.calls
    .filter((c) => (c[1] as { method?: string } | undefined)?.method === 'POST')
    .map((c) => ({ path: c[0] as string, body: (c[1] as { body: Record<string, unknown> }).body }));

beforeEach(() => {
  api.apiRequest.mockReset();
});

// axe is slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

describe('ReminderProposals', () => {
  it('[US-049] [FR-146] lists proposals, accepts one and moves focus to the result, axe clean', async () => {
    serve([create]);
    const user = userEvent.setup();
    const { container } = await show();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Rabies booster' }),
    ).toBeInTheDocument();
    expect(screen.getByText('New reminder')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Accept: Rabies booster' }));
    const result = await screen.findByTestId('reminder-result');
    expect(result).toHaveTextContent('Reminder created.');
    await waitFor(() => {
      expect(result).toHaveFocus();
    });
    expect(posts()[0]?.body).toEqual({ decision: 'accepted' });
    expect(screen.getByRole('link', { name: 'Done' })).toHaveAttribute('href', '/app/imports');
  });

  it('[US-049] [FR-147] update proposal names the reminder, the old and the new date', async () => {
    serve([update]);
    await show();
    expect(
      await screen.findByText(/Update “Old booster” from .*2027.* to .*2027/),
    ).toBeInTheDocument();
  });

  it('[US-049] [FR-146] edit then accept sends the edits; invalid date is refused client-side', async () => {
    serve([create]);
    const user = userEvent.setup();
    await show();
    await user.click(
      await screen.findByRole('button', { name: 'Edit then accept: Rabies booster' }),
    );
    const title = screen.getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Booster rabies');
    await user.clear(screen.getByLabelText('Lead times (days before)'));
    await user.type(screen.getByLabelText('Lead times (days before)'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(screen.getByText(/Enter up to 5 whole numbers/)).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
    await user.clear(screen.getByLabelText('Lead times (days before)'));
    await user.type(screen.getByLabelText('Lead times (days before)'), '14, 2');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await screen.findByTestId('reminder-result');
    expect(posts()[0]?.body).toEqual({
      decision: 'accepted',
      edits: { title: 'Booster rabies', dueDate: '2027-06-01', leadDays: [14, 2] },
    });
  });

  it('[US-049] [FR-146] decline sends declined and says so', async () => {
    serve([create]);
    const user = userEvent.setup();
    await show();
    await user.click(await screen.findByRole('button', { name: 'Decline: Rabies booster' }));
    expect(await screen.findByText('Proposal declined.')).toBeInTheDocument();
    expect(posts()[0]?.body).toEqual({ decision: 'declined' });
  });

  it('[US-049] empty state, error state with retry, French', async () => {
    serve([]);
    const { unmount } = await show('fr');
    expect(await screen.findByText('Aucun rappel à proposer')).toBeInTheDocument();
    unmount();
    serve(new Error('boom'));
    await show();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
