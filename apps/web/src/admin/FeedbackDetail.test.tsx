import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { FeedbackDetail } from './FeedbackDetail.tsx';
import { renderAdmin, session, USER_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const FID = '01JAAAAAAAAAAAAAAAAAAAAA01';
const detail = (extra: Record<string, unknown> = {}) => ({
  userId: USER_ID,
  feedbackId: FID,
  category: 'extraction_problem',
  status: 'open',
  createdAt: '2026-12-01T10:00:00Z',
  text: '<b>Batch</b> number misread',
  importRef: {
    importId: '01JBBBBBBBBBBBBBBBBBBBBB01',
    proposalId: '01JCCCCCCCCCCCCCCCCCCCCC01',
    field: 'batch',
    page: 2,
  },
  pagePermission: { state: 'active', until: '2026-12-20T10:00:00Z' },
  canResolve: true,
  canViewPage: true,
  version: 1,
  ...extra,
});

type Role = 'support' | 'admin' | 'rules-editor';
const render = (roles: Role[]) =>
  renderAdmin(<FeedbackDetail roles={roles} />, {
    path: `/admin/feedback/${USER_ID}/${FID}`,
    route: '/admin/feedback/:userId/:feedbackId',
    session: session({ staffRoles: roles }),
  });

function answer(map: Record<string, unknown>): void {
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    const key = `${options?.method ?? 'GET'} ${path}`;
    const hit = Object.entries(map).find(([k]) => key.endsWith(k));
    if (!hit) return Promise.reject(new Error(`unexpected ${key}`));
    return hit[1] instanceof Error ? Promise.reject(hit[1]) : Promise.resolve(hit[1]);
  });
}

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('FeedbackDetail', () => {
  it('[US-072] [FR-212] shows the text as plain text, the reference and the permission end date; axe clean', async () => {
    answer({ [`/${FID}`]: detail() });
    const { container } = await render(['support']);
    expect(await screen.findByText('<b>Batch</b> number misread')).toBeInTheDocument();
    expect(screen.getByText(/Page permission until/)).toBeInTheDocument();
    expect(screen.getByText('batch')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View page' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-072] admin only: no "View page"; a rules editor: no resolve and no page', async () => {
    answer({ [`/${FID}`]: detail() });
    const view = await render(['admin']);
    await screen.findByText('<b>Batch</b> number misread');
    expect(screen.queryByRole('button', { name: 'View page' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as resolved' })).toBeInTheDocument();
    view.unmount();
    answer({ [`/${FID}`]: detail({ canResolve: false, canViewPage: false }) });
    await render(['rules-editor']);
    await screen.findByText('<b>Batch</b> number misread');
    expect(screen.queryByRole('button', { name: 'View page' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as resolved' })).not.toBeInTheDocument();
  });

  it('[FR-212] permission ended is stated and a refused page shows its reason text', async () => {
    answer({
      [`/${FID}`]: detail({ pagePermission: { state: 'ended' } }),
      '/page': new ApiClientError({
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'notFound',
        details: { reason: 'page_permission_ended' },
      }),
    });
    const user = userEvent.setup();
    await render(['support']);
    expect(await screen.findByText('Page permission ended')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View page' }));
    expect(await screen.findByText('Page permission ended.')).toBeInTheDocument();
  });

  it('[FR-212] the page address stays on the image only', async () => {
    const url = 'https://bucket.example/page.png?X-Amz-Signature=secret';
    answer({ [`/${FID}`]: detail(), '/page': { url, expiresAt: '2026-12-28T10:01:00Z' } });
    const user = userEvent.setup();
    const { container } = await render(['support']);
    await user.click(await screen.findByRole('button', { name: 'View page' }));
    const image = await screen.findByRole('img', { name: 'Source page of the reported field' });
    expect(image).toHaveAttribute('src', url);
    expect(container.innerHTML.split(url).length - 1).toBe(1);
  });

  it('[FR-212] resolving asks for confirmation, then announces success', async () => {
    answer({
      [`/${FID}`]: detail(),
      '/resolve': detail({ status: 'resolved', resolvedAt: '2026-12-28T10:00:00Z', version: 2 }),
    });
    const user = userEvent.setup();
    await render(['support']);
    await user.click(await screen.findByRole('button', { name: 'Mark as resolved' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Mark as resolved' }));
    expect(await screen.findByText('Report marked as resolved.')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      expect.stringContaining('/resolve'),
      expect.objectContaining({ method: 'POST', headers: { 'if-match': '"v1"' } }),
    );
  });

  it('[FR-212] a version conflict is shown', async () => {
    answer({
      [`/${FID}`]: detail(),
      '/resolve': new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'versionConflict',
        details: { current: detail({ status: 'resolved', version: 2 }) },
      }),
    });
    const user = userEvent.setup();
    await render(['support']);
    await user.click(await screen.findByRole('button', { name: 'Mark as resolved' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as resolved' }),
    );
    expect(await screen.findByText(/changed elsewhere/)).toBeInTheDocument();
  });

  it('[FR-212] (CR-06) the source page disappears when the report turns out to be resolved elsewhere', async () => {
    const url = 'https://bucket.example/page.png?X-Amz-Signature=secret';
    answer({
      [`/${FID}`]: detail(),
      '/page': { url, expiresAt: '2026-12-28T10:01:00Z' },
      '/resolve': new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'versionConflict',
        details: { current: detail({ status: 'resolved', version: 2 }) },
      }),
    });
    const user = userEvent.setup();
    const { container } = await render(['support']);
    await user.click(await screen.findByRole('button', { name: 'View page' }));
    await screen.findByRole('img', { name: 'Source page of the reported field' });
    await user.click(screen.getByRole('button', { name: 'Mark as resolved' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as resolved' }),
    );
    expect(await screen.findByText(/changed elsewhere/)).toBeInTheDocument();
    expect(
      screen.queryByRole('img', { name: 'Source page of the reported field' }),
    ).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain(url);
  });
});
