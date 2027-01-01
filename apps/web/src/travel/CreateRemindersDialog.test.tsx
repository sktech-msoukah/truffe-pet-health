// [US-056] [FR-171] [FR-172] [NFR-022] reminders dialog and trip section.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { getI18n, initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { CreateRemindersDialog } from './CreateRemindersDialog.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ'.slice(0, 26);
const ids = ['0123456789ABCDEF', '123456789ABCDEFG', '23456789ABCDEFGH'];
const proposal = (i: number, created = false) => ({
  proposalId: ids[i]!,
  kind: (['ech_window_opens', 'vaccinate_by', 'passport_before'] as const)[i]!,
  petId: PET,
  title: 't',
  dueDate: '2026-12-15',
  dueTime: i === 0 ? '10:00' : null,
  leadDays: [1],
  created,
});
const names = { [PET]: 'Rex' };

function wrap(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={getI18n()}>
      <QueryClientProvider client={client}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
const dialog = (proposals = [proposal(0), proposal(1), proposal(2)], onClose = vi.fn()) => (
  <CreateRemindersDialog
    open
    onClose={onClose}
    tripId="T1"
    proposals={proposals}
    petNames={names}
    destination="Ireland"
  />
);
const created = (n: number) => ({
  created: Array.from({ length: n }, () => ({})),
  existing: [],
  proposals: [],
});

beforeAll(async () => {
  await initI18n({ lng: 'en' });
  await loadTravelI18n();
});
beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('[US-056] [FR-171] CreateRemindersDialog', () => {
  it('[FR-171] nothing is created without confirmation (closing sends no request)', async () => {
    const onClose = vi.fn();
    wrap(dialog(undefined, onClose));
    await userEvent.click(screen.getAllByRole('checkbox', { hidden: true })[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    expect(onClose).toHaveBeenCalled();
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[FR-171] creates exactly the selected proposal; the confirm button needs a selection', async () => {
    api.apiRequest.mockResolvedValue({
      created: [{}],
      existing: [],
      proposals: [proposal(0, true), proposal(1), proposal(2)],
    });
    wrap(dialog());
    const confirm = screen.getByRole('button', {
      name: 'Create the selected reminders',
      hidden: true,
    });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getAllByRole('checkbox', { hidden: true })[0]!);
    await userEvent.click(confirm);
    await waitFor(() => {
      expect(api.apiRequest).toHaveBeenCalledTimes(1);
    });
    const [, init] = api.apiRequest.mock.calls[0] as [string, { body: { proposalIds: string[] } }];
    expect(init.body.proposalIds).toEqual([ids[0]]);
    expect(await screen.findByText('1 reminder created.')).toBeTruthy();
    const first = screen.getAllByRole('checkbox', { hidden: true })[0] as HTMLInputElement;
    expect(first.disabled).toBe(true);
    expect(screen.getByText('Already created')).toBeTruthy();
  });

  it('[FR-171] "Create all" sends only the proposals not yet created', async () => {
    api.apiRequest.mockResolvedValue(created(2));
    wrap(dialog([proposal(0, true), proposal(1), proposal(2)]));
    await userEvent.click(screen.getByRole('button', { name: 'Create all', hidden: true }));
    await waitFor(() => {
      expect(api.apiRequest).toHaveBeenCalled();
    });
    const [, init] = api.apiRequest.mock.calls[0] as [string, { body: { proposalIds: string[] } }];
    expect(init.body.proposalIds).toEqual([ids[1], ids[2]]);
  });

  it('[FR-171] a 409 proposal_outdated refreshes the list and warns', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'RESOURCE_READ_ONLY',
        messageKey: 'errors:conflict',
        details: {
          reason: 'proposal_outdated',
          proposals: [proposal(2)],
        },
      }),
    );
    wrap(dialog());
    await userEvent.click(screen.getAllByRole('checkbox', { hidden: true })[0]!);
    await userEvent.click(
      screen.getByRole('button', { name: 'Create the selected reminders', hidden: true }),
    );
    expect(await screen.findByText('The deadlines changed. Review the updated list.')).toBeTruthy();
    expect(screen.getAllByRole('checkbox', { hidden: true })).toHaveLength(1);
  });

  it('[NFR-022] has no axe violations and is a modal dialog', async () => {
    const { container } = wrap(dialog());
    expect(document.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    expect(await axe(container)).toHaveNoViolations();
  });
});
