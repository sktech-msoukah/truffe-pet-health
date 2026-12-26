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
import { PET, REC, TODAY, course, doseList, freezeToday, renderRecord } from './test-utils.tsx';

freezeToday();

let record: Record<string, unknown>;
let stopError: Error | null;

function stops() {
  return api.apiRequest.mock.calls.filter(([p]) => String(p).endsWith('/stop')) as [
    string,
    { body: Record<string, unknown>; headers: Record<string, string> },
  ][];
}

beforeEach(() => {
  api.apiRequest.mockReset();
  record = course();
  stopError = null;
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (path.endsWith('/stop')) {
      if (stopError) return Promise.reject(stopError);
      record = course({
        version: 3,
        course: { state: 'stopped', stoppedOn: '2026-12-24', stopReason: 'Vet advice' },
      });
      return Promise.resolve(record);
    }
    if (path.includes('/doses')) return Promise.resolve(doseList([]));
    if (path.includes('/records/')) return Promise.resolve(record);
    void options;
    return Promise.resolve({
      pet: { petId: PET, name: 'Rex', species: 'dog', status: 'active', version: 1 },
      derived: { readOnly: false, frenchCategoryApplicable: false },
      warnings: [],
    });
  });
});

describe('StopCourseDialog', () => {
  it('[US-027] [FR-074] opens with the last day set to today, sends If-Match and shows "Stopped on dd/mm/yyyy"; axe clean', async () => {
    const user = userEvent.setup();
    const { container } = await renderRecord();
    await user.click(await screen.findByRole('button', { name: 'Stop the course' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop this course?' });
    const date = within(dialog).getByLabelText(/Last day of treatment/);
    expect(date).toHaveValue(TODAY);
    expect(date).toHaveAttribute('min', '2026-12-20');
    expect(date).toHaveAttribute('max', TODAY);
    await waitFor(() => {
      expect(date).toHaveFocus();
    });
    expect(await axe(dialog)).toHaveNoViolations();
    fireEvent.change(date, { target: { value: '2026-12-24' } });
    await user.type(within(dialog).getByLabelText('Reason (optional)'), 'Vet advice');
    await user.click(within(dialog).getByRole('button', { name: 'Stop the course' }));
    await waitFor(() => {
      expect(stops()).toHaveLength(1);
    });
    const [path, options] = stops()[0]!;
    expect(path).toBe(`/v1/pets/${PET}/records/${REC}/stop`);
    expect(options.body).toEqual({ stoppedOn: '2026-12-24', reason: 'Vet advice' });
    expect(options.headers['if-match']).toBe('"v2"');
    expect(await screen.findByText('Course stopped.')).toBeInTheDocument();
    expect(await screen.findByText(/^Stopped on .*2026/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop the course' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  }, 20_000);

  it('[FR-074] a stop date before a recorded dose shows the server rule on the field', async () => {
    const user = userEvent.setup();
    stopError = new ApiClientError({
      status: 400,
      code: 'VALIDATION_FAILED',
      messageKey: 'errors:validation',
      details: { issues: [{ path: ['stoppedOn'], code: 'stop_before_recorded_dose' }] },
    });
    await renderRecord();
    await user.click(await screen.findByRole('button', { name: 'Stop the course' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Stop the course' }));
    expect(
      await within(dialog).findByText('The last day cannot be before a dose already recorded.'),
    ).toBeInTheDocument();
  });

  it('[FR-213] a conflict opens the shared dialog; Overwrite resends with the current version', async () => {
    const user = userEvent.setup();
    stopError = new ApiClientError({
      status: 409,
      code: 'VERSION_CONFLICT',
      messageKey: 'errors:versionConflict',
      details: {
        current: course({ version: 7, course: { state: 'active', stopReason: 'Other' } }),
      },
    });
    await renderRecord();
    await user.click(await screen.findByRole('button', { name: 'Stop the course' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop this course?' });
    await user.type(within(dialog).getByLabelText('Reason (optional)'), 'Mine');
    await user.click(within(dialog).getByRole('button', { name: 'Stop the course' }));
    const conflict = await screen.findByRole('dialog', {
      name: 'This record changed on another device',
    });
    expect(within(conflict).getByText('Mine')).toBeInTheDocument();
    expect(within(conflict).getByText('Other')).toBeInTheDocument();
    stopError = null;
    await user.click(within(conflict).getByRole('button', { name: 'Overwrite' }));
    await waitFor(() => {
      expect(stops()).toHaveLength(2);
    });
    expect(stops()[1]![1].headers['if-match']).toBe('"v7"');
  });

  it('[US-027] an archived pet has no Stop button', async () => {
    api.apiRequest.mockImplementation((path: string) => {
      if (path.includes('/doses')) return Promise.resolve(doseList([]));
      if (path.includes('/records/')) return Promise.resolve(record);
      return Promise.resolve({
        pet: { petId: PET, name: 'Rex', species: 'dog', status: 'deceased', version: 1 },
        derived: { readOnly: true, frenchCategoryApplicable: false },
        warnings: [],
      });
    });
    await renderRecord();
    await screen.findByRole('heading', { name: 'Medication course' });
    expect(screen.queryByRole('button', { name: 'Stop the course' })).toBeNull();
  });
});
