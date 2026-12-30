import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { versionView } from './rules-fixtures.ts';
import { RulesVersionView } from './RulesVersionView.tsx';
import { renderAdmin, session } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const render = (version = '2026.1') =>
  renderAdmin(<RulesVersionView />, {
    path: `/admin/rules/versions/${version}`,
    route: '/admin/rules/versions/:version',
    session: session({ staffRoles: ['rules-editor'] }),
  });

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('RulesVersionView', () => {
  it('[US-069] [FR-203] shows the content read-only and the verification per rule; axe clean', async () => {
    api.apiRequest.mockResolvedValue(versionView());
    const { container } = await render();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Version 2026.1' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/This version is published/)).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Verification' });
    expect(
      within(list).getByText(/Verified on .* by Camille \(EUR-Lex 2026\/133\)/),
    ).toBeInTheDocument();
    expect(within(list).getAllByText('Not verified yet')).toHaveLength(11);
    expect(screen.getByText('Title RULE-RAB-3', { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-069] a superseded or scheduled version has no verify action', async () => {
    api.apiRequest.mockResolvedValue(versionView({ state: 'superseded' }));
    await render();
    expect(
      await screen.findByText('Only the version in force can be marked verified.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark verified' })).not.toBeInTheDocument();
  });

  it('[US-069] [FR-203] marks rules verified from the version in force (source required, one idempotency key)', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockResolvedValueOnce(versionView());
    const updated = versionView({
      verification: {
        'RULE-RAB-3': { date: '2026-12-29', byName: 'Camille', source: 'Journal officiel' },
      },
      rowVersion: 4,
    });
    api.apiRequest.mockResolvedValueOnce(updated);
    api.apiRequest.mockResolvedValue(updated);
    await render();
    await user.click(await screen.findByRole('button', { name: 'Mark verified' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mark rules as verified' });
    await user.click(within(dialog).getByRole('button', { name: 'Record the verification' }));
    expect(await within(dialog).findByText('Select at least one rule.')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
    await user.click(within(dialog).getByRole('checkbox', { name: /RULE-RAB-3/ }));
    await user.type(within(dialog).getByLabelText('Source consulted'), 'Journal officiel');
    await user.click(within(dialog).getByRole('button', { name: 'Record the verification' }));
    await waitFor(() => expect(api.apiRequest).toHaveBeenCalledTimes(2));
    const [path, options] = api.apiRequest.mock.calls[1] as [string, Record<string, unknown>];
    expect(path).toBe('/v1/admin/rules/versions/2026.1/verifications');
    expect(options.body).toEqual({ ruleCodes: ['RULE-RAB-3'], source: 'Journal officiel' });
    expect((options.headers as Record<string, string>)['idempotency-key']).toMatch(/\S+/);
    expect(await screen.findByText('Verification recorded.')).toBeInTheDocument();
  });

  it('[US-069] a source shorter than 3 characters is refused before sending', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockResolvedValue(versionView());
    await render();
    await user.click(await screen.findByRole('button', { name: 'Mark verified' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mark rules as verified' });
    await user.click(within(dialog).getByRole('checkbox', { name: /RULE-RAB-1/ }));
    await user.type(within(dialog).getByLabelText('Source consulted'), 'ab');
    await user.click(within(dialog).getByRole('button', { name: 'Record the verification' }));
    expect(
      await within(dialog).findByText(/Between 3 and 200 characters/, { selector: '[id$=error]' }),
    ).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[US-068] a draft links to the editor and has no verify action', async () => {
    api.apiRequest.mockResolvedValue(versionView({ status: 'draft', state: 'draft' }));
    await render();
    expect(await screen.findByRole('link', { name: 'Open the draft' })).toHaveAttribute(
      'href',
      '/admin/rules/drafts/2026.1',
    );
    expect(screen.queryByRole('button', { name: 'Mark verified' })).not.toBeInTheDocument();
  });

  it('[FR-202] a missing version is a not-found page', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'notFound' }),
    );
    await render('2000-01-01.1');
    expect(await screen.findByRole('heading', { name: /not found|page/i })).toBeInTheDocument();
    expect(screen.queryByText('The rules could not be loaded.')).not.toBeInTheDocument();
  });
});
