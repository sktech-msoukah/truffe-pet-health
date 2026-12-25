import { describe, expect, it } from 'vitest';
import {
  SEARCH_TEXT_MAX_CODE_POINTS,
  buildSearchText,
  matchesSearch,
  normaliseSearch,
  searchWords,
} from './search.ts';

describe('[FR-080] search normalisation (CL-12, D18)', () => {
  it('[FR-080] removes diacritics, lower-cases and collapses spaces', () => {
    expect(normaliseSearch('  Stérilisation \t CHAT\n')).toBe('sterilisation chat');
    expect(normaliseSearch('Nobivac')).toBe('nobivac');
  });
  it('[FR-080] accent-insensitive match both ways', () => {
    const text = buildSearchText({ reason: 'Stérilisation' });
    expect(matchesSearch(text, 'sterilisation')).toBe(true);
    expect(matchesSearch(text, 'STÉRILISATION')).toBe(true);
  });
  it('[FR-080] builds text from fields in order and skips empty ones', () => {
    expect(
      buildSearchText({
        product: 'Nobivac DHPPi+L4',
        manufacturer: 'MSD',
        batch: 'A123',
        vetName: 'Dr Martin',
        clinic: 'Clinique du Parc',
        notes: '   ',
      }),
    ).toBe('nobivac dhppi+l4 msd a123 dr martin clinique du parc');
  });
  it('[FR-080] includes medication, dosage text, prescriber, name and reason', () => {
    const t = buildSearchText({
      medication: 'Amoxicilline',
      dosageText: '1 Comprimé matin',
      prescriber: 'Dr X',
      name: 'Poulet',
      reason: 'Bilan',
    });
    expect(t).toBe('amoxicilline 1 comprime matin dr x bilan poulet');
  });
  it('[FR-080] every word must match', () => {
    const t = buildSearchText({ product: 'Nobivac', notes: 'rappel annuel' });
    expect(matchesSearch(t, 'nobivac annuel')).toBe(true);
    expect(matchesSearch(t, 'nobivac rage')).toBe(false);
  });
  it('[FR-080] quotes, percent, star and emoji are plain text', () => {
    expect(searchWords("%  a'b *  🐶")).toEqual(['%', "a'b", '*', '🐶']);
    expect(matchesSearch('plain text', '%')).toBe(false);
    expect(matchesSearch('', 'x')).toBe(false);
    expect(searchWords('   ')).toEqual([]);
  });
});

describe('[FR-080] search text bound (T002 A1)', () => {
  it('[FR-080] keeps unique tokens in first-seen order', () => {
    expect(
      buildSearchText({
        product: 'Rappel Annuel',
        notes: 'annuel rappel Chien rappel',
        reason: 'chien',
      }),
    ).toBe('rappel annuel chien');
  });
  it('[FR-080] an empty result is undefined (attribute absent)', () => {
    expect(buildSearchText({})).toBeUndefined();
    expect(buildSearchText({ notes: '  \n ', product: '' })).toBeUndefined();
    expect(matchesSearch(undefined, 'x')).toBe(false);
  });
  it('[FR-080] truncates on a token boundary to 3,000 code points', () => {
    // 600 distinct 4-code-point tokens + space = 5 per token: 600 tokens = 2,999 code points (no trailing space).
    const tokens = Array.from({ length: 700 }, (_, i) => `t${String(i).padStart(3, '0')}`);
    const text = buildSearchText({ notes: tokens.join(' ') })!;
    expect([...text].length).toBeLessThanOrEqual(SEARCH_TEXT_MAX_CODE_POINTS);
    expect(text.split(' ')).toEqual(tokens.slice(0, 600));
    expect([...text].length).toBe(2_999);
  });
  it('[FR-080] counts code points, not UTF-16 units, and never cuts a token', () => {
    const emoji = '\u{1F436}'.repeat(10); // 10 code points, 20 UTF-16 units
    const filler = Array.from({ length: 2_000 }, (_, i) => `${i}`.padStart(2, 'a'));
    const text = buildSearchText({
      notes: filler.join(' ').slice(0, 1_990),
      reason: emoji,
      product: emoji + 'x',
    })!;
    expect([...text].length).toBeLessThanOrEqual(SEARCH_TEXT_MAX_CODE_POINTS);
    for (const token of text.split(' ')) expect(token).not.toBe('');
  });
});
