import { describe, expect, it } from 'vitest';
import { bindUserFormat } from '../account/useUserFormat.ts';
import { formatParams } from './format.ts';

describe('formatParams', () => {
  it('[FR-154] [NFR-022] shows a YYYY-MM birth month as a month name in the user language (CR-12)', () => {
    const params = { birthMonth: '2025-10', vaccinationDate: '2026-01-05', minAgeDays: 84 };
    const fr = formatParams(params, bindUserFormat('fr', 'Europe/Paris'));
    const en = formatParams(params, bindUserFormat('en', 'Europe/Dublin'));
    expect(fr.birthMonth).toBe('octobre\u00a02025');
    expect(en.birthMonth).toBe('October\u00a02025');
    expect(fr.minAgeDays).toBe(84);
    expect(fr.vaccinationDate).not.toBe('2026-01-05');
  });

  it('[FR-154] leaves other strings untouched and does not match an invalid month', () => {
    const out = formatParams({ a: '2025-13', b: 'x', c: true }, bindUserFormat('en', 'UTC'));
    expect(out).toEqual({ a: '2025-13', b: 'x', c: 'true' });
  });
});
