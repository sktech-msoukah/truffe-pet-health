import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { show } from '../test-utils.tsx';
import { TripsCard } from './TripsCard.tsx';

vi.setConfig({ testTimeout: 30_000 });

const trip = (id: string, over: Record<string, unknown> = {}) => ({
  tripId: id,
  name: `Trip ${id}`,
  destination: 'IE',
  entryDate: '2027-04-10',
  entryTime: null,
  returnDate: '2027-04-20',
  overall: 'action_needed' as const,
  evaluatedAt: '2027-03-01T10:00:00Z',
  petIds: [],
  stale: false,
  ...over,
});

describe('TripsCard [FR-046] (CL-23)', () => {
  it('[US-018] shows each trip with its status in words, the plan link and see all, axe clean', async () => {
    const { container } = await show(
      <TripsCard
        total={5}
        trips={[
          trip('01HZZZZZZZZZZZZZZZZZZZZZT1'),
          trip('01HZZZZZZZZZZZZZZZZZZZZZT2', { overall: 'pass', stale: true }),
        ]}
      />,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Trips' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Action needed')).toBeInTheDocument();
    });
    expect(screen.getByText('Appears ready')).toBeInTheDocument();
    expect(screen.getByText('To re-check')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Trip 01HZZZZZZZZZZZZZZZZZZZZZT1' })).toHaveAttribute(
      'href',
      '/app/trips/01HZZZZZZZZZZZZZZZZZZZZZT1',
    );
    expect(screen.getByRole('link', { name: 'Plan a trip' })).toHaveAttribute(
      'href',
      '/app/trips/new',
    );
    expect(screen.getByRole('link', { name: 'All trips (5)' })).toHaveAttribute(
      'href',
      '/app/trips',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-018] absent trips count as empty: the card stays with "Plan a trip"', async () => {
    await show(<TripsCard />);
    expect(screen.getByText(/No upcoming trip/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Plan a trip' })).toBeInTheDocument();
    expect(document.querySelector('.dashboard-trips')).not.toBeNull();
  });
});
