import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { AllowanceBanner } from './AllowanceBanner.tsx';

const BASE = {
  monthlyQuota: 20,
  used: 18,
  remaining: 2,
  resetsOn: '2026-12-01',
  aiPaused: false,
  pause: null,
  limits: { maxFiles: 10, maxPages: 30 },
};
const serve = (allowance: unknown): void => {
  api.apiRequest.mockResolvedValue(allowance);
};

beforeEach(() => {
  api.apiRequest.mockReset();
});
vi.setConfig({ testTimeout: 30_000 });

describe('AllowanceBanner', () => {
  it('[US-050] [FR-148] shows the remaining imports; axe clean', async () => {
    serve(BASE);
    const { container } = await renderWithApp(<AllowanceBanner />);
    expect(await screen.findByText('2 imports left this month')).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Import allowance' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-050] [FR-148] exhausted: names the reset date in FR (01/12/2026) and offers the manual entry', async () => {
    serve({ ...BASE, used: 20, remaining: 0 });
    const { container } = await renderWithApp(
      <AllowanceBanner manualHref="/app/pets/p1/records/new" />,
      {
        lng: 'fr',
      },
    );
    expect(await screen.findByText(/01\/12\/2026/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Saisir une entrée manuellement' })).toHaveAttribute(
      'href',
      '/app/pets/p1/records/new',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-067] [FR-149] paused with a resume date, and paused without one', async () => {
    serve({
      ...BASE,
      aiPaused: true,
      pause: { reason: 'spend_cap', resumesOn: '2026-12-01' },
    });
    const first = await renderWithApp(<AllowanceBanner />);
    expect(await screen.findByText(/AI import is paused until/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Enter a record manually' })).toBeInTheDocument();
    first.unmount();
    serve({ ...BASE, aiPaused: true, pause: { reason: 'spend_cap' } });
    const { container } = await renderWithApp(<AllowanceBanner />);
    expect(
      await screen.findByText('AI import is paused. You can still enter records manually.'),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-148] a failed check does not block and says so', async () => {
    api.apiRequest.mockRejectedValue(new Error('boom'));
    await renderWithApp(<AllowanceBanner />);
    expect(await screen.findByText(/could not be checked/)).toBeInTheDocument();
  });
});
