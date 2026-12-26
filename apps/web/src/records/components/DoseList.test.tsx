import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { DoseList, canMarkDose } from './DoseList.tsx';
import {
  PET,
  REC,
  SERIES,
  TODAY,
  course,
  dose,
  doseList,
  freezeToday,
  renderRecord,
} from './test-utils.tsx';

freezeToday();
import type { RecordView } from '@truffe-pet-health/shared/api/records';

let doses: Record<string, unknown>;
let failMark: Error | null = null;

function callsOf(suffix: string) {
  return api.apiRequest.mock.calls.filter(
    ([path, options]) =>
      typeof path === 'string' &&
      path.endsWith(suffix) &&
      (options as { method?: string } | undefined)?.method === 'POST',
  ) as [string, { headers: Record<string, string> }][];
}

beforeEach(() => {
  api.apiRequest.mockReset();
  failMark = null;
  doses = doseList([]);
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (path.includes('/doses')) return Promise.resolve(doses);
    if (options?.method === 'POST') {
      return failMark
        ? Promise.reject(failMark)
        : Promise.resolve({ occurrence: {}, series: { seriesId: SERIES } });
    }
    return Promise.resolve({});
  });
});

async function show(readOnly = false) {
  return renderRecord({
    element: (
      <DoseList petId={PET} record={course() as unknown as RecordView} readOnly={readOnly} />
    ),
  });
}

describe('canMarkDose', () => {
  it('[FR-071] only past, current and earlier doses of today can be recorded', () => {
    const d = (extra: Record<string, unknown>) => dose(extra) as never;
    expect(canMarkDose(d({ state: 'not_recorded', dueDate: '2026-12-24' }), TODAY, 3)).toBe(true);
    expect(canMarkDose(d({ state: 'due', current: true, seq: 3 }), TODAY, 3)).toBe(true);
    expect(canMarkDose(d({ state: 'due', seq: 2 }), TODAY, 3)).toBe(true);
    expect(canMarkDose(d({ state: 'due', seq: 4 }), TODAY, 3)).toBe(false);
    expect(canMarkDose(d({ state: 'upcoming', dueDate: '2026-12-26' }), TODAY, 3)).toBe(false);
    expect(
      canMarkDose(d({ state: 'upcoming', dueDate: '2026-12-26', current: true }), TODAY, 3),
    ).toBe(false);
    expect(canMarkDose(d({ state: 'given' }), TODAY, 3)).toBe(false);
    expect(canMarkDose(d({ state: 'cancelled' }), TODAY, 3)).toBe(false);
  });
});

