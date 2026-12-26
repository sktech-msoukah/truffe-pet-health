import { act, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState, type ReactElement } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import { doc, docId, PET, petsPage, renderWithApp, usageOf } from './test-helpers.tsx';
import { UploadDialog, type UploadDialogProps } from './UploadDialog.tsx';

const MB = 1_048_576;

class FakeXhr {
  static sent: { url: string; fields: string[] }[] = [];
  static status = 200;
  static hold = false;
  static aborted = 0;
  upload: { onprogress: ((e: unknown) => void) | null } = { onprogress: null };
  status = FakeXhr.status;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private url = '';
  open(_method: string, url: string): void {
    this.url = url;
  }
  send(form: FormData): void {
    FakeXhr.sent.push({ url: this.url, fields: [...form.keys()] });
    if (FakeXhr.hold) return;
    queueMicrotask(() => {
      this.onload?.();
    });
  }
  abort(): void {
    FakeXhr.aborted += 1;
    this.onabort?.();
  }
}

const file = (name: string, size = 1000, type = 'application/pdf'): File => {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

const calls = (): [
  string,
  { method?: string; headers?: Record<string, string>; body?: unknown },
][] => api.apiRequest.mock.calls as never;
const uploadCalls = (): unknown[] => calls().filter((c) => c[0] === '/v1/documents/uploads');

interface RouteOptions {
  usage?: { usedBytes: number; quotaBytes: number };
  polled?: unknown[];
  uploadError?: Error;
}
function route(options: RouteOptions = {}): void {
  api.apiRequest.mockImplementation((path: string) => {
    if (path.startsWith('/v1/documents/usage'))
      return Promise.resolve(options.usage ?? usageOf(10));
    if (path.startsWith('/v1/pets')) return Promise.resolve(petsPage);
    if (path === '/v1/documents/uploads') {
      if (options.uploadError) return Promise.reject(options.uploadError);
      return Promise.resolve({
        documents: [
          {
            docId: docId(1),
            status: 'pending_upload',
            upload: {
              url: 'https://bucket.s3.example/',
              fields: { key: 'k', policy: 'p' },
              expiresAt: '2999-01-01T00:00:00Z',
            },
          },
        ],
        usage: usageOf(10),
      });
    }
    if (path.startsWith('/v1/documents?ids='))
      return Promise.resolve({ items: options.polled ?? [] });
    return Promise.resolve({ items: [] });
  });
}

async function show(props: Partial<UploadDialogProps> = {}): Promise<{
  user: ReturnType<typeof userEvent.setup>;
  container: HTMLElement;
}> {
  const user = userEvent.setup({ applyAccept: false });
  const { container } = await renderWithApp(
    <UploadDialog open onClose={() => undefined} {...props} />,
  );
  return { user, container };
}
const input = (): HTMLInputElement => screen.getByTestId('filepicker-files');

beforeEach(() => {
  api.apiRequest.mockReset();
  FakeXhr.sent = [];
  FakeXhr.status = 200;
  FakeXhr.hold = false;
  FakeXhr.aborted = 0;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// axe is slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

describe('UploadDialog', () => {
  it('[US-042] [FR-114] [NFR-022] opens as a labelled dialog with the limits and the drop zone; axe clean', async () => {
    route();
    const { container } = await show();
    const dialog = await screen.findByRole('dialog', { name: 'Add documents' });
    expect(within(dialog).getByText(/Maximum 10 MB per file/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Maximum 10 files at once/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('filepicker-drop')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-042] [FR-114] [CL-02] 11 files at once are refused with the limit, before any request', async () => {
    route();
    const { user } = await show();
    await user.upload(
      input(),
      Array.from({ length: 11 }, (_, i) => file(`f${String(i)}.pdf`)),
    );
    expect(await screen.findByText('You can upload 10 files at once at most.')).toBeInTheDocument();
    expect(screen.queryByText(/files? selected/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(uploadCalls()).toHaveLength(0);
  });

  it('[US-042] [FR-114] [CL-02] an 11 MB file is refused with the limit, before any request', async () => {
    route();
    const { user } = await show();
    await user.upload(input(), file('big.pdf', 11 * MB));
    expect(await screen.findByText('“big.pdf” is larger than 10 MB.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(uploadCalls()).toHaveLength(0);
  });

  it('[US-042] [FR-119] [CL-02] an empty file and an unknown type are refused client-side', async () => {
    route();
    const { user } = await show();
    await user.upload(input(), [
      file('empty.pdf', 0),
      file('notes.docx', 100, 'application/msword'),
    ]);
    expect(await screen.findByText('“empty.pdf” is empty.')).toBeInTheDocument();
    expect(screen.getByText('“notes.docx”: file type not accepted.')).toBeInTheDocument();
    expect(uploadCalls()).toHaveLength(0);
  });

  it('[US-042] [FR-114] [CL-02] a HEIC file without browser type is accepted from its extension; the title comes from the name', async () => {
    route();
    const { user } = await show();
    await user.upload(input(), file('Insurance 2026.heic', 500, ''));
    expect(await screen.findByLabelText(/^Title/)).toHaveValue('Insurance 2026');
    expect(screen.getByText('1 file selected')).toBeInTheDocument();
  });

  it('[US-042] [FR-114] [CL-03] asks for a title and a type before any request', async () => {
    route();
    const { user } = await show();
    await user.upload(input(), file('a.pdf'));
    await user.clear(await screen.findByLabelText(/^Title/));
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect((await screen.findAllByText('Enter a title.')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Choose a document type.').length).toBeGreaterThan(0);
    expect(uploadCalls()).toHaveLength(0);
  });

  it('[US-042] [FR-120] [CL-08] 498 MB of 500 MB used and a 5 MB file: refused from the usage, with the figures', async () => {
    route({ usage: usageOf(498) });
    const { user } = await show();
    await user.upload(input(), file('big.pdf', 5 * MB));
    await user.selectOptions(await screen.findByLabelText(/^Document type/), 'invoice');
    // The usage must be known before the pre-check.
    await waitFor(() => {
      expect(calls().some((c) => c[0].startsWith('/v1/documents/usage'))).toBe(true);
    });
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(
      await screen.findByText('Not enough space: 498 MB used of 500 MB, 5 MB to add.'),
    ).toBeInTheDocument();
    expect(uploadCalls()).toHaveLength(0);
  });

  it('[US-042] [FR-120] [CL-08] a server quota refusal (409 LIMIT_REACHED) shows the usage', async () => {
    route({
      uploadError: new ApiClientError({
        status: 409,
        code: 'LIMIT_REACHED',
        messageKey: 'limitReached',
        details: {
          limit: 'storage_quota',
          usedBytes: 498 * MB,
          quotaBytes: 500 * MB,
          requestedBytes: 5 * MB,
        },
      }),
    });
    const { user } = await show();
    await user.upload(input(), file('a.pdf', 1000));
    await user.selectOptions(await screen.findByLabelText(/^Document type/), 'invoice');
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(
      await screen.findByText('Not enough space: 498 MB used of 500 MB, 5 MB to add.'),
    ).toBeInTheDocument();
    // The form stays editable.
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument();
  });

  it('[US-042] [FR-114] [FR-115] [CL-03] [CL-04] sends the manifest with an Idempotency-Key, posts to S3, then tracks "Checking the file"', async () => {
    route({ polled: [doc(1, { status: 'processing' })] });
    const onUploaded = vi.fn();
    const { user } = await show({ onUploaded, defaultPetIds: [PET] });
    await user.upload(input(), file('Permit.pdf', 2000));
    await user.selectOptions(await screen.findByLabelText(/^Document type/), 'official_proof');
    await user.type(screen.getByLabelText('Document date'), '2026-11-01');
    expect(screen.getByRole('checkbox', { name: 'Rex' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Upload' }));

    await screen.findByText('Each file is checked before it can be viewed.');
    const [path, init] = uploadCalls()[0] as [
      string,
      { headers: Record<string, string>; body: unknown },
    ];
    expect(path).toBe('/v1/documents/uploads');
    expect(init.headers['idempotency-key']).toMatch(/^[\w-]{16,64}$/);
    expect(init.body).toEqual({
      files: [
        {
          mime: 'application/pdf',
          sizeBytes: 2000,
          title: 'Permit',
          docType: 'official_proof',
          docDate: '2026-11-01',
          petIds: [PET],
        },
      ],
    });
    await waitFor(() => {
      expect(FakeXhr.sent).toEqual([
        { url: 'https://bucket.s3.example/', fields: ['key', 'policy', 'file'] },
      ]);
    });
    await waitFor(() => {
      expect(onUploaded).toHaveBeenCalledWith([docId(1)]);
    });
    expect(await screen.findAllByText('Checking the file')).not.toHaveLength(0);
  });

  it('[US-042] [FR-114] [CL-04] tells the host when the document is available', async () => {
    route({ polled: [doc(1, { status: 'available' })] });
    const onAvailable = vi.fn();
    const { user } = await show({ onAvailable });
    await user.upload(input(), file('a.pdf'));
    await user.selectOptions(await screen.findByLabelText(/^Document type/), 'invoice');
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(await screen.findByText('1 document uploaded.')).toBeInTheDocument();
    await waitFor(() => {
      expect(onAvailable).toHaveBeenCalledWith([docId(1)], []);
    });
  });

  it('[US-042] [FR-119] [CL-06] a rejected file shows its reason and "Upload again" returns to the form', async () => {
    route({ polled: [doc(1, { status: 'rejected', reason: 'password_protected' })] });
    const { user } = await show();
    await user.upload(input(), file('locked.pdf'));
    await user.selectOptions(await screen.findByLabelText(/^Document type/), 'invoice');
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(
      await screen.findByText(
        'This PDF is password-protected: remove the password and upload it again',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Upload again' }));
    expect(await screen.findByLabelText(/^Title/)).toHaveValue('locked');
  });

  it('[US-042] [FR-114] a failed S3 post shows an error and can be retried', async () => {
    route({ polled: [doc(1, { status: 'processing' })] });
    FakeXhr.status = 403;
    const { user } = await show();
    await user.upload(input(), file('a.pdf'));
    await user.selectOptions(await screen.findByLabelText(/^Document type/), 'invoice');
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(
      await screen.findByText('“a.pdf” could not be uploaded. Try again.'),
    ).toBeInTheDocument();
    FakeXhr.status = 200;
    await user.click(screen.getByRole('button', { name: /Retry upload/ }));
    await waitFor(() => {
      expect(FakeXhr.sent).toHaveLength(2);
    });
    expect((await screen.findAllByText('Checking the file')).length).toBeGreaterThan(0);
  });

  it('[US-042] [NFR-022] Cancel closes the dialog', async () => {
    route();
    const onClose = vi.fn();
    const { user } = await show({ onClose });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });
});

const openControls: { current: (open: boolean) => void } = { current: () => undefined };
function Harness(props: Partial<UploadDialogProps>): ReactElement {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    openControls.current = setOpen;
  }, [setOpen]);
  return (
    <UploadDialog
      open={open}
      onClose={() => {
        setOpen(false);
      }}
      {...props}
    />
  );
}

async function submitOne(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.upload(input(), file('a.pdf'));
  await user.selectOptions(await screen.findByLabelText(/^Document type/), 'invoice');
  await user.click(screen.getByRole('button', { name: 'Upload' }));
}

describe('UploadDialog sessions and unmount (MINOR-7)', () => {
  it('[US-042] [FR-114] MINOR-7 reopening the dialog keeps the previous batch and still reports it', async () => {
    route({ polled: [doc(1, { status: 'processing' })] });
    const onAvailable = vi.fn();
    const onUploaded = vi.fn();
    const user = userEvent.setup({ applyAccept: false });
    await renderWithApp(<Harness onAvailable={onAvailable} onUploaded={onUploaded} />);
    await submitOne(user);
    await waitFor(() => {
      expect(onUploaded).toHaveBeenCalledWith([docId(1)]);
    });
    act(() => {
      openControls.current(false);
    });
    act(() => {
      openControls.current(true);
    });
    // The fresh session shows an empty form; the first batch was not aborted.
    expect(await screen.findByLabelText(/^Document type/)).toBeInTheDocument();
    expect(FakeXhr.aborted).toBe(0);
    expect(onAvailable).not.toHaveBeenCalled();
    route({ polled: [doc(1, { status: 'available' })] });
    await waitFor(
      () => {
        expect(onAvailable).toHaveBeenCalledWith([docId(1)], []);
      },
      { timeout: 8000 },
    );
    expect(onAvailable).toHaveBeenCalledTimes(1);
  });

  it('[US-042] [FR-114] MINOR-7 unmounting aborts every in-flight upload', async () => {
    route();
    FakeXhr.hold = true;
    const user = userEvent.setup({ applyAccept: false });
    const view = await renderWithApp(<Harness />);
    await submitOne(user);
    await waitFor(() => {
      expect(FakeXhr.sent).toHaveLength(1);
    });
    view.unmount();
    expect(FakeXhr.aborted).toBe(1);
  });
});
