// Record mapping of 007 (CL-16): proposal record types and their 003/005 targets, the vaccine valence abbreviation
// table, and the frequency and duration patterns of prescriptions (FR, EN). Pure [FR-128] [FR-136] [FR-140] [OQ-2].
// Nothing here infers a value: an unrecognised text leaves the target field empty and flagged (CL-12, CL-19).
import type { DoseSchedule } from '../time/doses.ts';
import type { ItemKind } from './extraction.ts';

// ---------------------------------------------------------------------------
// Targets (CL-16)
// ---------------------------------------------------------------------------

export type ProposalTarget =
  | { readonly target: 'pet_identification' }
  | { readonly target: 'passport' }
  | {
      readonly target: 'record';
      readonly category: 'vaccination' | 'antiparasitic' | 'medication' | 'visit';
    };

export const RECORD_TYPE_TARGETS: Readonly<Record<ItemKind, ProposalTarget>> = {
  identification: { target: 'pet_identification' },
  passport: { target: 'passport' },
  rabies_vaccination: { target: 'record', category: 'vaccination' },
  vaccination: { target: 'record', category: 'vaccination' },
  antiparasitic: { target: 'record', category: 'antiparasitic' },
  prescription: { target: 'record', category: 'medication' },
  clinical_examination: { target: 'record', category: 'visit' },
};

/** Fixed valences of a rabies vaccination proposal. */
export const RABIES_VALENCES = ['rabies'] as const;
/** `visitType` of a clinical examination proposal (005 `VISIT_TYPES`). */
export const CLINICAL_EXAMINATION_VISIT_TYPE = 'check_up';

// ---------------------------------------------------------------------------
// Valences
// ---------------------------------------------------------------------------

const V = {
  rabies: 'rabies',
  distemper: 'distemper',
  hepatitis: 'hepatitis',
  parvo: 'parvovirus',
  lepto: 'leptospirosis',
  parainfluenza: 'parainfluenza',
  kennel: 'kennel_cough',
  lyme: 'lyme',
  leish: 'leishmaniasis',
  panleuk: 'panleukopenia',
  calici: 'calicivirus',
  herpes: 'herpesvirus',
  felv: 'feline_leukaemia',
  chlamydia: 'chlamydia',
} as const;

const DHPPi = [V.distemper, V.hepatitis, V.parvo, V.parainfluenza] as const;
const RCP = [V.herpes, V.calici, V.panleuk] as const;

/**
 * Valence abbreviations and names (keys folded: lower case, no diacritics, letters and digits only). Composite vaccine codes expand to several valences. Default list, to extend after the
 * benchmark (OQ-2).
 */
