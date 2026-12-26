// RecordDocuments [US-043] [FR-117] (CL-10): the "Upload and link" auto-link, the end of the waiting hint after the
// polling budget (MINOR-6) and the focus after an unlink (MINOR-8). The upload dialog is replaced by a probe that
// exposes the callbacks the real dialog gets.
import { type RecordView } from '@truffe-pet-health/shared/api/records';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));
const dialog = vi.hoisted(() => ({
  props: null as null | {
    onUploaded?: (ids: readonly string[]) => void;
    onAvailable?: (ids: readonly string[], pending: readonly string[]) => void;
  },
}));
vi.mock('../../documents/UploadDialog.tsx', () => ({
  UploadDialog: (props: NonNullable<typeof dialog.props>) => {
    dialog.props = props;
    return <div data-testid="upload-probe" />;
  },
}));

import type * as ClientModule from '../../api/client.ts';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { RecordDocuments } from './RecordDocuments.tsx';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const REC = '01JAAAAAAAAAAAAAAAAAAAAA01';
const A = '01JAAAAAAAAAAAAAAAAAAAAAA1';
const B = '01JAAAAAAAAAAAAAAAAAAAAAA2';
const linkPath = (docId: string): string => `/v1/pets/${PET}/records/${REC}/documents/${docId}`;

const record = (documents: unknown[] = []): RecordView => ({ recordId: REC, documents }) as never;

const writes = (method: string): string[] =>
  (api.apiRequest.mock.calls as [string, { method?: string }?][])
    .filter((c) => c[1]?.method === method)
    .map((c) => c[0]);

async function show(documents: unknown[] = []): Promise<void> {
  await renderWithApp(
    <RecordDocuments
      petId={PET}
      petName="Rex"
      record={record(documents)}
      readOnly={false}
      online
    />,
  );
}

beforeEach(() => {
  dialog.props = null;
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (options?.method === 'PUT') return Promise.resolve({ docId: path.split('/').pop() });
    if (options?.method === 'DELETE') return Promise.resolve(undefined);
    return Promise.resolve({ items: [] });
  });
});
afterEach(() => {
  vi.useRealTimers();
});

async function openUpload(): Promise<void> {
  await userEvent.click(await screen.findByRole('button', { name: 'Upload and link' }));
  await screen.findByTestId('upload-probe');
}

describe('RecordDocuments', () => {
  it('[US-043] [FR-117] (CL-10) "Upload and link": onAvailable links each ready document to the record', async () => {
    await show();
    await openUpload();
    act(() => {
      dialog.props?.onUploaded?.([A, B]);
    });
    expect(await screen.findByText(/linked once the check is finished/)).toBeInTheDocument();
    act(() => {
      dialog.props?.onAvailable?.([A, B], []);
    });
    await waitFor(() => {
      expect(writes('PUT')).toEqual([linkPath(A), linkPath(B)]);
    });
    expect(await screen.findByText('Document linked to the entry.')).toBeInTheDocument();
    expect(screen.queryByText(/linked once the check is finished/)).toBeNull();
  });

  it('[US-043] [FR-117] MINOR-6 when some files are still pending after the budget, the ready ones are linked and the hint ends', async () => {
    await show();
    await openUpload();
    act(() => {
      dialog.props?.onUploaded?.([A, B]);
    });
    act(() => {
      dialog.props?.onAvailable?.([A], [B]);
    });
    await waitFor(() => {
      expect(writes('PUT')).toEqual([linkPath(A)]);
    });
    expect(screen.queryByText(/linked once the check is finished/)).toBeNull();
    expect(screen.queryByText(/If you leave this page/)).toBeNull();
    expect(await screen.findByText(/Still checking/)).toBeInTheDocument();
  });

  it('[US-043] [FR-117] MINOR-6 the hint also ends when no file turned out available', async () => {
    await show();
    await openUpload();
    act(() => {
      dialog.props?.onUploaded?.([A]);
    });
    act(() => {
      dialog.props?.onAvailable?.([], []);
    });
    await waitFor(() => {
      expect(screen.queryByText(/linked once the check is finished/)).toBeNull();
    });
    expect(writes('PUT')).toEqual([]);
  });

  it('[US-043] [FR-117] MINOR-8 after an unlink the focus moves to Undo, then to the section heading when it expires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show([{ docId: A, title: 'Vaccination card', status: 'available' }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink “Vaccination card”' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    act(() => {
      vi.advanceTimersByTime(10_500);
    });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Documents' })).toHaveFocus();
  });

  it('[US-043] [FR-117] MINOR-8 after Undo the focus goes to the section heading', async () => {
    await show([{ docId: A, title: 'Vaccination card', status: 'available' }]);
    await userEvent.click(await screen.findByRole('button', { name: 'Unlink “Vaccination card”' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Documents' })).toHaveFocus();
    });
  });
});
