import { describe, expect, it } from 'vitest';
import { classifyRabies, provisional } from './rabies-classification';

const r = (recordId: string, date: string, validUntil?: string) => ({ recordId, date, validUntil });

describe('classifyRabies', () => {
  it('[FR-063] is provisional until 009', () => expect(provisional).toBe(true));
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