describe('DoseList', () => {
  it('[US-027] [FR-071] [FR-073] shows every dose state, "given at 08:14", the dosage verbatim and DISC-5; axe clean', async () => {
    doses = doseList([
      dose({
        seq: 1,
        dueDate: '2026-12-23',
        dueTime: '08:00',
        state: 'given',
        completedAt: '2026-12-23T08:14:00Z',
      }),
      dose({ seq: 2, dueDate: '2026-12-23', dueTime: '20:00', state: 'skipped' }),
      dose({
        seq: 3,
        dueDate: '2026-12-24',
        dueTime: '08:00',
        state: 'not_recorded',
        projected: true,
      }),
      dose({ seq: 4, dueDate: TODAY, dueTime: '08:00', state: 'due', current: true }),
      dose({ seq: 5, dueDate: TODAY, dueTime: '20:00', state: 'upcoming' }),
      dose({ seq: 6, dueDate: '2026-12-26', dueTime: '08:00', state: 'cancelled' }),
    ]);
    const { container } = await show();
    const list = await screen.findByRole('list');
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(6);
    for (const [i, label] of [
      'Given',
      'Skipped',
      'Not recorded',
      'To give',
      'Upcoming',
      'Cancelled',
    ].entries()) {
      expect(
        within(rows[i]!).getByText(label, { selector: '.ui-status__label' }),
      ).toBeInTheDocument();
    }
    expect(within(rows[0]!).getByText('Given at 08:14')).toBeInTheDocument();
    const dosage = container.querySelector('.records-doses__dosage .records-dosage');
    expect(dosage?.textContent).toBe('  1 tablet\n  twice a day  ');
    expect(screen.getByRole('complementary', { name: 'Doses' })).toHaveTextContent(
      'Dosage as prescribed by your vet. Truffe does not check or calculate doses.',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-071] [CL-09] Given and Skipped show only where the server allows them: not on a later dose of today', async () => {
    doses = doseList([
      dose({ seq: 1, dueDate: '2026-12-24', state: 'not_recorded', projected: true }),
      dose({ seq: 2, dueDate: TODAY, dueTime: '08:00', state: 'due', current: true }),
      dose({ seq: 3, dueDate: TODAY, dueTime: '14:00', state: 'due' }),
      dose({ seq: 4, dueDate: TODAY, dueTime: '20:00', state: 'upcoming' }),
      dose({ seq: 5, dueDate: '2026-12-26', state: 'upcoming' }),
    ]);
    await show();
    const rows = within(await screen.findByRole('list')).getAllByRole('listitem');
    expect(within(rows[0]!).getByRole('button', { name: /as given/ })).toBeInTheDocument();
    expect(within(rows[1]!).getByRole('button', { name: /as skipped/ })).toBeInTheDocument();
    for (const row of rows.slice(2)) expect(within(row).queryByRole('button')).toBeNull();
  });

  it('[FR-071] [NFR-034] Given sends one Idempotency-Key and confirms politely; the list is refetched', async () => {
    const user = userEvent.setup();
    doses = doseList([dose({ seq: 1, state: 'due', current: true })]);
    await show();
    await user.click(await screen.findByRole('button', { name: /as given/ }));
    await waitFor(() => {
      expect(callsOf('/done')).toHaveLength(1);
    });
    const [path, options] = callsOf('/done')[0]!;
    expect(path).toBe(`/v1/occurrences/${encodeURIComponent(`${SERIES}.${SERIES}.1`)}/done`);
    expect(options.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    const status = await screen.findByText('Dose recorded as given.');
    expect(status.closest('[role="status"]')).not.toBeNull();
    await waitFor(() => {
      expect(api.apiRequest.mock.calls.filter(([p]) => String(p).includes('/doses'))).toHaveLength(
        2,
      );
    });
  });

  it('[FR-071] Skipped sends If-Match with the dose version', async () => {
    const user = userEvent.setup();
    doses = doseList([dose({ seq: 1, state: 'due', current: true, version: 4 })]);
    await show();
    await user.click(await screen.findByRole('button', { name: /as skipped/ }));
    await waitFor(() => {
      expect(callsOf('/skip')).toHaveLength(1);
    });
    expect(callsOf('/skip')[0]![1].headers['if-match']).toBe('"v4"');
    expect(await screen.findByText('Dose recorded as skipped.')).toBeInTheDocument();
  });

  it('[FR-071] [CL-09] dose_not_current from the server shows its message', async () => {
    const user = userEvent.setup();
    failMark = new ApiClientError({
      status: 409,
      code: 'RESOURCE_READ_ONLY',
      messageKey: 'errors:readOnly',
      details: { reason: 'dose_not_current' },
    });
    doses = doseList([dose({ seq: 1, state: 'due', current: true })]);
    await show();
    await user.click(await screen.findByRole('button', { name: /as given/ }));
    expect(await screen.findByText('Record the earlier doses of today first.')).toBeInTheDocument();
  });

  it('[FR-071] an archived pet has no dose button', async () => {
    doses = doseList([dose({ seq: 1, state: 'due', current: true })]);
    await show(true);
    await screen.findByRole('list');
    expect(screen.queryByRole('button', { name: /as given/ })).toBeNull();
  });

  it('[NFR-002] loading, empty and error states are never blank', async () => {
    let release: (value: unknown) => void = () => undefined;
    api.apiRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await show();
    expect(await screen.findByText('Loading the doses…')).toBeInTheDocument();
    release(doseList([]));
    expect(await screen.findByText('No dose in this period.')).toBeInTheDocument();
  });

  it('[NFR-002] a failed load offers a retry', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockReset();
    api.apiRequest.mockRejectedValueOnce(new Error('boom'));
    api.apiRequest.mockResolvedValue(doseList([dose()]));
    await show();
    expect(
      await screen.findByText('The doses could not be loaded. Try again.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list')).toBeInTheDocument();
    expect(REC).toBeTruthy();
  });
});
