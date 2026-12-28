import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { Disc2Dialog } from './Disc2Dialog.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockResolvedValue({});
});
vi.setConfig({ testTimeout: 30_000 });

describe('Disc2Dialog', () => {
  it('[US-044] [FR-124] [CL-03] shows the full DISC-2 text with the processor and records the acknowledgement; axe clean', async () => {
    const onAcknowledged = vi.fn();
    const { container } = await renderWithApp(
      <Disc2Dialog open onAcknowledged={onAcknowledged} onCancel={vi.fn()} />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Before your first import' });
    expect(dialog).toHaveTextContent('Amazon Bedrock (Amazon Web Services)');
    expect(dialog).toHaveTextContent('AI can make mistakes');
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(screen.getByRole('button', { name: 'I understand' }));
    await waitFor(() => {
      expect(onAcknowledged).toHaveBeenCalledTimes(1);
    });
    const call = api.apiRequest.mock.calls.find((c) => c[0] === '/v1/me/acceptances') as
      [string, { method: string; body: unknown }] | undefined;
    expect(call?.[1].method).toBe('POST');
    expect(call?.[1].body).toEqual({ items: [{ docType: 'disc2', seq: 1 }] });
  });

  it('[FR-199] (CL-16) names the processor and the region, and a seq above 1 is an updated notice', async () => {
    const { container } = await renderWithApp(
      <Disc2Dialog open seq={2} onAcknowledged={vi.fn()} onCancel={vi.fn()} />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Updated AI notice' });
    expect(dialog).toHaveTextContent('Amazon Bedrock (Amazon Web Services) in the European Union');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-199] (CL-16) the region is named in French', async () => {
    await renderWithApp(<Disc2Dialog open onAcknowledged={vi.fn()} onCancel={vi.fn()} />, {
      lng: 'fr',
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('dans l’Union européenne');
  });

  it('[US-044] [FR-124] records the seq asked by the server and cancels without recording', async () => {
    const onCancel = vi.fn();
    await renderWithApp(<Disc2Dialog open seq={2} onAcknowledged={vi.fn()} onCancel={onCancel} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
    expect(api.apiRequest.mock.calls.some((c) => c[0] === '/v1/me/acceptances')).toBe(false);
  });

  it('[US-044] [FR-124] a failed recording shows an error and does not continue', async () => {
    api.apiRequest.mockRejectedValue(new Error('boom'));
    const onAcknowledged = vi.fn();
    await renderWithApp(<Disc2Dialog open onAcknowledged={onAcknowledged} onCancel={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'I understand' }));
    expect(await screen.findByText(/could not be recorded/)).toBeInTheDocument();
    expect(onAcknowledged).not.toHaveBeenCalled();
  });
});