export const VALENCE_TABLE: Readonly<Record<string, readonly string[]>> = {
  // composite dog codes
  chppil: [...DHPPi, V.lepto],
  chppi: DHPPi,
  chpp: [V.distemper, V.hepatitis, V.parvo, V.parainfluenza],
  chp: [V.distemper, V.hepatitis, V.parvo],
  dhppil: [...DHPPi, V.lepto],
  dhppi: DHPPi,
  dhpp: DHPPi,
  dhp: [V.distemper, V.hepatitis, V.parvo],
  dapp: DHPPi,
  dappl: [...DHPPi, V.lepto],
  chppirl: [...DHPPi, V.lepto, V.rabies],
  tch: [V.distemper, V.hepatitis],
  // composite cat codes
  rcp: RCP,
  rcpch: [...RCP, V.chlamydia],
  rcpchl: [...RCP, V.chlamydia, V.felv],
  rcpl: [...RCP, V.felv],
  fvrcp: RCP,
  fvrcpc: [...RCP, V.chlamydia],
  // single valences, by language
  rage: [V.rabies],
  rabies: [V.rabies],
  tollwut: [V.rabies],
  rabia: [V.rabies],
  rabbia: [V.rabies],
  hondsdolheid: [V.rabies],
  raiva: [V.rabies],
  l: [V.lepto],
  lepto: [V.lepto],
  leptospirose: [V.lepto],
  leptospirosis: [V.lepto],
  leptospirosi: [V.lepto],
  distemper: [V.distemper],
  carre: [V.distemper],
  staupe: [V.distemper],
  moquillo: [V.distemper],
  cimurro: [V.distemper],
  hondenziekte: [V.distemper],
  esgana: [V.distemper],
  hepatitis: [V.hepatitis],
  hepatite: [V.hepatitis],
  rubarth: [V.hepatitis],
  parvovirus: [V.parvo],
  parvovirose: [V.parvo],
  parvo: [V.parvo],
  parainfluenza: [V.parainfluenza],
  chenil: [V.kennel],
  kennel: [V.kennel],
  bordetella: [V.kennel],
  borreliose: [V.lyme],
  borreliosis: [V.lyme],
  lyme: [V.lyme],
  leishmaniose: [V.leish],
  leishmaniasis: [V.leish],
  leishmaniosis: [V.leish],
  panleucopenie: [V.panleuk],
  panleukopenia: [V.panleuk],
  typhus: [V.panleuk],
  coryza: [V.herpes, V.calici],
  calicivirus: [V.calici],
  herpesvirus: [V.herpes],
  rhinotracheite: [V.herpes],
  chlamydia: [V.chlamydia],
  chlamydiose: [V.chlamydia],
  leucose: [V.felv],
  felv: [V.felv],
  leukaemia: [V.felv],
  leukemia: [V.felv],
  leucemie: [V.felv],
};

