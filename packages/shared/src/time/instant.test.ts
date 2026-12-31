import { afterAll, describe, expect, it } from 'vitest';
import { INSTANT_WITH_OFFSET_PATTERN, OffsetInstantSchema, toUtcIso } from './instant.ts';

const originalTz = process.env.TZ;
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe.each(['UTC', 'Pacific/Kiritimati'])(
  '[FR-167] [NFR-023] instants with offset under TZ=%s',
  (tz) => {
    it('refuses an instant without Z or offset', () => {
      process.env.TZ = tz;
      expect(OffsetInstantSchema.safeParse('2026-12-20T10:00:00').success).toBe(false);
      expect(OffsetInstantSchema.safeParse('2026-12-20T10:00').success).toBe(false);
      expect(INSTANT_WITH_OFFSET_PATTERN.test('2026-12-20T10:00:00')).toBe(false);
      expect(() => toUtcIso('2026-12-20T10:00:00')).toThrow(RangeError);
    });

    it('carries params.code invalid_offset', () => {
      process.env.TZ = tz;
      const r = OffsetInstantSchema.safeParse('2026-12-20T10:00:00');
      expect(r.success).toBe(false);
      if (!r.success) {
        expect((r.error.issues[0] as { params?: { code?: string } }).params?.code).toBe(
          'invalid_offset',
        );
      }
    });

    it('accepts Z and offsets and converts to UTC', () => {
      process.env.TZ = tz;
      expect(OffsetInstantSchema.safeParse('2026-12-20T10:00:00Z').success).toBe(true);
      expect(OffsetInstantSchema.safeParse('2026-12-20T10:00:00+01:00').success).toBe(true);
      expect(toUtcIso('2026-12-20T10:00:00Z')).toBe('2026-12-20T10:00:00.000Z');
      expect(toUtcIso('2026-12-20T10:00:00+01:00')).toBe('2026-12-20T09:00:00.000Z');
      expect(toUtcIso('2026-12-20T10:00:00-0500')).toBe('2026-12-20T15:00:00.000Z');
    });

    it('refuses impossible dates', () => {
      process.env.TZ = tz;
      expect(OffsetInstantSchema.safeParse('2026-13-40T10:00:00Z').success).toBe(false);
    });
  },
);
