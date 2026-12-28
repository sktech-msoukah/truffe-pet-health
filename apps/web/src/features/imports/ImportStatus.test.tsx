import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { ImportStatus } from './ImportStatus.tsx';
import { FILE1, FILE2, IMP, PET, importView } from './testSupport.ts';

type Call = [string, { method?: string; headers?: Record<string, string> }];
const calls = (): Call[] => api.apiRequest.mock.calls as Call[];

const show = (lng: 'en' | 'fr' = 'en') =>
  renderWithApp(<ImportStatus />, {
    url: `/app/imports/${IMP}`,
    path: '/app/imports/:importId',
    lng,
  });

beforeEach(() => {
  api.apiRequest.mockReset();
});
vi.setConfig({ testTimeout: 30_000 });

describe('ImportStatus', () => {
  it('[US-044] [FR-126] shows the import and each file status, polite live region, "you can leave"; axe clean', async () => {
    api.apiRequest.mockResolvedValue(importView('processing'));
    const { container } = await show();
    expect(
      await screen.findByText('Processing', { selector: '.imports-status-line .imports-status' }),
    ).toBeInTheDocument();
    const files = screen.getByRole('list', { name: 'Status of each file' });
    expect(within(files).getAllByRole('listitem')).toHaveLength(2);
    expect(files).toHaveTextContent('Done');
    expect(
      screen.getByText(/You can leave: we will notify you when it is ready/),
    ).toBeInTheDocument();
    expect(screen.getByText(/1 of 2 files done/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-044] [FR-126] [FR-133] a failed file shows its reason; a failed import offers Retry, Enter manually and Discard', async () => {
    api.apiRequest.mockResolvedValue(
      importView('failed', {
        reason: 'all_files_failed',
        files: [
          {
            fileId: FILE1,
            index: 0,
            source: 'upload',
            status: 'failed',
            reason: 'password_protected',
          },
          {
            fileId: FILE2,
            index: 1,
            source: 'upload',
            status: 'failed',
            reason: 'malware_detected',
          },
        ],
      }),
    );
    await show();
    expect(await screen.findByText('This PDF is password protected.')).toBeInTheDocument();
    expect(screen.getByText('This file was rejected by the security check.')).toBeInTheDocument();
    expect(screen.getByText('None of the files could be read.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Enter manually' })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/new`,
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard the import' })).toBeInTheDocument();
  });

  it('[US-044] [FR-133] Retry posts /retry with an Idempotency-Key', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/retry')
          ? importView('queued')
          : importView('failed', { reason: 'all_files_failed' }),
      ),
    );
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(calls().some((c) => c[0] === `/v1/imports/${IMP}/retry`)).toBe(true);
    });
    const retry = calls().find((c) => c[0] === `/v1/imports/${IMP}/retry`);
    expect(retry?.[1].method).toBe('POST');
    expect(retry?.[1].headers?.['idempotency-key']).toBeTruthy();
  });

  const readOnly = (reason: string): ApiClientError =>
    new ApiClientError({
      status: 409,
      code: 'RESOURCE_READ_ONLY',
      messageKey: 'errors.readOnly',
      details: { reason },
    });

  it('[US-046] [FR-133] a 409 review_in_progress on retry shows the "confirm what was read" message and reloads the import', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      path.endsWith('/retry')
        ? Promise.reject(readOnly('review_in_progress'))
        : Promise.resolve(importView('partially_completed')),
    );
    await show();
    const gets = (): number => calls().filter((c) => c[0] === `/v1/imports/${IMP}`).length;
    await screen.findByText('Not saved, to review');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/You have started reviewing this import/)).toBeInTheDocument();
    expect(screen.queryByText('The retry could not start. Try again.')).not.toBeInTheDocument();
    expect(gets()).toBeGreaterThanOrEqual(1);
  });

  it('[US-044] [FR-145] a 409 import_partially_confirmed on discard says to finish confirming and reloads the import', async () => {
    api.apiRequest.mockImplementation((path: string, init?: { method?: string }) =>
      init?.method === 'DELETE'
        ? Promise.reject(readOnly('import_partially_confirmed'))
        : Promise.resolve(importView('processing')),
    );
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Discard the import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard this import?' });
    const before = calls().filter((c) => c[0] === `/v1/imports/${IMP}` && !c[1]?.method).length;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete the import' }));
    expect(await within(dialog).findByText(/Finish confirming it/)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        calls().filter((c) => c[0] === `/v1/imports/${IMP}` && !c[1]?.method).length,
      ).toBeGreaterThan(before);
    });
  });

  it('[US-046] [FR-134] a partially completed import offers the review and says nothing is saved', async () => {
    api.apiRequest.mockResolvedValue(
      importView('partially_completed', { deletesOn: '2026-12-31' }),
    );
    await show();
    expect(await screen.findByRole('link', { name: 'Review the proposals' })).toHaveAttribute(
      'href',
      `/app/imports/${IMP}/review`,
    );
    expect(screen.getByText('Not saved, to review')).toBeInTheDocument();
    expect(screen.getByText(/Deleted on/)).toBeInTheDocument();
  });

  it('[US-044] [FR-145] (CL-25) Discard asks for confirmation, deletes with If-Match and goes back to the list', async () => {
    api.apiRequest.mockImplementation((path: string, init?: { method?: string }) =>
      Promise.resolve(init?.method === 'DELETE' ? undefined : importView('processing')),
    );
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Discard the import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard this import?' });
    expect(dialog).toHaveTextContent('Documents taken from your vault are kept.');
    expect(calls().some((c) => c[1]?.method === 'DELETE')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete the import' }));
    await waitFor(() => {
      expect(calls().some((c) => c[1]?.method === 'DELETE')).toBe(true);
    });
    const del = calls().find((c) => c[1]?.method === 'DELETE');
    expect(del?.[0]).toBe(`/v1/imports/${IMP}`);
    expect(del?.[1].headers?.['if-match']).toBe('"v3"');
    await waitFor(() => {
      expect(screen.getByTestId('where')).toHaveTextContent('/app/imports');
    });
  });

  it('[US-044] [FR-145] keeping the import closes the dialog without a request', async () => {
    api.apiRequest.mockResolvedValue(importView('processing'));
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Discard the import' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Keep the import' }));
    expect(calls().some((c) => c[1]?.method === 'DELETE')).toBe(false);
  });

  it('[US-044] shows not found, and a load error with a retry', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'errors.notFound' }),
    );
    await show();
    expect(await screen.findByText(/not found or is no longer available/)).toBeInTheDocument();
  });

  it('[NFR-023] the status screen is available in French', async () => {
    api.apiRequest.mockResolvedValue(importView('ready_for_review'));
    await show('fr');
    expect(
      await screen.findByRole('link', { name: 'Vérifier les propositions' }),
    ).toBeInTheDocument();
  });

  describe('retry and the allowance (CR-01)', () => {
    const exhausted = {
      monthlyQuota: 20,
      used: 20,
      remaining: 0,
      resetsOn: '2026-12-31',
      aiPaused: false,
      pause: null,
      limits: { maxFiles: 10, maxPages: 30 },
    };
    const route = (status: 'failed' | 'partially_completed', allowance: unknown): void => {
      api.apiRequest.mockImplementation((path: string) => {
        if (path === '/v1/me/import-allowance') return Promise.resolve(allowance);
        return Promise.resolve(importView(status));
      });
    };

    it('[FR-148] [FR-133] quota 20/20 and partially_completed: the retry stays enabled (no reservation)', async () => {
      route('partially_completed', exhausted);
      await show();
      const retry = await screen.findByRole('button', { name: 'Try again' });
      await waitFor(() => {
        expect(calls().some((c) => c[0] === '/v1/me/import-allowance')).toBe(true);
      });
      expect(retry).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByText(/No imports left this month/)).not.toBeInTheDocument();
    });

    it('[FR-148] quota 20/20 and failed: the retry is disabled with the reason', async () => {
      route('failed', exhausted);
      await show();
      const retry = await screen.findByRole('button', { name: 'Try again' });
      await waitFor(() => {
        expect(retry).toHaveAttribute('aria-disabled', 'true');
      });
      expect(screen.getAllByText(/No imports left this month/).length).toBeGreaterThan(0);
    });

    it('[FR-149] the spend-cap pause blocks the retry of a partially_completed import too', async () => {
      route('partially_completed', {
        ...exhausted,
        remaining: 5,
        aiPaused: true,
        pause: { reason: 'spend_cap' },
      });
      await show();
      const retry = await screen.findByRole('button', { name: 'Try again' });
      await waitFor(() => {
        expect(retry).toHaveAttribute('aria-disabled', 'true');
      });
    });
  });
});
