/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- loosely typed fixture mutated by tests */
// [FR-200] [FR-168] [FR-203] [NFR-023] rules version content schema (spec 009 CL-02, CL-18).
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  RULE_CODES,
  RulesVersionContentSchema,
  RulesVersionIdSchema,
  canonicalJson,
  normaliseFrenchTypography,
} from './version.ts';

const loc = (t: string) => ({ fr: `${t} fr`, en: `${t} en` });
const PARAMS: Record<string, Record<string, unknown>> = {
  'RULE-ID-1': { tattooCutoffDate: '2011-07-03', transponderTransitionDate: '2011-07-03' },
  'RULE-RAB-2': { minAgeDays: 84 },
  'RULE-RAB-3': { waitingDays: 21 },
  'RULE-TRV-1': { species: ['dog', 'cat', 'ferret'] },
  'RULE-PSP-1': { transitionDate: '2026-04-22', legacyAcceptedUntil: '2028-01-01' },
  'RULE-ECH-1': { territories: ['IE', 'FI'], minHours: 24, maxHours: 120, species: ['dog'] },
  'RULE-NB-1': { maxAnimals: 5 },
};
function rule(code: string) {
  return {
    params: structuredClone(PARAMS[code] ?? {}),
    title: loc(code),
    text: loc('text'),
    legalBasis: [{ citation: loc('Reg. (EU) 576/2013') }],
    links: [{ label: loc('EUR-Lex'), url: 'https://eur-lex.europa.eu/' }],
  };
}
function content(): Record<string, any> {
  return {
    schemaVersion: 1,
    packId: 'eu-internal',
    engineMajor: 1,
    effectiveFrom: '2026-04-22',
    coverage: {
      origins: ['FR', 'DE'],
      destinations: ['IE', 'FR', 'GB-NIR'],
      notCoveredLink: { label: loc('EU'), url: 'https://example.eu/pets' },
    },
    countryZones: { IE: 'Europe/Dublin', FR: 'Europe/Paris', 'GB-NIR': 'Europe/London' },
    rules: Object.fromEntries(RULE_CODES.map((c) => [c, rule(c)])),
    nationalNotes: [],
  };
}
const codes = (r: z.ZodSafeParseResult<unknown>) =>
  r.success
    ? []
    : r.error.issues.map((i) => {
        const p = ((i as { params?: unknown }).params as { code?: string } | undefined)?.code;
        return `${i.path.join('.')}:${i.code === 'custom' && p ? p : i.code}`;
      });

