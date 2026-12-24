import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { AgendaList } from './AgendaList.tsx';
import { item } from '../fixtures.ts';

async function show(onOpen = vi.fn(), lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const items = [
    item({ id: 'b', occurrenceId: 'b', title: 'Later', dueDate: '2026-12-26', dueTime: '09:30' }),
    item({ id: 'a', occurrenceId: 'a', title: 'First', dueDate: '2026-12-24', state: 'overdue' }),
  ];
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <main>
          <AgendaList items={items} today="2026-12-24" todayLabel="Today" onOpen={onOpen} />
        </main>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { ...view, onOpen };
}

describe('AgendaList', () => {
  it('[US-031] [FR-083] groups items by day in date order with a heading per day', async () => {
    await show();
    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings).toHaveLength(2);
    expect(headings[0]).toHaveTextContent('24 Dec 2026');
    expect(headings[0]).toHaveTextContent('Today');
    expect(headings[1]).toHaveTextContent('26 Dec 2026');
  });

  it('[FR-084] shows pet name, category label, time and state as text, and opens the item', async () => {
    const user = userEvent.setup();
    const { onOpen } = await show();
    const later = screen.getByRole('button', { name: /Later/ });
    expect(within(later).getByText(/Rex · at 09:30/)).toBeInTheDocument();
    expect(within(later).getByText('Vaccination')).toBeInTheDocument();
    const first = screen.getByRole('button', { name: /First/ });
    expect(within(first).getByText('Overdue')).toBeInTheDocument();
    await user.click(first);
    expect(onOpen).toHaveBeenCalledWith('a');
  });

  it('[NFR-022] [NFR-024] is axe clean in French as well', async () => {
    const { container } = await show(vi.fn(), 'fr');
    expect(await axe(container)).toHaveNoViolations();
  });
});
