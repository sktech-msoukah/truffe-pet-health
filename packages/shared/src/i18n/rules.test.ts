// [T007] [US-051] [US-055] [US-068] [US-069] [FR-154] [FR-155] [FR-168] [FR-170] [FR-200]
// [FR-201] [FR-203] [FR-205] [NFR-023]: the `rules` namespace and the 009 additions to the
// dashboard, notifications, errors and admin catalogues.
import { describe, expect, it } from 'vitest';

import { checkCatalogues, extractPlaceholders, flattenCatalogue } from './check.ts';
import { DEFAULT_LANG, NAMESPACES, resources, SUPPORTED_LANGS, WEB_NAMESPACES } from './index.ts';

const NBSP = '\u00a0';
const RULE_CODES = [
  'RULE-ID-1',
  'RULE-RAB-1',
  'RULE-RAB-2',
  'RULE-RAB-3',
  'RULE-RAB-4',
  'RULE-RAB-5',
  'RULE-TRV-1',
  'RULE-TRV-2',
  'RULE-PSP-1',
  'RULE-ECH-1',
  'RULE-NB-1',
  'RULE-YNG-1',
] as const;
const STATUSES = ['valid', 'not_yet_valid', 'expired', 'invalid', 'unknown'] as const;
const CHECK_STATUSES = ['pass', 'fail', 'to_verify', 'not_applicable', 'unknown'] as const;

function flat(lang: 'fr' | 'en', ns: keyof (typeof resources)['fr']): Map<string, unknown> {
  return flattenCatalogue(resources[lang][ns]);
}

function text(lang: 'fr' | 'en', ns: keyof (typeof resources)['fr'], key: string): string {
  const value = flat(lang, ns).get(key);
  if (typeof value !== 'string') throw new Error(`${lang}/${ns}: missing key ${key}`);
  return value;
}

describe('rules namespace registration [NFR-023]', () => {
  it('[NFR-023] [T007] `rules` is a registered web namespace in FR and EN', () => {
    expect(NAMESPACES).toContain('rules');
    expect(WEB_NAMESPACES).toContain('rules');
    for (const lang of SUPPORTED_LANGS) expect(resources[lang].rules).toBeDefined();
  });

  it('[NFR-023] [T007] FR and EN catalogues pass the completeness check (same keys, same placeholders)', () => {
    expect(
      checkCatalogues(resources, { reference: DEFAULT_LANG, expectedLangs: SUPPORTED_LANGS }),
    ).toEqual([]);
  });
});

describe('rabies status sentences [US-051] [FR-154]', () => {
  it('[US-051] [FR-154] has a long and a short sentence for each of the five statuses', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const status of STATUSES) {
        expect(text(lang, 'rules', `status.${status}.long`)).not.toBe('');
        expect(text(lang, 'rules', `status.${status}.short`)).not.toBe('');
      }
    }
  });

  it('[US-051] [FR-154] "valid" shows the end date and a pluralised number of days left', () => {
    expect(extractPlaceholders(text('en', 'rules', 'status.valid.long'))).toEqual([
      '{daysLeft}',
      '{validUntil}',
    ]);
    expect(text('en', 'rules', 'status.valid.long')).toContain('Valid until {validUntil}');
    expect(text('en', 'rules', 'status.valid.long')).toContain('# days left');
    expect(text('fr', 'rules', 'status.valid.long')).toContain('Valide jusqu’au {validUntil}');
  });

  it('[US-051] "not yet valid" shows the valid-from date and "expired" the end date', () => {
    expect(text('en', 'rules', 'status.not_yet_valid.long')).toBe(
      'Not yet valid, valid from {validFrom}',
    );
    expect(text('en', 'rules', 'status.expired.long')).toBe('Expired on {endedOn}');
  });

  it('[US-051] invalid reasons name the rule that failed (RULE-ID-1, RAB-1, RAB-2)', () => {
    expect(text('en', 'rules', 'status.invalid.reason.RULE-RAB-1')).toBe(
      'vaccinated before identification (RULE-RAB-1)',
    );
    expect(text('en', 'rules', 'status.invalid.reason.RULE-RAB-2')).toBe(
      'under 12 weeks at vaccination (RULE-RAB-2)',
    );
    expect(text('en', 'rules', 'status.invalid.reason.RULE-ID-1')).toBe(
      'identification not accepted (RULE-ID-1)',
    );
    expect(text('en', 'rules', 'status.invalid.advice.RULE-RAB-1')).toMatch(
      /discuss it with your vet/i,
    );
  });

  it('[FR-155] [US-051] asks for the "valid until" date as written in the passport, assuming no duration', () => {
    expect(text('en', 'rules', 'missing.valid_until')).toBe(
      'Enter the “valid until” date as written in the passport.',
    );
    expect(text('en', 'rules', 'missing.valid_until_note')).toMatch(/no .*duration is assumed/i);
    expect(text('fr', 'rules', 'missing.valid_until')).toContain('passeport');
  });

  it('[US-051] [FR-154] has a prompt per missing datum, an action label per action and a "Rules being verified" text', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const key of [
        'rules_unavailable',
        'identification',
        'identification_date',
        'birth_date',
        'rabies_vaccination',
        'valid_until',
        'previous_valid_until',
        'primary_dose_2',
      ]) {
        expect(text(lang, 'rules', `missing.${key}`)).not.toBe('');
      }
      for (const key of [
        'add_identification',
        'add_birth_date',
        'add_vaccination',
        'import_passport',
        'enter_valid_until',
        'discuss_with_vet',
      ]) {
        expect(text(lang, 'rules', `actions.${key}`)).not.toBe('');
      }
    }
    expect(text('en', 'rules', 'unavailable')).toBe('Rules being verified');
    expect(text('en', 'rules', 'actions.add_identification')).toBe('Add the identification');
    expect(text('en', 'rules', 'actions.import_passport')).toBe('Import a passport');
  });
});

