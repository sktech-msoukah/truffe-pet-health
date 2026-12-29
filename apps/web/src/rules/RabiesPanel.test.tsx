import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { initI18n } from '../i18n/index.ts';
import { PET, RULES_USED, status } from './fixtures.ts';
import { RabiesPanel } from './RabiesPanel.tsx';

vi.setConfig({ testTimeout: 40_000 });

async function show(lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <RabiesPanel petId={PET} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => client.apiRequest.mockReset());

describe('RabiesPanel', () => {
  it('[US-051] [FR-154] valid: "92 days left", checks per vaccination, legal basis, version, DISC-4; axe clean', async () => {
    client.apiRequest.mockResolvedValue(status());
    const { container } = await show();
    expect(await screen.findByText(/Valid until 28 Feb 2027, 92 days left/i)).toBeInTheDocument();
    expect(screen.getByText('Rules version used: 2026.1')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: /Vaccination of/ });
    expect(within(list).getAllByText('Passed').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Legal basis' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'EUR-Lex' });
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(screen.getByRole('heading', { name: 'Important information' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-051] [FR-154] not yet valid shows the valid-from date in the French format', async () => {
    client.apiRequest.mockResolvedValue(
      status({ status: 'not_yet_valid', validUntil: undefined, daysLeft: undefined }),
    );
    await show('fr');
    expect((await screen.findAllByText(/Pas encore valide/))[0]).toHaveTextContent('22/03/2026');
  });

  it('[US-051] [FR-154] an English status with the valid-from date reads "not yet valid, valid from"', async () => {
    client.apiRequest.mockResolvedValue(status({ status: 'not_yet_valid' }));
    await show();
    expect(await screen.findByText(/Not yet valid, valid from 22 Mar 2026/)).toBeInTheDocument();
  });

  it('[FR-155] unknown without valid-until prompts for the date and offers the action, no duration assumed', async () => {
    client.apiRequest.mockResolvedValue(
      status({
        status: 'unknown',
        validUntil: undefined,
        daysLeft: undefined,
        missing: ['valid_until'],
        actions: ['enter_valid_until'],
        checks: [],
      }),
    );
    await show();
    expect(
      await screen.findByText(/Enter the “valid until” date as written in the passport/),
    ).toBeInTheDocument();
    expect(screen.getByText(/No validity duration is assumed/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Enter the “valid until” date' })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records?categories=vaccination`,
    );
  });

  it('[FR-154] the "does not count" mark and the invalid reason with advice', async () => {
    client.apiRequest.mockResolvedValue(
      status({
        status: 'invalid',
        failedRule: 'RULE-RAB-1',
        validFrom: undefined,
        validUntil: undefined,
        daysLeft: undefined,
        checks: [
          {
            ruleCode: 'RULE-RAB-1',
            status: 'fail',
            explanationKey: 'check.RULE-RAB-1.fail',
            params: {
              identificationDate: '2026-04-01',
              vaccinationDate: '2026-03-01',
            },
            vaccinationId: '01HZZZZZZZZZZZZZZZZZZZZZZV',
            counts: false,
          },
        ],
      }),
    );
    await show();
    expect(await screen.findByText(/vaccinated before identification/)).toBeInTheDocument();
    expect(
      screen.getByText(/A new vaccination after identification is needed/),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Does not count/).length).toBeGreaterThan(0);
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('[CL-11] a classification set by the owner says "classification set by you"', async () => {
    client.apiRequest.mockResolvedValue(
      status({ classification: { value: 'primary_dose_1', source: 'user' } }),
    );
    await show();
    expect(await screen.findByText(/classification set by you/)).toBeInTheDocument();
  });

  it('[FR-170] a stale rule shows the warning with the official source', async () => {
    client.apiRequest.mockResolvedValue(
      status({ rules: { ...RULES_USED, stale: true, staleRules: ['RULE-RAB-3'] } }),
    );
    await show();
    expect(
      await screen.findByText('These rules may be outdated: check the official source'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Official source for Waiting period' }),
    ).toHaveAttribute('href', 'https://eur-lex.europa.eu/eli/reg/2013/576/oj');
  });

  it('[FR-152] rules unavailable: no result is shown', async () => {
    client.apiRequest.mockResolvedValue(
      status({ status: 'unknown', missing: ['rules_unavailable'], checks: [], rules: null }),
    );
    await show();
    expect(await screen.findByText('Rules being verified')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Important information' })).toBeNull();
  });

  it('[NFR-022] loading and error states, the error can be retried', async () => {
    client.apiRequest.mockRejectedValueOnce(new Error('boom'));
    await show();
    expect(screen.getByText('Computing rabies validity…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be computed/);
    client.apiRequest.mockResolvedValue(status());
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/92 days left/)).toBeInTheDocument();
  });

  it('[FR-154] the "status on another date" field re-queries with that date and resets', async () => {
    client.apiRequest.mockResolvedValue(status());
    await show();
    await screen.findByText(/92 days left/);
    client.apiRequest.mockImplementation((path: string) =>
      Promise.resolve(
        String(path).includes('date=2027-03-10')
          ? status({ date: '2027-03-10', status: 'expired', endedOn: '2027-02-28', checks: [] })
          : status(),
      ),
    );
    fireEvent.change(screen.getByLabelText('Status on another date'), {
      target: { value: '2027-03-10' },
    });
    await waitFor(() => {
      expect(client.apiRequest.mock.calls.at(-1)?.[0]).toBe(
        `/v1/pets/${PET}/rabies-status?date=2027-03-10`,
      );
    });
    expect(await screen.findByText(/Expired on 28 Feb 2027/)).toBeInTheDocument();
    expect(screen.getByText('Status on 10 Mar 2027')).toBeInTheDocument();
    expect(screen.queryByText(/92 days left/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Back to today' }));
    expect(await screen.findByText(/92 days left/)).toBeInTheDocument();
  });

  it('[FR-154] a date out of range shows an error and does not query', async () => {
    client.apiRequest.mockResolvedValue(status());
    await show();
    await screen.findByText(/92 days left/);
    const calls = client.apiRequest.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Status on another date'), {
      target: { value: '1999-01-01' },
    });
    expect(await screen.findByText(/Enter a valid date between/)).toBeInTheDocument();
    expect(client.apiRequest.mock.calls.length).toBe(calls);
  });
});
