// [T005] [US-052] [US-053] [US-054] [US-056] [FR-160] [FR-161] [FR-163] [FR-166] [FR-171] [FR-172] [NFR-023]:
// the lazy `travel` and `rules-travel` catalogues (CL-24): completeness, forbidden wording (FR-163),
// a sentence for every reason the travel engine emits, and the plain-language examples of CL-13.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { checkCatalogues, extractPlaceholders, flattenCatalogue } from './check.ts';
import { DEFAULT_LANG, SUPPORTED_LANGS } from './index.ts';
import enRulesTravel from './en/rules-travel.json';
import enTravel from './en/travel.json';
import frRulesTravel from './fr/rules-travel.json';
import frTravel from './fr/travel.json';

type Lang = 'fr' | 'en';
const LANGS: readonly Lang[] = ['fr', 'en'];
const NBSP = ' ';

const TRAVEL = { fr: frTravel, en: enTravel } as const;
const RULES_TRAVEL = { fr: frRulesTravel, en: enRulesTravel } as const;

const FORBIDDEN: Record<Lang, RegExp[]> = {
  en: [/guarantee/i, /authori[sz]ed/i, /you can travel/i],
  fr: [/garanti/i, /autoris[ée]/i, /vous pouvez voyager/i],
};

/** Reasons the checklist (`travel:item.<item>.<reasonKey>`) must have a sentence for (contract ChecklistItem). */
const ITEM_REASONS: Record<string, string[]> = {
  species: ['pass', 'not_covered'],
  identification: ['pass', 'identification', 'identification_to_verify', 'identification_missing'],
  rabies_entry: [
    'pass',
    'rabies_unknown',
    'rabies_valid_until_missing',
    'rabies_not_yet_valid',
    'rabies_expired',
    'rabies_invalid',
    'rabies_young',
  ],
  rabies_return: ['pass', 'rabies_expires_during_stay', 'rabies_unknown'],
  passport: [
    'pass',
    'missing',
    'legacy_accepted',
    'legacy_expired',
    'legacy_issue_date',
    'unknown_model',
  ],
  echinococcus: ['pass', 'missing', 'owner_administered', 'outside_window', 'direct_movement'],
  young: ['within_wait', 'too_young'],
  count: ['too_many'],
};

/** Reasons of `rules:check.<ruleCode>.<reason>` that the engine emits (kept in sync by the scan below). */
const RULE_REASONS: Record<string, string[]> = {
  'RULE-TRV-1': ['pass', 'not_covered'],
  'RULE-NB-1': ['pass', 'too_many'],
  'RULE-TRV-2': [
    'pass',
    'identification',
    'identification_to_verify',
    'identification_missing',
    'rabies_expired',
    'rabies_invalid',
    'rabies_not_yet_valid',
    'rabies_young',
    'rabies_unknown',
    'passport_missing',
  ],
  'RULE-PSP-1': [
    'pass',
    'missing',
    'legacy_accepted',
    'legacy_expired',
    'legacy_issue_date',
    'unknown_model',
  ],
  'RULE-ECH-1': [
    'species',
    'destination',
    'direct_movement',
    'pass',
    'owner_administered',
    'outside_window',
    'missing',
  ],
  'RULE-YNG-1': ['within_wait', 'too_young', 'not_applicable'],
};

function flat(lang: Lang, tree: 'travel' | 'rules-travel'): Map<string, unknown> {
  return flattenCatalogue(tree === 'travel' ? TRAVEL[lang] : RULES_TRAVEL[lang]);
}

function strings(lang: Lang, tree: 'travel' | 'rules-travel'): [string, string][] {
  return [...flat(lang, tree)].map(([k, v]) => [k, String(v)]);
}

function text(lang: Lang, tree: 'travel' | 'rules-travel', key: string): string {
  const value = flat(lang, tree).get(key);
  if (typeof value !== 'string') throw new Error(`${lang}/${tree}: missing key ${key}`);
  return value;
}

describe('travel catalogues are complete [NFR-023] [FR-163]', () => {
  it('[NFR-023] the files on disk (including the lazy ones) pass the completeness check', () => {
    const dir = fileURLToPath(new URL('./', import.meta.url));
    const catalogues: Record<string, Record<string, unknown>> = {};
    for (const lang of SUPPORTED_LANGS) {
      const namespaces: Record<string, unknown> = {};
      for (const file of readdirSync(`${dir}${lang}`)) {
        if (!file.endsWith('.json')) continue;
        namespaces[file.slice(0, -5)] = JSON.parse(readFileSync(`${dir}${lang}/${file}`, 'utf8'));
      }
      catalogues[lang] = namespaces;
    }
    expect(Object.keys(catalogues.fr!)).toEqual(expect.arrayContaining(['travel', 'rules-travel']));
    expect(
      checkCatalogues(catalogues, {
        reference: DEFAULT_LANG,
        expectedLangs: SUPPORTED_LANGS,
      }),
    ).toEqual([]);
  });

  it('[NFR-023] the lazy namespaces are not part of the eager registry', () => {
    const index = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
    expect(index).not.toMatch(/travel\.json/);
  });
});