describe('check explanations [US-051] [FR-154] (CL-12, CL-28)', () => {
  it('[FR-154] labels every rule code and every check status, with a generic fallback per status', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const code of RULE_CODES) expect(text(lang, 'rules', `ruleLabel.${code}`)).not.toBe('');
      for (const status of CHECK_STATUSES) {
        expect(text(lang, 'rules', `checkStatus.${status}`)).not.toBe('');
        expect(text(lang, 'rules', `check.generic.${status}`)).not.toBe('');
      }
      expect(text(lang, 'rules', 'checkStatus.doesNotCount')).not.toBe('');
    }
    expect(text('en', 'rules', 'checkStatus.doesNotCount')).toBe('Does not count');
  });

  it('[FR-154] covers the explanation keys of the contract example (rules:check.<code>.<variant>)', () => {
    const keys = [
      'RULE-ID-1.pass_microchip',
      'RULE-ID-1.to_verify_tattoo',
      'RULE-ID-1.fail_tattoo',
      'RULE-RAB-1.pass',
      'RULE-RAB-1.fail',
      'RULE-RAB-2.pass',
      'RULE-RAB-2.fail',
      'RULE-RAB-2.to_verify',
      'RULE-RAB-3.pass',
      'RULE-RAB-3.pass_vet',
      'RULE-RAB-4.pass',
      'RULE-RAB-4.to_verify',
      'RULE-RAB-4.overridden',
      'RULE-RAB-5.pass',
      'RULE-RAB-5.unknown',
    ];
    for (const lang of SUPPORTED_LANGS) {
      for (const key of keys) expect(text(lang, 'rules', `check.${key}`)).not.toBe('');
    }
  });

  it('[US-051] the chip, age and wait explanations use the parameters of the contract', () => {
    expect(extractPlaceholders(text('en', 'rules', 'check.RULE-RAB-1.pass'))).toEqual([
      '{identificationDate}',
      '{vaccinationDate}',
    ]);
    expect(extractPlaceholders(text('en', 'rules', 'check.RULE-RAB-2.pass'))).toEqual([
      '{ageDays}',
      '{ageWeeks}',
      '{minAgeDays}',
    ]);
    expect(extractPlaceholders(text('en', 'rules', 'check.RULE-RAB-3.pass'))).toEqual([
      '{validFrom}',
      '{waitingDays}',
    ]);
    expect(extractPlaceholders(text('en', 'rules', 'check.RULE-RAB-5.pass'))).toEqual([
      '{validUntil}',
    ]);
  });

  it('[US-051] approximate birth date and unrecorded previous vaccination read "to verify"', () => {
    expect(text('en', 'rules', 'check.RULE-RAB-2.to_verify')).toMatch(/to verify/);
    expect(text('en', 'rules', 'check.RULE-RAB-4.to_verify')).toBe(
      'Previous vaccination not recorded: continuity to verify.',
    );
  });

  it('[US-051] classification lines: "classification set by you" and the rule-override sentence', () => {
    expect(text('en', 'rules', 'classification.setByYou')).toBe(
      '{value} (classification set by you)',
    );
    expect(text('en', 'rules', 'classification.value.primary_dose_1')).toBe('primary, dose 1 of 2');
    expect(text('en', 'rules', 'classification.computedBooster')).toBe('booster (computed)');
    expect(text('en', 'rules', 'classification.overridden')).toBe(
      'Classified as booster by you, but the previous validity ended on {date}: counted as a new primary vaccination.',
    );
    expect(text('en', 'rules', 'check.RULE-RAB-4.overridden')).toContain(
      'counted as a new primary',
    );
  });
});

