import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { initI18n } from '../../i18n/index.ts';
import { QuickAddDialog } from './QuickAddDialog.tsx';

interface Init {
  method?: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const PET_ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const PET_2 = '01HZZZZZZZZZZZZZZZZZZZZZZY';
const prefs = (emailReminders: boolean): object => ({
  displayName: 'Léa',
  language: 'en',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  notify: {
    emailReminders,
    sendTime: '09:00',
    defaultLeadDays: [7, 0],
    weeklyDigest: false,
    importReadyEmails: true,
  },
  version: 3,
});
const pet = (petId: string, name: string): object => ({
  petId,
  name,
  species: 'dog',
  status: 'active',
  updatedAt: '2026-01-01T10:00:00Z',
});

let pets: object[];
let emailReminders: boolean;
let createError: Error | null;

beforeEach(() => {
  pets = [pet(PET_ID, 'Rex'), pet(PET_2, 'Mia')];
  emailReminders = true;
  createError = null;
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, init?: Init) => {
    if (path === '/v1/me/preferences') return Promise.resolve(prefs(emailReminders));
    if (path === '/v1/pets?view=active') {
      return Promise.resolve({
        items: pets,
        limits: { activePets: pets.length, maxActivePets: 20 },
      });
    }
    if (path === '/v1/reminders' && init?.method === 'POST') {
      return createError
        ? Promise.reject(createError)
        : Promise.resolve({ series: {}, history: [] });
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function renderDialog(props: { date?: string; petId?: string } = {}): Promise<{
  onClose: ReturnType<typeof vi.fn>;
  onCreated: ReturnType<typeof vi.fn>;
  view: ReturnType<typeof render>;
}> {
  window.localStorage.clear();
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <QuickAddDialog {...props} onClose={onClose} onCreated={onCreated} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { onClose, onCreated, view };
}

const posts = (): Init[] =>
  api.apiRequest.mock.calls
    .filter(([p, i]) => p === '/v1/reminders' && i?.method === 'POST')
    .map(([, i]) => i ?? {});

describe('QuickAddDialog', () => {
  it('[US-032] [FR-087] opens on the clicked day with the title field focused', async () => {
    await renderDialog({ date: '2027-05-12' });
    expect(
      await screen.findByRole('dialog', { name: /Add a reminder on 2027-05-12/ }),
    ).toBeInTheDocument();
    const date = await screen.findByLabelText(/^Due date/);
    expect(date).toHaveValue('2027-05-12');
    await waitFor(() => {
      expect(screen.getByLabelText(/^Title/)).toHaveFocus();
    });
  });

  it('[US-032] [FR-090] creates a one-time reminder with the default lead times of the account', async () => {
    const user = userEvent.setup();
    const { onClose, onCreated } = await renderDialog({ date: '2027-05-12', petId: PET_2 });
    await user.type(await screen.findByLabelText(/^Title/), 'Vet visit');
    expect(screen.getByLabelText(/^Pet/)).toHaveValue(PET_2);
    await user.selectOptions(screen.getByLabelText('Category'), 'appointment');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    expect(onCreated).toHaveBeenCalled();
    const [post] = posts();
    expect(post?.body).toMatchObject({
      petId: PET_2,
      title: 'Vet visit',
      category: 'appointment',
      dueDate: '2027-05-12',
      recurrence: { type: 'none' },
      leadDays: [7, 0],
      channels: ['inapp', 'email'],
    });
    expect(post?.headers?.['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it('[US-032] [FR-090] skips the email channel when reminder emails are off in the settings', async () => {
    emailReminders = false;
    const user = userEvent.setup();
    await renderDialog({ date: '2027-05-12' });
    await user.type(await screen.findByLabelText(/^Title/), 'Vet visit');
    await user.selectOptions(screen.getByLabelText(/^Pet/), PET_ID);
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(posts()).toHaveLength(1);
    });
    expect(posts()[0]?.body).toMatchObject({ channels: ['inapp'] });
  });

  it('[US-032] [FR-087] preselects the only active pet', async () => {
    pets = [pet(PET_ID, 'Rex')];
    await renderDialog({ date: '2027-05-12' });
    await waitFor(() => {
      expect(screen.getByLabelText(/^Pet/)).toHaveValue(PET_ID);
    });
  });

  it('[US-032] flags the missing title and pet with a linked summary and sends nothing', async () => {
    const user = userEvent.setup();
    await renderDialog({ date: '2027-05-12' });
    await user.click(await screen.findByRole('button', { name: 'Add' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveFocus();
    await user.click(within(alert).getAllByRole('link')[0]!);
    expect(screen.getByLabelText(/^Pet/)).toHaveFocus();
    expect(posts()).toHaveLength(0);
  });

  it('[US-032] maps a server issue to its field and keeps the dialog open', async () => {
    createError = new ApiClientError({
      status: 400,
      code: 'VALIDATION_FAILED',
      messageKey: 'validation',
      details: { issues: [{ path: 'title', code: 'too_long' }] },
    });
    const user = userEvent.setup();
    const { onClose } = await renderDialog({ date: '2027-05-12', petId: PET_ID });
    await user.type(await screen.findByLabelText(/^Title/), 'x');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findAllByText('This text is too long.')).not.toHaveLength(0);
    expect(screen.getByLabelText(/^Title/)).toHaveAttribute('aria-invalid', 'true');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('[US-032] shows a general error on a server failure', async () => {
    createError = new ApiClientError({
      status: 500,
      code: 'INTERNAL_ERROR',
      messageKey: 'internal',
    });
    const user = userEvent.setup();
    await renderDialog({ date: '2027-05-12', petId: PET_ID });
    await user.type(await screen.findByLabelText(/^Title/), 'Vet visit');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('The reminder could not be saved. Try again.')).toBeVisible();
  });

  it('[US-032] links to the full form with the date and pet', async () => {
    const user = userEvent.setup();
    const { onClose } = await renderDialog({ date: '2027-05-12', petId: PET_ID });
    const link = await screen.findByRole('link', { name: 'More options' });
    expect(link).toHaveAttribute('href', `/app/reminders/new?date=2027-05-12&petId=${PET_ID}`);
    await user.click(link);
    expect(onClose).toHaveBeenCalled();
  });

  it('[US-032] explains that a pet is needed when there is none', async () => {
    pets = [];
    await renderDialog();
    expect(await screen.findByText('Add a pet first to create a reminder.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });

  it('[US-032] Cancel closes the dialog', async () => {
    const user = userEvent.setup();
    const { onClose } = await renderDialog({ date: '2027-05-12' });
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('[NFR-022] has no axe violation', async () => {
    const { view } = await renderDialog({ date: '2027-05-12' });
    await screen.findByLabelText(/^Title/);
    expect(await axe(view.baseElement)).toHaveNoViolations();
  });
});
