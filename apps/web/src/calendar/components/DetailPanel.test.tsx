import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { ApiClientError } from '../../api/client.ts';
import { DetailPanel } from './DetailPanel.tsx';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const SERIES = '01JAAAAAAAAAAAAAAAAAAAAAAA';
const OCC = `${PET}.${SERIES}.000001`;

function detail(
  occ: Record<string, unknown> = {},
  actions: string[] = ['done', 'snooze', 'skip', 'reschedule', 'edit', 'cancel_series'],
  series: Record<string, unknown> = {},
) {
  return {
    occurrence: {
      occurrenceId: OCC,
      seriesId: SERIES,
      petId: PET,
      seq: 1,
      title: 'Rabies booster',
      category: 'vaccination',
      dueDate: '2027-03-03',
      dueTime: '09:30',
      state: 'scheduled',
      snoozed: false,
      projected: true,
      version: 0,
      ...occ,
    },
    series: { seriesId: SERIES, petId: PET, recurring: false, version: 4, ...series },
    current: true,
    actions,
  };
}

let current = detail();
let calls: { path: string; opts?: Record<string, unknown> }[] = [];
let failWith: Error | null = null;
const REC = '01JCCCCCCCCCCCCCCCCCCCCCCC';
const record = {
  recordId: REC,
  petId: PET,
  category: 'visit',
  date: '2027-03-03',
  visitType: 'check_up',
  origin: 'manual',
  documents: [],
  linkedReminders: [],
  warnings: [],
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z',
  version: 3,
};

function route(path: string, opts?: Record<string, unknown>): Promise<unknown> {
  calls.push({ path, ...(opts ? { opts } : {}) });
  if (path === `/v1/occurrences/${encodeURIComponent(OCC)}` && !opts?.method)
    return Promise.resolve(current);
  if (path.startsWith(`/v1/pets/${PET}/records/`)) {
    if (path.endsWith('/complete') || path.endsWith('/cancel')) {
      return Promise.resolve({ ...record, status: 'completed', version: 4 });
    }
    return Promise.resolve(record);
  }
  if (path.startsWith('/v1/pets/')) return Promise.resolve({ pet: { petId: PET, name: 'Rex' } });
  if (path === '/v1/me/session') return Promise.reject(new Error('no session'));
  if (failWith) return Promise.reject(failWith);
  if (path.endsWith('/done'))
    return Promise.resolve({
      occurrence: current.occurrence,
      series: current.series,
      next: { dueDate: '2028-03-03' },
      recordPrefill: {
        petId: PET,
        category: 'vaccination',
        date: '2027-03-03',
        title: 'Rabies booster',
      },
    });
  return Promise.resolve({ occurrence: current.occurrence, series: current.series });
}

function Probe() {
  const l = useLocation();
  return <output data-testid="loc">{l.pathname + l.search}</output>;
}

