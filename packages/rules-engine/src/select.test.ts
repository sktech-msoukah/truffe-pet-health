import { describe, expect, it } from 'vitest';
import { selectVersion } from './select.ts';

const v1 = { version: '2026.1', effectiveFrom: '2026-04-22', publishedAt: '2026-04-01T08:00:00Z' };
const v2 = { version: '2027.1', effectiveFrom: '2027-06-01', publishedAt: '2027-05-10T08:00:00Z' };
const v1b = { version: '2026.2', effectiveFrom: '2026-04-22', publishedAt: '2026-04-15T08:00:00Z' };

describe('selectVersion', () => {
  it('[FR-169] picks the version in force on the date', () => {
    expect(selectVersion([v1, v2], '2027-01-10')?.entry.version).toBe('2026.1');
    expect(selectVersion([v1, v2], '2027-06-01')).toEqual({ entry: v2, selection: 'effective' });
  });

  it('[FR-169] the version published last wins on the same effective date', () => {
    expect(selectVersion([v1b, v1], '2026-11-28')?.entry.version).toBe('2026.2');
  });

  it('[FR-169] falls back to the current version when the date precedes every version', () => {
    expect(selectVersion([v1, v2], '2026-03-21', '2026-11-28')).toEqual({
      entry: v1,
      selection: 'current_fallback',
    });
  });

  it('[FR-169] falls back to the earliest published when only future versions exist', () => {
    expect(selectVersion([v2, v1], '2026-01-01', '2026-02-01')?.entry.version).toBe('2026.1');
    expect(selectVersion([v2, v1b, v1], '2026-01-01', '2026-02-01')?.entry.version).toBe('2026.1');
  });

  it('[FR-152] returns null when nothing is published', () => {
    expect(selectVersion([], '2026-11-28')).toBeNull();
  });
});
