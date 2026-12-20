// Tests of email-cap.ts [FR-005] (ASVS F-3).
import { describe, expect, it } from 'vitest';
import { nextCapResetEpochSec } from './email-cap.ts';

describe('nextCapResetEpochSec', () => {
  it('[FR-005] returns today 09:00 UTC before the reset and tomorrow 09:00 UTC after it', () => {
    expect(nextCapResetEpochSec(new Date('2026-12-19T08:59:00Z'))).toBe(
      Date.parse('2026-12-19T09:00:00Z') / 1000,
    );
    expect(nextCapResetEpochSec(new Date('2026-12-19T09:00:00Z'))).toBe(
      Date.parse('2026-12-20T09:00:00Z') / 1000,
    );
  });
});
