import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { AiConfigPage } from './AiConfigPage.tsx';
import { renderAdmin, session, STAFF_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const NOVA = 'eu.amazon.nova-2-lite-v1:0';
const OTHER = 'eu.example.other-v1:0';

function view(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const settings = { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 };
  return {
    version: 3,
    processor: { displayName: 'Amazon Bedrock', region: 'eu' },
    activeModelId: NOVA,
    effectiveModelId: NOVA,
    monthlyImportQuota: 20,
    spendCapUsd: 10,
    fileLimits: { maxFiles: 10, maxPages: 30 },
    models: [
      {
        modelId: NOVA,
        label: 'Nova 2 Lite',
        pricesUsdPer1M: { input: 0.3, output: 2.5 },
        approval: { reportRef: 'BENCH-2026-11', passedOn: '2026-11-20', synthetic: false },
        active: true,
        isDeployDefault: true,
        settings,
      },
      {
        modelId: OTHER,
        label: 'Other model',
        pricesUsdPer1M: { input: 1, output: 5 },
        approval: null,
        active: false,
        settings,
      },
    ],
    bounds: { spendCapMaxUsd: 200 },
    spend: { month: '2026-12', spentUsd: 8.5, percentOfCap: 85, aiPaused: false },
    history: [
      {
        changedAt: '2026-12-01T10:00:00Z',
        by: STAFF_ID,
        fromVersion: 2,
        toVersion: 3,
        changed: ['spendCapUsd'],
        reason: 'Raise the cap',
      },
    ],
    ...overrides,
  };
}

const render = () => renderAdmin(<AiConfigPage />, { session: session({ staffRoles: ['admin'] }) });

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('AiConfigPage', () => {
  it('[US-067] [FR-196] [NFR-022] shows models, approval, 80 % warning and history; non-approved radio disabled; axe clean', async () => {
    api.apiRequest.mockResolvedValue(view());
    const { container } = await render();
    expect(
      await screen.findByRole('heading', { name: 'AI configuration', level: 1 }),
    ).toBeVisible();
    expect(screen.getByText(/BENCH-2026-11, passed on/)).toBeInTheDocument();
    expect(screen.getByText('Not approved')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Activate Nova 2 Lite' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Activate Other model' })).toBeDisabled();
    expect(screen.getByText('The monthly spend has reached 80 % of the cap.')).toBeInTheDocument();
    expect(screen.getByText('Raise the cap')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-197] an out-of-bounds value shows a field error and sends nothing', async () => {
    api.apiRequest.mockResolvedValue(view());
    const user = userEvent.setup();
    await render();
    const quota = await screen.findByLabelText('Imports per user per month');
    await user.clear(quota);
    await user.type(quota, '5000');
    await user.type(screen.getByLabelText(/Reason/), 'Too much');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(quota).toHaveAttribute('aria-invalid', 'true');
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[FR-197] the reason is required', async () => {
    api.apiRequest.mockResolvedValue(view());
    const user = userEvent.setup();
    await render();
    const quota = await screen.findByLabelText('Imports per user per month');
    await user.clear(quota);
    await user.type(quota, '30');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('A reason is required')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[FR-197] saves with If-Match and announces success', async () => {
    api.apiRequest.mockResolvedValue(view());
    const user = userEvent.setup();
    await render();
    const quota = await screen.findByLabelText('Imports per user per month');
    await user.clear(quota);
    await user.type(quota, '30');
    await user.type(screen.getByLabelText(/Reason/), 'More imports');
    api.apiRequest.mockResolvedValue(view({ version: 4, monthlyImportQuota: 30 }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('AI configuration saved.')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/admin/ai-config',
      expect.objectContaining({
        method: 'PUT',
        headers: { 'if-match': '"v3"' },
        body: expect.objectContaining({
          monthlyImportQuota: 30,
          reason: 'More imports',
        }) as unknown,
      }),
    );
  });

  it('[FR-198] a version conflict opens the dialog and loads the current values', async () => {
    api.apiRequest.mockResolvedValue(view());
    const user = userEvent.setup();
    await render();
    const quota = await screen.findByLabelText('Imports per user per month');
    await user.clear(quota);
    await user.type(quota, '30');
    await user.type(screen.getByLabelText(/Reason/), 'More imports');
    api.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'versionConflict',
        details: { current: view({ version: 4, monthlyImportQuota: 50 }) },
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('dialog', { name: 'The configuration changed' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Load the current configuration' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Imports per user per month')).toHaveValue(50),
    );
  });

  it('[US-067] a load failure offers a retry', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'unknown' }),
    );
    await render();
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
