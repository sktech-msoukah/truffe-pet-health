import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

type Call = [string, { method?: string; headers?: Record<string, string> }?];
const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
const calls = (): Call[] => api.apiRequest.mock.calls as Call[];
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { initI18n } from '../../i18n/index.ts';
import { DeleteRecordDialog, hasUserManagedReminder } from './DeleteRecordDialog.tsx';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const REC = '01JAAAAAAAAAAAAAAAAAAAAA01';
const SERIES = '01JAAAAAAAAAAAAAAAAAAAAA02';

async function show(
  props: Partial<Parameters<typeof DeleteRecordDialog>[0]> = {},
  lng: 'en' | 'fr' = 'en',
) {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <DeleteRecordDialog
          open
          onClose={onClose}
          onDeleted={onDeleted}
          petId={PET}
          petName="Rex"
          recordId={REC}
          category="vaccination"
          title="Vaccination"
          version={3}
          linkedReminders={[]}
          {...props}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { ...view, onClose, onDeleted };
}

const userReminder = [
  { seriesId: SERIES, kind: 'reminder' as const, state: 'active' as const, managed: false },
];

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('DeleteRecordDialog', () => {
  it('[US-030] [FR-082] [CL-14] confirms, sends DELETE with If-Match and reports the deletion', async () => {
    api.apiRequest.mockResolvedValue(undefined);
    const user = userEvent.setup();
    const { onDeleted, baseElement } = await show();
    expect(screen.getByRole('dialog', { name: 'Delete this record?' })).toBeInTheDocument();
    expect(screen.queryByRole('group')).toBeNull();
    expect(await axe(baseElement)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Delete the record' }));
    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalledTimes(1);
    });
    const [path, options] = calls()[0]!;
    expect(path).toBe(`/v1/pets/${PET}/records/${REC}`);
    expect(options?.method).toBe('DELETE');
    expect(options?.headers?.['if-match']).toBe('"v3"');
  });

  it('[US-030] [FR-082] [CL-14] an active user reminder forces a choice, sent as ?reminders=', async () => {
    api.apiRequest.mockResolvedValue(undefined);
    const user = userEvent.setup();
    const { onDeleted, baseElement } = await show({ linkedReminders: userReminder });
    expect(hasUserManagedReminder(userReminder)).toBe(true);
    const confirm = screen.getByRole('button', { name: 'Delete the record' });
    expect(screen.getByRole('group', { name: /active reminder/ })).toBeInTheDocument();
    expect(confirm).toBeDisabled();
    expect(await axe(baseElement)).toHaveNoViolations();
    await user.click(screen.getByRole('radio', { name: 'Keep the reminder' }));
    await user.click(confirm);
    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalled();
    });
    expect(calls()[0]![0]).toBe(`/v1/pets/${PET}/records/${REC}?reminders=keep`);
  });

  it('[FR-082] managed series (dose, appointment) need no question; a course says its doses go too', async () => {
    const managed = [{ ...userReminder[0]!, kind: 'dose' as const, managed: true }];
    expect(hasUserManagedReminder(managed)).toBe(false);
    await show({ category: 'medication', linkedReminders: managed });
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByText(/doses of this course/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete the record' })).toBeEnabled();
  });

  it('[FR-082] a 202 "deleting" answer says it is still running and keeps the dialog open', async () => {
    api.apiRequest.mockResolvedValue({ status: 'deleting' });
    const user = userEvent.setup();
    const { onDeleted } = await show({ category: 'medication' });
    await user.click(screen.getByRole('button', { name: 'Delete the record' }));
    expect(await screen.findByText(/still running/)).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('[US-030] [FR-213] a 409 shows the conflict message and blocks the delete until reloaded', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'errors.versionConflict',
        details: { current: {} },
      }),
    );
    const user = userEvent.setup();
    const { onClose } = await show();
    await user.click(screen.getByRole('button', { name: 'Delete the record' }));
    expect(await screen.findByText('This record changed on another device')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete the record' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('[US-030] another failure shows an error and nothing is lost; Keep closes', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 500, code: 'INTERNAL_ERROR', messageKey: 'errors.internal' }),
    );
    const user = userEvent.setup();
    const { onClose, onDeleted } = await show();
    await user.click(screen.getByRole('button', { name: 'Delete the record' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be deleted');
    expect(onDeleted).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Keep the record' }));
    expect(onClose).toHaveBeenCalled();
  });
});
