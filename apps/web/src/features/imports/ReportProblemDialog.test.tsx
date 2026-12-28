import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { ReportProblemDialog } from './ReportProblemDialog.tsx';

const IMPORT = '01JIIIIIIIIIIIIIIIIIIIIIII';
const PROPOSAL = '01JPPPPPPPPPPPPPPPPPPPPPPP';

async function setup(): Promise<{ container: HTMLElement; onClose: () => void }> {
  const onClose = vi.fn();
  const { container } = await renderWithApp(
    <ReportProblemDialog
      open
      onClose={onClose}
      importId={IMPORT}
      proposalId={PROPOSAL}
      field="batch"
      fieldLabel="Batch number"
    />,
  );
  await screen.findByRole('dialog', { name: 'Report a problem' });
  return { container, onClose };
}

beforeEach(() => {
  client.apiRequest.mockReset();
  client.apiRequest.mockResolvedValue({ feedbackId: 'x', status: 'open' });
});

describe('ReportProblemDialog', () => {
  it('[US-072] [FR-211] shows the field read-only, the page box is unticked by default; axe clean', async () => {
    const { container } = await setup();
    expect(screen.getByText('Batch number')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /Allow support to see this page/ }),
    ).not.toBeChecked();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-072] [FR-211] the body carries the import reference, allowPage false by default', async () => {
    await setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/What is wrong/), 'Misread');
    await user.click(screen.getByRole('button', { name: 'Send the report' }));
    expect(await screen.findByText('Thank you, your report was sent.')).toBeInTheDocument();
    const body = (client.apiRequest.mock.calls[0]?.[1] as { body: Record<string, unknown> }).body;
    expect(body).toMatchObject({
      category: 'extraction_problem',
      text: 'Misread',
      importRef: { importId: IMPORT, proposalId: PROPOSAL, field: 'batch', allowPage: false },
    });
  });

  it('[FR-211] ticking the box sends allowPage true', async () => {
    await setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/What is wrong/), 'Misread');
    await user.click(screen.getByRole('checkbox', { name: /Allow support to see this page/ }));
    await user.click(screen.getByRole('button', { name: 'Send the report' }));
    await screen.findByText('Thank you, your report was sent.');
    const body = (client.apiRequest.mock.calls[0]?.[1] as { body: { importRef: unknown } }).body;
    expect(body.importRef).toMatchObject({ allowPage: true });
  });

  it('[FR-211] 409 import_not_ready shows the explanation and the text is kept', async () => {
    client.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'RESOURCE_READ_ONLY',
        messageKey: 'errors.readOnly',
        details: { reason: 'import_not_ready' },
      }),
    );
    await setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/What is wrong/), 'Misread');
    await user.click(screen.getByRole('button', { name: 'Send the report' }));
    expect(
      await screen.findByText('This import can no longer be reported on.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/What is wrong/)).toHaveValue('Misread');
  });

  it('[FR-211] (CR-08) a resend of the same body keeps the Idempotency-Key, an edited body gets a new one', async () => {
    client.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        messageKey: 'errors.unavailable',
      }),
    );
    await setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/What is wrong/), 'Misread');
    const send = screen.getByRole('button', { name: 'Send the report' });
    await user.click(send);
    await waitFor(() => {
      expect(client.apiRequest).toHaveBeenCalledTimes(1);
    });
    await user.click(screen.getByRole('button', { name: 'Send the report' }));
    await waitFor(() => {
      expect(client.apiRequest).toHaveBeenCalledTimes(2);
    });
    await user.type(screen.getByLabelText(/What is wrong/), ' again');
    await user.click(screen.getByRole('button', { name: 'Send the report' }));
    await waitFor(() => {
      expect(client.apiRequest).toHaveBeenCalledTimes(3);
    });
    const keys = client.apiRequest.mock.calls.map(
      (c) => (c[1] as { headers: Record<string, string> }).headers['idempotency-key'],
    );
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});
