import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn(), post: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));
vi.mock('../../api/documents.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentsModule>()),
  postToPresigned: api.post,
}));

import type * as ClientModule from '../../api/client.ts';
import type * as DocumentsModule from '../../api/documents.ts';
import { ApiClientError } from '../../api/client.ts';
import { PET, doc, docId, petsPage, renderWithApp } from '../../documents/test-helpers.tsx';
import { ImportWizard } from './ImportWizard.tsx';
import { FILE1, IMP, importView } from './testSupport.ts';

type Call = [string, { method?: string; body?: unknown; headers?: Record<string, string> }];
const calls = (): Call[] => api.apiRequest.mock.calls as Call[];
const importCalls = (): Call[] => calls().filter((c) => c[0].startsWith('/v1/imports'));

const ALLOWANCE = {
  monthlyQuota: 20,
  used: 18,
  remaining: 2,
  resetsOn: '2026-12-01',
  aiPaused: false,
  pause: null,
  limits: { maxFiles: 10, maxPages: 30 },
};

interface RouteOptions {
  allowance?: unknown;
  acknowledged?: boolean;
  createError?: Error;
}
function route(options: RouteOptions = {}): void {
  let acknowledged = options.acknowledged ?? true;
  api.apiRequest.mockImplementation((path: string, init?: { method?: string }) => {
    if (path === '/v1/me/acceptances') {
      acknowledged = true;
      return Promise.resolve({});
    }
    if (path === '/v1/me/import-allowance') return Promise.resolve(options.allowance ?? ALLOWANCE);
    if (path.startsWith('/v1/pets')) return Promise.resolve(petsPage);
    if (path.startsWith('/v1/documents')) return Promise.resolve({ items: [] });
    if (path === '/v1/imports' && init?.method === 'POST') {
      if (options.createError) return Promise.reject(options.createError);
      if (!acknowledged) {
        return Promise.reject(
          new ApiClientError({
            status: 409,
            code: 'ACKNOWLEDGEMENT_REQUIRED',
            messageKey: 'errors.acknowledgementRequired',
            details: { docType: 'disc2', seq: 1 },
          }),
        );
      }
      return Promise.resolve({
        import: importView('draft', { files: [], fileCount: 1 }),
        uploads: [
          {
            fileId: FILE1,
            index: 0,
            upload: { url: 'https://s3.example/up', fields: {}, expiresAt: '2026-12-26T10:10:00Z' },
          },
        ],
      });
    }
    if (path === `/v1/imports/${IMP}/submit`) return Promise.resolve(importView('queued'));
    return Promise.resolve(undefined);
  });
}

const file = (name: string, body = 'x', type = 'application/pdf'): File =>
  new File([body], name, { type });
const pdfWithPages = (name: string, pages: number): File =>
  file(name, `1 0 obj << /Type /Pages /Count ${String(pages)} /Kids [] >> endobj`);

async function show(lng: 'en' | 'fr' = 'en', url = '/app/imports/new') {
  const user = userEvent.setup({ applyAccept: false });
  const view = await renderWithApp(<ImportWizard />, { url, path: '/app/imports/new', lng });
  await screen.findByLabelText(lng === 'fr' ? 'Animal concerné' : 'Pet to import into');
  return { user, ...view };
}
const input = (): HTMLInputElement => screen.getByTestId('filepicker-files');

beforeEach(() => {
  api.apiRequest.mockReset();
  api.post.mockReset();
  api.post.mockImplementation(
    (_form: unknown, _blob: unknown, opts?: { onProgress?: (n: number) => void }) => {
      opts?.onProgress?.(1);
      return Promise.resolve();
    },
  );
});
vi.setConfig({ testTimeout: 30_000 });

