import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ActiveConditions, sinceText } from './ActiveConditions.tsx';
import { PET, REC1, REC2, REC3, health, renderHealth } from './health-test-utils.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('ActiveConditions', () => {
  it('[US-029] [FR-078] [CL-11] badges with the type label, allergies first, then by name; axe clean', async () => {
    api.apiRequest.mockResolvedValue(
      health({
        conditions: [
          { recordId: REC1, name: 'Asthma', conditionType: 'chronic', since: '2025' },
          { recordId: REC2, name: 'Pollen', conditionType: 'other' },
          { recordId: REC3, name: 'Chicken', conditionType: 'allergy', since: '2025-01' },
        ],
      }),
    );
    const { container } = await renderHealth(<ActiveConditions petId={PET} />);
    const region = await screen.findByRole('region', { name: 'Active conditions' });
    const items = within(region).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining('Active allergy: Chicken'),
      expect.stringContaining('Active chronic condition: Asthma'),
      expect.stringContaining('Active condition: Pollen'),
    ]);
    expect(items[0]).toHaveTextContent('since January 2025');
    expect(items[1]).toHaveTextContent('since 2025');
    expect(api.apiRequest.mock.calls[0]![0]).toBe(`/v1/pets/${PET}/health-status`);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-078] no active condition: no badge', async () => {
    api.apiRequest.mockResolvedValue(health());
    await renderHealth(<ActiveConditions petId={PET} />);
    await screen.findByRole('region', { name: 'Active conditions' });
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('[FR-078] a condition text is displayed as entered, never interpreted (FR-079)', async () => {
    api.apiRequest.mockResolvedValue(
      health({
        conditions: [{ recordId: REC1, name: '<b>Penicillin</b>', conditionType: 'allergy' }],
      }),
    );
    await renderHealth(<ActiveConditions petId={PET} />);
    expect(await screen.findByText('<b>Penicillin</b>')).toHaveAttribute('translate', 'no');
  });
});

describe('sinceText', () => {
  it('[FR-078] keeps the precision of the entered date', () => {
    const t = (key: string, o?: Record<string, unknown>) => `${key}:${String(o?.date)}`;
    const format = { lang: 'en', formatDate: (d: string) => `D(${d})` } as never;
    expect(sinceText('2025', t, format)).toBe('since.year:2025');
    expect(sinceText('2025-01', t, format)).toBe('since.month:January 2025');
    expect(sinceText('2025-01-31', t, format)).toBe('since.day:D(2025-01-31)');
  });
});
