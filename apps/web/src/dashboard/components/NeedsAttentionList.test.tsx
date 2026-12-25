import { createRef } from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { REX, item, show } from '../test-utils.tsx';
import { NeedsAttentionList } from './NeedsAttentionList.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
});

const names = new Map([[REX, 'Rex']]);

function list(items = [item()], onAnnounce = vi.fn()) {
  return (
    <NeedsAttentionList
      items={items}
      petNames={names}
      dataUpdatedAt={1}
      isFetching={false}
      headingRef={createRef<HTMLHeadingElement>()}
      onAnnounce={onAnnounce}
    />
  );
}

describe('NeedsAttentionList', () => {
  it('[US-018] [FR-043] overdue item: state with icon and text, since date, quick actions, axe clean', async () => {
    const { container } = await show(list());
    expect(screen.getByText('1 item needs attention')).toBeInTheDocument();
    expect(screen.getByText(/Overdue since .*2027/)).toBeInTheDocument();
    expect(container.querySelector('.ui-status--overdue svg')).not.toBeNull();
    const group = screen.getByRole('group', { name: 'Actions for Deworming' });
    expect(within(group).getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-018] [FR-043] (CL-16) a snoozed overdue item stays overdue and says until when', async () => {
    await show(list([item({ snoozedUntil: '2027-03-02' })]));
    expect(screen.getByText(/Snoozed until .*2027/)).toBeInTheDocument();
    expect(screen.getByText(/Overdue since .*2027/)).toBeInTheDocument();
  });

  it('[US-018] [FR-043] snooze goes through the 004 snooze route with If-Match and announces', async () => {
    api.apiRequest.mockResolvedValue({ occurrence: {}, series: { seriesId: 'S' } });
    const announce = vi.fn();
    await show(list([item({ version: 3 })], announce));
    await userEvent.click(screen.getByRole('button', { name: 'Snooze' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /1 day/i }));
    const [path, options] = api.apiRequest.mock.calls[0]! as [
      string,
      { method: string; body: unknown; headers: Record<string, string> },
    ];
    expect(path).toMatch(/\/snooze$/);
    expect(options).toMatchObject({
      method: 'POST',
      body: { preset: '1d' },
      headers: { 'if-match': '"v3"' },
    });
    expect(announce).toHaveBeenCalledWith('Snoozed.');
  });

  it('[US-018] [FR-043] "Done" on an antiparasitic offers the health record entry', async () => {
    api.apiRequest.mockResolvedValue({
      occurrence: {},
      series: { seriesId: 'S' },
      next: null,
      recordPrefill: {
        petId: REX,
        category: 'antiparasitic',
        title: 'Deworming',
        date: '2027-03-01',
      },
    });
    await show(list());
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Save to the health record?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Prepare the entry' }));
    expect(screen.getByTestId('where')).toHaveTextContent(`/app/pets/${REX}/records/new`);
  });
});