describe('forbidden wording [FR-163] [US-053]', () => {
  it.each(LANGS)('[FR-163] no certainty wording in the %s travel strings', (lang) => {
    for (const tree of ['travel', 'rules-travel'] as const) {
      for (const [key, value] of strings(lang, tree)) {
        for (const pattern of FORBIDDEN[lang]) {
          expect(value, `${lang}/${tree}.${key}`).not.toMatch(pattern);
        }
      }
    }
  });

  it('[FR-163] the overall words are exactly the FR-163 words', () => {
    expect(text('en', 'travel', 'overall.pass')).toBe('Appears ready');
    expect(text('en', 'travel', 'overall.action_needed')).toBe('Action needed');
    expect(text('en', 'travel', 'overall.fail')).toBe('Not ready');
    expect(text('en', 'travel', 'overall.cannot_determine')).toBe('Cannot determine');
    expect(text('en', 'travel', 'overall.not_covered')).toBe('Not covered by Truffe');
    expect(text('fr', 'travel', 'overall.pass')).toBe('Semble prêt');
    expect(text('fr', 'travel', 'overall.action_needed')).toBe('Action nécessaire');
    expect(text('fr', 'travel', 'overall.fail')).toBe('Pas prêt');
    expect(text('fr', 'travel', 'overall.cannot_determine')).toBe('Impossible de déterminer');
    for (const lang of LANGS) {
      for (const status of ['pass', 'action_needed', 'fail', 'cannot_determine'] as const) {
        expect(text(lang, 'travel', `status.${status}`)).toBe(
          text(lang, 'travel', `overall.${status}`),
        );
      }
    }
  });

  it('[FR-166] national notes are labelled "information, not evaluated"', () => {
    expect(text('en', 'travel', 'notes.title')).toBe('Information, not evaluated');
    expect(text('fr', 'travel', 'notes.title')).toBe('Informations, non évaluées');
    expect(text('en', 'travel', 'notCovered.title')).toBe('Not covered by Truffe');
  });

  it('[FR-161] actions never name a product, a dose or a schedule as advice', () => {
    const advice = /\b(mg|ml|dose|dosage|tablet|comprimé|milbemycin|praziquantel|drontal)\b/i;
    for (const lang of LANGS) {
      for (const [key, value] of strings(lang, 'travel')) {
        if (key.startsWith('item.') || key.startsWith('action.') || key.startsWith('deadline.')) {
          expect(value, `${lang}/travel.${key}`).not.toMatch(advice);
        }
      }
    }
  });

  it('[FR-161] every action sentence names the vet', () => {
    const vet: Record<Lang, RegExp> = { en: /\bvet\b/, fr: /vétérinaire/ };
    const actionable = [
      'item.rabies_entry.rabies_unknown',
      'item.rabies_entry.rabies_not_yet_valid',
      'item.rabies_entry.rabies_expired',
      'item.rabies_entry.rabies_invalid',
      'item.rabies_return.rabies_expires_during_stay',
      'item.passport.legacy_accepted',
      'item.passport.legacy_expired',
      'item.echinococcus.missing',
      'item.echinococcus.owner_administered',
      'item.echinococcus.outside_window',
      'item.identification.identification',
      'item.identification.identification_to_verify',
      'deadline.vaccinate_by',
      'deadline.passport_before',
    ];
    for (const lang of LANGS) {
      for (const key of actionable)
        expect(text(lang, 'travel', key), `${lang}/${key}`).toMatch(vet[lang]);
    }
  });
});

describe('a sentence for every reason the engine emits [FR-160] [FR-161] [FR-169]', () => {
  it.each(LANGS)(
    '[FR-160] %s: travel:item.<item>.<reasonKey> exists for every item and reason',
    (lang) => {
      const keys = flat(lang, 'travel');
      for (const [item, reasons] of Object.entries(ITEM_REASONS)) {
        expect(keys.has(`item.kind.${item}`), `${lang} kind ${item}`).toBe(true);
        for (const reason of reasons) {
          expect(keys.has(`item.${item}.${reason}`), `${lang} item.${item}.${reason}`).toBe(true);
        }
      }
    },
  );

  it.each(LANGS)('[FR-169] %s: rules:check.<code>.<reason> exists for every reason', (lang) => {
    const keys = flat(lang, 'rules-travel');
    for (const [code, reasons] of Object.entries(RULE_REASONS)) {
      for (const reason of reasons) {
        expect(keys.has(`check.${code}.${reason}`), `${lang} check.${code}.${reason}`).toBe(true);
      }
    }
  });

  it('[FR-169] the reasons listed here match the engine source (packages/rules-engine/src/travel)', () => {
    const dir = fileURLToPath(new URL('../../../rules-engine/src/travel/', import.meta.url));
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    } catch {
      return; // the engine package is not part of this checkout
    }
    const emitted = new Map<string, Set<string>>();
    const add = (code: string, reason: string): void => {
      if (!emitted.has(code)) emitted.set(code, new Set());
      emitted.get(code)!.add(reason);
    };
    for (const file of files) {
      const source = readFileSync(`${dir}${file}`, 'utf8');
      for (const m of source.matchAll(/item\(\s*'(RULE-[A-Z]+-\d)'\s*,\s*[^,]+,\s*'([a-z_]+)'/g)) {
        add(m[1]!, m[2]!);
      }
      if (file === 'evaluate.ts') {
        for (const m of source.matchAll(/reason:\s*'([a-z_]+)'/g)) add('RULE-TRV-2', m[1]!);
        for (const m of source.matchAll(/reason:\s*`rabies_\$\{[^}]*\}`/g)) {
          void m;
          add('RULE-TRV-2', 'rabies_expired');
          add('RULE-TRV-2', 'rabies_invalid');
        }
      }
    }
    for (const [code, reasons] of emitted) {
      for (const reason of reasons) {
        expect(RULE_REASONS[code] ?? [], `${code} emits "${reason}"`).toContain(reason);
      }
    }
  });
});

