import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { doc, docId, PET, renderWithApp } from '../../documents/test-helpers.tsx';
import { PetDocuments } from './PetDocuments.tsx';

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('PetDocuments', () => {
  it('[US-043] [FR-115] shows the latest documents of the pet and "See all" to the filtered vault; axe clean', async () => {
    api.apiRequest.mockResolvedValue({ items: [doc(1), doc(2, { status: 'processing' })] });
    const { container } = await renderWithApp(<PetDocuments petId={PET} petName="Rex" />);
    const list = await screen.findByRole('list');
    expect(api.apiRequest.mock.calls[0]?.[0]).toBe(`/v1/documents?petId=${PET}&limit=5`);
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Open Document 1' })).toHaveAttribute(
      'href',
      `/app/documents/${docId(1)}`,
    );
    expect(screen.getByText('Checking the file')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See all documents' })).toHaveAttribute(
      'href',
      `/app/documents?pet=${PET}`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-043] [FR-115] shows an empty state with a link to add documents', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    await renderWithApp(<PetDocuments petId={PET} petName="Rex" />);
    expect(await screen.findByText('No documents for Rex')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add documents' })).toBeInTheDocument();
  });

  it('[US-043] shows an error with a retry', async () => {
    api.apiRequest.mockRejectedValue(new Error('boom'));
    await renderWithApp(<PetDocuments petId={PET} petName="Rex" />);
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
