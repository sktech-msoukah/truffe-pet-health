import { Settings } from 'luxon';
import { afterEach, describe, expect, it } from 'vitest';
import { entryDateTime, instantMs } from './time.ts';

describe('instantMs (CR-10, NFR-023)', () => {
  const zone = Settings.defaultZone;
  afterEach(() => {
    Settings.defaultZone = zone;
  });

  it('[NFR-023] reads Z and offsets to the same milliseconds under any host zone', () => {
    for (const host of ['UTC', 'America/New_York', 'Pacific/Auckland']) {
      Settings.defaultZone = host;
      expect(instantMs('2027-03-28T10:00:00Z')).toBe(Date.UTC(2027, 2, 28, 10, 0, 0));
      expect(instantMs('2027-03-28T11:00:00+01:00')).toBe(Date.UTC(2027, 2, 28, 10, 0, 0));
    }
  });

  it('[NFR-023] rejects an instant without Z or an offset instead of reading it in the host zone', () => {
    for (const host of ['UTC', 'America/New_York']) {
      Settings.defaultZone = host;
      expect(() => instantMs('2027-03-28T10:00')).toThrow(RangeError);
      expect(() => instantMs('2027-03-28T10:00:00')).toThrow(RangeError);
    }
  });
});

describe('entryDateTime (CR-08, CL-06)', () => {
  it('[NFR-023] an ambiguous local time (fall-back) is the earlier instant', () => {
    const dt = entryDateTime('2026-10-25T01:30', 'Europe/Dublin');
    expect(dt.toUTC().toISO()).toBe('2026-10-25T00:30:00.000Z');
  });
  it('[NFR-023] an unambiguous local time and an explicit offset are unchanged', () => {
    expect(entryDateTime('2026-10-25T03:30', 'Europe/Dublin').toUTC().toISO()).toBe(
      '2026-10-25T03:30:00.000Z',
    );
    expect(entryDateTime('2026-10-25T01:30:00+00:00', 'Europe/Dublin').toUTC().toISO()).toBe(
      '2026-10-25T01:30:00.000Z',
    );
  });
});
