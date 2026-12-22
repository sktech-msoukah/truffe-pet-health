import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { ExportSection } from './ExportSection.tsx';
import { renderEn } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const READY = {
  exportId: 'E1',
  status: 'ready',
  requestedAt: '2026-12-01T10:00:00Z',
  availableUntil: '2027-12-08T10:00:00Z',
};

function mockList(items: unknown[]): void {
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (path === '/v1/me/exports' && options?.method === 'POST')
      return Promise.resolve({ ...READY, status: 'pending' });
    if (path === '/v1/me/exports') return Promise.resolve({ items });
    if (path.endsWith('/download'))
      return Promise.resolve({
        url: 'https://s3.example/x.zip',
        expiresAt: '2027-01-01T00:00:00Z',
      });
    return Promise.reject(new Error(path));
  });
}

const ui = (props = {}, entry = '/app/settings/privacy') => (
  <MemoryRouter initialEntries={[entry]}>
    <ExportSection {...props} />
  </MemoryRouter>
);

beforeEach(() => {
  api.apiRequest.mockReset();
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

describe('ExportSection', () => {
  it('[US-010] [FR-021] shows the empty state and requests an export', async () => {
    mockList([]);
    const user = userEvent.setup();
    const { container } = await renderEn(ui());
    expect(await screen.findByText('You have not requested any export yet.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Request an export' }));
    await waitFor(() =>
      expect(api.apiRequest).toHaveBeenCalledWith(
        '/v1/me/exports',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    expect(await screen.findByText(/Export requested/)).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-010] [FR-020] downloads through the signed URL fetched on click', async () => {
    mockList([READY]);
    const navigateTo = vi.fn();
    const user = userEvent.setup();
    await renderEn(ui({ navigateTo, now: () => Date.parse('2026-12-22T00:00:00Z') }));
    await user.click(await screen.findByRole('button', { name: 'Download the export' }));
    await waitFor(() => expect(navigateTo).toHaveBeenCalledWith('https://s3.example/x.zip'));
  });

  it('[US-010] [FR-022] an expired export offers a new request', async () => {
    mockList([READY]);
    await renderEn(ui({ now: () => Date.parse('2028-01-01T00:00:00Z') }));
    expect(await screen.findByText('This export has expired.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download the export' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Request a new export' })).toBeTruthy();
  });

  it('[US-010] [FR-022] a 429 shows the retry time', async () => {
    mockList([]);
    const user = userEvent.setup();
    await renderEn(ui());
    await screen.findByText('You have not requested any export yet.');
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({
        status: 429,
        code: 'RATE_LIMITED',
        messageKey: 'exportLimit',
        details: { retryAt: '2026-12-23T10:00:00Z' },
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Request an export' }));
    expect(await screen.findByText(/You can request a new export on/)).toBeTruthy();
  });

  it('[US-010] [FR-021] the ?export deep link focuses the row', async () => {
    mockList([READY]);
    await renderEn(ui({}, '/app/settings/privacy?export=E1'));
    await waitFor(() => expect(document.activeElement?.tagName).toBe('LI'));
  });

  it('[US-010] [FR-021] shows an error state with retry when the list fails', async () => {
    api.apiRequest.mockRejectedValue(new Error('boom'));
    await renderEn(ui());
    expect(await screen.findByText('Your exports could not be loaded.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('[US-010] [FR-021] offline: the request is not sent and a message is shown', async () => {
    mockList([]);
    const user = userEvent.setup();
    await renderEn(ui());
    await screen.findByText('You have not requested any export yet.');
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    window.dispatchEvent(new Event('offline'));
    await user.click(screen.getByRole('button', { name: 'Request an export' }));
    expect(
      api.apiRequest.mock.calls.some(
        (c) => (c[1] as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false);
    expect(await screen.findByText(/offline/i)).toBeTruthy();
  });
});
