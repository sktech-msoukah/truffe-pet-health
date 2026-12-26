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
import { ApiClientError } from '../api/client.ts';
import { DocumentViewerPage } from './DocumentViewerPage.tsx';
import { doc, docId, PET, petsPage, renderWithApp } from './test-helpers.tsx';

vi.setConfig({ testTimeout: 30_000 });

const REC = '01JBBBBBBBBBBBBBBBBBBBBBBB';
const URL_ = `/app/documents/${docId(1)}`;
const PATH = '/app/documents/:docId';
const FUTURE = '2099-01-01T00:00:00Z';

const view = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
  doc(1, {
    title: 'Rabies card',
    notes: 'Blue folder',
    sizeBytes: 2_097_152,
    pages: 3,
    linkedRecords: [
      { petId: PET, recordId: REC, category: 'vaccination', date: '2026-03-01', title: 'Rabies' },
    ],
    ...extra,
  });

const pagesOf = (n: number, kind: 'pdf' | 'image' = 'pdf'): Record<string, unknown> => ({
  docId: docId(1),
  kind,
  expiresAt: FUTURE,
  pages: Array.from({ length: n }, (_, i) => ({
    n: i + 1,
    url: `https://s3.example/p${String(i + 1)}.webp?X-Amz-Expires=300`,
    width: 1200,
    height: 1600,
  })),
});

interface Handlers {
  doc?: Record<string, unknown>;
  pages?: number;
  kind?: 'pdf' | 'image';
  patch?: (body: unknown, headers: Record<string, string>) => unknown;
  del?: () => unknown;
}

