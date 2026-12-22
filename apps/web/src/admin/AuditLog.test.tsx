import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { AuditLog } from './AuditLog.tsx';
import { renderAdmin, session, STAFF_ID, USER_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
});

const entry = (n: number, extra: Record<string, unknown> = {}) => ({
  at: '2026-03-01T15:00:00Z',
  action: 'support.account.disabled',
  actorId: STAFF_ID,
  targetType: 'user',
  targetId: `${USER_ID}-${n}`,
  reason: 'abuse report',
  ...extra,
});

const renderLog = () => renderAdmin(<AuditLog />, { session: session({ staffRoles: ['admin'] }) });

describe('AuditLog', () => {
  it('[FR-194] [US-066] lists entries with label and raw code, time in the admin zone, and loads more by cursor', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      Promise.resolve(
        path.includes('cursor=c1')
          ? { items: [entry(2, { reason: null })] }
          : { items: [entry(1)], nextCursor: 'c1' },
      ),
    );
    const user = userEvent.setup();
    const { container } = await renderLog();
    expect(await screen.findByText('Account disabled')).toBeInTheDocument();
    expect(screen.getByText('support.account.disabled')).toBeInTheDocument();
    expect(screen.getByText(/10:00/)).toBeInTheDocument(); // March 1 is EST: 15:00Z -> 10:00
    expect(screen.getByText('abuse report')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Load more entries' }));
    expect(await screen.findByText(`user:${USER_ID}-2`)).toBeInTheDocument();
    expect(screen.getByText(`user:${USER_ID}-1`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more entries' })).not.toBeInTheDocument();
  });

  it('[FR-194] filters are sent to the API; a range over 31 days is refused client-side', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    const user = userEvent.setup();
    await renderLog();
    expect(await screen.findByText('No entries for these filters.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('From'), '2026-01-01');
    await user.type(screen.getByLabelText('To'), '2026-03-01');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByText('The range cannot exceed 31 days.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('From'));
    await user.type(screen.getByLabelText('From'), '2026-02-10');
    await user.type(screen.getByLabelText('Actor'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await vi.waitFor(() =>
      expect(api.apiRequest).toHaveBeenCalledWith(
        '/v1/admin/audit?from=2026-02-10&to=2026-03-01&actor=abc',
        expect.anything(),
      ),
    );
  });
});