describe('[FR-200] RulesVersionContentSchema', () => {
  it('[FR-200] accepts a complete document', () => {
    const r = RulesVersionContentSchema.safeParse(content());
    expect(codes(r)).toEqual([]);
  });

  it('[FR-200] has the 12 rule codes of the engine', () => {
    expect(RULE_CODES).toHaveLength(12);
    expect(RULE_CODES).toContain('RULE-YNG-1');
  });

  it('[FR-200] waitingDays 91 is refused out_of_bounds, 90 and 0 pass', () => {
    const c = content();
    c.rules['RULE-RAB-3'].params.waitingDays = 91;
    expect(codes(RulesVersionContentSchema.safeParse(c))).toContain(
      'rules.RULE-RAB-3.params.waitingDays:out_of_bounds',
    );
    c.rules['RULE-RAB-3'].params.waitingDays = 90;
    expect(RulesVersionContentSchema.safeParse(c).success).toBe(true);
    c.rules['RULE-RAB-3'].params.waitingDays = 0;
    expect(RulesVersionContentSchema.safeParse(c).success).toBe(true);
  });

  it('[FR-200] other bounds: minAgeDays, hours, maxAnimals', () => {
    const c = content();
    c.rules['RULE-RAB-2'].params.minAgeDays = 366;
    c.rules['RULE-NB-1'].params.maxAnimals = 0;
    c.rules['RULE-ECH-1'].params.maxHours = 20;
    c.rules['RULE-ECH-1'].params.minHours = 24;
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('rules.RULE-RAB-2.params.minAgeDays:out_of_bounds');
    expect(r).toContain('rules.RULE-NB-1.params.maxAnimals:out_of_bounds');
    expect(r).toContain('rules.RULE-ECH-1.params.maxHours:out_of_bounds');
  });

  it('[FR-200] PSP-1 transitionDate must precede legacyAcceptedUntil', () => {
    const c = content();
    c.rules['RULE-PSP-1'].params.legacyAcceptedUntil = '2026-04-22';
    expect(codes(RulesVersionContentSchema.safeParse(c))).toContain(
      'rules.RULE-PSP-1.params.legacyAcceptedUntil:date_order',
    );
  });

  it('[FR-200] territory ZZ is refused unknown_country (destinations, origins, ECH-1)', () => {
    const c = content();
    c.coverage.destinations.push('ZZ');
    c.coverage.origins.push('ZZ');
    c.rules['RULE-ECH-1'].params.territories = ['ZZ'];
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('coverage.destinations.3:unknown_country');
    expect(r).toContain('coverage.origins.2:unknown_country');
    expect(r).toContain('rules.RULE-ECH-1.params.territories.0:unknown_country');
  });

  it('[FR-200] a destination without a zone is missing_zone; Europe/Nowhere is invalid_zone', () => {
    const c = content();
    delete c.countryZones.IE;
    expect(codes(RulesVersionContentSchema.safeParse(c))).toContain('countryZones.IE:missing_zone');
    c.countryZones.IE = 'Europe/Nowhere';
    expect(codes(RulesVersionContentSchema.safeParse(c))).toContain('countryZones.IE:invalid_zone');
  });

  it('[FR-200] [L-2] countryZones keys must be countries or territories, at most 300 entries', () => {
    const c = content();
    c.countryZones.ZZ = 'Europe/Paris';
    c.countryZones['not a country'] = 'Europe/Paris';
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('countryZones.ZZ:unknown_country');
    expect(r).toContain('countryZones.not a country:unknown_country');
    expect(RulesVersionContentSchema.safeParse(content()).success).toBe(true);
    const big = content();
    for (let i = 0; i < 300; i += 1) big.countryZones[`X${String(i)}`] = 'Europe/Paris';
    expect(codes(RulesVersionContentSchema.safeParse(big))).toContain('countryZones:too_big');
  });

  it('[FR-203] [L-1] lastVerified.source drops control, bidi and zero-width characters and counts code points', () => {
    const c = content();
    const parse = (source: string) => {
      c.rules['RULE-ID-1'].lastVerified = { date: '2026-12-10', source };
      const res = RulesVersionContentSchema.safeParse(c);
      return res.success ? res.data.rules['RULE-ID-1'].lastVerified?.source : codes(res);
    };
    expect(parse('  EUR-Lex 2026/133  ')).toBe('EUR-Lex 2026/133');
    // NUL, bidi override (U+202E), zero-width space (U+200B) and a bidi isolate (U+2067) are removed
    expect(parse('EUR\u0000-Lex\u202E 2026\u200B/133\u2067')).toBe('EUR-Lex 2026/133');
    // the length counts what is stored: three controls around "ab" leave 2 code points
    expect(parse('\u0000a\u202Eb\u200B')).toEqual([
      'rules.RULE-ID-1.lastVerified.source:too_small',
    ]);
    // 200 emoji are 200 code points (400 UTF-16 units): accepted; 201 are too big
    expect(parse('\u{1F415}'.repeat(200))).toBe('\u{1F415}'.repeat(200));
    expect(parse('\u{1F415}'.repeat(201))).toEqual(['rules.RULE-ID-1.lastVerified.source:too_big']);
  });

  it('[FR-200] a missing rule is missing_rule, an extra one unknown_rule', () => {
    const c = content();
    delete c.rules['RULE-YNG-1'];
    c.rules['RULE-XXX-9'] = rule('RULE-ID-1');
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('rules.RULE-YNG-1:missing_rule');
    expect(r).toContain('rules.RULE-XXX-9:unknown_rule');
  });

  it('[FR-200] http links, credentials and long urls are invalid_link', () => {
    const c = content();
    c.rules['RULE-ID-1'].links[0].url = 'http://eur-lex.europa.eu/';
    c.rules['RULE-RAB-1'].links[0].url = 'https://user:pw@eur-lex.europa.eu/';
    c.rules['RULE-RAB-4'].links[0].url = `https://e.eu/${'a'.repeat(500)}`;
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('rules.RULE-ID-1.links.0.url:invalid_link');
    expect(r).toContain('rules.RULE-RAB-1.links.0.url:invalid_link');
    expect(r).toContain('rules.RULE-RAB-4.links.0.url:invalid_link');
  });

  it('[FR-200] missing translation, markup characters', () => {
    const c = content();
    c.rules['RULE-ID-1'].title = { fr: 'seulement' };
    c.rules['RULE-RAB-1'].text = { fr: 'a <b>', en: 'ok' };
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('rules.RULE-ID-1.title.en:missing_translation');
    expect(r).toContain('rules.RULE-RAB-1.text.fr:invalid_characters');
  });

  it('[FR-200] control characters are removed from texts', () => {
    const c = content();
    c.rules['RULE-ID-1'].text = { fr: 'a\u0000b\u202Ec', en: 'x\u0007y' };
    const r = RulesVersionContentSchema.parse(c);
    expect(r.rules['RULE-ID-1'].text).toEqual({ fr: 'abc', en: 'xy' });
  });

  it('[NFR-023] FR text "Attention: chien" is normalised to U+00A0 on parse', () => {
    const c = content();
    c.rules['RULE-ID-1'].text = { fr: 'Attention: chien', en: 'Warning: dog' };
    const r = RulesVersionContentSchema.parse(c);
    expect(r.rules['RULE-ID-1'].text.fr).toBe('Attention\u00A0: chien');
    expect(r.rules['RULE-ID-1'].text.en).toBe('Warning: dog');
  });

  it('[FR-200] strict: unknown keys refused; schemaVersion and packId fixed', () => {
    const c = content();
    c.extra = 1;
    expect(RulesVersionContentSchema.safeParse(c).success).toBe(false);
    const d = content();
    d.schemaVersion = 2;
    expect(RulesVersionContentSchema.safeParse(d).success).toBe(false);
  });

  it('[FR-203] lastVerified: date and source validated; by and byName optional', () => {
    const c = content();
    c.rules['RULE-ID-1'].lastVerified = {
      date: '2026-12-10',
      source: 'EUR-Lex 2026/133',
      by: 's',
      byName: 'T',
    };
    expect(RulesVersionContentSchema.safeParse(c).success).toBe(true);
    c.rules['RULE-ID-1'].lastVerified = { date: '2026-13-10', source: 'ab' };
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('rules.RULE-ID-1.lastVerified.date:invalid_date');
    expect(r).toContain('rules.RULE-ID-1.lastVerified.source:too_small');
  });

  it('[FR-200] dates outside 2000-2100 are out_of_range', () => {
    const c = content();
    c.effectiveFrom = '1999-12-31';
    expect(codes(RulesVersionContentSchema.safeParse(c))).toContain('effectiveFrom:out_of_range');
  });

  it('[FR-168] national notes need a known destination', () => {
    const c = content();
    c.nationalNotes = [
      { noteId: 'fr-cat1', destination: 'FR', text: loc('n'), legalBasis: loc('Arrêté') },
      { noteId: 'zz', destination: 'ZZ', text: loc('n'), legalBasis: loc('x') },
    ];
    const r = codes(RulesVersionContentSchema.safeParse(c));
    expect(r).toContain('nationalNotes.1.destination:unknown_country');
    expect(r).not.toContain('nationalNotes.0.destination:unknown_country');
  });
});

