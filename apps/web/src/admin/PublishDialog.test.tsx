import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { PublishDialog } from './PublishDialog.tsx';
import { draftView, RUN_ID, runSummary } from './rules-fixtures.ts';
import { renderAdmin, session } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const onPublished = vi.fn();
const onRunAgain = vi.fn();
const onClose = vi.fn();

const open = (run: Record<string, unknown> = runSummary()) =>
  renderAdmin(
    <PublishDialog
      open
      onClose={onClose}
      view={draftView() as never}
      run={run as never}
      onPublished={onPublished}
      onRunAgain={onRunAgain}
    />,
    { session: session({ staffRoles: ['rules-editor'] }) },
  );

const refuse = (status: number, code: string, details: Record<string, unknown>) =>
  api.apiRequest.mockRejectedValue(
    new ApiClientError({ status, code: code as never, messageKey: 'validation', details }),
  );
const posts = () =>
  api.apiRequest.mock.calls as [string, { body?: unknown; headers?: Record<string, string> }][];

beforeEach(() => {
  api.apiRequest.mockReset();
  onPublished.mockReset();
  onRunAgain.mockReset();
  onClose.mockReset();
});

describe('PublishDialog', () => {
  it('[US-068] [FR-201] without failures it publishes the run with If-Match and no justification; axe clean', async () => {
    const user = userEvent.setup();
    const published = draftView({ status: 'published', rowVersion: 3 });
    api.apiRequest.mockResolvedValue(published);
    const { baseElement } = await open();
    const dialog = await screen.findByRole('dialog', { name: 'Publish version 2026.2' });
    expect(within(dialog).queryByLabelText('Justification')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/48 passed, 0 failed, 0 differ/)).toBeInTheDocument();
    expect(await axe(baseElement)).toHaveNoViolations();
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(onPublished).toHaveBeenCalled());
    const [path, options] = posts()[0] as [
      string,
      { body: unknown; headers: Record<string, string> },
    ];
    expect(path).toBe('/v1/admin/rules/drafts/2026.2/publish');
    expect(options.body).toEqual({ runId: RUN_ID });
    expect(options.headers['if-match']).toBe('"v2"');
  });

  it('[US-068] [FR-201] [CL-21] with failing cases a justification of 10 characters is required', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockResolvedValue(draftView({ status: 'published' }));
    await open(runSummary({ passed: 46, failed: 2 }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish version 2026.2' });
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(
      await within(dialog).findByText('Enter a justification of 10 to 1,000 characters.'),
    ).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Justification'), 'too short');
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(
      await within(dialog).findByText('Enter a justification of 10 to 1,000 characters.'),
    ).toBeInTheDocument();
    expect(api.apiRequest).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Justification'), ' - the rule text changed');
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(onPublished).toHaveBeenCalled());
    expect(posts()[0]?.[1].body).toEqual({
      runId: RUN_ID,
      justification: 'too short - the rule text changed',
    });
  });

  it('[US-068] [FR-201] a run_required refusal offers to run the cases again', async () => {
    const user = userEvent.setup();
    refuse(409, 'RESOURCE_READ_ONLY', { reason: 'run_required' });
    await open();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(
      await within(dialog).findByText('Run the reference cases on this draft first.'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Run again' }));
    expect(onRunAgain).toHaveBeenCalledTimes(1);
    expect(onPublished).not.toHaveBeenCalled();
  });

  it('[US-068] [FR-201] an engine_incompatible refusal is explained', async () => {
    const user = userEvent.setup();
    refuse(409, 'RESOURCE_READ_ONLY', { reason: 'engine_incompatible' });
    await open();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(
      await within(dialog).findByText('This rules version needs a software update.'),
    ).toBeInTheDocument();
  });

  it('[US-068] [FR-201] not_verified refusals are listed per rule', async () => {
    const user = userEvent.setup();
    refuse(400, 'VALIDATION_FAILED', {
      issues: [
        {
          path: ['content', 'rules', 'RULE-RAB-3', 'lastVerified'],
          code: 'not_verified',
          params: {},
        },
        {
          path: ['content', 'rules', 'RULE-ECH-1', 'lastVerified'],
          code: 'not_verified',
          params: {},
        },
      ],
    });
    await open();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(
      await within(dialog).findByText('Every rule needs a verification date and source.'),
    ).toBeInTheDocument();
    const items = within(dialog).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'RULE-RAB-3: This rule needs a verification date and source.',
      'RULE-ECH-1: This rule needs a verification date and source.',
    ]);
  });
});
