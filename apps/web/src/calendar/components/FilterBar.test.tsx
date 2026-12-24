import { type CalendarFilterInput } from '@truffe-pet-health/shared/api/reminders';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { FilterBar, toggleSelection } from './FilterBar.tsx';

const pets = [
  { petId: 'p1', name: 'Rex', colour: 0 },
  { petId: 'p2', name: 'Mia', colour: 1 },
];

async function show(
  filter: CalendarFilterInput = { petIds: [], categories: [] },
  saveFailed = false,
) {
  const i18n = await initI18n({ lng: 'en' });
  const onChange = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <main>
          <FilterBar pets={pets} filter={filter} onChange={onChange} saveFailed={saveFailed} />
        </main>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { ...view, onChange };
}

describe('FilterBar', () => {
  it('[FR-085] toggleSelection: empty means all, picking all collapses to empty', () => {
    expect(toggleSelection([], ['a', 'b'], 'a')).toEqual(['b']);
    expect(toggleSelection(['b'], ['a', 'b'], 'a')).toEqual([]);
    expect(toggleSelection(['a', 'b'], ['a', 'b', 'c'], 'a')).toEqual(['b']);
    expect(toggleSelection(['a'], ['a', 'b'], 'a')).toEqual([]);
  });

  it('[FR-085] shows everything checked when no filter is saved and reports a pet change', async () => {
    const user = userEvent.setup();
    const { onChange } = await show();
    await user.click(screen.getByText('Filters'));
    expect(screen.getByRole('checkbox', { name: /Rex/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Medication' })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /Rex/ }));
    expect(onChange).toHaveBeenCalledWith({ petIds: ['p2'], categories: [] });
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeDisabled();
  });

  it('[FR-085] shows the active count, resets, and warns when the save failed', async () => {
    const user = userEvent.setup();
    const { onChange } = await show({ petIds: ['p2'], categories: ['travel'] }, true);
    expect(screen.getByText(/2 active filters/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Rex/ })).not.toBeChecked();
    await user.click(screen.getByText('Filters'));
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be saved/);
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(onChange).toHaveBeenCalledWith({ petIds: [], categories: [] });
  });

  it('[NFR-022] [NFR-024] is axe clean', async () => {
    const user = userEvent.setup();
    const { container } = await show();
    await user.click(screen.getByText('Filters'));
    expect(await axe(container)).toHaveNoViolations();
  });
});