describe('DISC-4, staleness and fallback [FR-154] [FR-170]', () => {
  it('[FR-154] DISC-4 matches the product text with {v} and {date}', () => {
    expect(text('en', 'rules', 'disc4.text')).toBe(
      'Result based on the data you confirmed and rules version {v} (last verified on {date}). This is not an official opinion: confirm with your vet and the authorities of the destination country.',
    );
    expect(text('fr', 'rules', 'disc4.text')).toBe(
      `«${NBSP}Résultat établi à partir des données que vous avez confirmées et des règles version {v} (dernière vérification le {date}). Ce n’est pas un avis officiel${NBSP}: confirmez auprès de votre vétérinaire et des autorités du pays de destination.${NBSP}»`,
    );
    expect(extractPlaceholders(text('fr', 'rules', 'disc4.noDate'))).toEqual(['{v}']);
  });

  it('[FR-170] stale warning text and the fallback label', () => {
    expect(text('en', 'rules', 'stale.warning')).toBe(
      'These rules may be outdated: check the official source',
    );
    expect(text('en', 'rules', 'fallback')).toBe(
      'Current rules version (no version was in force on that date)',
    );
  });
});

describe('public page, parameters and back office [US-055] [US-068] [US-069]', () => {
  it('[FR-168] public page strings: not published, external site label, national notes information', () => {
    expect(text('en', 'rules', 'public.notPublished')).toBe(
      'The rules are being verified. No result is computed until they are published.',
    );
    expect(text('en', 'rules', 'public.externalSite')).toBe('external site');
    expect(text('en', 'rules', 'public.nationalNotesInfo')).toMatch(/not evaluate/);
  });

  it('[FR-200] has a label for every editable parameter (rules:param.<key>)', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const key of [
        'tattooCutoffDate',
        'transponderTransitionDate',
        'minAgeDays',
        'waitingDays',
        'species',
        'transitionDate',
        'legacyAcceptedUntil',
        'territories',
        'minHours',
        'maxHours',
        'maxAnimals',
      ]) {
        expect(text(lang, 'rules', `param.${key}`)).not.toBe('');
      }
    }
  });

  it('[FR-202] [FR-203] [FR-201] back office: states, verify dialog, editor sections, runs and publication', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const state of ['in_force', 'scheduled', 'superseded']) {
        expect(text(lang, 'rules', `admin.overview.state.${state}`)).not.toBe('');
      }
      for (const key of [
        'admin.overview.draft.create',
        'admin.overview.staleness.sixMonths',
        'admin.overview.staleness.twelveMonths',
        'admin.version.markVerified',
        'admin.verify.source',
        'admin.editor.section.coverage',
        'admin.editor.section.nationalNotes',
        'admin.editor.error.outOfBounds',
        'admin.editor.error.missingTranslation',
        'admin.run.summary',
        'admin.publish.justification',
        'admin.publish.runRequired',
      ]) {
        expect(text(lang, 'rules', key)).not.toBe('');
      }
    }
    expect(extractPlaceholders(text('en', 'rules', 'admin.editor.error.outOfBounds'))).toEqual([
      '{max}',
      '{min}',
    ]);
  });
});

