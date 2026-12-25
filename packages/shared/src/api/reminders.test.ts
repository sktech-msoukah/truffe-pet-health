import { describe, expect, it } from 'vitest';
import {
  CalendarFilterInputSchema,
  CalendarQuerySchema,
  DoneInputSchema,
  ListRemindersQuerySchema,
  OccurrenceEditSchema,
  OccurrenceIdSchema,
  ReminderCreateSchema,
  RescheduleInputSchema,
  SkipInputSchema,
  SnoozeInputSchema,
} from './reminders.ts';
import {
  completedOnIssue,
  dueDateWindow,
  isDueDateInWindow,
  isSnoozeUntilInWindow,
} from '../reminders/limits.ts';

const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const SERIES = 'Z7Q2M9C1K8T3N6V0B5X2R7W1HA';

const valid = {
  petId: PET,
  title: 'Vermifuge',
  category: 'antiparasitic',
  dueDate: '2026-12-01',
  recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
  leadDays: [7, 0],
};

/** `path:code` of every issue, with the wire code of a custom issue read from `params.code`. */
const issues = (r: { success: boolean; error?: { issues: readonly unknown[] } }): string[] =>
  (r.error?.issues ?? []).map((i) => {
    const x = i as { code: string; path: (string | number)[]; params?: { code?: string } };
    return `${x.path.join('.')}:${x.code === 'custom' ? (x.params?.code ?? 'custom') : x.code}`;
  });

const rec = (every: number, unit: string, ends: unknown = { type: 'never' }) => ({
  type: 'every',
  every,
  unit,
  ends,
});

