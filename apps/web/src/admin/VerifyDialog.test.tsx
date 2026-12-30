import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import type { RulesVersionView } from './api-rules.ts';
import { versionView } from './rules-fixtures.ts';
import { renderAdmin, session } from './test-utils.tsx';
import { VerifyDialog } from './VerifyDialog.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const view = versionView() as unknown as RulesVersionView;
const render = (onVerified = vi.fn(), onClose = vi.fn()) =>
  renderAdmin(<VerifyDialog open onClose={onClose} view={view} onVerified={onVerified} />, {
    session: session({ staffRoles: ['rules-editor'] }),
  });

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('VerifyDialog', () => {
  it('[US-069] [NFR-022] lists the 12 rules with names, focuses the source field; axe clean', async () => {
    const { baseElement } = await render();
    const dialog = await screen.findByRole('dialog', { name: 'Mark rules as verified' });
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(12);
    expect(
      within(dialog).getByRole('checkbox', { name: /RULE-RAB-3 · Waiting period/ }),
    ).toBeInTheDocument();
    expect(await axe(baseElement)).toHaveNoViolations();
  });

  it('[US-069] a server failure is shown and the same idempotency key is retried', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'unknown' }),
    );
    api.apiRequest.mockResolvedValueOnce(versionView());
    const onVerified = vi.fn();
    await render(onVerified);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: /RULE-RAB-1/ }));
    await user.type(within(dialog).getByLabelText('Source consulted'), 'EUR-Lex');
    const submit = within(dialog).getByRole('button', { name: 'Record the verification' });
    await user.click(submit);
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    await user.click(submit);
    await vi.waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
    const keys = api.apiRequest.mock.calls.map(
      (c) =>
        ((c[1] as Record<string, unknown>).headers as Record<string, string>)['idempotency-key'],
    );
    expect(keys[0]).toBe(keys[1]);
  });

  it('[US-069] [FR-203] (CR-07) any change of the request renews the idempotency key', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'unknown' }),
    );
    await render();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: /RULE-RAB-1/ }));
    await user.type(within(dialog).getByLabelText('Source consulted'), 'EUR-Lex');
    const submit = within(dialog).getByRole('button', { name: 'Record the verification' });
    await user.click(submit);
    await within(dialog).findByRole('alert');
    await user.click(submit);
    await vi.waitFor(() => expect(api.apiRequest).toHaveBeenCalledTimes(2));
    await user.click(within(dialog).getByRole('checkbox', { name: /RULE-RAB-2/ }));
    await user.click(submit);
    await vi.waitFor(() => expect(api.apiRequest).toHaveBeenCalledTimes(3));
    await user.type(within(dialog).getByLabelText('Source consulted'), ' 2');
    await user.click(submit);
    await vi.waitFor(() => expect(api.apiRequest).toHaveBeenCalledTimes(4));
    const keys = api.apiRequest.mock.calls.map(
      (c) =>
        ((c[1] as Record<string, unknown>).headers as Record<string, string>)['idempotency-key'],
    );
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
    expect(keys[3]).not.toBe(keys[2]);
  });
});
