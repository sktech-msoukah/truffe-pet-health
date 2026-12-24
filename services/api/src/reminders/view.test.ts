// Tests of the reminder mappers [FR-086] [FR-090] [FR-092] [NFR-023] (CL-05, CL-14, CL-16).
import { describe, expect, it } from 'vitest';
import { expandSeries, nextAfter } from '@truffe-pet-health/shared/time/index';
import { PET, SERIES, makeOcc, makeSeries, occId } from './test-helpers.ts';
import {
  asArray,
  occurrenceActions,
  petColourIndex,
  recordPrefillFor,
  seriesSchedule,
  toOccurrenceView,
  toProjectedView,
  toSeriesView,
  toTimeRecurrence,
} from './view.ts';

const TODAY = '2026-12-24';

describe('toOccurrenceView', () => {
  it('[FR-092] derives the display state from the due date in the owner zone', () => {
    const view = (dueDate: string) => toOccurrenceView(makeOcc(1, { dueDate }), TODAY).state;
    expect(view('2026-12-23')).toBe('overdue');
    expect(view('2026-12-24')).toBe('due_today');
    expect(view('2026-12-31')).toBe('due_soon');
    expect(view('2027-01-01')).toBe('scheduled');
  });

  it('[FR-092] stored closed states win over the date', () => {
    expect(
      toOccurrenceView(makeOcc(1, { state: 'done', completedOn: '2026-12-03' }), TODAY),
    ).toMatchObject({
      state: 'done',
      completedOn: '2026-12-03',
    });
    expect(
      toOccurrenceView(makeOcc(1, { state: 'skipped', skipReason: 'travel' }), TODAY),
    ).toMatchObject({
      state: 'skipped',
      skipReason: 'travel',
    });
  });

  it('[FR-094] snoozed is a separate flag and does not change the state', () => {
    const view = toOccurrenceView(
      makeOcc(1, { dueDate: '2026-12-20', snoozedUntil: '2026-12-27' }),
      TODAY,
    );
    expect(view).toMatchObject({ state: 'overdue', snoozed: true, snoozedUntil: '2026-12-27' });
    const ended = toOccurrenceView(
      makeOcc(1, { dueDate: '2026-12-20', snoozedUntil: '2026-12-24' }),
      TODAY,
    );
    expect(ended.snoozed).toBe(false);
  });

  it('[FR-096] lists the overrides in a stable order and falls back to the series notes', () => {
    const series = makeSeries({ notes: 'series notes' });
    const view = toOccurrenceView(
      makeOcc(2, { overrides: new Set(['title', 'dueDate']) }),
      TODAY,
      series,
    );
    expect(view.overrides).toEqual(['dueDate', 'title']);
    expect(view.notes).toBe('series notes');
    expect(toOccurrenceView(makeOcc(2, { notes: 'mine' }), TODAY, series).notes).toBe('mine');
  });

  it('builds the composite occurrence id and the version', () => {
    expect(toOccurrenceView(makeOcc(3, { version: 4 }), TODAY)).toMatchObject({
      occurrenceId: occId(3),
      seq: 3,
      version: 4,
      projected: false,
    });
  });
});

describe('toProjectedView', () => {
  it('[FR-083] a projected occurrence has version 0 and the series title', () => {
    const view = toProjectedView(makeSeries({ dueTime: '08:30' }), 4, '2027-09-01', TODAY);
    expect(view).toMatchObject({
      occurrenceId: occId(4),
      projected: true,
      version: 0,
      title: 'Vermifuge',
      dueTime: '08:30',
      state: 'scheduled',
    });
  });
});