describe('[FR-090] [FR-087] ReminderCreate', () => {
  it('[FR-090] accepts a valid reminder and applies the defaults', () => {
    const r = ReminderCreateSchema.parse(valid);
    expect(r.repeatFrom).toBe('completion');
    expect(r.channels).toEqual(['inapp', 'email']);
  });

  it('[FR-090] trims the title and accepts a non-recurring reminder with a time', () => {
    const r = ReminderCreateSchema.parse({
      ...valid,
      title: '  Rappel  ',
      recurrence: { type: 'none' },
      dueTime: '09:30',
    });
    expect(r.title).toBe('Rappel');
  });

  it('[FR-090] missing or blank title gives `required`', () => {
    const { title: _t, ...noTitle } = valid;
    expect(issues(ReminderCreateSchema.safeParse(noTitle))).toEqual(['title:required']);
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, title: '   ' }))).toEqual([
      'title:required',
    ]);
  });

  it('[FR-090] title too long and control characters', () => {
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, title: 'x'.repeat(121) }))).toEqual([
      'title:too_long',
    ]);
    expect(ReminderCreateSchema.safeParse({ ...valid, title: 'x'.repeat(120) }).success).toBe(true);
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, title: 'a\u0007b' }))).toEqual([
      'title:invalid_characters',
    ]);
  });

  it('[FR-090] notes at most 2,000 characters', () => {
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, notes: 'n'.repeat(2001) }))).toEqual([
      'notes:too_long',
    ]);
    expect(ReminderCreateSchema.safeParse({ ...valid, notes: 'n'.repeat(2000) }).success).toBe(
      true,
    );
  });

  it('[FR-090] duplicate lead days and values outside the FR-090 set', () => {
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, leadDays: [7, 7] }))).toEqual([
      'leadDays:duplicate_lead',
    ]);
    expect(ReminderCreateSchema.safeParse({ ...valid, leadDays: [2] }).success).toBe(false);
    expect(ReminderCreateSchema.safeParse({ ...valid, leadDays: [] }).success).toBe(true);
  });

  it('[FR-090] channels must keep inapp and stay unique', () => {
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, channels: ['email'] }))).toEqual([
      'channels:inapp_required',
    ]);
    expect(
      issues(ReminderCreateSchema.safeParse({ ...valid, channels: ['inapp', 'inapp'] })),
    ).toEqual(['channels:duplicate_channel']);
    expect(ReminderCreateSchema.safeParse({ ...valid, channels: [] }).success).toBe(false);
    expect(ReminderCreateSchema.safeParse({ ...valid, channels: ['inapp'] }).success).toBe(true);
  });

  it('[FR-091] recurrence ranges per unit give `out_of_range`', () => {
    const run = (every: number, unit: string) =>
      issues(
        ReminderCreateSchema.safeParse({ ...valid, leadDays: [], recurrence: rec(every, unit) }),
      );
    expect(run(366, 'day')).toEqual([]);
    expect(run(367, 'day')).toEqual(['recurrence.every:out_of_range']);
    expect(run(52, 'week')).toEqual([]);
    expect(run(53, 'week')).toEqual(['recurrence.every:out_of_range']);
    expect(run(24, 'month')).toEqual([]);
    expect(run(25, 'month')).toEqual(['recurrence.every:out_of_range']);
    expect(run(10, 'year')).toEqual([]);
    expect(run(11, 'year')).toEqual(['recurrence.every:out_of_range']);
    expect(run(0, 'day')).toEqual(['recurrence.every:out_of_range']);
  });

  it('[FR-091] ends: count range, date before the due date', () => {
    const withEnds = (ends: unknown) =>
      issues(ReminderCreateSchema.safeParse({ ...valid, recurrence: rec(3, 'month', ends) }));
    expect(withEnds({ type: 'after', count: 999 })).toEqual([]);
    expect(withEnds({ type: 'after', count: 0 })).toEqual(['recurrence.ends.count:out_of_range']);
    expect(withEnds({ type: 'after', count: 1000 })).toEqual([
      'recurrence.ends.count:out_of_range',
    ]);
    expect(withEnds({ type: 'on', date: '2026-12-01' })).toEqual([]);
    expect(withEnds({ type: 'on', date: '2026-11-30' })).toEqual([
      'recurrence.ends.date:ends_before_start',
    ]);
    expect(withEnds({ type: 'on', date: '2026-02-30' })).toEqual([
      'recurrence.ends.date:invalid_date',
    ]);
  });

  it('[FR-091] every lead day must be shorter than the interval (OQ-2)', () => {
    const run = (every: number, unit: string, leadDays: number[]) =>
      issues(ReminderCreateSchema.safeParse({ ...valid, leadDays, recurrence: rec(every, unit) }));
    expect(run(7, 'day', [7])).toEqual(['leadDays:lead_exceeds_interval']);
    expect(run(7, 'day', [3, 0])).toEqual([]);
    expect(run(1, 'week', [7])).toEqual(['leadDays:lead_exceeds_interval']);
    expect(run(1, 'month', [30])).toEqual(['leadDays:lead_exceeds_interval']);
    expect(run(1, 'month', [14])).toEqual([]);
    expect(run(1, 'year', [60])).toEqual([]);
    expect(
      issues(
        ReminderCreateSchema.safeParse({
          ...valid,
          recurrence: { type: 'none' },
          leadDays: [60, 30],
        }),
      ),
    ).toEqual([]);
  });

  it('[FR-090] invalid date, unknown keys and category', () => {
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, dueDate: '2026-02-30' }))).toEqual([
      'dueDate:invalid_date',
    ]);
    expect(issues(ReminderCreateSchema.safeParse({ ...valid, dueDate: '01/12/2026' }))).toEqual([
      'dueDate:invalid_date',
    ]);
    expect(ReminderCreateSchema.safeParse({ ...valid, dueTime: '24:00' }).success).toBe(false);
    expect(ReminderCreateSchema.safeParse({ ...valid, category: 'grooming' }).success).toBe(false);
    expect(ReminderCreateSchema.safeParse({ ...valid, owner: 'x' }).success).toBe(false);
    expect(ReminderCreateSchema.safeParse({ ...valid, sourceRecordId: 'short' }).success).toBe(
      false,
    );
  });
});

