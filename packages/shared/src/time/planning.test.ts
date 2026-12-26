import { describe, expect, it } from 'vitest';
import { computeSend, leadSegment, planEntries, type PlanInput } from './planning.ts';

const base = (over: Partial<PlanInput> = {}): PlanInput => ({
  occurrence: { dueDate: '2027-02-28' },
  leadDays: [60, 30, 7, 0],
  channels: ['inapp', 'email'],
  timeZone: 'Europe/Paris',
  sendTime: '09:00',
  now: new Date('2026-11-24T10:00:00Z'),
  ...over,
});

const slots = (entries: ReturnType<typeof planEntries>) =>
  entries.map((e) => `${e.segment}@${e.slot}`);

describe('planEntries', () => {
  it('[FR-101] lead-time and due-day entries at 09:00 Paris (US-037)', () => {
    const r = planEntries(base());
    expect(slots(r)).toEqual([
      'L060@2026-12-30T08:00',
      'L030@2027-01-29T08:00',
      'L007@2027-02-21T08:00',
      'L000@2027-02-28T08:00',
      'F001@2027-03-01T08:00',
      'F007@2027-03-07T08:00',
    ]);
    expect(r[0]).toMatchObject({
      kind: 'reminder',
      lead: 60,
      localDate: '2026-12-30',
      localTime: '09:00',
      timed: false,
    });
    expect(r[0]?.channels).toEqual(['inapp', 'email']);
    expect(r[4]).toMatchObject({ kind: 'followup', lead: 'F1' });
  });

  it('[FR-098] F1 and F7 sit at due + 1 and + 7 days at the send time (2026-12-02, 2026-12-08)', () => {
    const r = planEntries(
      base({
        occurrence: { dueDate: '2026-12-01' },
        leadDays: [],
        now: new Date('2026-11-30T00:00:00Z'),
      }),
    );
    expect(r.map((e) => [e.segment, e.localDate])).toEqual([
      ['F001', '2026-12-02'],
      ['F007', '2026-12-08'],
    ]);
  });

  it('[FR-101] timed lead 0 uses the due time, other leads keep the send time (OQ-4)', () => {
    const r = planEntries(
      base({ occurrence: { dueDate: '2026-12-05', dueTime: '14:00' }, leadDays: [1, 0] }),
    );
    expect(r.find((e) => e.segment === 'L001')).toMatchObject({
      localDate: '2026-12-04',
      localTime: '09:00',
      timed: false,
    });
    expect(r.find((e) => e.segment === 'L000')).toMatchObject({
      localDate: '2026-12-05',
      localTime: '14:00',
      timed: true,
      slot: '2026-12-05T13:00',
    });
    // follow-ups of a timed item still use the send time
    expect(r.find((e) => e.segment === 'F001')?.localTime).toBe('09:00');
  });

  it('[FR-101] untimed lead 0 uses the send time', () => {
    const r = planEntries(base({ occurrence: { dueDate: '2026-12-05' }, leadDays: [0] }));
    expect(r.find((e) => e.segment === 'L000')).toMatchObject({ localTime: '09:00', timed: false });
  });

  it('[FR-101] past slots are dropped, not moved forward', () => {
    const now = new Date('2027-02-21T08:03:00Z'); // inside the L007 slot
    const r = planEntries(base({ now }));
    expect(slots(r)).toEqual([
      'L000@2027-02-28T08:00',
      'F001@2027-03-01T08:00',
      'F007@2027-03-07T08:00',
    ]);
    // slot strictly after the current slot: one slot earlier is planned
    const earlier = planEntries(base({ now: new Date('2027-02-21T07:59:00Z') }));
    expect(slots(earlier)[0]).toBe('L007@2027-02-21T08:00');
  });

  it('[FR-094] snooze window: entries before snoozedUntil are dropped, S001 added, follow-ups stay', () => {
    const r = planEntries(
      base({
        occurrence: { dueDate: '2026-12-01', snoozedUntil: '2026-12-07' },
        leadDays: [7, 1, 0],
        now: new Date('2026-12-04T09:00:00Z'),
      }),
    );
    expect(r.map((e) => [e.segment, e.localDate])).toEqual([
      ['S001', '2026-12-07'],
      ['F007', '2026-12-08'],
    ]);
    expect(r[0]).toMatchObject({
      kind: 'snooze',
      lead: 'SNOOZE',
      localTime: '09:00',
      slot: '2026-12-07T08:00',
    });
  });

  it('[FR-094] a snooze that ends before F1 keeps F1 and F7; an entry on the wake-up day is not dropped', () => {
    const r = planEntries(
      base({
        occurrence: { dueDate: '2026-12-01', snoozedUntil: '2026-12-02' },
        leadDays: [],
        now: new Date('2026-12-01T12:00:00Z'),
      }),
    );
    expect(r.map((e) => e.segment)).toEqual(['F001', 'S001', 'F007']);
  });

  it('[FR-094] a snooze wake-up in the past is not planned', () => {
    const r = planEntries(
      base({
        occurrence: { dueDate: '2026-12-01', snoozedUntil: '2026-12-03' },
        leadDays: [],
        now: new Date('2026-12-05T00:00:00Z'),
      }),
    );
    expect(r.map((e) => e.segment)).toEqual(['F007']);
  });

  it('[FR-090] duplicate leads collapse; invalid leads and times throw', () => {
    expect(
      planEntries(base({ leadDays: [7, 7] })).filter((e) => e.segment === 'L007'),
    ).toHaveLength(1);
    expect(() => planEntries(base({ leadDays: [5] }))).toThrow(RangeError);
    expect(() => planEntries(base({ sendTime: '9:00' }))).toThrow(RangeError);
    expect(() =>
      planEntries(base({ occurrence: { dueDate: '2027-02-28', dueTime: '25:00' } })),
    ).toThrow(RangeError);
  });

  it('[NFR-023] DST: 09:00 send times across the Paris spring-forward and fall-back', () => {
    const spring = planEntries(
      base({
        occurrence: { dueDate: '2027-03-28' },
        leadDays: [1, 0],
        now: new Date('2027-03-01T00:00:00Z'),
      }),
    );
    expect(spring.find((e) => e.segment === 'L001')?.slot).toBe('2027-03-27T08:00'); // CET
    expect(spring.find((e) => e.segment === 'L000')?.slot).toBe('2027-03-28T07:00'); // CEST
    const fall = planEntries(
      base({
        occurrence: { dueDate: '2027-10-31' },
        leadDays: [0],
        now: new Date('2027-10-01T00:00:00Z'),
      }),
    );
    expect(fall.find((e) => e.segment === 'L000')?.slot).toBe('2027-10-31T08:00'); // CET after the change
  });

  it('[NFR-023] DST: timed lead 0 at 02:30 inside the gap and the overlap, and floors to 5 minutes', () => {
    const gap = planEntries(
      base({
        occurrence: { dueDate: '2027-03-28', dueTime: '02:30' },
        leadDays: [0],
        now: new Date('2027-03-01T00:00:00Z'),
      }),
    );
    expect(gap.find((e) => e.segment === 'L000')?.sendAtUtc).toBe('2027-03-28T01:30:00.000Z');
    const overlap = planEntries(
      base({
        occurrence: { dueDate: '2027-10-31', dueTime: '02:30' },
        leadDays: [0],
        now: new Date('2027-10-01T00:00:00Z'),
      }),
    );
    expect(overlap.find((e) => e.segment === 'L000')?.sendAtUtc).toBe('2027-10-31T00:30:00.000Z');
    const odd = planEntries(
      base({
        occurrence: { dueDate: '2027-02-28', dueTime: '14:07' },
        leadDays: [0],
        now: new Date('2027-02-01T00:00:00Z'),
      }),
    );
    expect(odd.find((e) => e.segment === 'L000')).toMatchObject({
      sendAtUtc: '2027-02-28T13:07:00.000Z',
      slot: '2027-02-28T13:05',
    });
  });

  it('[NFR-023] zone matrix: send times 00:00, 23:55 in New York and Auckland', () => {
    const ny = planEntries(
      base({
        timeZone: 'America/New_York',
        sendTime: '00:00',
        occurrence: { dueDate: '2027-03-14' },
        leadDays: [0],
        now: new Date('2027-03-01T00:00:00Z'),
      }),
    );
    expect(ny.find((e) => e.segment === 'L000')?.slot).toBe('2027-03-14T05:00');
    const nz = planEntries(
      base({
        timeZone: 'Pacific/Auckland',
        sendTime: '23:55',
        occurrence: { dueDate: '2027-04-04' },
        leadDays: [0],
        now: new Date('2027-03-01T00:00:00Z'),
      }),
    );
    expect(nz.find((e) => e.segment === 'L000')?.slot).toBe('2027-04-04T11:55');
  });

  it('[FR-091] month-end: a monthly reminder on the 31st plans April on 04-29 (lead 1) and 04-30 (due)', () => {
    // The April occurrence of a series anchored on 2027-01-31 is 2027-04-30 (see recurrence.test.ts).
    const r = planEntries(
      base({
        occurrence: { dueDate: '2027-04-30' },
        leadDays: [1, 0],
        now: new Date('2027-04-01T00:00:00Z'),
      }),
    );
    expect(r.filter((e) => e.kind === 'reminder').map((e) => e.localDate)).toEqual([
      '2027-04-29',
      '2027-04-30',
    ]);
  });
});

