// [US-054] [FR-164] trip results history.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getI18n, initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { TripHistory } from './TripHistory.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

function renderIt() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={getI18n()}>
      <QueryClientProvider client={client}>
        <TripHistory tripId="T1" />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
beforeAll(async () => {
  await initI18n({ lng: 'en' });
  await loadTravelI18n();
});
beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('[US-054] [FR-164] TripHistory', () => {
  it('shows an empty state', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    renderIt();
    expect(await screen.findByText('No earlier result.')).toBeTruthy();
  });

  it('lists results with the overall word, version and trigger', async () => {
    api.apiRequest.mockResolvedValue({
      items: [
        {
          evaluatedAt: '2026-12-01T10:00:00Z',
          overall: 'action_needed',
          resultHash: 'a'.repeat(64),
          trigger: 'rules_published',
          rules: { version: 'v7' },
        },
      ],
    });
    renderIt();
    const row = await screen.findByText(/Action needed/);
    expect(row.textContent).toContain('v7');
    expect(row.textContent).toContain('New rules version');
  });

  it('shows an error', async () => {
    api.apiRequest.mockRejectedValue(new Error('x'));
    renderIt();
    expect(await screen.findByText('This trip could not be loaded.')).toBeTruthy();
  });
});
