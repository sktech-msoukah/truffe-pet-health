import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { initI18n } from '../i18n/index.ts';
import { ReminderFormPage } from './ReminderFormPage.tsx';

interface Init {
  method?: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const PET_ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const PET_2 = '01HZZZZZZZZZZZZZZZZZZZZZZY';
const SERIES_ID = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const PREFS = {
  displayName: 'Léa',
  language: 'en',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  notify: {
    emailReminders: true,
    sendTime: '09:00',
    defaultLeadDays: [7, 0],
    weeklyDigest: false,
    importReadyEmails: true,
  },
  version: 3,
};
const PETS = {
  items: [
    {
      petId: PET_ID,
      name: 'Rex',
      species: 'dog',
      status: 'active',
      updatedAt: '2026-01-01T10:00:00Z',
    },
    {
      petId: PET_2,
      name: 'Mia',
      species: 'cat',
      status: 'active',
      updatedAt: '2026-01-01T10:00:00Z',
    },
  ],
  limits: { activePets: 2, maxActivePets: 20 },
};
const occurrence = {
  occurrenceId: `${SERIES_ID}.${SERIES_ID}.000001`,
  seriesId: SERIES_ID,
  petId: PET_ID,
  seq: 1,
  title: 'Deworming',
  category: 'antiparasitic',
  dueDate: '2027-03-10',
  dueTime: null,
  state: 'scheduled',
  snoozed: false,
  projected: false,
  notes: null,
  version: 4,
};
const series = (recurrence: unknown, recurring: boolean, state = 'active'): object => ({
  seriesId: SERIES_ID,
  petId: PET_ID,
  title: 'Deworming',
  category: 'antiparasitic',
  anchorDate: '2027-03-10',
  dueTime: null,
  recurrence,
  repeatFrom: 'completion',
  leadDays: [3],
  channels: ['inapp', 'email'],
  notes: null,
  state,
  recurring,
  version: 2,
  createdAt: '2026-01-01T10:00:00Z',
  updatedAt: '2026-01-01T10:00:00Z',
});
const EVERY_3_MONTHS = { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } };

const LATER_ID = `${SERIES_ID}.${SERIES_ID}.000004`;
let detail: object;
let laterActions: string[];
let createError: Error | null;

