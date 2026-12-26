import { describe, expect, it } from 'vitest';
import { parsePhone, toE164 } from './phone.ts';

describe('parsePhone / toE164', () => {
  it('[FR-174] rejects "12" as invalid_phone', () => {
    expect(parsePhone('12', 'FR')).toEqual({ ok: false, code: 'invalid_phone' });
    expect(toE164('12', 'FR')).toBeUndefined();
  });
  it('[FR-174] "04 78 00 00 00" with FR gives +33478000000', () => {
    const r = parsePhone('04 78 00 00 00', 'FR');
    expect(r).toMatchObject({ ok: true, e164: '+33478000000' });
    expect(toE164('04 78 00 00 00', 'FR')).toBe('+33478000000');
  });
  it('[FR-174] uses France when no region is given', () => {
    expect(toE164('04 78 00 00 00')).toBe('+33478000000');
  });
  it('[FR-174] a number with its own country code ignores the default region', () => {
    expect(toE164('+44 20 7946 0958', 'FR')).toBe('+442079460958');
  });
  it('[FR-174] rejects empty, letters and a local number without region match', () => {
    expect(parsePhone('', 'FR').ok).toBe(false);
    expect(parsePhone('   ', 'FR').ok).toBe(false);
    expect(parsePhone('call me', 'FR').ok).toBe(false);
    expect(parsePhone('0', 'FR').ok).toBe(false);
  });
});
