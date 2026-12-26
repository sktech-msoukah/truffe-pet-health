// Drag to reschedule [US-032] [FR-088] [NFR-022]: Pointer Events (mouse, touch and pen), hit testing through the
// `data-date` of the DayCell, the `is-drop-target` class on the cell under the pointer, no inline style.
// The keyboard alternative is the "Reschedule" action of the DetailPanel (RescheduleDialog).
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type MouseEvent,
} from 'react';
import { useRescheduleOccurrence, reminderErrorState } from '../api/reminders.ts';

/** States of an occurrence that can no longer move (FR-088). */
export const CLOSED_STATES: readonly string[] = ['done', 'skipped', 'cancelled'];

/** Kinds managed by their health record (dose, appointment): they never move by drag (CL-18). */
export const MANAGED_KINDS: readonly string[] = ['dose', 'appointment'];

export interface DragItem {
  occurrenceId: string;
  /** Calendar item kind; absent counts as a plain reminder. */
  kind?: string | undefined;
  title: string;
  dueDate: string;
  dueTime?: string | null | undefined;
  state: string;
  /** Occurrence `version`; a projected occurrence or a missing value counts as 0. */
  version?: number | undefined;
}

export type DragOutcome =
  | { kind: 'moved'; item: DragItem; date: string }
  | { kind: 'read_only' | 'conflict' | 'failed'; item: DragItem };

export interface UseDragRescheduleOptions {
  /** Called once per drop so the grid can announce the result in its live region. */
  onOutcome?: (outcome: DragOutcome) => void;
}

export interface DragItemProps {
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  onClickCapture?: (event: MouseEvent<HTMLElement>) => void;
  /** `data-draggable="true"` only for open items; CSS applies `touch-action` and the cursor from it. */
  'data-draggable'?: 'true';
  /** `is-dragging` while this item is picked up. */
  className?: string;
}

export interface UseDragRescheduleResult {
  /** Item being dragged (after the movement threshold), else null. */
  dragging: DragItem | null;
  /** Date (`YYYY-MM-DD`) under the pointer, else null. */
  overDate: string | null;
  /** Pass to `DayCell dropTarget`: true for the cell under the pointer while dragging. */
  isDropTarget: (date: string) => boolean;
  /** Spread on the item element: `{...getItemProps(item)}`. Closed items get no handlers. */
  getItemProps: (item: DragItem) => DragItemProps;
  /** Abort the current drag (also bound to Escape). */
  cancel: () => void;
  isPending: boolean;
}

const THRESHOLD_PX = 5;

/** Date of the `[data-date]` element under a viewport point. */
function dateAt(x: number, y: number): string | null {
  const element =
    typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
  return element?.closest<HTMLElement>('[data-date]')?.dataset.date ?? null;
}

/**
 * Drag-and-drop rescheduling for the month and week grids.
 *
 * ```tsx
 * const drag = useDragReschedule({ onOutcome: announce });
 * <DayCell date={d} dropTarget={drag.isDropTarget(d)} ...>
 *   <button {...drag.getItemProps(item)}>...</button>
 * </DayCell>
 * ```
 * Any element carrying `data-date="YYYY-MM-DD"` is a drop zone. On drop on another date the hook calls
 * `POST /v1/occurrences/{id}/reschedule` (keeping the time, `If-Match` from `item.version`) and reports a
 * `DragOutcome`. A click right after a drag is swallowed; Escape or pointer cancel aborts.
 */
export function useDragReschedule(options: UseDragRescheduleOptions = {}): UseDragRescheduleResult {
  const reschedule = useRescheduleOccurrence();
  const [dragging, setDragging] = useState<DragItem | null>(null);
  const [overDate, setOverDate] = useState<string | null>(null);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });
  const teardown = useRef<(() => void) | null>(null);
  const justDragged = useRef(false);
  const mutate = reschedule.mutate;

  const cancel = useCallback((): void => {
    teardown.current?.();
    teardown.current = null;
    setDragging(null);
    setOverDate(null);
  }, []);

  useEffect(() => cancel, [cancel]);

  const drop = useCallback(
    (item: DragItem, date: string): void => {
      const report = (outcome: DragOutcome): void => optionsRef.current.onOutcome?.(outcome);
      mutate(
        {
          occurrenceId: item.occurrenceId,
          version: item.version ?? 0,
          reschedule: { dueDate: date, dueTime: item.dueTime ?? null },
        },
        {
          onSuccess: () => report({ kind: 'moved', item, date }),
          onError: (error) => {
            const kind = reminderErrorState(error).kind;
            report({
              kind:
                kind === 'read_only'
                  ? 'read_only'
                  : kind === 'version_conflict'
                    ? 'conflict'
                    : 'failed',
              item,
            });
          },
        },
      );
    },
    [mutate],
  );

  const start = useCallback(
    (item: DragItem, event: PointerEvent<HTMLElement>): void => {
      if (event.button !== 0 || !event.isPrimary) return;
      cancel();
      const pointerId = event.pointerId;
      const originX = event.clientX;
      const originY = event.clientY;
      let active = false;
      let over: string | null = null;

      const onMove = (e: globalThis.PointerEvent): void => {
        if (e.pointerId !== pointerId) return;
        if (!active) {
          if (Math.hypot(e.clientX - originX, e.clientY - originY) < THRESHOLD_PX) return;
          active = true;
          setDragging(item);
        }
        over = dateAt(e.clientX, e.clientY);
        setOverDate(over);
      };
      const finish = (): void => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onAbort);
        document.removeEventListener('keydown', onKey);
        teardown.current = null;
        setDragging(null);
        setOverDate(null);
      };
      const onUp = (e: globalThis.PointerEvent): void => {
        if (e.pointerId !== pointerId) return;
        const target = active ? over : null;
        if (active) {
          justDragged.current = true;
          setTimeout(() => {
            justDragged.current = false;
          }, 0);
        }
        finish();
        if (target && target !== item.dueDate) drop(item, target);
      };
      const onAbort = (e: globalThis.PointerEvent): void => {
        if (e.pointerId === pointerId) finish();
      };
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') finish();
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onAbort);
      document.addEventListener('keydown', onKey);
      teardown.current = finish;
    },
    [cancel, drop],
  );

  const getItemProps = useCallback(
    (item: DragItem): DragItemProps => {
      if (CLOSED_STATES.includes(item.state)) return {};
      if (item.kind !== undefined && MANAGED_KINDS.includes(item.kind)) return {};
      return {
        'data-draggable': 'true',
        onPointerDown: (event) => {
          start(item, event);
        },
        onClickCapture: (event) => {
          if (!justDragged.current) return;
          event.preventDefault();
          event.stopPropagation();
        },
        ...(dragging?.occurrenceId === item.occurrenceId ? { className: 'is-dragging' } : {}),
      };
    },
    [start, dragging],
  );

  const isDropTarget = useCallback(
    (date: string): boolean => dragging !== null && overDate === date,
    [dragging, overDate],
  );

  return {
    dragging,
    overDate,
    isDropTarget,
    getItemProps,
    cancel,
    isPending: reschedule.isPending,
  };
}