describe('[FR-090] date windows used by the service', () => {
  it('[FR-090] dueDate window is today - 5 years to today + 10 years', () => {
    expect(dueDateWindow('2026-12-24')).toEqual({ min: '2021-12-24', max: '2036-12-24' });
    expect(dueDateWindow('2028-02-29')).toEqual({ min: '2023-02-28', max: '2038-02-28' });
    expect(isDueDateInWindow('2036-12-24', '2026-12-24')).toBe(true);
    expect(isDueDateInWindow('2036-12-25', '2026-12-24')).toBe(false);
    expect(isDueDateInWindow('2021-12-23', '2026-12-24')).toBe(false);
  });

  it('[FR-093] completedOn issues', () => {
    expect(completedOnIssue('2026-12-25', '2026-12-24')).toBe('date_in_future');
    expect(completedOnIssue('1999-12-31', '2026-12-24')).toBe('out_of_range');
    expect(completedOnIssue('2000-01-01', '2026-12-24')).toBeUndefined();
    expect(completedOnIssue('2026-12-24', '2026-12-24')).toBeUndefined();
  });

  it('[FR-094] snooze until is after today and at most 365 days ahead', () => {
    expect(isSnoozeUntilInWindow('2026-12-24', '2026-12-24')).toBe(false);
    expect(isSnoozeUntilInWindow('2026-12-25', '2026-12-24')).toBe(true);
    expect(isSnoozeUntilInWindow('2027-12-24', '2026-12-24')).toBe(true);
    expect(isSnoozeUntilInWindow('2027-12-25', '2026-12-24')).toBe(false);
  });
});

describe('[FR-096] OccurrenceEdit', () => {
  it('[FR-096] accepts this-scope fields and following-scope fields', () => {
    expect(
      OccurrenceEditSchema.safeParse({
        scope: 'this',
        changes: { dueDate: '2026-12-05', dueTime: null, notes: null, title: 'T' },
      }).success,
    ).toBe(true);
    expect(
      OccurrenceEditSchema.safeParse({
        scope: 'following',
        changes: { category: 'medication', leadDays: [1], channels: ['inapp'], repeatFrom: 'due' },
      }).success,
    ).toBe(true);
  });

  it('[FR-096] empty changes give `no_changes`', () => {
    expect(issues(OccurrenceEditSchema.safeParse({ scope: 'this', changes: {} }))).toEqual([
      'changes:no_changes',
    ]);
  });

  it('[FR-096] this-scope rejects series fields', () => {
    expect(
      issues(
        OccurrenceEditSchema.safeParse({
          scope: 'this',
          changes: { title: 'x', leadDays: [1], recurrence: { type: 'none' } },
        }),
      ).sort(),
    ).toEqual([
      'changes.leadDays:field_not_allowed_for_scope',
      'changes.recurrence:field_not_allowed_for_scope',
    ]);
  });

  it('[FR-096] following-scope cross-field rules', () => {
    const r = rec(1, 'week', { type: 'on', date: '2026-01-01' });
    expect(
      issues(
        OccurrenceEditSchema.safeParse({
          scope: 'following',
          changes: { recurrence: r, dueDate: '2026-02-01', leadDays: [7] },
        }),
      ).sort(),
    ).toEqual([
      'changes.leadDays:lead_exceeds_interval',
      'changes.recurrence.ends.date:ends_before_start',
    ]);
    expect(
      issues(
        OccurrenceEditSchema.safeParse({
          scope: 'following',
          changes: { recurrence: rec(99, 'week') },
        }),
      ),
    ).toEqual(['changes.recurrence.every:out_of_range']);
  });

  it('[FR-096] unknown scope, unknown key, empty title', () => {
    expect(OccurrenceEditSchema.safeParse({ scope: 'all', changes: { title: 'x' } }).success).toBe(
      false,
    );
    expect(OccurrenceEditSchema.safeParse({ scope: 'this', changes: { petId: PET } }).success).toBe(
      false,
    );
    expect(
      issues(OccurrenceEditSchema.safeParse({ scope: 'this', changes: { title: ' ' } })),
    ).toEqual(['changes.title:required']);
  });
});

