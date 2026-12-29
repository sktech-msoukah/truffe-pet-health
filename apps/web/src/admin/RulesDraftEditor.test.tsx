import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { draftView, runSummary, versionView } from './rules-fixtures.ts';
import { RulesDraftEditor } from './RulesDraftEditor.tsx';
import { renderAdmin, session } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

interface Options {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}
const OVERVIEW = { engine: { version: '1.0.0', major: 1 } };

function serve(view: unknown, handlers: Record<string, (options: Options) => unknown> = {}): void {
  api.apiRequest.mockImplementation((path: string, options: Options = {}) => {
    try {
      return Promise.resolve(answer(path, options));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('failed'));
    }
  });
  function answer(path: string, options: Options): unknown {
    const key = `${options.method ?? 'GET'} ${path}`;
    const handler = handlers[key];
    if (handler) return handler(options);
    if (key === 'GET /v1/admin/rules') return OVERVIEW;
    if (key === 'GET /v1/admin/rules/versions/2026.2') return view;
    throw new Error(`unexpected ${key}`);
  }
}

const render = () =>
  renderAdmin(<RulesDraftEditor />, {
    path: '/admin/rules/drafts/2026.2',
    route: '/admin/rules/drafts/:version',
    session: session({ staffRoles: ['rules-editor'] }),
  });

