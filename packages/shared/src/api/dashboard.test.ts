// [FR-042] [FR-043] [FR-044] [FR-045] [FR-046] [FR-047] dashboard schemas.
import { describe, expect, it } from 'vitest';
import { DashboardItemSchema, DashboardResponseSchema } from './dashboard.ts';

const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const SERIES = 'Z7Q2M9C1K8T3N6V0B5X2R7W1HA';
const item = {
  id: 'a',
  kind: 'dose',
  seriesId: SERIES,
  petId: PET,
  category: 'medication',
  title: 'Metacam',
  dosageText: ' 0,5 ml ',
  dueDate: '2026-03-01',
  state: 'due_today',
  actions: ['given', 'skipped', 'open_course'],
};
const base = {
  today: '2026-03-01',
  pets: [{ petId: PET, rabies: { status: 'unknown' }, overdueCount: 0, next: [item] }],
  hasArchivedPets: false,
  needsAttention: [item],
  upcoming: [{ weekStart: '2026-03-02', items: [{ ...item, kind: 'course', doseCount: 14 }] }],
};

describe('[FR-042] dashboard response', () => {
  it('[FR-042] parses a full response and keeps dosageText verbatim', () => {
    const r = DashboardResponseSchema.safeParse(base);
    expect(r.success).toBe(true);
    expect(r.data!.needsAttention[0]!.dosageText).toBe(' 0,5 ml ');
  });
  it('[FR-046] [FR-047] trips (010) and reserved imports are optional', () => {
    expect(DashboardResponseSchema.safeParse(base).success).toBe(true);
    expect(
      DashboardResponseSchema.safeParse({ ...base, trips: [], tripsTotal: 0, imports: [] }).success,
    ).toBe(true);
  });
  it('[FR-043] at most 3 next items per pet, 6 weeks, 20 pets', () => {
    const pet = base.pets[0]!;
    expect(
      DashboardResponseSchema.safeParse({
        ...base,
        pets: [{ ...pet, next: [item, item, item, item] }],
      }).success,
    ).toBe(false);
    const week = base.upcoming[0]!;
    expect(
      DashboardResponseSchema.safeParse({ ...base, upcoming: Array(7).fill(week) }).success,
    ).toBe(false);
    expect(DashboardResponseSchema.safeParse({ ...base, pets: Array(21).fill(pet) }).success).toBe(
      false,
    );
  });
  it('[FR-044] item enums', () => {
    expect(DashboardItemSchema.safeParse({ ...item, state: 'done' }).success).toBe(false);
    expect(DashboardItemSchema.safeParse({ ...item, actions: ['bogus'] }).success).toBe(false);
    expect(DashboardItemSchema.safeParse({ ...item, doseCount: 0 }).success).toBe(false);
  });
  it('[FR-045] unknown fields are refused', () => {
    expect(DashboardResponseSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});

describe('[FR-047] 007 pending imports (additive)', () => {
  const pending = {
    importId: PET,
    status: 'ready_for_review',
    fileCount: 2,
    deletesOn: '2027-01-25',
  };
  it('[FR-047] 005 payloads still parse and pendingImports is optional', () => {
    expect(DashboardResponseSchema.safeParse(base).success).toBe(true);
    expect(
      DashboardResponseSchema.safeParse({
        ...base,
        pendingImports: [pending],
        pendingImportsTotal: 7,
      }).success,
    ).toBe(true);
  });
  it('[FR-047] at most 5 pending imports', () => {
    expect(
      DashboardResponseSchema.safeParse({ ...base, pendingImports: Array(6).fill(pending) })
        .success,
    ).toBe(false);
  });
});

describe('[FR-154] [FR-042] 009 dashboard rabies slot', () => {
  it('[FR-154] the 005 slot still parses and the widened slot is accepted', () => {
    expect(DashboardResponseSchema.safeParse(base).success).toBe(true);
    const widened = {
      ...base,
      pets: [
        {
          petId: PET,
          rabies: {
            status: 'valid',
            validUntil: '2027-02-28',
            daysLeft: 92,
            rulesVersion: '2026.1',
            stale: false,
          },
          overdueCount: 0,
          next: [item],
        },
      ],
    };
    expect(DashboardResponseSchema.safeParse(widened).success).toBe(true);
    widened.pets[0]!.rabies = { status: 'bogus' } as never;
    expect(DashboardResponseSchema.safeParse(widened).success).toBe(false);
  });
});