describe('[FR-093] [FR-094] [FR-095] [FR-088] action inputs', () => {
  it('[FR-093] done input', () => {
    expect(DoneInputSchema.safeParse({}).success).toBe(true);
    expect(DoneInputSchema.safeParse({ completedOn: '2026-12-03' }).success).toBe(true);
    expect(issues(DoneInputSchema.safeParse({ completedOn: '2026-13-03' }))).toEqual([
      'completedOn:invalid_date',
    ]);
    expect(DoneInputSchema.safeParse({ other: 1 }).success).toBe(false);
  });

  it('[FR-095] skip reason at most 200 characters', () => {
    expect(SkipInputSchema.safeParse({}).success).toBe(true);
    expect(SkipInputSchema.safeParse({ reason: 'r'.repeat(200) }).success).toBe(true);
    expect(issues(SkipInputSchema.safeParse({ reason: 'r'.repeat(201) }))).toEqual([
      'reason:too_long',
    ]);
  });

  it('[FR-094] snooze by preset or date, not both and not neither', () => {
    expect(SnoozeInputSchema.safeParse({ preset: '3d' }).success).toBe(true);
    expect(SnoozeInputSchema.safeParse({ until: '2027-01-10' }).success).toBe(true);
    expect(SnoozeInputSchema.safeParse({ preset: '2d' }).success).toBe(false);
    expect(SnoozeInputSchema.safeParse({ preset: '1d', until: '2027-01-10' }).success).toBe(false);
    expect(SnoozeInputSchema.safeParse({}).success).toBe(false);
  });

  it('[FR-088] reschedule input', () => {
    expect(RescheduleInputSchema.safeParse({ dueDate: '2026-12-05' }).success).toBe(true);
    expect(RescheduleInputSchema.safeParse({ dueDate: '2026-12-05', dueTime: null }).success).toBe(
      true,
    );
    expect(RescheduleInputSchema.safeParse({ dueTime: '10:00' }).success).toBe(false);
  });
});

