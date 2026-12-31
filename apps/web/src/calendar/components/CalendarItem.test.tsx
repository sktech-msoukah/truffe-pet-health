import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { item } from '../fixtures.ts';
import { CalendarItem } from './CalendarItem.tsx';

async function show(over: Parameters<typeof item>[0], lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const getItemProps = vi.fn(() => ({ 'data-draggable': 'true' as const }));
  const drag = {
    getItemProps,
    dragging: null,
    overDate: null,
    isDropTarget: () => false,
    cancel: vi.fn(),
    isPending: false,
  };
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <main>
          <CalendarItem item={item(over)} onOpen={vi.fn()} drag={drag} />
        </main>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { ...view, getItemProps };
}

describe('CalendarItem kinds [CL-18]', () => {
  it('[FR-076] a dose shows its kind and dosage as text and is not draggable', async () => {
    const { container, getItemProps } = await show({
      kind: 'dose',
      category: 'medication',
      title: 'Metacam',
      dosageText: '0,5 ml / 12 h',
    });
    const button = screen.getByRole('button');
    expect(button).toHaveAccessibleName(/^Metacam, Rex, Dose, 0,5 ml \/ 12 h, .*, on /);
    expect(button).toHaveAttribute('data-kind', 'dose');
    expect(button).not.toHaveAttribute('data-draggable');
    expect(getItemProps).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-071] an appointment shows its kind and is not draggable', async () => {
    const { container, getItemProps } = await show({
      kind: 'appointment',
      category: 'appointment',
    });
    expect(screen.getByRole('button')).toHaveAccessibleName(/, Rex, Appointment, /);
    expect(getItemProps).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-084] a plain reminder stays draggable and keeps its 004 name', async () => {
    const { container } = await show({});
    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('data-draggable', 'true');
    expect(button).toHaveAccessibleName(/^Rabies booster, Rex, Vaccination, Scheduled, on /);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('CalendarItem trip reminders [FR-172] (CL-22)', () => {
  it('labels a trip reminder and a deadline reminder, and keeps them draggable', async () => {
    const trip = await show({ kind: 'trip', category: 'travel', title: 'Ireland: 30 days' });
    expect(screen.getByRole('button', { name: /Ireland: 30 days.*Trip/ })).toBeInTheDocument();
    expect(trip.getItemProps).toHaveBeenCalled();
    trip.unmount();
    await show({ kind: 'trip_deadline', category: 'travel', title: 'Rabies' });
    expect(screen.getByRole('button', { name: /Rabies.*Trip deadline/ })).toBeInTheDocument();
  });
});
