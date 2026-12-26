import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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
import { PET, REC, appointment, freezeToday, renderRecord } from './test-utils.tsx';

freezeToday();

let record: Record<string, unknown>;
let writeError: Error | null;

function posts(suffix: string) {
  return api.apiRequest.mock.calls.filter(([p]) => String(p).endsWith(suffix)) as [
    string,
    { body?: Record<string, unknown>; headers: Record<string, string> },
  ][];
}

beforeEach(() => {
  api.apiRequest.mockReset();
  record = appointment();
  writeError = null;
  api.apiRequest.mockImplementation((path: string) => {
    if (path.endsWith('/complete') || path.endsWith('/cancel')) {
      if (writeError) return Promise.reject(writeError);
      record = appointment({
        status: path.endsWith('/complete') ? 'completed' : 'cancelled',
        linkedReminders: [],
        version: 4,
      });
      return Promise.resolve(record);
    }
    if (path.includes('/records/')) return Promise.resolve(record);
    return Promise.resolve({
      pet: { petId: PET, name: 'Rex', species: 'dog', status: 'active', version: 1 },
      derived: { readOnly: false, frenchCategoryApplicable: false },
      warnings: [],
    });
  });
});

describe('CompleteAppointmentDialog', () => {
  it('[US-028] [FR-077] [R-18] "Yes" arrives with the state: the form opens PREFILLED and the state is cleared', async () => {
    const { container } = await renderRecord({ state: { completeAppointment: true } });
    const dialog = await screen.findByRole('dialog', { name: 'Confirm the visit' });
    expect(within(dialog).getByLabelText(/^Date/)).toHaveValue('2026-12-24');
    expect(within(dialog).getByLabelText('Time (optional)')).toHaveValue('10:30');
    expect(within(dialog).getByLabelText(/Type of visit/)).toHaveValue('check_up');
    expect(within(dialog).getByLabelText('Reason')).toHaveValue('Annual check');
    expect(within(dialog).getByLabelText('Vet')).toHaveValue('Dr Martin');
    expect(within(dialog).getByLabelText('Clinic')).toHaveValue('Clinique du Parc');
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent('|null');
    });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-077] without the state the page asks the question and the form opens on "Yes, it took place"', async () => {
    const user = userEvent.setup();
    await renderRecord();
    expect(await screen.findByText('Did this appointment take place?')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Yes, it took place' }));
    expect(await screen.findByRole('dialog', { name: 'Confirm the visit' })).toBeInTheDocument();
  });

  it('[FR-077] confirming sends the edited fields with If-Match, then shows the confirmation', async () => {
    const user = userEvent.setup();
    await renderRecord({ state: { completeAppointment: true } });
    const dialog = await screen.findByRole('dialog', { name: 'Confirm the visit' });
    const vet = within(dialog).getByLabelText('Vet');
    await user.clear(vet);
    await user.type(vet, 'Dr Durand');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm the visit' }));
    await waitFor(() => {
      expect(posts('/complete')).toHaveLength(1);
    });
    const [path, options] = posts('/complete')[0]!;
    expect(path).toBe(`/v1/pets/${PET}/records/${REC}/complete`);
    expect(options.body).toEqual({
      date: '2026-12-24',
      time: '10:30',
      visitType: 'check_up',
      reason: 'Annual check',
      vetName: 'Dr Durand',
      clinic: 'Clinique du Parc',
    });
    expect(options.headers['if-match']).toBe('"v3"');
    expect(await screen.findByText('Visit recorded.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('[FR-077] a visit date later than today is refused before sending', async () => {
    const user = userEvent.setup();
    await renderRecord({ state: { completeAppointment: true } });
    const dialog = await screen.findByRole('dialog', { name: 'Confirm the visit' });
    const date = within(dialog).getByLabelText(/^Date/);
    fireEvent.change(date, { target: { value: '2099-01-01' } });
    await user.click(within(dialog).getByRole('button', { name: 'Confirm the visit' }));
    expect(
      await within(dialog).findByText('The visit date cannot be later than today.'),
    ).toBeInTheDocument();
    expect(posts('/complete')).toHaveLength(0);
  });

  it('[FR-077] appointment_not_due from the server is explained', async () => {
    const user = userEvent.setup();
    writeError = new ApiClientError({
      status: 400,
      code: 'VALIDATION_FAILED',
      messageKey: 'errors:validation',
      details: { issues: [{ path: [], code: 'appointment_not_due' }] },
    });
    await renderRecord({ state: { completeAppointment: true } });
    const dialog = await screen.findByRole('dialog', { name: 'Confirm the visit' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirm the visit' }));
    expect(
      await within(dialog).findByText('The appointment can be confirmed from its day.'),
    ).toBeInTheDocument();
  });

  it('[FR-077] "No, it did not" asks first, then cancels the appointment with If-Match', async () => {
    const user = userEvent.setup();
    await renderRecord();
    await user.click(await screen.findByRole('button', { name: 'No, it did not' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this appointment?' });
    expect(posts('/cancel')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel the appointment' }));
    await waitFor(() => {
      expect(posts('/cancel')).toHaveLength(1);
    });
    expect(posts('/cancel')[0]![1].headers['if-match']).toBe('"v3"');
    expect(await screen.findByText('Appointment cancelled.')).toBeInTheDocument();
  });

  it('[FR-076] a future appointment offers Cancel and the date change, not the question', async () => {
    record = appointment({ date: '2099-01-01' });
    await renderRecord();
    expect(
      await screen.findByRole('button', { name: 'Cancel the appointment' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Change the date or time' })).toBeInTheDocument();
    expect(screen.queryByText('Did this appointment take place?')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yes, it took place' })).toBeNull();
  });
});