function foldToken(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export interface MappedValences {
  /** Recognised valence codes, without duplicates, in order of appearance. */
  readonly valences: string[];
  /** Tokens that no table entry recognised: the proposal is flagged for the user to choose (CL-16). */
  readonly unmapped: string[];
}

/** Maps `valencesText` to valence codes. An empty or fully unmapped text gives an empty list. */
export function mapValences(text: string | undefined): MappedValences {
  const out: MappedValences = { valences: [], unmapped: [] };
  if (text === undefined) return out;
  const folded = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const add = (list: readonly string[]): void => {
    for (const v of list) if (!out.valences.includes(v)) out.valences.push(v);
  };
  const words = folded.split(/[^a-z0-9]+/).filter((w) => w.length > 0);
  for (const word of words) {
    const w = foldToken(word);
    if (w.length === 0) continue;
    const hit = VALENCE_TABLE[w];
    if (hit !== undefined && hit.length > 0) add(hit);
    else if (!STOP_WORDS.has(w)) out.unmapped.push(word);
  }
  return out;
}

const STOP_WORDS: ReadonlySet<string> = new Set([
  'et',
  'and',
  'und',
  'y',
  'e',
  'en',
  'de',
  'du',
  'la',
  'le',
  'vaccin',
  'vaccine',
  'vaccination',
  'vaccinatie',
  'impfung',
  'vacuna',
  'vaccino',
  'vacina',
  'contre',
  'against',
  'plus',
]);

// ---------------------------------------------------------------------------
// Antiparasitic kind
// ---------------------------------------------------------------------------

export type AntiparasiticKind = 'internal' | 'external' | 'echinococcus';

/** Maps `treatmentKind` (as written) to the 005 antiparasitic type; unknown text gives undefined (flagged). */
export function mapTreatmentKind(text: string | undefined): AntiparasiticKind | undefined {
  if (text === undefined) return undefined;
  const t = foldToken(text);
  if (/^(internal|interne|interno|intern|vermifuge|deworming|dewormer|wormer|worming)$/.test(t))
    return 'internal';
  if (
    /^(external|externe|externo|esterno|extern|antipuces|flea|fleaandtick|tick|puces|tiques)$/.test(
      t,
    )
  )
    return 'external';
  if (/^(echinococcus|echinococcose|echinocoque|echinococcosis|taenia|tenia)$/.test(t))
    return 'echinococcus';
  return undefined;
}

// ---------------------------------------------------------------------------
// Prescription frequency and duration (FR, EN)
// ---------------------------------------------------------------------------

/** Default dose times of a recognised frequency: the proposal is flagged so the user confirms them. */
export const DEFAULT_DOSE_TIMES: Readonly<Record<number, readonly string[]>> = {
  1: ['08:00'],
  2: ['08:00', '20:00'],
  3: ['08:00', '14:00', '20:00'],
  4: ['08:00', '12:00', '16:00', '20:00'],
};

export interface ParsedFrequency {
  readonly schedule: DoseSchedule;
  /** True when the times are defaults (the text gave a count, not clock times). */
  readonly defaultTimes: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  une: 1,
  un: 1,
  one: 1,
  once: 1,
  deux: 2,
  two: 2,
  twice: 2,
  trois: 3,
  three: 3,
  quatre: 4,
  four: 4,
};

function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function timesOf(n: number): ParsedFrequency | undefined {
  const times = DEFAULT_DOSE_TIMES[n];
  if (times === undefined) return undefined;
  return { schedule: { kind: 'times', times: [...times] }, defaultTimes: true };
}

/**
 * Recognises "2 fois par jour", "2x/jour", "deux fois par jour", "matin et soir", "twice daily", "twice a day",
 * "3 times a day", "once daily", "daily", "toutes les 8 heures", "every 12 hours". Anything else gives undefined.
 */
export function parseFrequency(text: string | undefined): ParsedFrequency | undefined {
  if (text === undefined) return undefined;
  const t = fold(text);

  const everyHours = /(?:toutes? les|every)\s+(\d{1,2})\s*(?:heures?|hours?|h)\b/.exec(t);
  if (everyHours !== null) {
    const every = Number(everyHours[1]);
    if (every >= 2 && every <= 72) {
      return { schedule: { kind: 'every_hours', every, firstTime: '08:00' }, defaultTimes: true };
    }
    return undefined;
  }

  if (/\b(?:matin et soir|morning and evening|morning and night|matin et soir)\b/.test(t))
    return timesOf(2);

  const perDay =
    /\b(\d{1,2}|une|un|deux|trois|quatre|one|two|three|four)\s*(?:fois|x|times?)\s*(?:par jour|\/\s*(?:jour|j|day|d)|a day|per day|daily|par 24h|\/24h)/.exec(
      t,
    );
  if (perDay !== null) {
    const raw = perDay[1]!;
    const n = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
    return n === undefined ? undefined : timesOf(n);
  }
  if (/\b(?:twice|once)\s+(?:a day|daily|per day)\b/.test(t))
    return timesOf(t.includes('twice') ? 2 : 1);
  if (/\b(?:daily|every day|tous les jours|chaque jour|quotidien(?:ne)?)\b/.test(t))
    return timesOf(1);
  return undefined;
}

export interface ParsedDuration {
  /** Length of the course in days (the 005 `end = { type: 'days', count }`). */
  readonly days: number;
}

const COURSE_DAYS_MAX = 365;

/**
 * Recognises "pendant 7 jours", "for 10 days", "during 2 weeks", "pendant 2 semaines", "for 1 month" (a month is 30
 * days) and "7 jours". Longer than a year or anything else gives undefined.
 */
export function parseDuration(text: string | undefined): ParsedDuration | undefined {
  if (text === undefined) return undefined;
  const t = fold(text);
  const m =
    /(?:pendant|durant|during|for|sur|x)?\s*(\d{1,3})\s*(jours?|j|days?|d|semaines?|sem|weeks?|w|mois|months?)\b/.exec(
      t,
    );
  if (m === null) return undefined;
  const n = Number(m[1]);
  const unit = m[2]!;
  const days = /^(?:semaines?|sem|weeks?|w)$/.test(unit)
    ? n * 7
    : /^(?:mois|months?)$/.test(unit)
      ? n * 30
      : n;
  return days >= 1 && days <= COURSE_DAYS_MAX ? { days } : undefined;
}
