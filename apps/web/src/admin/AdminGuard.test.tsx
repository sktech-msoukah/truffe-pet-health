import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { AdminGuard } from './AdminGuard.tsx';
import { renderAdmin, session } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

function serve(sessionBody: Record<string, unknown>, me: unknown): void {
  api.apiRequest.mockImplementation((path: string) => {
    if (path === '/v1/me/session') return Promise.resolve(sessionBody);
    if (path === '/v1/admin/me')
      return me instanceof Error ? Promise.reject(me) : Promise.resolve(me);
    return Promise.reject(new Error(`unexpected ${String(path)}`));
  });
}

const notFound = new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'notFound' });
const ui = <AdminGuard>{(roles) => <p>ALLOWED {roles.join(',')}</p>}</AdminGuard>;

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('AdminGuard', () => {
  it('[US-007] [FR-190] a user without staff role gets the not-found page and no admin call', async () => {
    serve(session({ staffRoles: [] }), { roles: ['admin'] });
    await renderAdmin(ui);
    expect(
      await screen.findByRole('heading', { level: 1, name: /not found|page/i }),
    ).toBeInTheDocument();
    expect(api.apiRequest).not.toHaveBeenCalledWith('/v1/admin/me', expect.anything());
  });

  it('[US-007] [FR-014] staff without TOTP see the guidance linking to the security settings', async () => {
    serve(session({ mfaEnabled: false }), { roles: ['support'] });
    const { container } = await renderAdmin(ui);
    const link = await screen.findByRole('link', { name: 'Go to security settings' });
    expect(link).toHaveAttribute('href', '/app/settings/security');
    expect(screen.queryByText(/ALLOWED/)).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-007] [FR-190] a verified staff member gets the roles from the server', async () => {
    serve(session(), { roles: ['support', 'admin'] });
    await renderAdmin(ui);
    expect(await screen.findByText('ALLOWED support,admin')).toBeInTheDocument();
  });

  it('[US-007] [FR-190] a 404 of the access check renders the not-found page', async () => {
    serve(session(), notFound);
    await renderAdmin(ui);
    expect(await screen.findByRole('heading', { level: 1 })).not.toHaveTextContent('ALLOWED');
    expect(screen.queryByText(/ALLOWED/)).not.toBeInTheDocument();
  });
});