describe('[NFR-023] normaliseFrenchTypography', () => {
  it('[NFR-023] NBSP before : ; ! ? and inside guillemets', () => {
    expect(normaliseFrenchTypography('Attention: chien')).toBe('Attention\u00A0: chien');
    expect(normaliseFrenchTypography('Quoi ? Oui ; non !')).toBe(
      'Quoi\u00A0? Oui\u00A0; non\u00A0!',
    );
    expect(normaliseFrenchTypography('Le « chien » dort')).toBe('Le «\u00A0chien\u00A0» dort');
    expect(normaliseFrenchTypography('Le «chien»')).toBe('Le «\u00A0chien\u00A0»');
  });
  it('[NFR-023] idempotent; leaves times and URLs alone', () => {
    const once = normaliseFrenchTypography('Attention: « x » ?');
    expect(normaliseFrenchTypography(once)).toBe(once);
    expect(normaliseFrenchTypography('12:30 https://a.eu/?q=1')).toBe('12:30 https://a.eu/?q=1');
  });
});

describe('[FR-200] canonicalJson and version id', () => {
  it('[FR-200] is stable under key order and has no whitespace', () => {
    const a = { b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } };
    const b = { a: { c: null, d: [1, { y: 2, z: 1 }] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(canonicalJson(a)).toBe('{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
  it('[FR-200] canonical JSON of parsed content is stable under key order', () => {
    const c = content();
    const reordered = Object.fromEntries(Object.entries(c).reverse());
    expect(canonicalJson(RulesVersionContentSchema.parse(reordered))).toBe(
      canonicalJson(RulesVersionContentSchema.parse(c)),
    );
  });
  it('[FR-200] RulesVersionIdSchema', () => {
    expect(RulesVersionIdSchema.safeParse('2026.1').success).toBe(true);
    expect(RulesVersionIdSchema.safeParse('2026.x').success).toBe(false);
  });
});
