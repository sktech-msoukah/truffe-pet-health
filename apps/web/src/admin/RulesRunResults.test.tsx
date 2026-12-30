import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { draftView, runResult, runSummary } from './rules-fixtures.ts';
import { RulesRunPanel, RulesRunResults } from './RulesRunResults.tsx';
import { renderAdmin, session } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const opts = { session: session({ staffRoles: ['rules-editor'] }) };
const FAILING = runResult({
  total: 3,
  passed: 1,
  failed: 1,
  differs: 1,
  results: [
    {
      caseId: 'rab-ok-1',
      title: 'Valid booster',
      kind: 'rabies',
      status: 'passed',
      differs: false,
    },
    {
      caseId: 'rab-wait-21',
      title: 'Waiting 21 days',
      kind: 'rabies',
      status: 'failed',
      differs: false,
      expected: { status: 'valid' },
      actual: { status: 'not_yet_valid' },
    },
    {
      caseId: 'trv-ie-1',
      title: 'Travel to Ireland',
      kind: 'travel',
      status: 'passed',
      differs: true,
      expected: { ready: false },
      actual: { ready: true },
    },
  ],
});

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string) =>
    Promise.resolve(
      path === '/v1/admin/rules' ? { engine: { version: '1.0.0', major: 1 } } : undefined,
    ),
  );
});

describe('RulesRunResults', () => {
  it('[US-068] [FR-201] shows the counts and the expected versus actual of failing and differing cases; axe clean', async () => {
    const { container } = await renderAdmin(<RulesRunResults run={FAILING as never} />, opts);
    expect(screen.getByText('Total 3, passed 1, failed 1, differing 1')).toBeInTheDocument();
    expect(screen.getByText(/Compared with version 2026.1/)).toBeInTheDocument();
    const failed = screen.getByText('Waiting 21 days').closest('li') as HTMLElement;
    expect(within(failed).getByText('Failed')).toBeInTheDocument();
    expect(within(failed).getByText('{"status":"valid"}')).toBeInTheDocument();
    expect(within(failed).getByText('{"status":"not_yet_valid"}')).toBeInTheDocument();
    const differing = screen.getByText('Travel to Ireland').closest('li') as HTMLElement;
    expect(within(differing).getByText('Differs')).toBeInTheDocument();
    const passed = screen.getByText('Valid booster').closest('li') as HTMLElement;
    expect(within(passed).getByText('Passed')).toBeInTheDocument();
    expect(within(passed).queryByText('Expected')).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-068] [FR-201] filters the cases on failed and on differs', async () => {
    const user = userEvent.setup();
    await renderAdmin(<RulesRunResults run={FAILING as never} />, opts);
    await user.click(screen.getByRole('button', { name: 'Failed' }));
    expect(screen.getByText('Waiting 21 days')).toBeInTheDocument();
    expect(screen.queryByText('Travel to Ireland')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Differs' }));
    expect(screen.getByText('Travel to Ireland')).toBeInTheDocument();
    expect(screen.queryByText('Waiting 21 days')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('[US-068] [FR-201] a run without failure says so', async () => {
    await renderAdmin(<RulesRunResults run={runResult() as never} />, opts);
    expect(screen.getByText('All reference cases passed.')).toBeInTheDocument();
  });
});

describe('RulesRunPanel', () => {
  const panel = (view: unknown, unsaved = false) =>
    renderAdmin(
      <RulesRunPanel view={view as never} unsaved={unsaved} onPublished={vi.fn()} />,
      opts,
    );
  const publish = () => screen.getByRole('button', { name: 'Publish this draft' });

  it('[US-068] [FR-201] publish is disabled until a run exists, with the reason', async () => {
    await panel(draftView());
    expect(publish()).toBeDisabled();
    expect(screen.getByText('No reference-case run yet.')).toBeInTheDocument();
    expect(
      screen.getByText('Run the reference cases on the current content to enable publication.'),
    ).toBeInTheDocument();
  });

  it('[US-068] [FR-201] [CL-21] publish is disabled when the run is on older content (checksum differs)', async () => {
    await panel(draftView({ latestRun: runSummary({ contentSha256: 'b'.repeat(64) }) }));
    expect(publish()).toBeDisabled();
    expect(
      screen.getByText('The draft changed since this run: run the reference cases again.'),
    ).toBeInTheDocument();
  });

  it('[US-068] [FR-201] publish is disabled while the form has unsaved changes', async () => {
    await panel(draftView({ latestRun: runSummary() }), true);
    expect(publish()).toBeDisabled();
    expect(
      screen.getByText('Save your changes, then run the reference cases again.'),
    ).toBeInTheDocument();
  });

  it('[US-068] [FR-201] publish is enabled for the latest run on the current content', async () => {
    await panel(draftView({ latestRun: runSummary() }));
    expect(publish()).toBeEnabled();
    expect(screen.getByText(/Latest run: 48 passed, 0 failed, 0 differ\./)).toBeInTheDocument();
  });

  it('[US-068] [FR-201] runs the reference cases with POST and reports a failed run', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockImplementation((path: string) => {
      if (path === '/v1/admin/rules')
        return Promise.resolve({ engine: { version: '1.0.0', major: 1 } });
      return Promise.reject(
        new ApiClientError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          messageKey: 'serviceUnavailable',
        }),
      );
    });
    await panel(draftView());
    await user.click(screen.getByRole('button', { name: 'Run the reference cases' }));
    expect(await screen.findByText('The run failed. Try again.')).toBeInTheDocument();
    const post = api.apiRequest.mock.calls.find(
      (c) => (c[1] as { method?: string } | undefined)?.method === 'POST',
    );
    expect(post?.[0]).toBe('/v1/admin/rules/drafts/2026.2/runs');
  });

  it('[US-068] [FR-201] (SC-M1) a 409 engine_incompatible run says a software update is needed, not "try again"', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockImplementation((path: string) => {
      if (path === '/v1/admin/rules')
        return Promise.resolve({ engine: { version: '1.0.0', major: 1 } });
      return Promise.reject(
        new ApiClientError({
          status: 409,
          code: 'RESOURCE_READ_ONLY',
          messageKey: 'resourceReadOnly',
          details: { reason: 'engine_incompatible' },
        }),
      );
    });
    await panel(draftView());
    await user.click(screen.getByRole('button', { name: 'Run the reference cases' }));
    expect(
      await screen.findByText('This rules version needs a software update.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('The run failed. Try again.')).not.toBeInTheDocument();
  });

  it('[US-068] [FR-201] the engine changed since the run: publish is disabled and "run again" is advised', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockImplementation((path: string, o?: { method?: string }) => {
      if (path === '/v1/admin/rules')
        return Promise.resolve({ engine: { version: '1.1.0', major: 1 } });
      if (o?.method === 'POST') return Promise.resolve(runResult({ engineVersion: '1.0.0' }));
      return Promise.resolve(undefined);
    });
    await panel(draftView({ latestRun: runSummary() }));
    await user.click(screen.getByRole('button', { name: 'Run the reference cases' }));
    expect(
      await screen.findByText(
        'The rules engine changed since this run: run the reference cases again.',
      ),
    ).toBeInTheDocument();
    expect(publish()).toBeDisabled();
  });
});
