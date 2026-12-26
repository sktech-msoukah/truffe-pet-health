import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ActiveCourses } from './ActiveCourses.tsx';
import { PET, REC1, REC2, health, renderHealth } from './health-test-utils.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('ActiveCourses', () => {
  it('[US-027] [FR-073] courses in progress: medication, dosage verbatim with DISC-5, next dose, Open course; axe clean', async () => {
    api.apiRequest.mockResolvedValue(
      health({
        courses: [
          {
            recordId: REC1,
            medication: 'Amoxicillin',
            dosageText: '  1 tablet\n  twice a day  ',
            course: {
              state: 'active',
              nextDose: { occurrenceId: 'x.y.1', dueDate: '2026-12-26', dueTime: '08:00' },
            },
          },
          {
            recordId: REC2,
            medication: 'Drops',
            dosageText: '2 drops',
            course: { state: 'active' },
          },
        ],
      }),
    );
    const { container } = await renderHealth(<ActiveCourses petId={PET} />);
    const rows = within(await screen.findByRole('list')).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const dosage = rows[0]!.querySelector('.records-dosage');
    expect(dosage?.textContent).toBe('  1 tablet\n  twice a day  ');
    expect(
      within(rows[0]!).getByRole('complementary', { name: 'Dosage: Amoxicillin' }),
    ).toHaveTextContent(
      'Dosage as prescribed by your vet. Truffe does not check or calculate doses.',
    );
    expect(rows[0]).toHaveTextContent(/Next dose: .*2026 at 08:00/);
    expect(rows[1]).toHaveTextContent('No dose left');
    expect(
      within(rows[0]!).getByRole('link', { name: 'Open course: Amoxicillin' }),
    ).toHaveAttribute('href', `/app/pets/${PET}/records/${REC1}`);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[NFR-002] empty and loading states are never blank', async () => {
    let release: (value: unknown) => void = () => undefined;
    api.apiRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await renderHealth(<ActiveCourses petId={PET} />);
    expect(screen.getByText('Loading the treatments…')).toBeInTheDocument();
    release(health());
    expect(await screen.findByText('No treatment in progress.')).toBeInTheDocument();
  });
});