beforeEach(() => {
  laterActions = ['edit'];
  createError = null;
  detail = { series: series(EVERY_3_MONTHS, true), current: occurrence, history: [] };
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, init?: Init) => {
    if (path === '/v1/me/preferences') return Promise.resolve(PREFS);
    if (path === '/v1/pets?view=active') return Promise.resolve(PETS);
    if (path === '/v1/reminders' && init?.method === 'POST') {
      return createError ? Promise.reject(createError) : Promise.resolve(detail);
    }
    if (path === `/v1/reminders/${SERIES_ID}`) return Promise.resolve(detail);
    if (path.startsWith('/v1/occurrences/') && init?.method === 'PATCH') {
      return Promise.resolve({ occurrence, series: series(EVERY_3_MONTHS, true) });
    }
    if (path === `/v1/occurrences/${LATER_ID}`) {
      return Promise.resolve({
        occurrence: {
          ...occurrence,
          occurrenceId: LATER_ID,
          seq: 4,
          title: 'Deworming June',
          dueDate: '2027-06-10',
          version: 7,
        },
        series: series(EVERY_3_MONTHS, true),
        current: false,
        actions: laterActions,
      });
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

async function renderPage(initialPath = '/app/reminders/new'): Promise<ReturnType<typeof render>> {
  window.localStorage.clear();
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/app/reminders/new" element={<ReminderFormPage />} />
            <Route path="/app/reminders/:seriesId/edit" element={<ReminderFormPage />} />
            <Route path="/app/calendar" element={<p>calendar page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const calls = (path: string, method: string): Init[] =>
  api.apiRequest.mock.calls
    .filter(([p, i]) => (p === path || p.startsWith(path)) && i?.method === method)
    .map(([, i]) => i ?? {});

async function fillBasics(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.selectOptions(await screen.findByLabelText(/^Pet/), PET_ID);
  await user.type(screen.getByLabelText(/^Title/), 'Rabies booster');
  await user.clear(screen.getByLabelText(/^Due date/));
  await user.type(screen.getByLabelText(/^Due date/), '2027-05-01');
}

describe('ReminderFormPage create', () => {
  it('[US-032] [FR-087] flags the required fields, focuses the summary and sends nothing', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole('button', { name: 'Save reminder' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveFocus();
    expect(within(alert).getAllByRole('link').length).toBeGreaterThanOrEqual(2);
    expect(calls('/v1/reminders', 'POST')).toHaveLength(0);
  });

  it('[US-032] [FR-090] pre-selects the account default lead times and the email channel', async () => {
    await renderPage();
    expect(await screen.findByLabelText('7 days before')).toBeChecked();
    expect(screen.getByLabelText('On the day')).toBeChecked();
    expect(screen.getByLabelText('3 days before')).not.toBeChecked();
    expect(screen.getByLabelText('By email')).toBeChecked();
    expect(screen.getByLabelText('In the app')).toBeDisabled();
  });

  it('[US-032] [FR-087] prefills the date and pet from the URL', async () => {
    await renderPage(`/app/reminders/new?date=2027-06-02&petId=${PET_2}`);
    expect(await screen.findByLabelText(/^Due date/)).toHaveValue('2027-06-02');
    expect(screen.getByLabelText(/^Pet/)).toHaveValue(PET_2);
  });

  it('[US-033] [FR-091] creates a recurring reminder with its end rule, once per Idempotency-Key', async () => {
    const user = userEvent.setup();
    await renderPage();
    await fillBasics(user);
    await user.click(screen.getByLabelText('Repeats'));
    await user.clear(screen.getByLabelText('Every'));
    await user.type(screen.getByLabelText('Every'), '2');
    await user.selectOptions(screen.getByLabelText('Unit'), 'week');
    await user.click(screen.getByLabelText('After a number of occurrences'));
    await user.type(screen.getByLabelText('Number of occurrences'), '5');
    await user.click(screen.getByLabelText('The planned due date'));
    await user.click(screen.getByLabelText('3 days before'));
    await user.click(screen.getByLabelText('By email'));
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(await screen.findByText('calendar page')).toBeInTheDocument();
    const [post] = calls('/v1/reminders', 'POST');
    expect(post?.body).toMatchObject({
      petId: PET_ID,
      title: 'Rabies booster',
      dueDate: '2027-05-01',
      recurrence: { type: 'every', every: 2, unit: 'week', ends: { type: 'after', count: 5 } },
      repeatFrom: 'due',
      leadDays: [0, 3, 7],
      channels: ['inapp'],
    });
    expect(post?.headers?.['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it('[FR-090] [US-033] shows lead_exceeds_interval on the lead times and links the summary to it', async () => {
    const user = userEvent.setup();
    await renderPage();
    await fillBasics(user);
    await user.click(screen.getByLabelText('Repeats'));
    await user.selectOptions(screen.getByLabelText('Unit'), 'day');
    await user.clear(screen.getByLabelText('Every'));
    await user.type(screen.getByLabelText('Every'), '3');
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    const summary = await screen.findByRole('alert');
    const link = within(summary).getByRole('link', {
      name: 'The lead time must be shorter than the repetition interval.',
    });
    await user.click(link);
    expect(screen.getByLabelText('On the day')).toHaveFocus();
    expect(calls('/v1/reminders', 'POST')).toHaveLength(0);
  });

  it('[FR-091] [US-033] ends_before_start flags the end date', async () => {
    const user = userEvent.setup();
    await renderPage();
    await fillBasics(user);
    await user.click(screen.getByLabelText('Repeats'));
    await user.click(screen.getByLabelText('On a date'));
    await user.type(screen.getByLabelText('End date'), '2027-04-01');
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(
      await screen.findAllByText('The end date must be on or after the due date.'),
    ).not.toHaveLength(0);
    expect(screen.getByLabelText('End date')).toHaveAttribute('aria-invalid', 'true');
  });

  it('[US-032] [FR-087] maps a server issue to its field by wire code', async () => {
    createError = new ApiClientError({
      status: 400,
      code: 'VALIDATION_FAILED',
      messageKey: 'validation',
      details: { issues: [{ path: 'leadDays.1', code: 'duplicate_lead' }] },
    });
    const user = userEvent.setup();
    await renderPage();
    await fillBasics(user);
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Each lead time can only be chosen once.')).toBeInTheDocument();
    expect(screen.getByLabelText('On the day')).toHaveAttribute('aria-invalid', 'true');
  });

  it('[US-032] shows a general message on a server failure and keeps the input', async () => {
    createError = new ApiClientError({
      status: 500,
      code: 'INTERNAL_ERROR',
      messageKey: 'internal',
    });
    const user = userEvent.setup();
    await renderPage();
    await fillBasics(user);
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(await screen.findByText('The reminder could not be saved. Try again.')).toBeVisible();
    expect(screen.getByLabelText(/^Title/)).toHaveValue('Rabies booster');
  });

  it('[US-032] restores the draft of an interrupted form', async () => {
    window.sessionStorage.setItem(
      'truffe.draft.reminder-form-new',
      JSON.stringify({ title: 'Draft title' }),
    );
    await renderPage();
    await waitFor(() => {
      expect(screen.getByLabelText(/^Title/)).toHaveValue('Draft title');
    });
  });

  it('[NFR-022] has no axe violation', async () => {
    const view = await renderPage();
    await screen.findByLabelText(/^Title/);
    await openRecurrenceOptions(view);
    expect(await axe(view.container)).toHaveNoViolations();
  });
});

async function openRecurrenceOptions(view: ReturnType<typeof render>): Promise<void> {
  const user = userEvent.setup();
  await user.click(within(view.container).getByLabelText('Repeats'));
  await user.click(within(view.container).getByLabelText('After a number of occurrences'));
}

describe('ReminderFormPage edit', () => {
  it('[US-032] [FR-087] for "this occurrence" only locks the series fields and patches the changed ones', async () => {
    const user = userEvent.setup();
    await renderPage(`/app/reminders/${SERIES_ID}/edit`);
    const title = await screen.findByLabelText(/^Title/);
    expect(title).toHaveValue('Deworming');
    expect(screen.getByLabelText('Repeats')).toBeDisabled();
    expect(screen.getByLabelText('3 days before')).toBeDisabled();
    await user.clear(title);
    await user.type(title, 'Deworming tablet');
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(await screen.findByText('calendar page')).toBeInTheDocument();
    const [patch] = calls(`/v1/occurrences/`, 'PATCH');
    expect(patch?.body).toEqual({ scope: 'this', changes: { title: 'Deworming tablet' } });
    expect(patch?.headers?.['if-match']).toBeDefined();
  });

  it('[US-033] [FR-091] for "this and following" sends the changed recurrence and leads', async () => {
    const user = userEvent.setup();
    await renderPage(`/app/reminders/${SERIES_ID}/edit`);
    await screen.findByLabelText(/^Title/);
    await user.click(screen.getByLabelText('This and following occurrences'));
    await user.clear(screen.getByLabelText('Every'));
    await user.type(screen.getByLabelText('Every'), '6');
    await user.click(screen.getByLabelText('7 days before'));
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(await screen.findByText('calendar page')).toBeInTheDocument();
    const [patch] = calls(`/v1/occurrences/`, 'PATCH');
    expect(patch?.body).toEqual({
      scope: 'following',
      changes: {
        recurrence: { type: 'every', every: 6, unit: 'month', ends: { type: 'never' } },
        leadDays: [3, 7],
      },
    });
  });

  it('[US-032] [FR-087] edits the occurrence named in the URL, not the current one', async () => {
    const user = userEvent.setup();
    await renderPage(`/app/reminders/${SERIES_ID}/edit?occurrence=${LATER_ID}&scope=this`);
    const title = await screen.findByLabelText(/^Title/);
    expect(title).toHaveValue('Deworming June');
    expect(screen.getByLabelText(/^Due date/)).toHaveValue('2027-06-10');
    await user.type(title, '!');
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(await screen.findByText('calendar page')).toBeInTheDocument();
    const patch = api.apiRequest.mock.calls.find(([, i]) => i?.method === 'PATCH');
    expect(patch?.[0]).toBe(`/v1/occurrences/${LATER_ID}`);
    expect(patch?.[1]?.headers?.['if-match']).toBe('"v7"');
    expect(patch?.[1]?.body).toEqual({ scope: 'this', changes: { title: 'Deworming June!' } });
  });

  it('[US-032] [FR-091] presets the scope from the URL and keeps the switch', async () => {
    const user = userEvent.setup();
    await renderPage(`/app/reminders/${SERIES_ID}/edit?occurrence=${LATER_ID}&scope=following`);
    await screen.findByLabelText(/^Title/);
    expect(screen.getByLabelText('This and following occurrences')).toBeChecked();
    expect(screen.getByLabelText('Repeats')).toBeEnabled();
    await user.click(screen.getByLabelText('This occurrence only'));
    expect(screen.getByLabelText('Repeats')).toBeDisabled();
  });

  it('[US-032] without URL parameters edits the current occurrence with the "this" scope', async () => {
    await renderPage(`/app/reminders/${SERIES_ID}/edit`);
    expect(await screen.findByLabelText(/^Title/)).toHaveValue('Deworming');
    expect(screen.getByLabelText('This occurrence only')).toBeChecked();
    expect(api.apiRequest.mock.calls.some(([p]) => p.includes(LATER_ID))).toBe(false);
  });

  it('[US-032] an occurrence that cannot be edited makes the form read-only', async () => {
    laterActions = ['open_record'];
    await renderPage(`/app/reminders/${SERIES_ID}/edit?occurrence=${LATER_ID}`);
    expect(await screen.findByRole('link', { name: 'Back to the calendar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save reminder' })).toBeNull();
  });

  it('[US-032] reports "nothing to save" when nothing changed', async () => {
    const user = userEvent.setup();
    await renderPage(`/app/reminders/${SERIES_ID}/edit`);
    await screen.findByLabelText(/^Title/);
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(await screen.findAllByText('There is nothing to save.')).not.toHaveLength(0);
    expect(calls('/v1/occurrences/', 'PATCH')).toHaveLength(0);
  });

  it('[US-032] offers a reload after a version conflict', async () => {
    api.apiRequest.mockImplementation((path: string, init?: Init) => {
      if (path === '/v1/me/preferences') return Promise.resolve(PREFS);
      if (path === '/v1/pets?view=active') return Promise.resolve(PETS);
      if (path.startsWith('/v1/occurrences/') && init?.method === 'PATCH') {
        return Promise.reject(
          new ApiClientError({
            status: 409,
            code: 'VERSION_CONFLICT',
            messageKey: 'versionConflict',
          }),
        );
      }
      return Promise.resolve(detail);
    });
    const user = userEvent.setup();
    await renderPage(`/app/reminders/${SERIES_ID}/edit`);
    const title = await screen.findByLabelText(/^Title/);
    await user.type(title, '!');
    await user.click(screen.getByRole('button', { name: 'Save reminder' }));
    expect(
      await screen.findByText('This reminder was changed elsewhere. Reload it, then try again.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();
  });

  it('[US-032] an ended series cannot be edited', async () => {
    detail = { series: series(EVERY_3_MONTHS, true, 'ended'), current: null, history: [] };
    await renderPage(`/app/reminders/${SERIES_ID}/edit`);
    expect(await screen.findByRole('link', { name: 'Back to the calendar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save reminder' })).toBeNull();
  });

  it('[US-032] shows a not-found state', async () => {
    api.apiRequest.mockImplementation((path: string) => {
      if (path === `/v1/reminders/${SERIES_ID}`) {
        return Promise.reject(
          new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'notFound' }),
        );
      }
      return Promise.resolve(PREFS);
    });
    await renderPage(`/app/reminders/${SERIES_ID}/edit`);
    expect(await screen.findByText('This reminder cannot be found.')).toBeVisible();
  });
});
