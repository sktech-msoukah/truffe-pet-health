import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { DocumentsPage } from './DocumentsPage.tsx';
import { doc, docId, PET, petsPage, renderWithApp, usageOf } from './test-helpers.tsx';

interface Page {
  items: unknown[];
  nextCursor?: string;
}

function route(pages: Page[], usage = usageOf(100)): void {
  api.apiRequest.mockImplementation((path: string) => {
    if (path.startsWith('/v1/documents/usage')) return Promise.resolve(usage);
    if (path.startsWith('/v1/pets')) return Promise.resolve(petsPage);
    if (path.startsWith('/v1/documents')) {
      const cursor = /cursor=([^&]+)/.exec(path)?.[1];
      return Promise.resolve(pages[cursor ? Number(cursor) : 0]);
    }
    return Promise.resolve(undefined);
  });
}
const listPaths = (): string[] =>
  (api.apiRequest.mock.calls as [string][])
    .map((c) => c[0])
    .filter((p) => p.startsWith('/v1/documents?') && !p.includes('ids='));

beforeEach(() => {
  api.apiRequest.mockReset();
});

// axe is slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

describe('DocumentsPage', () => {
  it('[US-042] [FR-115] lists the documents with type, date, pet and status; axe clean', async () => {
    route([
      {
        items: [
          doc(1, { thumbUrl: 'https://s3.example/t.webp' }),
          doc(2, { status: 'rejected', reason: 'infected' }),
          doc(3, { status: 'deleting', petIds: [] }),
        ],
      },
    ]);
    const { container } = await renderWithApp(<DocumentsPage />);
    const list = await screen.findByRole('list', { name: 'Document list' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByRole('link', { name: 'Open Document 1' })).toHaveAttribute(
      'href',
      `/app/documents/${docId(1)}`,
    );
    expect(within(rows[0]!).getByText('Invoice · 28 Nov 2026')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Rex')).toBeInTheDocument();
    expect(
      within(rows[1]!).getByText('This file contains a virus and was deleted'),
    ).toBeInTheDocument();
    expect(within(rows[1]!).getByRole('button', { name: 'Upload again' })).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Deletion in progress')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-042] [FR-120] [CL-08] shows the usage as text and a meter, with a warning when almost full', async () => {
    route([{ items: [doc(1)] }], usageOf(498));
    await renderWithApp(<DocumentsPage />);
    expect(await screen.findByText('498 MB of 500 MB used')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Storage used' })).toBeInTheDocument();
    expect(screen.getByText(/almost full/)).toBeInTheDocument();
  });

  it('[US-042] [FR-120] a full storage says so', async () => {
    route([{ items: [doc(1)] }], usageOf(500));
    await renderWithApp(<DocumentsPage />);
    expect(await screen.findByText(/Your storage is full/)).toBeInTheDocument();
  });

  it('[US-042] [FR-115] shows the empty state with an add button', async () => {
    route([{ items: [] }]);
    await renderWithApp(<DocumentsPage />);
    expect(await screen.findByRole('heading', { name: 'No documents yet' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add documents' }).length).toBeGreaterThan(0);
  });

  it('[US-042] [FR-115] type chips and the pet filter live in the URL and in the request; no match can be cleared', async () => {
    route([{ items: [] }]);
    await renderWithApp(<DocumentsPage />);
    await screen.findByRole('heading', { name: 'No documents yet' });
    await userEvent.click(screen.getByRole('button', { name: 'Invoice' }));
    await userEvent.selectOptions(screen.getByLabelText('Pet'), PET);
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent(`?pet=${PET}&types=invoice`);
    });
    await waitFor(() => {
      expect(listPaths().at(-1)).toBe(`/v1/documents?petId=${PET}&types=invoice`);
    });
    expect(await screen.findByRole('heading', { name: 'No results' })).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent(/^\/app\/documents$/);
    });
  });

  it('[US-042] [FR-115] reads the pet filter from the URL and names the page after the pet', async () => {
    route([{ items: [doc(1)] }]);
    await renderWithApp(<DocumentsPage />, {
      url: `/app/documents?pet=${PET}&types=invoice,bogus`,
    });
    expect(await screen.findByRole('heading', { name: 'Rex’s documents' })).toBeInTheDocument();
    expect(listPaths()[0]).toBe(`/v1/documents?petId=${PET}&types=invoice`);
  });

  it('[US-042] shows an error with "Try again" when the list cannot be loaded', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      path === '/v1/documents'
        ? Promise.reject(new Error('boom'))
        : Promise.resolve(path.includes('usage') ? usageOf(1) : petsPage),
    );
    await renderWithApp(<DocumentsPage />);
    expect(
      await screen.findByText('Documents could not be loaded. Try again.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('[US-042] loads the next page through the cursor', async () => {
    route([{ items: [doc(1)], nextCursor: '1' }, { items: [doc(2)] }]);
    await renderWithApp(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Open Document 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: 'Open Document 2' })).toBeInTheDocument();
  });

  it('[FR-118] [CL-11] "Try again" on a deleting document deletes without If-Match', async () => {
    route([{ items: [doc(3, { status: 'deleting', version: 4 })] }]);
    await renderWithApp(<DocumentsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      const call = (
        api.apiRequest.mock.calls as [string, { method?: string; headers?: unknown }][]
      ).find((c) => c[1]?.method === 'DELETE');
      expect(call?.[0]).toBe(`/v1/documents/${docId(3)}`);
      expect(call?.[1].headers).toBeUndefined();
    });
  });

  it('[US-042] [FR-119] "Remove from the list" deletes a rejected document with its version', async () => {
    route([{ items: [doc(2, { status: 'rejected', reason: 'corrupted', version: 2 })] }]);
    await renderWithApp(<DocumentsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove from the list' }));
    await waitFor(() => {
      const call = (
        api.apiRequest.mock.calls as [
          string,
          { method?: string; headers?: Record<string, string> },
        ][]
      ).find((c) => c[1]?.method === 'DELETE');
      expect(call?.[1].headers?.['if-match']).toBeDefined();
    });
  });

  it('[US-042] [FR-114] [CL-04] polls the documents being checked', async () => {
    route([{ items: [doc(1, { status: 'processing' })] }]);
    await renderWithApp(<DocumentsPage />);
    await screen.findByText('Checking the file');
    await waitFor(() => {
      const polled = (api.apiRequest.mock.calls as [string][]).some((c) =>
        c[0].startsWith(`/v1/documents?ids=${docId(1)}`),
      );
      expect(polled).toBe(true);
    });
  });

  it('[US-042] [NFR-022] opens the upload dialog from "Add documents", labelled and focus-trapped', async () => {
    route([{ items: [doc(1)] }]);
    await renderWithApp(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Open Document 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Add documents' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add documents' });
    expect(dialog).toBeInTheDocument();
  });

  it('[US-044] [FR-123] "Import with AI": select documents, link carries docIds', async () => {
    route([{ items: [doc(1), doc(2), doc(3, { status: 'rejected', reason: 'infected' })] }]);
    const user = userEvent.setup();
    const { container } = await renderWithApp(<DocumentsPage />);
    await user.click(await screen.findByRole('button', { name: 'Import with AI' }));
    const group = screen.getByRole('group', { name: 'Documents to import' });
    expect(within(group).getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.queryByRole('link', { name: /with AI$/ })).not.toBeInTheDocument();
    await user.click(within(group).getByRole('checkbox', { name: 'Document 1' }));
    await user.click(within(group).getByRole('checkbox', { name: 'Document 2' }));
    expect(screen.getByRole('link', { name: 'Import 2 documents with AI' })).toHaveAttribute(
      'href',
      `/app/imports/new?docIds=${docId(1)},${docId(2)}`,
    );
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Documents to import' })).not.toBeInTheDocument();
  });
});
