import { type CalendarItem } from '@truffe-pet-health/shared/api/reminders';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { item } from '../fixtures.ts';
import { MonthGrid } from './MonthGrid.tsx';

const spy = vi.fn();

function Harness({
  items,
  onOpen = vi.fn(),
}: {
  items: CalendarItem[];
  onOpen?: () => void;
}): ReactElement {
  const [focusDate, setFocusDate] = useState('2026-12-24');
  const moved = (date: string): void => {
    spy(date);
    setFocusDate(date);
  };
  return (
    <main>
      <MonthGrid
        anchor="2026-12-24"
        items={items}
        today="2026-12-24"
        focusDate={focusDate}
        label="December 2026"
        onFocusDate={moved}
        onSelectDay={vi.fn()}
        onOpen={onOpen}
        onMore={vi.fn()}
      />
    </main>
  );
}

async function show(items: CalendarItem[] = []) {
  const i18n = await initI18n({ lng: 'en' });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <Harness items={items} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('MonthGrid', () => {
  it('[US-031] [FR-084] renders 6 fixed weeks starting on Monday', async () => {
    await show();
    const headers = screen.getAllByRole('columnheader');
    expect(headers[0]).toHaveAccessibleName('Monday');
    expect(headers[6]).toHaveAccessibleName('Sunday');
    expect(screen.getAllByRole('gridcell')).toHaveLength(42);
    // 1 December 2026 is a Tuesday: the grid starts on Monday 30 November.
    expect(screen.getAllByRole('gridcell')[0]).toHaveAttribute('data-date', '2026-11-30');
    expect(screen.getAllByRole('gridcell')[41]).toHaveAttribute('data-date', '2027-01-10');
  });

  it('[NFR-022] has a single roving tab stop and moves it with the arrow keys, Home, End and PageDown', async () => {
    const user = userEvent.setup();
    await show();
    const stops = screen.getAllByRole('gridcell').filter((c) => c.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toHaveAttribute('data-date', '2026-12-24');
    stops[0]?.focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toHaveAttribute('data-date', '2026-12-25');
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveAttribute('data-date', '2027-01-01');
    await user.keyboard('{ArrowUp}{ArrowLeft}');
    expect(document.activeElement).toHaveAttribute('data-date', '2026-12-24');
    await user.keyboard('{Home}');
    expect(document.activeElement).toHaveAttribute('data-date', '2026-12-21');
    await user.keyboard('{End}');
    expect(document.activeElement).toHaveAttribute('data-date', '2026-12-27');
    await user.keyboard('{PageDown}');
    expect(spy).toHaveBeenLastCalledWith('2027-01-27');
    await user.keyboard('{PageUp}');
    expect(spy).toHaveBeenLastCalledWith('2026-11-27');
    expect(screen.getAllByRole('gridcell').filter((c) => c.tabIndex === 0)).toHaveLength(1);
  });

  it('[US-031] [FR-084] shows pet name, category and state of the items and keeps 3 per day with "more"', async () => {
    const many = [1, 2, 3, 4, 5].map((n) =>
      item({ id: `o${String(n)}`, occurrenceId: `o${String(n)}`, title: `Task ${String(n)}` }),
    );
    await show(many);
    const cell = screen.getByRole('gridcell', { description: /24 Dec 2026/ });
    expect(
      within(cell).getByRole('button', { name: /Task 1, Rex, Vaccination, Scheduled/ }),
    ).toBeVisible();
    expect(within(cell).queryByRole('button', { name: /Task 4/ })).toBeNull();
    expect(within(cell).getByRole('button', { name: '2 more items' })).toBeInTheDocument();
  });

  it('[NFR-022] [NFR-024] is axe clean with items', async () => {
    const { container } = await show([
      item(),
      item({ id: 'o2', occurrenceId: 'o2', state: 'done' }),
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });
});