describe('ImportWizard', () => {
  it('[US-044] [FR-123] shows steps, the target select (active pets and "New pet from a passport"), the sources; axe clean', async () => {
    route();
    const { container } = await show();
    expect(screen.getByRole('heading', { level: 1, name: 'New import' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Import steps' })).toBeInTheDocument();
    const select = screen.getByLabelText('Pet to import into');
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Rex', 'Mina', 'New pet from a passport']);
    expect(screen.getByRole('button', { name: 'Take a photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose from my documents' })).toBeInTheDocument();
    expect(screen.getByTestId('filepicker-camera')).toHaveAttribute('capture', 'environment');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-044] [FR-123] (CL-02) the pet of the entry point is preselected', async () => {
    route();
    await show('en', '/app/imports/new?petId=01HYYYYYYYYYYYYYYYYYYYYYYY');
    expect(screen.getByLabelText('Pet to import into')).toHaveValue('01HYYYYYYYYYYYYYYYYYYYYYYY');
  });

  it('[US-044] [FR-125] (CL-02) vault documents of ?docIds are preselected, invalid ids ignored', async () => {
    route();
    const base = api.apiRequest.getMockImplementation();
    api.apiRequest.mockImplementation((path: string, init?: { method?: string }) =>
      path.startsWith('/v1/documents')
        ? Promise.resolve({ items: [doc(1), doc(2)] })
        : (base as (p: string, i?: unknown) => Promise<unknown>)(path, init),
    );
    await show('en', `/app/imports/new?docIds=${docId(2)},bad`);
    const list = await screen.findByRole('list', { name: 'Files to import' });
    expect(list).toHaveTextContent('Document 2');
    expect(list.children).toHaveLength(1);
  });

  it('[US-044] [FR-123] (CL-02) the 11th file is refused with the limit before any request', async () => {
    route();
    const { user } = await show();
    await user.upload(
      input(),
      Array.from({ length: 11 }, (_, i) => file(`f${String(i)}.pdf`)),
    );
    expect(await screen.findByText(/f10\.pdf: Maximum 10 files/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Files to import' }).children).toHaveLength(10);
    expect(importCalls()).toHaveLength(0);
  });

  it('[US-044] [FR-123] (CL-02) pages over 30 in total are refused with the limit before any request', async () => {
    route();
    const { user } = await show();
    await user.upload(input(), [pdfWithPages('a.pdf', 20), pdfWithPages('b.pdf', 11)]);
    expect(await screen.findByText(/b\.pdf: Maximum 30 pages in total/)).toBeInTheDocument();
    expect(screen.getByText(/1 of 10 files, 20 of 30 pages/)).toBeInTheDocument();
    expect(importCalls()).toHaveLength(0);
  });

  it('[US-044] [FR-123] (CL-02) a PDF over 20 pages, an empty file and an unknown type are refused client-side', async () => {
    route();
    const { user } = await show();
    await user.upload(input(), [
      pdfWithPages('long.pdf', 21),
      file('empty.pdf', ''),
      file('notes.docx', 'x', 'application/msword'),
    ]);
    expect(
      await screen.findByText(/long\.pdf: A PDF can have 20 pages at most/),
    ).toBeInTheDocument();
    expect(screen.getByText(/empty\.pdf: This file is empty/)).toBeInTheDocument();
    expect(screen.getByText(/notes\.docx: This file type is not supported/)).toBeInTheDocument();
    expect(importCalls()).toHaveLength(0);
  });

  it('[US-044] [FR-123] starting without a file asks for one and sends nothing', async () => {
    route();
    const { user } = await show();
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    expect(await screen.findByText('Add at least one file.')).toBeInTheDocument();
    expect(importCalls()).toHaveLength(0);
  });

  it('[US-044] [NFR-022] [PB-007-E2E-01] the busy "Starting…" button has no axe violation', async () => {
    route();
    const base = api.apiRequest.getMockImplementation();
    api.apiRequest.mockImplementation((path: string, init?: { method?: string }) =>
      path === '/v1/imports' && init?.method === 'POST'
        ? new Promise(() => undefined)
        : (base?.(path, init) as Promise<unknown>),
    );
    const { user, container } = await show();
    await user.upload(input(), [pdfWithPages('passport.pdf', 3)]);
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    const busy = await screen.findByRole('button', { name: /Starting/ });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-044] [FR-126] creates, uploads each file with its progress, submits and opens the status', async () => {
    route();
    const { user } = await show();
    await user.upload(input(), [pdfWithPages('passport.pdf', 3)]);
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent(`/app/imports/${IMP}`);
    });
    const create = importCalls().find((c) => c[0] === '/v1/imports');
    expect(create?.[1].method).toBe('POST');
    expect(create?.[1].headers?.['idempotency-key']).toBeTruthy();
    expect(create?.[1].body).toEqual({
      target: { kind: 'pet', petId: PET },
      files: [{ mime: 'application/pdf', sizeBytes: 51, estimatedPages: 3 }],
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(importCalls().some((c) => c[0] === `/v1/imports/${IMP}/submit`)).toBe(true);
  });

  it('[US-044] [FR-124] (CL-03) DISC-2 is shown on the first import, recorded once, then the import goes on', async () => {
    route({ acknowledged: false });
    const { user } = await show();
    await user.upload(input(), [file('a.pdf')]);
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Before your first import' });
    expect(dialog).toHaveTextContent('Amazon Bedrock (Amazon Web Services)');
    expect(api.post).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'I understand' }));
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent(`/app/imports/${IMP}`);
    });
    const acceptances = calls().filter((c) => c[0] === '/v1/me/acceptances');
    expect(acceptances).toHaveLength(1);
    expect(acceptances[0]?.[1].body).toEqual({ items: [{ docType: 'disc2', seq: 1 }] });
    expect(importCalls().filter((c) => c[0] === '/v1/imports')).toHaveLength(2);
  });

  it('[US-050] [FR-148] shows the allowance before any file choice', async () => {
    route();
    await show();
    expect(await screen.findByText('2 imports left this month')).toBeInTheDocument();
  });

  it('[US-050] [FR-148] exhausted: start is disabled with the reason and nothing is sent', async () => {
    route({ allowance: { ...ALLOWANCE, used: 20, remaining: 0 } });
    const { user } = await show();
    await user.upload(input(), [file('a.pdf')]);
    const start = await screen.findByRole('button', { name: 'Start the import' });
    expect(start).toHaveAttribute('aria-disabled', 'true');
    await user.click(start);
    expect(screen.getAllByText(/No imports left this month/).length).toBeGreaterThan(0);
    expect(importCalls()).toHaveLength(0);
  });

  it('[US-067] [FR-149] a 409 spend-cap from create shows the paused banner', async () => {
    route({
      createError: new ApiClientError({
        status: 409,
        code: 'LIMIT_REACHED',
        messageKey: 'errors.limitReached',
        details: { limit: 'ai_spend_cap' },
      }),
    });
    const { user } = await show();
    await user.upload(input(), [file('a.pdf')]);
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    expect((await screen.findAllByText(/AI import is paused/)).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Enter a record manually' })).toBeInTheDocument();
  });

  it('[US-044] [FR-124] once acknowledged no notice is shown', async () => {
    route({ acknowledged: true });
    const { user } = await show();
    await user.upload(input(), [file('a.pdf')]);
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent(`/app/imports/${IMP}`);
    });
    expect(calls().some((c) => c[0] === '/v1/me/acceptances')).toBe(false);
  });

  it('[US-044] [FR-126] a failed file upload is shown and "Try again" re-sends only that file, then submits', async () => {
    route();
    api.post.mockRejectedValueOnce(new Error('s3'));
    const { user } = await show();
    await user.upload(input(), [file('a.pdf')]);
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    expect(await screen.findByText('a.pdf could not be sent. Try again.')).toBeInTheDocument();
    expect(importCalls().some((c) => c[0].endsWith('/submit'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent(`/app/imports/${IMP}`);
    });
    expect(importCalls().filter((c) => c[0] === '/v1/imports')).toHaveLength(1);
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it('[US-044] [NFR-011] a server limit is shown with its value (monthly imports)', async () => {
    route({
      createError: new ApiClientError({
        status: 409,
        code: 'LIMIT_REACHED',
        messageKey: 'errors.limitReached',
        details: { limit: 'monthly_imports', max: 20 },
      }),
    });
    const { user } = await show();
    await user.upload(input(), [file('a.pdf')]);
    await user.click(screen.getByRole('button', { name: 'Start the import' }));
    expect(
      await screen.findByText('You have reached your monthly import limit (20).'),
    ).toBeInTheDocument();
  });

  it('[US-044] [NFR-023] the wizard is available in French', async () => {
    route();
    await show('fr');
    expect(screen.getByRole('heading', { level: 1, name: 'Nouvel import' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Prendre une photo' })).toBeInTheDocument();
  });

  describe('configured limits (CR-02)', () => {
    const LOW = { ...ALLOWANCE, remaining: 10, limits: { maxFiles: 3, maxPages: 5 } };

    it('[FR-197] [FR-123] the pre-checks and the summary use the configured maxFiles and maxPages', async () => {
      route({ allowance: LOW });
      const { user } = await show();
      await screen.findByText(/0 of 3 files, 0 of 5 pages/);
      await user.upload(
        input(),
        Array.from({ length: 4 }, (_, i) => file(`f${String(i)}.pdf`)),
      );
      expect(await screen.findByText(/f3\.pdf: Maximum 3 files/)).toBeInTheDocument();
      expect(importCalls()).toHaveLength(0);
    });

    it('[FR-197] pages over the configured maxPages are refused before any request', async () => {
      route({ allowance: LOW });
      const { user } = await show();
      await screen.findByText(/0 of 3 files/);
      await user.upload(input(), [pdfWithPages('a.pdf', 3), pdfWithPages('big.pdf', 4)]);
      expect(await screen.findByText(/big\.pdf: Maximum 5 pages in total/)).toBeInTheDocument();
      expect(importCalls()).toHaveLength(0);
    });

    it.each([
      [
        '400 too_many_files',
        400,
        'VALIDATION_FAILED',
        { issues: [{ path: ['files'], code: 'too_many_files', params: { max: 3 } }] },
        'Maximum 3 files',
      ],
      [
        '400 too_many_pages',
        400,
        'VALIDATION_FAILED',
        { issues: [{ path: ['files'], code: 'too_many_pages', params: { max: 5 } }] },
        'Maximum 5 pages in total',
      ],
      [
        '409 import_pages',
        409,
        'LIMIT_REACHED',
        { limit: 'import_pages', max: 5 },
        'Maximum 5 pages in total',
      ],
      [
        '409 import_files',
        409,
        'LIMIT_REACHED',
        { limit: 'import_files', max: 3 },
        'Maximum 3 files',
      ],
    ])(
      '[FR-197] a server %s is worded with the configured maximum',
      async (_n, status, code, details, text) => {
        route({
          allowance: LOW,
          createError: new ApiClientError({
            status,
            code: code as ApiClientError['code'],
            messageKey: 'errors.x',
            details,
          }),
        });
        const { user } = await show();
        await user.upload(input(), [file('a.pdf')]);
        await user.click(screen.getByRole('button', { name: 'Start the import' }));
        expect(await screen.findByText(text)).toBeInTheDocument();
        expect(
          screen.queryByText('The import could not be started. Try again.'),
        ).not.toBeInTheDocument();
      },
    );
  });
});
