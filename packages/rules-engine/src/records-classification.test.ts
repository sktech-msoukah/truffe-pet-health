import { describe, expect, it } from 'vitest';
import { classifyRabies, type RabiesClassificationContext } from './records-classification.ts';

const r = (recordId: string, date: string, validUntil?: string) => ({ recordId, date, validUntil });

describe('classifyRabies', () => {
  it('[FR-063] injection within the previous validity is a booster', () => {
    expect(classifyRabies([r('a', '2025-03-01', '2026-03-01')], r('b', '2026-02-20'))).toBe(
      'booster',
    );
  });
  it('[FR-063] late injection is a new primary', () => {
    expect(classifyRabies([r('a', '2025-03-01', '2026-03-01')], r('b', '2026-03-05'))).toBe(
      'primary',
    );
  });
  it('[FR-063] boundary: validUntil equal to the date is a booster', () => {
    expect(classifyRabies([r('a', '2025-03-01', '2026-03-01')], r('b', '2026-03-01'))).toBe(
      'booster',
    );
  });
  it('[FR-063] no previous vaccination is a primary', () => {
    expect(classifyRabies([], r('b', '2026-03-01'))).toBe('primary');
  });
  it('[FR-063] previous validity unknown gives unknown', () => {
    expect(classifyRabies([r('a', '2025-03-01')], r('b', '2026-03-01'))).toBe('unknown');
  });
  it('[FR-063] uses the latest earlier one and ignores itself and later ones', () => {
    const history = [
      r('a', '2020-01-01', '2021-01-01'),
      r('c', '2025-06-01', '2028-06-01'),
      r('b', '2026-03-01'),
      r('d', '2027-01-01'),
    ];
    expect(classifyRabies(history, r('b', '2026-03-01'))).toBe('booster');
  });
  it('[FR-063] same date ties are ordered by id', () => {
    const rec = r('b', '2026-03-01');
    expect(classifyRabies([r('a', '2026-03-01', '2030-01-01')], rec)).toBe('booster');
    expect(classifyRabies([r('c', '2026-03-01', '2030-01-01')], rec)).toBe('primary');
  });
});

describe('classifyRabies over the engine chain (CL-07, CR-01)', () => {
  const ctx = (over: Partial<RabiesClassificationContext> = {}): RabiesClassificationContext => ({
    identification: { type: 'microchip', date: '2026-03-01' },
    birthDate: '2025-01-01',
    minAgeDays: 84,
    waitingDays: 21,
    ...over,
  });

  it('[FR-063] [FR-153] a vaccination before the chip does not count: the next one is a primary (as the rabies panel)', () => {
    const a = r('A', '2026-02-01', '2029-02-01'); // before the chip (RULE-RAB-1): does not count
    const b = r('B', '2026-06-01');
    expect(classifyRabies([a], b)).toBe('booster'); // without the rules, the provisional reading
    expect(classifyRabies([a], b, ctx())).toBe('primary');
    // the record that does not count is unknown
    expect(classifyRabies([], a, ctx())).toBe('unknown');
  });

  it('[FR-063] [FR-152] a vaccination before the minimum age does not count either (RULE-RAB-2)', () => {
    const young = r('A', '2025-02-01', '2026-02-01'); // 31 days old
    expect(classifyRabies([young], r('B', '2025-06-01'), ctx({ identification: null }))).toBe(
      'primary',
    );
    expect(classifyRabies([], young, ctx({ identification: null }))).toBe('unknown');
  });

  it('[FR-063] a counting vaccination in its validity makes the next one a booster', () => {
    const a = r('A', '2026-03-10', '2027-03-10');
    expect(classifyRabies([a], r('B', '2027-02-01'), ctx())).toBe('booster');
    expect(classifyRabies([a], r('B', '2027-03-11'), ctx())).toBe('primary');
    expect(classifyRabies([a], r('B', '2027-03-10'), ctx())).toBe('booster');
  });

  it('[FR-063] [FR-153] the first dose of two (owner value primary_dose_1) has no window: the next is a primary', () => {
    const dose1 = {
      ...r('A', '2026-03-10', '2027-03-10'),
      rabiesClassification: 'primary_dose_1' as const,
    };
    expect(classifyRabies([dose1], r('B', '2026-03-30'), ctx())).toBe('primary');
  });

  it('[FR-063] a previous counting vaccination without validUntil gives unknown, unless an owner primary sits before', () => {
    expect(classifyRabies([r('A', '2026-03-10')], r('B', '2026-09-01'), ctx())).toBe('unknown');
  });

  it('[FR-063] the identification date unknown does not exclude a vaccination (it counts, undetermined)', () => {
    const a = r('A', '2026-02-01', '2027-02-01');
    expect(classifyRabies([a], r('B', '2026-06-01'), ctx({ identification: null }))).toBe(
      'booster',
    );
  });

  it('[FR-063] a non-counting predecessor in the middle is skipped, the one before it carries on', () => {
    const a = r('A', '2026-03-05', '2027-03-05'); // counts
    const bad = r('X', '2026-03-02', '2030-01-01'); // after the chip? 2026-03-02 >= 2026-03-01: counts
    expect(classifyRabies([a, bad], r('B', '2026-06-01'), ctx())).toBe('booster');
    const early = r('E', '2026-02-20', '2030-01-01'); // before the chip: ignored
    expect(classifyRabies([early, a], r('B', '2026-06-01'), ctx())).toBe('booster');
  });
});