const rule = (code: string) => screen.getByRole('region', { name: new RegExp(code) });
const calls = (key: string) =>
  api.apiRequest.mock.calls.filter(
    (c) => `${(c[1] as Options | undefined)?.method ?? 'GET'} ${c[0] as string}` === key,
  );

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('RulesDraftEditor', () => {
  it('[US-068] [FR-200] shows every section of the draft with FR and EN texts side by side; axe clean', async () => {
    serve(draftView());
    const { container } = await render();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' }),
    ).toBeInTheDocument();
    for (const name of ['Effective date', 'Coverage', 'Destination time zones', 'National notes']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    expect(screen.getByLabelText('Time zone of IE')).toHaveValue('Europe/Dublin');
    const rab3 = within(rule('RULE-RAB-3'));
    expect(rab3.getByLabelText('Waiting period (days)')).toHaveValue(21);
    expect(rab3.getByLabelText('French title')).toHaveValue('Titre RULE-RAB-3');
    expect(rab3.getByLabelText('English title')).toHaveValue('Title RULE-RAB-3');
    expect(rab3.getByLabelText('Verification source')).toHaveValue('EUR-Lex 2026/133');
    expect(await axe(container)).toHaveNoViolations();
  }, 40000);

  it('[US-068] [FR-200] [CL-18] a waiting period of 400 days is flagged on its field and nothing is sent', async () => {
    const user = userEvent.setup();
    serve(draftView());
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    const field = within(rule('RULE-RAB-3')).getByLabelText('Waiting period (days)');
    await user.clear(field);
    await user.type(field, '400');
    await user.click(screen.getByRole('button', { name: 'Save the draft' }));
    expect(
      await within(rule('RULE-RAB-3')).findByText('Enter a value between 0 and 90.'),
    ).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/The draft could not be saved/)).toBeInTheDocument();
    expect(calls('PUT /v1/admin/rules/drafts/2026.2')).toHaveLength(0);
  });

  it('[US-068] [FR-200] a missing English text is flagged on the field', async () => {
    const user = userEvent.setup();
    serve(draftView());
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    await user.clear(within(rule('RULE-ID-1')).getByLabelText('English title'));
    await user.click(screen.getByRole('button', { name: 'Save the draft' }));
    expect(
      await within(rule('RULE-ID-1')).findByText('Provide the text in both French and English.'),
    ).toBeInTheDocument();
    expect(calls('PUT /v1/admin/rules/drafts/2026.2')).toHaveLength(0);
  });

  it('[US-068] [FR-200] saves with If-Match (rowVersion) and shows the confirmation', async () => {
    const user = userEvent.setup();
    const saved = draftView({ rowVersion: 3 });
    serve(draftView(), { 'PUT /v1/admin/rules/drafts/2026.2': () => saved });
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    const date = screen.getByLabelText('Effective from');
    await user.clear(date);
    await user.type(date, '2026-09-01');
    await user.click(screen.getByRole('button', { name: 'Save the draft' }));
    expect(await screen.findByText('Draft saved.')).toBeInTheDocument();
    const [, options] = calls('PUT /v1/admin/rules/drafts/2026.2')[0] as [string, Options];
    expect(options.headers?.['if-match']).toBe('"v2"');
    expect((options.body as { content: { effectiveFrom: string } }).content.effectiveFrom).toBe(
      '2026-09-01',
    );
  });

  it('[US-068] [FR-200] server issues are shown on the matching field', async () => {
    const user = userEvent.setup();
    serve(draftView(), {
      'PUT /v1/admin/rules/drafts/2026.2': () => {
        throw new ApiClientError({
          status: 400,
          code: 'VALIDATION_FAILED',
          messageKey: 'validation',
          details: {
            issues: [
              {
                path: ['content', 'rules', 'RULE-NB-1', 'params', 'maxAnimals'],
                code: 'out_of_bounds',
                params: { min: 1, max: 20 },
              },
            ],
          },
        });
      },
    });
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    await user.click(screen.getByRole('button', { name: 'Save the draft' }));
    expect(
      await within(rule('RULE-NB-1')).findByText('Enter a value between 1 and 20.'),
    ).toBeInTheDocument();
  });

  it('[US-068] [FR-200] a 409 opens the conflict dialog and loads the server current view', async () => {
    const user = userEvent.setup();
    const current = draftView({ rowVersion: 5 });
    (current.content as { effectiveFrom: string }).effectiveFrom = '2026-10-15';
    serve(draftView(), {
      'PUT /v1/admin/rules/drafts/2026.2': () => {
        throw new ApiClientError({
          status: 409,
          code: 'VERSION_CONFLICT',
          messageKey: 'versionConflict',
          details: { current },
        });
      },
    });
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    await user.click(screen.getByRole('button', { name: 'Save the draft' }));
    const dialog = await screen.findByRole('dialog', { name: 'The draft changed' });
    await user.click(within(dialog).getByRole('button', { name: 'Load the current version' }));
    await waitFor(() => expect(screen.getByLabelText('Effective from')).toHaveValue('2026-10-15'));
  });

  it('[US-068] [FR-200] adds and removes a national note', async () => {
    const user = userEvent.setup();
    serve(draftView());
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    await user.click(screen.getByRole('button', { name: 'Add a national note' }));
    expect(screen.getByLabelText('Note identifier')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove national note 1' }));
    expect(screen.queryByLabelText('Note identifier')).not.toBeInTheDocument();
  });

  it('[US-068] [FR-200] discard asks for confirmation, then deletes with If-Match', async () => {
    const user = userEvent.setup();
    serve(draftView(), { 'DELETE /v1/admin/rules/drafts/2026.2': () => undefined });
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    await user.click(screen.getByRole('button', { name: 'Discard the draft' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard this draft?' });
    expect(calls('DELETE /v1/admin/rules/drafts/2026.2')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByText('Draft discarded.')).toBeInTheDocument();
    const [, options] = calls('DELETE /v1/admin/rules/drafts/2026.2')[0] as [string, Options];
    expect(options.headers?.['if-match']).toBe('"v2"');
  });

  it('[US-068] [FR-200] a published version shows the read-only state, with no form', async () => {
    serve(versionView({ version: '2026.2' }));
    await render();
    expect(
      await screen.findByText('A published version cannot be edited. Create a new draft.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save the draft' })).not.toBeInTheDocument();
  });

  it('[NFR-022] the draft can be saved with the keyboard alone', async () => {
    const user = userEvent.setup();
    serve(draftView(), { 'PUT /v1/admin/rules/drafts/2026.2': () => draftView({ rowVersion: 3 }) });
    await render();
    await screen.findByRole('heading', { level: 1, name: 'Draft 2026.2' });
    const save = screen.getByRole('button', { name: 'Save the draft' });
    for (let i = 0; i < 700 && document.activeElement !== save; i += 1) await user.tab();
    expect(save).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Draft saved.')).toBeInTheDocument();
  }, 60000);

  it('[US-068] [FR-201] shows the latest run of the draft under the form', async () => {
    serve(draftView({ latestRun: runSummary() }));
    await render();
    expect(
      await screen.findByText(/Latest run: 48 passed, 0 failed, 0 differ\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish this draft' })).toBeEnabled();
  });
});
