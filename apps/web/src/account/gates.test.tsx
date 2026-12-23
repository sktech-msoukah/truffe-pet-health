// Tests of AcceptanceGate, Disc1Gate and LimitedMode (T032); file named after the group.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { AcceptanceGate } from './AcceptanceGate.tsx';
import { Disc1Gate } from './Disc1Gate.tsx';
import { LimitedMode } from './LimitedMode.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

async function show(ui: ReactElement) {
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  api.apiRequest.mockReset();
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

const PENDING = [
  { docType: 'terms', seq: 2 },
  { docType: 'privacy', seq: 3 },
] as const;

describe('AcceptanceGate', () => {
  it('[US-013] [FR-029] lists the pending documents with links and records the acceptance', async () => {
    api.apiRequest.mockResolvedValue({ pending: [] });
    const onAccepted = vi.fn();
    const user = userEvent.setup();
    const { container } = await show(
      <AcceptanceGate pending={PENDING} onAccepted={onAccepted} onDecline={vi.fn()} />,
    );
    expect(screen.getByRole('link', { name: /Terms of Use/ }).getAttribute('href')).toBe(
      '/legal/terms',
    );
    expect(screen.getAllByText(/Version/)).toHaveLength(2);
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'I accept' }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalled());
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/acceptances',
      expect.objectContaining({ body: { items: [...PENDING] } }),
    );
  });

  it('[US-013] [FR-029] declining switches to limited mode and a failure shows an error', async () => {
    const onDecline = vi.fn();
    const user = userEvent.setup();
    await show(<AcceptanceGate pending={PENDING} onAccepted={vi.fn()} onDecline={onDecline} />);
    await user.click(screen.getByRole('button', { name: 'Continue in limited mode' }));
    expect(onDecline).toHaveBeenCalled();
    api.apiRequest.mockRejectedValue(new Error('x'));
    await user.click(screen.getByRole('button', { name: 'I accept' }));
    expect(
      await screen.findByText('Your acceptance could not be recorded. Try again.'),
    ).toBeTruthy();
  });
});

describe('Disc1Gate', () => {
  it('[US-014] [FR-031] shows DISC-1 and records the acknowledgement with its seq', async () => {
    api.apiRequest.mockResolvedValue({ pending: [] });
    const onAccepted = vi.fn();
    const user = userEvent.setup();
    const { container } = await show(
      <Disc1Gate item={{ docType: 'disc1', seq: 1 }} onAccepted={onAccepted} />,
    );
    expect(screen.getByText(/does not provide veterinary advice/)).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'I understand' }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalled());
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/acceptances',
      expect.objectContaining({ body: { items: [{ docType: 'disc1', seq: 1 }] } }),
    );
  });
});

describe('LimitedMode', () => {
  it('[US-013] [FR-029] explains the limits and links to Privacy settings', async () => {
    const onReview = vi.fn();
    const user = userEvent.setup();
    const { container } = await show(<LimitedMode onReview={onReview} />);
    expect(screen.getByRole('link', { name: /privacy and data/i }).getAttribute('href')).toBe(
      '/app/settings/privacy',
    );
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Review the documents' }));
    expect(onReview).toHaveBeenCalled();
  });
});
