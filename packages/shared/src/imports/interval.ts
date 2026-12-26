// Antiparasitic interval parser of 007 (CL-28), FR and EN: only "every N days/weeks/months" (and the single-unit
// forms) are recognised. `intervalText` is the only source of a recurrence; nothing is inferred [FR-146] [FR-131].
import { RECORD_LIMITS } from '../records/limits.ts';

export type IntervalUnit = 'days' | 'weeks' | 'months';

export interface ParsedInterval {
  readonly every: number;
  readonly unit: IntervalUnit;
}

const UNIT_WORDS: readonly (readonly [RegExp, IntervalUnit | 'years'])[] = [
  [/^(?:jours?|j|days?|d)$/, 'days'],
  [/^(?:semaines?|sem|weeks?|w)$/, 'weeks'],
  [/^(?:mois|months?|m)$/, 'months'],
  [/^(?:ans?|annees?|years?|y)$/, 'years'],
];

function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function unitOf(word: string): IntervalUnit | 'years' | undefined {
  for (const [re, unit] of UNIT_WORDS) if (re.test(word)) return unit;
  return undefined;
}

function within(every: number, unit: IntervalUnit): ParsedInterval | undefined {
  if (!Number.isInteger(every) || every < 1) return undefined;
  return every <= RECORD_LIMITS.recurrenceEveryMax[unit] ? { every, unit } : undefined;
}

/**
 * Recognises "tous les 3 mois", "toutes les 2 semaines", "every 3 months", "every 15 days", "every month",
 * "monthly", "tous les mois", "mensuel", "weekly", "hebdomadaire", "chaque semaine", "yearly" (as 12 months).
 * Out-of-range values (more than the 005 recurrence limits) and anything else give undefined.
 */
export function parseInterval(text: string | undefined): ParsedInterval | undefined {
  if (text === undefined) return undefined;
  const t = fold(text);

  const counted =
    /(?:tous les|toutes les|every|all|chaque|each|toutes)\s+(\d{1,3})\s*([a-z]+)\b/.exec(t);
  if (counted !== null) {
    const unit = unitOf(counted[2]!);
    if (unit === undefined) return undefined;
    const n = Number(counted[1]);
    return unit === 'years' ? within(n * 12, 'months') : within(n, unit);
  }

  const single = /(?:tous les|toutes les|every|chaque|each)\s+([a-z]+)\b/.exec(t);
  if (single !== null) {
    const unit = unitOf(single[1]!);
    if (unit === undefined) return undefined;
    return unit === 'years' ? within(12, 'months') : within(1, unit);
  }

  if (/\b(?:monthly|mensuel(?:le)?s?|mensuellement)\b/.test(t)) return within(1, 'months');
  if (/\b(?:weekly|hebdomadaires?|hebdo)\b/.test(t)) return within(1, 'weeks');
  if (/\b(?:daily|quotidien(?:ne)?)\b/.test(t)) return within(1, 'days');
  if (/\b(?:yearly|annually|annual|annuel(?:le)?)\b/.test(t)) return within(12, 'months');
  return undefined;
}
