import { describe, expect, it } from 'vitest';
import { isSnoozed, occurrenceState } from './state.ts';

const today = '2026-11-28';
const pending = (dueDate: string, snoozedUntil?: string) => ({
  state: 'pending' as const,
  dueDate,
  snoozedUntil,
});

describe('occurrenceState', () => {
  it('[FR-092] pending states against today', () => {
    expect(occurrenceState(pending('2026-12-03'), today)).toBe('due_soon');
    expect(occurrenceState(pending('2026-12-05'), today)).toBe('due_soon'); // today + 7
    expect(occurrenceState(pending('2026-12-06'), today)).toBe('scheduled'); // today + 8
    expect(occurrenceState(pending('2026-11-28'), today)).toBe('due_today');
    expect(occurrenceState(pending('2026-11-25'), today)).toBe('overdue');
    expect(occurrenceState(pending('2026-11-27'), today)).toBe('overdue');
  });

  it('[FR-092] stored states win over the date', () => {
    for (const state of ['done', 'skipped', 'cancelled'] as const) {
      expect(occurrenceState({ state, dueDate: '2020-01-01' }, today)).toBe(state);
    }
  });

  it('[NFR-023] a different zone gives a different today and so a different state', () => {
    expect(occurrenceState(pending('2026-11-28'), '2026-11-29')).toBe('overdue');
  });

  it('[FR-094] snoozing never changes the state, only the flag (exclusive end)', () => {
    const occ = pending('2026-11-25', '2026-12-01');
    expect(occurrenceState(occ, today)).toBe('overdue');
    expect(isSnoozed(occ, today)).toBe(true);
    expect(isSnoozed(occ, '2026-12-01')).toBe(false);
    expect(isSnoozed(pending('2026-11-25'), today)).toBe(false);
    expect(isSnoozed(pending('2026-11-25', ''), today)).toBe(false);
    expect(
      isSnoozed({ state: 'done', dueDate: '2026-11-25', snoozedUntil: '2027-01-01' }, today),
    ).toBe(false);
  });
});