describe('[FR-083] [FR-085] calendar query and filter', () => {
  it('[FR-083] parses the range and the comma lists', () => {
    const q = CalendarQuerySchema.parse({
      from: '2026-12-01',
      to: '2027-01-04',
      petIds: `${PET},${SERIES}`,
      categories: 'vaccination,other',
    });
    expect(q.petIds).toEqual([PET, SERIES]);
    expect(q.categories).toEqual(['vaccination', 'other']);
    expect(
      CalendarQuerySchema.parse({ from: '2026-12-01', to: '2026-12-01', petIds: '' }).petIds,
    ).toEqual([]);
  });

  it('[FR-083] range_inverted and range_too_large on `to`', () => {
    expect(issues(CalendarQuerySchema.safeParse({ from: '2026-12-02', to: '2026-12-01' }))).toEqual(
      ['to:range_inverted'],
    );
    expect(CalendarQuerySchema.safeParse({ from: '2026-12-01', to: '2027-03-03' }).success).toBe(
      true,
    ); // 92 days
    expect(issues(CalendarQuerySchema.safeParse({ from: '2026-12-01', to: '2027-03-04' }))).toEqual(
      ['to:range_too_large'],
    );
  });

  it('[FR-083] rejects malformed lists and dates', () => {
    expect(
      CalendarQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-02', petIds: 'nope' })
        .success,
    ).toBe(false);
    expect(
      CalendarQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-02', categories: 'x' })
        .success,
    ).toBe(false);
    expect(issues(CalendarQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-32' }))).toEqual(
      ['to:invalid_date'],
    );
    expect(CalendarQuerySchema.safeParse({ from: '2026-12-01' }).success).toBe(false);
    const many = Array.from({ length: 21 }, () => PET).join(',');
    expect(
      CalendarQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-02', petIds: many }).success,
    ).toBe(false);
  });

  it('[FR-085] filter input bounds and uniqueness', () => {
    expect(
      CalendarFilterInputSchema.safeParse({ petIds: [PET], categories: ['medication'] }).success,
    ).toBe(true);
    expect(CalendarFilterInputSchema.safeParse({ petIds: [], categories: [] }).success).toBe(true);
    expect(
      CalendarFilterInputSchema.safeParse({ petIds: [PET, PET], categories: [] }).success,
    ).toBe(false);
    expect(CalendarFilterInputSchema.safeParse({ petIds: [], categories: ['x'] }).success).toBe(
      false,
    );
    expect(CalendarFilterInputSchema.safeParse({ petIds: [] }).success).toBe(false);
  });
});

describe('[FR-090] ids and list query', () => {
  it('[FR-090] occurrence id shape', () => {
    expect(OccurrenceIdSchema.safeParse(`${PET}.${SERIES}.000001`).success).toBe(true);
    expect(OccurrenceIdSchema.safeParse(`${PET}.${SERIES}.1`).success).toBe(false);
    expect(OccurrenceIdSchema.safeParse(`${PET}#${SERIES}#000001`).success).toBe(false);
  });

  it('[FR-090] list query defaults to active', () => {
    expect(ListRemindersQuerySchema.parse({}).state).toBe('active');
    expect(ListRemindersQuerySchema.safeParse({ state: 'x' }).success).toBe(false);
  });
});

describe('[FR-070] [FR-077] 005 additions leave 004 payloads valid', () => {
  it('[FR-070] a 004 series without the new fields still parses; managed kinds and dose fields are accepted', async () => {
    const { ReminderSeriesSchema, OccurrenceSchema, OccurrenceDetailSchema, CalendarItemSchema } =
      await import('./reminders.ts');
    const series = {
      seriesId: SERIES,
      petId: PET,
      title: 'T',
      category: 'other',
      anchorDate: '2026-12-01',
      recurrence: { type: 'none' },
      repeatFrom: 'completion',
      leadDays: [],
      channels: ['inapp'],
      state: 'active',
      recurring: false,
      version: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    expect(ReminderSeriesSchema.safeParse(series).success).toBe(true);
    expect(ReminderSeriesSchema.safeParse({ ...series, kind: 'reminder' }).success).toBe(true);
    expect(
      ReminderSeriesSchema.safeParse({
        ...series,
        kind: 'dose',
        managed: true,
        doseSchedule: { kind: 'times', times: ['08:00'] },
        courseStart: '2026-12-01',
        courseEnd: null,
        dosageText: ' 1 ',
      }).success,
    ).toBe(true);
    expect(ReminderSeriesSchema.safeParse({ ...series, kind: 'bogus' }).success).toBe(false);
    const occ = {
      occurrenceId: `${SERIES}.${SERIES}.000001`,
      seriesId: SERIES,
      petId: PET,
      seq: 1,
      title: 'T',
      category: 'other',
      dueDate: '2026-12-01',
      state: 'scheduled',
      snoozed: false,
      projected: false,
      version: 0,
    };
    expect(OccurrenceSchema.safeParse(occ).success).toBe(true);
    expect(
      OccurrenceSchema.safeParse({ ...occ, completedAt: '2026-12-01T10:00:00.000Z' }).success,
    ).toBe(true);
    const detail = {
      occurrence: occ,
      series,
      current: true,
      actions: ['open_course', 'complete_appointment', 'cancel_appointment'],
    };
    expect(OccurrenceDetailSchema.safeParse(detail).success).toBe(true);
    expect(
      OccurrenceDetailSchema.safeParse({
        ...detail,
        record: { recordId: PET, category: 'medication', title: 'M', dosageText: 'x' },
      }).success,
    ).toBe(true);
    const cal = {
      id: 'a',
      kind: 'dose',
      petId: PET,
      petName: 'Rex',
      petColour: 0,
      category: 'medication',
      title: 'M',
      dueDate: '2026-12-01',
      state: 'scheduled',
      projected: true,
      recurring: true,
    };
    expect(CalendarItemSchema.safeParse(cal).success).toBe(true);
    expect(CalendarItemSchema.safeParse({ ...cal, recordId: PET, dosageText: ' 1 ' }).success).toBe(
      true,
    );
  });
});
