import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { ImportList } from './ImportList.tsx';
import { IMP } from './testSupport.ts';

const item = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  importId: IMP,
  status: 'ready_for_review',
  fileCount: 3,
  petName: 'Rex',
  createdAt: '2026-12-01T10:00:00Z',
  deletesOn: '2026-12-31',
  notSaved: true,
  ...extra,
});

const show = (lng: 'en' | 'fr' = 'en') =>
  renderWithApp(<ImportList />, { url: '/app/imports', path: '/app/imports', lng });

beforeEach(() => {
  api.apiRequest.mockReset();
});
vi.setConfig({ testTimeout: 30_000 });

describe('ImportList', () => {
  it('[US-046] [FR-134] [FR-137] lists status, files, "Not saved, to review" and the deletion date; axe clean', async () => {
    api.apiRequest.mockResolvedValue({
      items: [
        item(),
        item({
          importId: '01JJJJJJJJJJJJJJJJJJJJJJJJ',
          status: 'failed',
          reason: 'all_files_failed',
          notSaved: false,
          petName: undefined,
        }),
      ],
    });
    const { container } = await show();
    const list = await screen.findByRole('list', { name: 'Imports' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Ready for review');
    expect(rows[0]).toHaveTextContent('3 files');
    expect(rows[0]).toHaveTextContent('For Rex');
    expect(rows[0]).toHaveTextContent('Not saved, to review');
    expect(rows[0]).toHaveTextContent('Deleted on');
    expect(within(rows[0]!).getByRole('link', { name: 'Review now' })).toHaveAttribute(
      'href',
      `/app/imports/${IMP}/review`,
    );
    expect(rows[1]).toHaveTextContent('Failed');
    expect(rows[1]).toHaveTextContent('New pet from a passport');
    expect(rows[1]).toHaveTextContent('None of the files could be read.');
    expect(within(rows[1]!).queryByRole('link', { name: 'Review now' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-046] [FR-134] shows the empty state with the start action, in French too', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    await show('fr');
    expect(
      await screen.findByRole('heading', { name: 'Aucun import pour le moment' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Nouvel import' })).toHaveAttribute(
      'href',
      '/app/imports/new',
    );
  });

  it('[US-046] shows an error with a retry', async () => {
    api.apiRequest.mockRejectedValue(new Error('down'));
    await show();
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
