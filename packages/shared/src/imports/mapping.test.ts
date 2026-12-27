import { describe, expect, it } from 'vitest';
import {
  CLINICAL_EXAMINATION_VISIT_TYPE,
  RABIES_VALENCES,
  RECORD_TYPE_TARGETS,
  VALENCE_TABLE,
  mapTreatmentKind,
  mapValences,
  parseDuration,
  parseFrequency,
} from './mapping.ts';
import { ITEM_KINDS } from './extraction.ts';
import { ALL_VACCINE_VALENCES } from '../records/valences.ts';

describe('[FR-128] record mapping (CL-16)', () => {
  it('[FR-128] every item kind has a target', () => {
    for (const k of ITEM_KINDS) expect(RECORD_TYPE_TARGETS[k]).toBeDefined();
    expect(RECORD_TYPE_TARGETS.rabies_vaccination).toEqual({
      target: 'record',
      category: 'vaccination',
    });
    expect(RECORD_TYPE_TARGETS.prescription).toEqual({ target: 'record', category: 'medication' });
    expect(RECORD_TYPE_TARGETS.identification.target).toBe('pet_identification');
    expect(RABIES_VALENCES).toEqual(['rabies']);
    expect(CLINICAL_EXAMINATION_VISIT_TYPE).toBe('check_up');
  });
  it('[FR-128] every table valence is a 005 valence code', () => {
    for (const [key, list] of Object.entries(VALENCE_TABLE)) {
      for (const v of list) expect(ALL_VACCINE_VALENCES, key).toContain(v);
    }
  });
});

describe('[FR-140] valence abbreviations (OQ-2)', () => {
  it('[FR-140] CHPPiL expands to distemper, hepatitis, parvovirus, parainfluenza and leptospirosis', () => {
    expect(mapValences('CHPPiL')).toEqual({
      valences: ['distemper', 'hepatitis', 'parvovirus', 'parainfluenza', 'leptospirosis'],
      unmapped: [],
    });
  });
  it('[FR-140] RCP, DHPPi and word lists in several languages', () => {
    expect(mapValences('RCP').valences).toEqual(['herpesvirus', 'calicivirus', 'panleukopenia']);
    expect(mapValences('DHPPi').valences).toEqual([
      'distemper',
      'hepatitis',
      'parvovirus',
      'parainfluenza',
    ]);
    expect(mapValences('Rage, Lepto').valences).toEqual(['rabies', 'leptospirosis']);
    expect(mapValences('Tollwut + Staupe').valences).toEqual(['rabies', 'distemper']);
    expect(mapValences('vaccin contre la rage').valences).toEqual(['rabies']);
    expect(mapValences('rage rabies').valences).toEqual(['rabies']);
  });
  it('[FR-140] an unmapped token is reported and flagged for choice', () => {
    expect(mapValences('RCP + XYZ')).toEqual({
      valences: ['herpesvirus', 'calicivirus', 'panleukopenia'],
      unmapped: ['xyz'],
    });
    expect(mapValences('foo')).toEqual({ valences: [], unmapped: ['foo'] });
    expect(mapValences(undefined)).toEqual({ valences: [], unmapped: [] });
    expect(mapValences('  ')).toEqual({ valences: [], unmapped: [] });
  });
  it('[FR-140] antiparasitic kind', () => {
    expect(mapTreatmentKind('internal')).toBe('internal');
    expect(mapTreatmentKind('Vermifuge')).toBe('internal');
    expect(mapTreatmentKind('antipuces')).toBe('external');
    expect(mapTreatmentKind('Externe')).toBe('external');
    expect(mapTreatmentKind('Echinococcus')).toBe('echinococcus');
    expect(mapTreatmentKind('something')).toBeUndefined();
    expect(mapTreatmentKind(undefined)).toBeUndefined();
  });
});

describe('[FR-128] prescription frequency and duration (CL-16)', () => {
  it('[FR-128] "2 fois par jour" gives two default times, flagged as defaults', () => {
    expect(parseFrequency('2 fois par jour')).toEqual({
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      defaultTimes: true,
    });
  });
  it.each([
    ['twice daily', 2],
    ['twice a day', 2],
    ['deux fois par jour', 2],
    ['3x/jour', 3],
    ['3 times a day', 3],
    ['une fois par jour', 1],
    ['once daily', 1],
    ['daily', 1],
    ['tous les jours', 1],
    ['matin et soir', 2],
    ['4 fois par jour', 4],
  ])('[FR-128] "%s" gives %i times a day', (text, n) => {
    const r = parseFrequency(text);
    expect(r?.schedule.kind).toBe('times');
    expect(r?.schedule.kind === 'times' ? r.schedule.times.length : 0).toBe(n);
  });
  it('[FR-128] every N hours', () => {
    expect(parseFrequency('toutes les 8 heures')?.schedule).toEqual({
      kind: 'every_hours',
      every: 8,
      firstTime: '08:00',
    });
    expect(parseFrequency('every 12 hours')?.schedule).toEqual({
      kind: 'every_hours',
      every: 12,
      firstTime: '08:00',
    });
    expect(parseFrequency('every 1 hours')).toBeUndefined();
  });
  it('[FR-131] unrecognised or out-of-range frequencies give nothing', () => {
    expect(parseFrequency('selon besoin')).toBeUndefined();
    expect(parseFrequency('9 fois par jour')).toBeUndefined();
    expect(parseFrequency('cinq fois par jour')).toBeUndefined();
    expect(parseFrequency(undefined)).toBeUndefined();
  });
  it.each([
    ['pendant 7 jours', 7],
    ['for 10 days', 10],
    ['during 2 weeks', 14],
    ['pendant 2 semaines', 14],
    ['for 1 month', 30],
    ['7 jours', 7],
    ['pendant 3 mois', 90],
  ])('[FR-128] duration "%s" is %i days', (text, days) => {
    expect(parseDuration(text)).toEqual({ days });
  });
  it('[FR-131] a duration over a year or unrecognised gives nothing', () => {
    expect(parseDuration('pendant 400 jours')).toBeUndefined();
    expect(parseDuration('pendant 13 mois')).toBeUndefined();
    expect(parseDuration("jusqu'à guérison")).toBeUndefined();
    expect(parseDuration('pendant 0 jours')).toBeUndefined();
    expect(parseDuration(undefined)).toBeUndefined();
  });
  it('[FR-128] "2 fois par jour pendant 7 jours" gives a schedule and 7 days', () => {
    const text = '2 fois par jour pendant 7 jours';
    expect(parseFrequency(text)?.schedule.kind).toBe('times');
    expect(parseDuration(text)).toEqual({ days: 7 });
  });
});
