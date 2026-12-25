import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { VaccinationStatus } from './VaccinationStatus.tsx';
import { PET, REC1, REC2, REC3, health, renderHealth } from './health-test-utils.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('VaccinationStatus', () => {
  it('[US-024] [FR-066] one line per disease with a text status, the date or days left and a link; axe clean', async () => {
    api.apiRequest.mockResolvedValue(
      health({
        vaccinations: [
          { valence: 'rabies', status: 'up_to_date', validUntil: '2027-06-01', recordId: REC1 },
          {
            valence: 'distemper',
            status: 'expiring',
            validUntil: '2027-01-02',
            daysLeft: 8,
            recordId: REC2,
          },
          {
            valence: 'other',
            otherLabel: 'Coryza',
            status: 'expired',
            validUntil: '2026-11-01',
            recordId: REC3,
          },
          { valence: 'lyme', status: 'no_end_date', recordId: REC1 },
        ],
      }),
    );
    const { container } = await renderHealth(<VaccinationStatus petId={PET} />);
    const list = await screen.findByRole('list');
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('Rabies');
    expect(rows[0]).toHaveTextContent('Up to date');
    expect(rows[0]).toHaveTextContent(/Valid until .*2027/);
    expect(rows[1]).toHaveTextContent('Expiring soon');
    expect(rows[1]).toHaveTextContent('Expires in 8 days');
    expect(rows[2]).toHaveTextContent('Other: Coryza');
    expect(rows[2]).toHaveTextContent('Expired');
    expect(rows[3]).toHaveTextContent('No end date recorded');
    expect(within(rows[0]!).getByRole('link', { name: /Open the record/ })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/${REC1}`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[NFR-002] reserves its space while loading, then shows the empty state', async () => {
    let release: (value: unknown) => void = () => undefined;
    api.apiRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await renderHealth(<VaccinationStatus petId={PET} />);
    expect(screen.getByText('Loading the vaccination status…')).toBeInTheDocument();
    release(health());
    expect(await screen.findByText('No vaccination recorded yet.')).toBeInTheDocument();
  });

  it('[NFR-002] an error is explained and can be retried', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockRejectedValueOnce(new Error('boom'));
    api.apiRequest.mockResolvedValue(health());
    await renderHealth(<VaccinationStatus petId={PET} />);
    expect(
      await screen.findByText('The vaccination status could not be loaded. Try again.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No vaccination recorded yet.')).toBeInTheDocument();
  });
});