function route(h: Handlers = {}): void {
  api.apiRequest.mockImplementation(
    (
      path: string,
      options?: { method?: string; body?: unknown; headers?: Record<string, string> },
    ) => {
      const method = options?.method ?? 'GET';
      if (path.startsWith('/v1/pets')) return Promise.resolve(petsPage);
      if (path === `/v1/documents/${docId(1)}/view`)
        return Promise.resolve(pagesOf(h.pages ?? 3, h.kind ?? 'pdf'));
      if (path === `/v1/documents/${docId(1)}/download`)
        return Promise.resolve({
          url: 'https://s3.example/original?X-Amz-Expires=300',
          expiresAt: FUTURE,
          fileName: 'Rabies card.pdf',
          mime: 'application/pdf',
          sizeBytes: 2_097_152,
        });
      if (path === `/v1/documents/${docId(1)}` && method === 'PATCH')
        return Promise.resolve(h.patch?.(options?.body, options?.headers ?? {}) ?? view());
      if (path === `/v1/documents/${docId(1)}` && method === 'DELETE')
        return Promise.resolve(h.del?.());
      if (path === `/v1/documents/${docId(1)}`) return Promise.resolve(h.doc ?? view());
      if (path.startsWith('/v1/documents')) return Promise.resolve({ items: [] });
      return Promise.resolve(undefined);
    },
  );
}
const calls = (method: string): [string, { body?: unknown; headers?: Record<string, string> }][] =>
  (api.apiRequest.mock.calls as [string, { method?: string }][]).filter(
    (c) => (c[1]?.method ?? 'GET') === method,
  ) as never;

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('DocumentViewerPage', () => {
  it('[US-043] [FR-116] shows the pages with alt text and reserved size, details and linked records; axe clean', async () => {
    route();
    const { container } = await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rabies card' }),
    ).toBeInTheDocument();
    const img = await screen.findByRole('img', { name: 'Rabies card, page 1 of 3' });
    expect(img).toHaveAttribute('src', expect.stringContaining('p1.webp'));
    expect(container.querySelector('svg.ui-aspect__sizer')).toHaveAttribute(
      'viewBox',
      '0 0 1200 1600',
    );
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(screen.getByText('Blue folder')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the entry: Rabies' })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/${REC}`,
    );
    expect(container.querySelector('[style]')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-043] [FR-116] pages with the buttons and the PageDown / PageUp keys', async () => {
    route();
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await screen.findByRole('img', { name: /page 1 of 3/ });
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(
      await screen.findByRole('img', { name: 'Rabies card, page 2 of 3' }),
    ).toBeInTheDocument();
    screen.getByRole('region', { name: 'Document viewer' }).focus();
    await userEvent.keyboard('{PageDown}');
    expect(await screen.findByRole('img', { name: /page 3 of 3/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await userEvent.keyboard('{PageUp}');
    expect(await screen.findByRole('img', { name: /page 2 of 3/ })).toBeInTheDocument();
  });

  it('[US-043] [FR-116] [NFR-022] [CL-07] zooms by steps with the buttons and the + - 0 keys (CSS classes only)', async () => {
    route();
    const { container } = await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await screen.findByRole('img', { name: /page 1 of 3/ });
    const zoomed = (): string => container.querySelector('[class*="ui-zoom--"]')?.className ?? '';
    expect(zoomed()).toBe('ui-zoom--100');
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(zoomed()).toBe('ui-zoom--150');
    screen.getByRole('region', { name: 'Document viewer' }).focus();
    await userEvent.keyboard('+');
    expect(zoomed()).toBe('ui-zoom--200');
    await userEvent.keyboard('+');
    await userEvent.keyboard('+');
    expect(zoomed()).toBe('ui-zoom--300');
    await userEvent.keyboard('-');
    expect(zoomed()).toBe('ui-zoom--200');
    await userEvent.keyboard('0');
    expect(zoomed()).toBe('ui-zoom--100');
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('[US-043] [FR-116] shows a single image without page navigation', async () => {
    route({ pages: 1, kind: 'image' });
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    expect(await screen.findByRole('img', { name: 'Document: Rabies card' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument();
  });

  it('[US-043] [FR-116] [FR-121] downloads the original through a fresh /download address', async () => {
    route();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await screen.findByRole('img', { name: /page 1 of 3/ });
    const before = api.apiRequest.mock.calls.filter((c) =>
      String(c[0]).endsWith('/download'),
    ).length;
    expect(before).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Download original' }));
    await waitFor(() => {
      expect(click).toHaveBeenCalledTimes(1);
    });
    expect(
      api.apiRequest.mock.calls.filter((c) => String(c[0]).endsWith('/download')),
    ).toHaveLength(1);
    click.mockRestore();
  });

  it('[US-043] [FR-121] [CL-09] shows a message when the download address cannot be fetched', async () => {
    route();
    const base = api.apiRequest.getMockImplementation() as (...a: unknown[]) => unknown;
    api.apiRequest.mockImplementation((path: string, o?: unknown) =>
      path.endsWith('/download')
        ? Promise.reject(new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'x' }))
        : base(path, o),
    );
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await screen.findByRole('img', { name: /page 1 of 3/ });
    await userEvent.click(screen.getByRole('button', { name: 'Download original' }));
    expect(await screen.findByText('The download could not start. Try again.')).toBeInTheDocument();
  });

  it('[US-043] [FR-121] NIT-6 a failed refetch never downloads with the previous (stale) address', async () => {
    route();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await screen.findByRole('img', { name: /page 1 of 3/ });
    await userEvent.click(screen.getByRole('button', { name: 'Download original' }));
    await waitFor(() => {
      expect(click).toHaveBeenCalledTimes(1);
    });
    const base = api.apiRequest.getMockImplementation() as (...a: unknown[]) => unknown;
    api.apiRequest.mockImplementation((path: string, o?: unknown) =>
      path.endsWith('/download')
        ? Promise.reject(new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'x' }))
        : base(path, o),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Download original' }));
    expect(await screen.findByText('The download could not start. Try again.')).toBeInTheDocument();
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('[US-043] [FR-115] [FR-213] [CL-26] a 409 on save opens the conflict dialog; Overwrite resends with the current version', async () => {
    let attempt = 0;
    route({
      patch: (body, headers) => {
        attempt += 1;
        if (attempt === 1) {
          expect(headers['if-match']).toBe('"v1"');
          throw new ApiClientError({
            status: 409,
            code: 'VERSION_CONFLICT',
            messageKey: 'errors:versionConflict',
            details: { current: view({ title: 'Changed elsewhere', version: 4 }) },
          });
        }
        expect(headers['if-match']).toBe('"v4"');
        expect(body).toEqual({ title: 'My title' });
        return view({ title: 'My title', version: 5 });
      },
    });
    // The route helper returns values, so make the throw a rejection.
    const base = api.apiRequest.getMockImplementation() as (...a: unknown[]) => unknown;
    api.apiRequest.mockImplementation((...a: unknown[]) => {
      try {
        return Promise.resolve(base(...a));
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error('rejected'));
      }
    });
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
    const title = screen.getByRole('textbox', { name: /Title/ });
    await userEvent.clear(title);
    await userEvent.type(title, 'My title');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Changed elsewhere')).toBeInTheDocument();
    expect(within(dialog).getByText('My title')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: /Overwrite/ }));
    await waitFor(() => {
      expect(calls('PATCH')).toHaveLength(2);
    });
    expect(await screen.findByText('Document saved.')).toBeInTheDocument();
  });

  it('[US-043] [FR-115] [CL-12] warns how many linked entries are unlinked when a pet is removed', async () => {
    route();
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Rex' }));
    expect(await screen.findByText(/1 entry will be unlinked/)).toBeInTheDocument();
  });

  it('[US-043] [FR-115] validates the title before any request', async () => {
    route();
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
    await userEvent.clear(screen.getByRole('textbox', { name: /Title/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a title.')).toBeInTheDocument();
    expect(calls('PATCH')).toHaveLength(0);
  });

  it('[US-043] [FR-118] [CL-11] cancel deletes nothing; confirm deletes with If-Match and returns to the vault', async () => {
    route({ del: () => undefined });
    const { container } = await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep document' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Keep document' }));
    expect(calls('DELETE')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete document' }));
    await waitFor(() => {
      expect(calls('DELETE')).toHaveLength(1);
    });
    expect(calls('DELETE')[0]?.[1].headers?.['if-match']).toBe('"v1"');
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent('/app/documents');
    });
    expect(container).toBeTruthy();
  });

  it('[US-043] [FR-118] [CL-11] a failed delete shows the error and keeps the document', async () => {
    route();
    const base = api.apiRequest.getMockImplementation() as (...a: unknown[]) => unknown;
    api.apiRequest.mockImplementation((path: string, o?: { method?: string }) =>
      o?.method === 'DELETE'
        ? Promise.reject(new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'x' }))
        : base(path, o),
    );
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete document' }));
    expect(
      await screen.findByText('The document could not be deleted. Try again.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('[US-043] [FR-118] [CL-11] a document in deletion shows "Deletion in progress" and resumes without If-Match', async () => {
    route({ doc: view({ status: 'deleting' }), del: () => undefined });
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    expect(await screen.findByText('Deletion in progress')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(calls('DELETE')).toHaveLength(1);
    });
    expect(calls('DELETE')[0]?.[1].headers).toBeUndefined();
  });

  it('[US-043] [FR-121] [NFR-012] requests no address for a document not yet available', async () => {
    route({ doc: view({ status: 'processing' }) });
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    expect(await screen.findByText(/it is being checked/)).toBeInTheDocument();
    expect(api.apiRequest.mock.calls.some((c) => String(c[0]).endsWith('/view'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Download original' })).toBeNull();
  });

  it('[US-043] shows an error with a retry, and a message for a document that no longer exists', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'x' }),
    );
    const first = await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    expect(await screen.findByText(/could not be displayed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    first.unmount();
    api.apiRequest.mockReset();
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'errors:notFound' }),
    );
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH });
    expect(await screen.findByText('This document no longer exists.')).toBeInTheDocument();
  });

  it('[US-043] [FR-116] shows French texts', async () => {
    route();
    await renderWithApp(<DocumentViewerPage />, { url: URL_, path: PATH, lng: 'fr' });
    expect(
      await screen.findByRole('button', { name: 'Télécharger l’original' }),
    ).toBeInTheDocument();
  });
});