describe('toSeriesView and seriesSchedule', () => {
  it('[FR-090] maps the stored series, omitting absent optional fields', () => {
    const view = toSeriesView(makeSeries());
    expect(view).toMatchObject({
      seriesId: SERIES,
      petId: PET,
      state: 'active',
      recurring: true,
      leadDays: [7, 1],
      channels: ['email', 'inapp'],
      version: 1,
    });
    expect(view).not.toHaveProperty('notes');
    expect(view).not.toHaveProperty('dueTime');
    expect(view).not.toHaveProperty('splitFrom');
  });

  it('[FR-099] carries the split origin', () => {
    const view = toSeriesView(makeSeries({ splitFrom: { seriesId: SERIES, seq: 3 } }));
    expect(view.splitFrom).toEqual({ seriesId: SERIES, seq: 3 });
  });

  it('[FR-091] converts the stored singular unit to the plural unit of the time module', () => {
    expect(
      toTimeRecurrence({ type: 'every', every: 2, unit: 'week', ends: { type: 'never' } }),
    ).toEqual({
      type: 'every',
      every: 2,
      unit: 'weeks',
      ends: { type: 'never' },
    });
    expect(toTimeRecurrence({ type: 'none' })).toEqual({ type: 'none' });
  });

  it('[FR-091] [NFR-023] the schedule keeps the anchor and the 31st clamps from it', () => {
    const series = makeSeries({
      anchorDate: '2027-01-31',
      recurrence: { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } },
      endsBeforeSeq: 5,
    });
    const schedule = seriesSchedule(series);
    expect(schedule.endsBeforeSeq).toBe(5);
    const dates = expandSeries(schedule, '2027-01-01', '2027-12-31', { today: TODAY }).map(
      (o) => o.dueDate,
    );
    expect(dates).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(nextAfter(schedule, 4)).toBeNull();
  });

  it('asArray reads a Set, an array and nothing', () => {
    expect(asArray(new Set(['a', 'b']))).toEqual(['a', 'b']);
    expect(asArray(['x'])).toEqual(['x']);
    expect(asArray(undefined)).toEqual([]);
  });
});

describe('petColourIndex', () => {
  it('[FR-084] cycles through the 8 tokens by creation order', () => {
    expect([0, 1, 7, 8, 9, 17].map(petColourIndex)).toEqual([0, 1, 7, 0, 1, 1]);
  });
});

describe('occurrenceActions', () => {
  const base = {
    state: 'pending' as const,
    current: true,
    snoozed: false,
    readOnly: false,
    hasSourceRecord: false,
  };

  it('[FR-086] a current pending occurrence offers every action', () => {
    expect(occurrenceActions(base)).toEqual([
      'done',
      'snooze',
      'skip',
      'reschedule',
      'edit',
      'cancel_series',
      'delete_series',
    ]);
  });

  it('[FR-094] unsnooze only while snoozed', () => {
    expect(occurrenceActions({ ...base, snoozed: true })).toContain('unsnooze');
  });

  it('[FR-095] a pending override that is not current has no done or snooze', () => {
    const actions = occurrenceActions({ ...base, current: false });
    expect(actions).not.toContain('done');
    expect(actions).not.toContain('snooze');
    expect(actions).toContain('skip');
  });

  it('[FR-086] a closed occurrence only offers delete and the record link', () => {
    expect(occurrenceActions({ ...base, state: 'done', hasSourceRecord: true })).toEqual([
      'delete_series',
      'open_record',
    ]);
  });

  it('[FR-054] an archived pet is read-only', () => {
    expect(occurrenceActions({ ...base, readOnly: true })).toEqual([]);
  });
});

describe('recordPrefillFor', () => {
  it('[FR-093] offers a record for a vaccination or an antiparasitic only', () => {
    expect(recordPrefillFor(makeOcc(1), '2026-12-03', SERIES)).toEqual({
      petId: PET,
      category: 'antiparasitic',
      date: '2026-12-03',
      title: 'Vermifuge',
      reminderSeriesId: SERIES,
    });
    expect(recordPrefillFor(makeOcc(1, { category: 'weight' }), '2026-12-03', SERIES)).toBeNull();
  });
});