describe('plain-language examples of CL-13 [FR-161] [FR-167] [US-053]', () => {
  it('[FR-161] vaccination deadline, echinococcus window, rabies end, passport and animal count', () => {
    expect(text('en', 'travel', 'item.rabies_entry.rabies_unknown')).toBe(
      'A rabies vaccination valid on the entry date is needed: a primary vaccination must be given on or before {vaccinateBy}, to discuss with your vet.',
    );
    expect(text('en', 'travel', 'item.echinococcus.missing')).toBe(
      'Echinococcus treatment by a vet between {windowStart} and {windowEnd} ({zone}), to discuss with your vet.',
    );
    expect(extractPlaceholders(text('en', 'travel', 'item.echinococcus.missing'))).toEqual([
      '{windowEnd}',
      '{windowStart}',
      '{zone}',
    ]);
    expect(text('en', 'travel', 'item.rabies_return.rabies_expires_during_stay')).toBe(
      'Rabies validity ends on {validUntil} during your stay: discuss a booster with your vet before that date.',
    );
    expect(text('en', 'travel', 'item.passport.legacy_expired')).toContain(
      'ask your vet for a new passport before {legacyAcceptedUntil}',
    );
    expect(text('en', 'travel', 'item.echinococcus.outside_window')).toContain(
      'minimum {minHours, plural, one {# hour} other {# hours}}',
    );
    expect(text('en', 'travel', 'item.count.too_many')).toContain(
      'check with the destination’s authorities',
    );
    expect(text('en', 'travel', 'item.rabies_entry.rabies_young')).toBe(
      'Cannot determine: check the destination’s rules for young animals.',
    );
  });

  it('[FR-167] the echinococcus window sentences carry the zone label in both languages', () => {
    for (const lang of LANGS) {
      for (const key of ['missing', 'owner_administered', 'outside_window', 'pass']) {
        expect(extractPlaceholders(text(lang, 'travel', `item.echinococcus.${key}`))).toContain(
          '{zone}',
        );
      }
      expect(extractPlaceholders(text(lang, 'travel', 'deadline.window_start'))).toContain(
        '{zone}',
      );
      expect(extractPlaceholders(text(lang, 'travel', 'deadline.window_end'))).toContain('{zone}');
    }
  });

  it('[FR-171] the four deadline proposal titles exist and name the pet and the destination', () => {
    for (const lang of LANGS) {
      for (const kind of [
        'ech_window_opens',
        'ech_window_closes_soon',
        'vaccinate_by',
        'passport_before',
      ]) {
        const placeholders = extractPlaceholders(
          text(lang, 'travel', `reminders.proposal.${kind}`),
        );
        expect(placeholders).toEqual(['{destination}', '{pet}']);
      }
    }
  });
});

describe('typography [NFR-023]', () => {
  it('[NFR-023] French uses a no-break space before : ; ? ! and inside guillemets', () => {
    for (const tree of ['travel', 'rules-travel'] as const) {
      for (const [key, value] of strings('fr', tree)) {
        expect(value, `fr/${tree}.${key}`).not.toMatch(/ [:;?!»]/);
        expect(value, `fr/${tree}.${key}`).not.toMatch(/« /);
      }
    }
    expect(text('fr', 'travel', 'result.reasonShown')).toBe(`Pourquoi${NBSP}: {reason}`);
  });

  it.each(LANGS)(
    '[NFR-023] %s uses typographic apostrophes only (a straight one is an ICU escape)',
    (lang) => {
      for (const tree of ['travel', 'rules-travel'] as const) {
        for (const [key, value] of strings(lang, tree)) {
          expect(value, `${lang}/${tree}.${key}`).not.toContain("'");
        }
      }
    },
  );
});
