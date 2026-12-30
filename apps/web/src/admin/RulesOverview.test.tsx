import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { RulesOverview } from './RulesOverview.tsx';
import { renderAdmin, session } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

function overview(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    packId: 'eu-internal',
    engine: { version: '1.4.0', major: 1 },
    current: '2026.1',
    versions: [
      {
        version: '2026-09-01.1',
        effectiveFrom: '2099-12-31',
        publishedAt: '2026-09-01T08:00:00Z',
        publishedByName: 'Camille',
        withFailures: false,
        state: 'scheduled',
      },
      {
        version: '2026.1',
        effectiveFrom: '2026-06-01',
        publishedAt: '2026-06-01T08:00:00Z',
        publishedByName: 'Camille',
        withFailures: true,
        state: 'in_force',
      },
      {
        version: '2026-01-01.1',
        effectiveFrom: '2026-01-01',
        publishedAt: '2026-01-01T08:00:00Z',
        publishedByName: 'Alex',
        withFailures: false,
        state: 'superseded',
      },
    ],
    draft: null,
    staleness: {
      sixMonths: [{ ruleCode: 'RULE-RAB-3', lastVerifiedOn: '2026-03-01' }],
      twelveMonths: [{ ruleCode: 'RULE-ECH-1', lastVerifiedOn: null }],
    },
    ...overrides,
  };
}

const render = () =>
  renderAdmin(<RulesOverview />, { session: session({ staffRoles: ['rules-editor'] }) });

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('RulesOverview', () => {
  it('[US-068] [FR-202] [FR-203] shows the version in force, scheduled, history, staleness and engine; axe clean', async () => {
    api.apiRequest.mockResolvedValue(overview());
    const { container } = await render();
    expect(await screen.findByRole('heading', { level: 1, name: 'Rules' })).toBeInTheDocument();
    expect(screen.getByText('Rules engine 1.4.0')).toBeInTheDocument();
    const inForce = screen.getByRole('region', { name: 'Version in force' });
    expect(within(inForce).getByRole('link', { name: '2026.1' })).toHaveAttribute(
      'href',
      '/admin/rules/versions/2026.1',
    );
    const scheduled = screen.getByRole('region', { name: 'Scheduled versions' });
    expect(within(scheduled).getByRole('link', { name: '2026-09-01.1' })).toBeInTheDocument();
    const history = screen.getByRole('table', { name: 'History' });
    expect(within(history).getByText('Published with failing reference cases')).toBeInTheDocument();
    expect(within(history).getAllByRole('link')).toHaveLength(3);
    expect(screen.getByText(/RULE-RAB-3 · Waiting period: last verified on/)).toBeInTheDocument();
    expect(
      screen.getByText(/RULE-ECH-1 · Echinococcus treatment: never verified/),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-205] links to the feedback inbox filtered on rule errors', async () => {
    api.apiRequest.mockResolvedValue(overview());
    await render();
    expect(await screen.findByRole('link', { name: 'See reported rule errors' })).toHaveAttribute(
      'href',
      '/admin/feedback?category=rule_error',
    );
  });

  it('[FR-200] without a draft offers "Create a draft"; with a draft shows its latest run and a link to it', async () => {
    api.apiRequest.mockResolvedValueOnce(overview());
    await render();
    expect(await screen.findByRole('button', { name: 'Create a draft' })).toBeInTheDocument();
  });

  it('[FR-200] a draft card shows the latest run and opens the draft', async () => {
    api.apiRequest.mockResolvedValue(
      overview({
        draft: {
          version: '2026-12-01.1',
          basedOn: '2026.1',
          updatedAt: '2026-12-02T09:00:00Z',
          updatedByName: 'Alex',
          latestRun: {
            runId: '01JABCDEFGHJKMNPQRSTVWXYZ0',
            runAt: '2026-12-02T09:30:00Z',
            contentSha256: 'a'.repeat(64),
            passed: 47,
            failed: 1,
            differs: 2,
          },
        },
      }),
    );
    await render();
    expect(await screen.findByText('Latest run: 47 passed, 1 failed')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the draft' })).toHaveAttribute(
      'href',
      '/admin/rules/drafts/2026-12-01.1',
    );
    expect(screen.queryByRole('button', { name: 'Create a draft' })).not.toBeInTheDocument();
  });

  it('[FR-200] creating a draft that already exists shows the refusal', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockResolvedValueOnce(overview());
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'conflict',
        details: { reason: 'draft_exists' },
      }),
    );
    api.apiRequest.mockResolvedValue(overview());
    await render();
    await user.click(await screen.findByRole('button', { name: 'Create a draft' }));
    expect(await screen.findByText(/A draft already exists/)).toBeInTheDocument();
  });

  it('[FR-202] an error shows a retry that reloads', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'unknown' }),
    );
    api.apiRequest.mockResolvedValue(overview());
    await render();
    expect(await screen.findByText('The rules could not be loaded.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Rules engine 1.4.0')).toBeInTheDocument());
  });
});