describe('computeSend and leadSegment', () => {
  it('[NFR-023] computeSend re-plans from the local date and time alone (§5.3)', () => {
    expect(computeSend('2027-02-21', '09:00', 'Europe/Paris').slot).toBe('2027-02-21T08:00');
    expect(computeSend('2027-02-21', '09:00', 'America/New_York').slot).toBe('2027-02-21T14:00');
  });

  it('[FR-101] segments', () => {
    expect(leadSegment(0)).toBe('L000');
    expect(leadSegment(60)).toBe('L060');
    expect(leadSegment('F1')).toBe('F001');
    expect(leadSegment('F7')).toBe('F007');
    expect(leadSegment('SNOOZE')).toBe('S001');
  });
});

describe('planEntries by series kind (005)', () => {
  const input = (over: Partial<PlanInput> = {}): PlanInput => ({
    occurrence: { dueDate: '2027-03-28', dueTime: '02:30' },
    leadDays: [0, 1, 7],
    channels: ['inapp', 'email'],
    timeZone: 'Europe/Paris',
    sendTime: '09:00',
    now: new Date('2027-03-27T10:00:00Z'),
    ...over,
  });

  it('[FR-072] [NFR-023] a dose plans only lead 0 at the dose time (gap moved forward)', () => {
    const r = planEntries(input({ seriesKind: 'dose' }));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ segment: 'L000', timed: true, slot: '2027-03-28T01:30' });
  });

  it('[FR-072] a dose without a time is refused', () => {
    expect(() =>
      planEntries(input({ seriesKind: 'dose', occurrence: { dueDate: '2027-03-28' } })),
    ).toThrow(RangeError);
  });

  it('[FR-076] an appointment keeps its leads and drops F1 and F7', () => {
    const r = planEntries(
      input({ seriesKind: 'appointment', now: new Date('2027-03-01T10:00:00Z') }),
    );
    expect(r.map((e) => e.segment)).toEqual(['L007', 'L001', 'L000']);
  });

  it('[FR-098] the default kind still plans F1 and F7', () => {
    expect(planEntries(input()).map((e) => e.segment)).toContain('F001');
  });
});
