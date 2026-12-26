import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { type DragItem, type DragOutcome, useDragReschedule } from './useDragReschedule.ts';

const open: DragItem = {
  occurrenceId: 'occ-open',
  title: 'Open',
  dueDate: '2027-03-03',
  dueTime: '09:30',
  state: 'scheduled',
  version: 2,
};
const closed: DragItem = { ...open, occurrenceId: 'occ-done', title: 'Closed', state: 'done' };

function Grid({ onOutcome }: { onOutcome: (o: DragOutcome) => void }): ReactElement {
  const drag = useDragReschedule({ onOutcome });
  return (
    <div>
      {['2027-03-03', '2027-03-04'].map((date) => (
        <div
          key={date}
          data-testid={`cell-${date}`}
          data-date={date}
          className={drag.isDropTarget(date) ? 'is-drop-target' : undefined}
        >
          {date === '2027-03-03' ? (
            <>
              <button type="button" {...drag.getItemProps(open)}>
                open
              </button>
              <button type="button" {...drag.getItemProps(closed)}>
                closed
              </button>
            </>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function setup() {
  const onOutcome = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Grid onOutcome={onOutcome} />
    </QueryClientProvider>,
  );
  return { onOutcome };
}

const ptr = { pointerId: 1, isPrimary: true, button: 0 };
let target: Element | null = null;

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockResolvedValue({ occurrence: {}, series: { seriesId: 's' } });
  document.elementFromPoint = () => target;
});
afterEach(() => {
  // @ts-expect-error cleanup of the jsdom stub
  delete document.elementFromPoint;
});

describe('useDragReschedule managed kinds', () => {
  it('[FR-071] [FR-076] dose and appointment items are not draggable', () => {
    function Probe(): ReactElement {
      const drag = useDragReschedule();
      return (
        <div>
          {['reminder', 'dose', 'appointment'].map((kind) => (
            <button key={kind} type="button" {...drag.getItemProps({ ...open, kind })}>
              {kind}
            </button>
          ))}
        </div>
      );
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'reminder' })).toHaveAttribute(
      'data-draggable',
      'true',
    );
    expect(screen.getByRole('button', { name: 'dose' })).not.toHaveAttribute('data-draggable');
    expect(screen.getByRole('button', { name: 'appointment' })).not.toHaveAttribute(
      'data-draggable',
    );
  });
});

describe('useDragReschedule', () => {
  it('[FR-088] marks open items draggable and gives closed items nothing', () => {
    setup();
    expect(screen.getByText('open')).toHaveAttribute('data-draggable', 'true');
    expect(screen.getByText('closed')).not.toHaveAttribute('data-draggable');
  });

  it('[FR-088] a closed item does not start a drag', () => {
    setup();
    target = screen.getByTestId('cell-2027-03-04');
    fireEvent.pointerDown(screen.getByText('closed'), { ...ptr, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { ...ptr, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(document, { ...ptr, clientX: 50, clientY: 50 });
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[FR-088] shows .is-drop-target on the cell under the pointer and reschedules on drop, no inline style', async () => {
    const { onOutcome } = setup();
    const item = screen.getByText('open');
    fireEvent.pointerDown(item, { ...ptr, clientX: 0, clientY: 0 });
    target = screen.getByTestId('cell-2027-03-04');
    fireEvent.pointerMove(document, { ...ptr, clientX: 40, clientY: 0 });
    expect(screen.getByTestId('cell-2027-03-04')).toHaveClass('is-drop-target');
    expect(item).toHaveClass('is-dragging');
    expect(item).not.toHaveAttribute('style');
    fireEvent.pointerUp(document, { ...ptr, clientX: 40, clientY: 0 });
    expect(screen.getByTestId('cell-2027-03-04')).not.toHaveClass('is-drop-target');
    await waitFor(() => {
      expect(onOutcome).toHaveBeenCalledWith({ kind: 'moved', item: open, date: '2027-03-04' });
    });
    const [path, opts] = api.apiRequest.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/v1/occurrences/occ-open/reschedule');
    expect(opts.body).toEqual({ dueDate: '2027-03-04', dueTime: '09:30' });
    expect((opts.headers as Record<string, string>)['if-match']).toBe('"v2"');
  });

  it('[FR-088] a drop on the same day or below the threshold does nothing', () => {
    setup();
    target = screen.getByTestId('cell-2027-03-03');
    fireEvent.pointerDown(screen.getByText('open'), { ...ptr, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { ...ptr, clientX: 2, clientY: 0 });
    fireEvent.pointerUp(document, { ...ptr, clientX: 2, clientY: 0 });
    fireEvent.pointerDown(screen.getByText('open'), { ...ptr, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { ...ptr, clientX: 40, clientY: 0 });
    fireEvent.pointerUp(document, { ...ptr, clientX: 40, clientY: 0 });
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[FR-088] Escape aborts the drag', () => {
    setup();
    target = screen.getByTestId('cell-2027-03-04');
    fireEvent.pointerDown(screen.getByText('open'), { ...ptr, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { ...ptr, clientX: 40, clientY: 0 });
    expect(screen.getByTestId('cell-2027-03-04')).toHaveClass('is-drop-target');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByTestId('cell-2027-03-04')).not.toHaveClass('is-drop-target');
    fireEvent.pointerUp(document, { ...ptr, clientX: 40, clientY: 0 });
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[FR-088] swallows the click that follows a drag', () => {
    setup();
    const onClick = vi.fn();
    const item = screen.getByText('open');
    item.addEventListener('click', onClick);
    target = screen.getByTestId('cell-2027-03-04');
    fireEvent.pointerDown(item, { ...ptr, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { ...ptr, clientX: 40, clientY: 0 });
    fireEvent.pointerUp(document, { ...ptr, clientX: 40, clientY: 0 });
    act(() => {
      fireEvent.click(item);
    });
    expect(onClick).not.toHaveBeenCalled();
  });

  it('[FR-088] reports a read-only refusal', async () => {
    const { ApiClientError } = await import('../api/client.ts');
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 409, code: 'RESOURCE_READ_ONLY', messageKey: 'x' }),
    );
    const { onOutcome } = setup();
    target = screen.getByTestId('cell-2027-03-04');
    fireEvent.pointerDown(screen.getByText('open'), { ...ptr, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { ...ptr, clientX: 40, clientY: 0 });
    fireEvent.pointerUp(document, { ...ptr, clientX: 40, clientY: 0 });
    await waitFor(() => {
      expect(onOutcome).toHaveBeenCalledWith({ kind: 'read_only', item: open });
    });
  });
});