describe('009 additions to dashboard, notifications, errors and admin [FR-154] [FR-205]', () => {
  it('[FR-154] dashboard card texts per status, with the date and plural days left', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const status of STATUSES) {
        expect(text(lang, 'dashboard', `pet.rabies.${status}`)).not.toBe('');
      }
      expect(text(lang, 'dashboard', 'pet.rabies.rulesUnavailable')).not.toBe('');
      expect(text(lang, 'dashboard', 'pet.rabies.link')).not.toBe('');
    }
    expect(text('en', 'dashboard', 'pet.rabies.valid')).toBe(
      'Rabies: valid until {validUntil} ({daysLeft, plural, one {# day left} other {# days left}})',
    );
    expect(text('en', 'dashboard', 'pet.rabies.not_yet_valid')).toBe(
      'Rabies: not yet valid, valid from {validFrom}',
    );
    expect(text('en', 'dashboard', 'pet.rabies.expired')).toBe('Rabies: expired on {endedOn}');
    expect(text('en', 'dashboard', 'pet.rabies.invalid')).toBe('Rabies: invalid ({rule})');
    expect(text('en', 'dashboard', 'pet.rabies.unknown')).toBe('Rabies: unknown');
  });

  it('[FR-205] [US-069] notification rulesStale: title with count plural, body with {rules}', () => {
    for (const lang of SUPPORTED_LANGS) {
      expect(extractPlaceholders(text(lang, 'notifications', 'rulesStale.title'))).toEqual([
        '{count}',
      ]);
      expect(extractPlaceholders(text(lang, 'notifications', 'rulesStale.body'))).toEqual([
        '{count}',
        '{rules}',
        '{version}',
      ]);
      expect(text(lang, 'notifications', 'rulesStale.open')).not.toBe('');
    }
  });

  it('[US-068] [FR-200] error messages for the new issue codes and reasons', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const code of [
        'unknown_rule',
        'missing_rule',
        'unknown_country',
        'missing_zone',
        'invalid_zone',
        'missing_translation',
        'invalid_link',
        'date_order',
        'not_verified',
        'justification_required',
      ]) {
        expect(text(lang, 'errors', `issue.${code}`)).not.toBe('');
      }
      for (const reason of [
        'draftExists',
        'draftNotFound',
        'versionPublished',
        'runRequired',
        'engineIncompatible',
        'notInForce',
      ]) {
        expect(text(lang, 'errors', `reason.${reason}`)).not.toBe('');
      }
    }
  });

  it('[US-068] admin navigation entry "Rules" exists in both languages', () => {
    expect(text('en', 'admin', 'nav.rules')).toBe('Rules');
    expect(text('fr', 'admin', 'nav.rules')).toBe('Règles');
  });
});

describe('French typography [NFR-023]', () => {
  const namespaces = ['rules', 'dashboard', 'notifications', 'errors', 'admin'] as const;

  it('[NFR-023] no plain or missing space before : ; ! ? % and no plain space inside « » (new and old keys)', () => {
    const offenders: string[] = [];
    for (const ns of namespaces) {
      for (const [key, value] of flat('fr', ns)) {
        if (typeof value !== 'string') continue;
        if (/ [:;!?%]/.test(value)) offenders.push(`${ns}.${key}: plain space before punctuation`);
        if (/«(?!\u00a0)/.test(value) || /(?<!\u00a0)»/.test(value)) {
          offenders.push(`${ns}.${key}: guillemets without U+00A0`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('[NFR-023] the rules namespace uses U+00A0 before every colon outside placeholders and URLs', () => {
    const offenders: string[] = [];
    for (const [key, value] of flat('fr', 'rules')) {
      if (typeof value !== 'string') continue;
      if (/[^\u00a0\s]:(?!\/\/)/.test(value.replace(/\{[^}]*\}/g, ''))) {
        offenders.push(`rules.${key}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('[NFR-023] the rules namespace uses typographic apostrophes only (a straight one is an ICU escape)', () => {
    for (const lang of SUPPORTED_LANGS) {
      for (const [key, value] of flat(lang, 'rules')) {
        expect(String(value), `${lang} rules.${key}`).not.toContain("'");
      }
    }
  });
});