async function show(onClose = vi.fn()) {
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Probe />
          <Routes>
            <Route path="*" element={<DetailPanel occurrenceId={OCC} onClose={onClose} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByRole('group', { name: 'Actions on this item' });
  return { ...view, onClose };
}

const post = (suffix: string) =>
  calls.find((c) => c.path.endsWith(suffix) && c.opts?.method !== undefined);

beforeEach(() => {
  current = detail();
  calls = [];
  failWith = null;
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation(route);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('DetailPanel', () => {
  it('[FR-086] is a labelled modal dialog with the occurrence and only the allowed actions; axe clean', async () => {
    const { container } = await show();
    const dialog = screen.getByRole('dialog', { name: 'Item details' });
    expect(within(dialog).getByText('Scheduled')).toBeInTheDocument();
    expect(await within(dialog).findByText('Rex')).toBeInTheDocument();
    for (const name of [
      'Mark as done',
      'Skip this occurrence',
      'Reschedule',
      'Edit',
      'Cancel reminder',
    ])
      expect(within(dialog).getByRole('button', { name })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Turn reminders back on' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Delete reminder' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-086] offers "Open record" only with a sourceRecordId', async () => {
    current = detail({}, ['open_record'], { sourceRecordId: '01JBBBBBBBBBBBBBBBBBBBBBBB' });
    const user = userEvent.setup();
    const first = await show();
    await user.click(screen.getByRole('button', { name: 'Open record' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(
      '/app/pets/' + PET + '/records/01JBBBBBBBBBBBBBBBBBBBBBBB',
    );
    first.unmount();
    current = detail({}, ['open_record']);
    await show();
    expect(screen.queryByRole('button', { name: 'Open record' })).toBeNull();
  });

  it('[FR-093] done sends an idempotency key and announces the next date', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Mark as done' }));
    expect(await screen.findByText(/Marked as done\./)).toBeInTheDocument();
    const done = post('/done');
    expect((done?.opts?.headers as Record<string, string>)['idempotency-key']).toMatch(/.{16,}/);
  });

  it('[FR-093] [OQ-5] shows the record prefill offer (flag removed by 005)', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Mark as done' }));
    expect(await screen.findByText('Save to the health record?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Prepare the entry' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(`/app/pets/${PET}/records/new`);
  });

  it('[FR-088] reschedules with the keyboard through native date and time inputs (If-Match 0 when projected)', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Reschedule' }));
    const date = await screen.findByLabelText(/New date/);
    expect(date).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText(/New time/)).toHaveAttribute('type', 'time');
    await user.clear(date);
    await user.type(date, '2027-04-01');
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(post('/reschedule')).toBeDefined();
    });
    const sent = post('/reschedule')!.opts as { body: unknown; headers: Record<string, string> };
    expect(sent.body).toEqual({ dueDate: '2027-04-01', dueTime: '09:30' });
    expect(sent.headers['if-match']).toBe('"v0"');
    expect(await screen.findByText(/Item moved to/)).toBeInTheDocument();
  });

  it('[FR-095] skips with an optional reason', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Skip this occurrence' }));
    await user.type(await screen.findByLabelText('Reason (optional)'), 'Away');
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(post('/skip')?.opts?.body).toEqual({ reason: 'Away' });
    });
  });

  it('[FR-094] snoozes with a preset from the menu', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Snooze reminders' }));
    await user.click(screen.getByRole('menuitem', { name: '3 days' }));
    await waitFor(() => {
      expect(post('/snooze')?.opts?.body).toEqual({ preset: '3d' });
    });
  });

  it('[FR-096] unsnoozes when the server allows it', async () => {
    current = detail({ snoozed: true, snoozedUntil: '2027-03-10' }, ['unsnooze']);
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Turn reminders back on' }));
    await waitFor(() => {
      expect(post('/snooze')?.opts?.method).toBe('DELETE');
    });
  });

  it('[FR-088] asks the scope before editing a recurring series', async () => {
    current = detail({}, ['edit'], { recurring: true });
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(await screen.findByLabelText('This and following occurrences'));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(
      `/app/reminders/${SERIES}/edit?occurrence=${encodeURIComponent(OCC)}&scope=following`,
    );
  });

  it('[FR-097] cancels the series after confirmation with the series version', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Cancel reminder' }));
    const confirm = await screen.findByRole('dialog', { name: 'Cancel this reminder?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel reminder' }));
    await waitFor(() => {
      expect(post('/cancel')).toBeDefined();
    });
    expect((post('/cancel')!.opts?.headers as Record<string, string>)['if-match']).toBe('"v4"');
  });

  it('[NFR-022] shows a conflict message in an alert', async () => {
    failWith = new ApiClientError({ status: 409, code: 'VERSION_CONFLICT', messageKey: 'x' });
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Skip this occurrence' }));
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This item changed in the meantime');
  });

  it('[NFR-022] shows not-found and error states, never a blank dialog', async () => {
    api.apiRequest.mockImplementation(() =>
      Promise.reject(new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'x' })),
    );
    const i18n = await initI18n({ lng: 'en' });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <MemoryRouter>
            <DetailPanel occurrenceId={OCC} onClose={vi.fn()} />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(await screen.findByText('This item no longer exists.')).toBeInTheDocument();
  });

  it('[NFR-022] Escape closes the panel', async () => {
    const user = userEvent.setup();
    const { onClose } = await show();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('DetailPanel by kind [CL-18]', () => {
  it('[FR-076] [DISC-5] dose: dosage verbatim, DISC-5, Given, Skipped, Open course; axe clean', async () => {
    current = {
      ...detail({ category: 'medication', title: 'Metacam' }, ['done', 'skip', 'open_course'], {
        kind: 'dose',
        sourceRecordId: REC,
      }),
      record: {
        recordId: REC,
        category: 'medication',
        title: 'Metacam',
        dosageText: '0,5 ml / 12 h',
      },
    } as typeof current;
    const user = userEvent.setup();
    const { container } = await show();
    const dialog = screen.getByRole('dialog', { name: 'Item details' });
    expect(within(dialog).getByText('0,5 ml / 12 h')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Dosage as prescribed by your vet. Truffe does not check or calculate doses.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Managed by a medication course')).toBeInTheDocument();
    for (const name of ['Given', 'Skipped', 'Open course'])
      expect(within(dialog).getByRole('button', { name })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Reschedule' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(within(dialog).getByRole('button', { name: 'Skipped' }));
    await waitFor(() => {
      expect(post('/skip')).toBeDefined();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Open course' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(`/app/pets/${PET}/records/${REC}`);
  });

  it('[FR-071] appointment before its day: Open appointment and Snooze, no Took place', async () => {
    current = detail(
      { category: 'appointment', title: 'Vet visit' },
      ['snooze', 'cancel_appointment', 'open_record'],
      {
        kind: 'appointment',
        sourceRecordId: REC,
      },
    );
    const user = userEvent.setup();
    const { container } = await show();
    const dialog = screen.getByRole('dialog', { name: 'Item details' });
    expect(within(dialog).getByRole('button', { name: 'Snooze reminders' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Took place' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(within(dialog).getByRole('button', { name: 'Open appointment' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(`/records/${REC}`);
  });

  it('[US-029] [FR-076] the appointment detail shows the clinic of the record (006)', async () => {
    current = detail({ category: 'appointment', title: 'Vet visit' }, ['snooze', 'open_record'], {
      kind: 'appointment',
      sourceRecordId: REC,
    });
    Object.assign(record, { clinic: 'Clinique du Parc' });
    try {
      await show();
      const dialog = screen.getByRole('dialog', { name: 'Item details' });
      expect(await within(dialog).findByText('Clinique du Parc')).toBeInTheDocument();
      expect(within(dialog).getByText('Clinic')).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(record, 'clinic');
    }
  });

  it('[FR-071] appointment once past: Took place opens the prefilled completion form (R-18), Cancelled asks first', async () => {
    current = detail(
      { category: 'appointment', title: 'Vet visit' },
      ['complete_appointment', 'cancel_appointment', 'open_record'],
      { kind: 'appointment', sourceRecordId: REC },
    );
    const user = userEvent.setup();
    await show();
    const took = await screen.findByRole('button', { name: 'Took place' });
    await user.click(took);
    expect(screen.getByTestId('loc')).toHaveTextContent(`/records/${REC}`);
    expect(post('/complete')).toBeUndefined();

    await user.click(screen.getByRole('button', { name: 'Cancelled' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel the appointment' }));
    await waitFor(() => {
      expect(post('/cancel')).toBeDefined();
    });
  });

  it('[FR-084] a reminder with a source record offers Open record', async () => {
    current = detail({}, ['open_record'], { sourceRecordId: REC });
    await show();
    expect(screen.getByRole('button', { name: 'Open record' })).toBeInTheDocument();
  });
});
