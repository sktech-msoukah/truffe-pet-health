// Staleness of rules (spec 009 CL-09, FR-170, FR-205): effective last-verified date, 12-month warning, 6-month due.
import { addMonths } from './dates.ts';
import type { EngineRulesUsed, EngineVersion, RuleCode } from './types.ts';

export const STALE_MONTHS = 12;
export const DUE_MONTHS = 6;

/** The later of the content's `lastVerified.date` and the newest re-verification of the version; null when none. */
export function effectiveLastVerified(
  version: Pick<EngineVersion, 'content' | 'verifications'>,
  code: RuleCode,
): string | null {
  const content = version.content.rules[code].lastVerified?.date;
  const overlay = version.verifications?.[code];
  if (content === undefined) return overlay ?? null;
  if (overlay === undefined) return content;
  return overlay > content ? overlay : content;
}

/** Oldest date of the list; null when the list is empty or any date is missing. */
export function oldestLastVerified(dates: readonly (string | null)[]): string | null {
  let oldest: string | null = null;
  for (const d of dates) {
    if (d === null) return null;
    if (oldest === null || d < oldest) oldest = d;
  }
  return oldest;
}

/** Stale: no date, or a date before `today` minus 12 calendar months (exactly 12 months is not stale). */
export function isStale(lastVerified: string | null, today: string): boolean {
  return lastVerified === null || lastVerified < addMonths(today, -STALE_MONTHS);
}

/** Due for re-verification: no date, or the date plus 6 calendar months is on or before today. */
export function isDue(lastVerified: string | null, today: string): boolean {
  return lastVerified === null || addMonths(lastVerified, DUE_MONTHS) <= today;
}

/** DISC-4 values over the rules a result used. */
export function rulesUsed(
  version: EngineVersion,
  codes: readonly RuleCode[],
  today: string,
): EngineRulesUsed {
  const dates = codes.map((c) => effectiveLastVerified(version, c));
  const staleRules = codes.filter((_, i) => isStale(dates[i] ?? null, today));
  return {
    packId: version.packId,
    version: version.version,
    selection: version.selection,
    effectiveFrom: version.effectiveFrom,
    lastVerifiedOn: oldestLastVerified(dates),
    stale: staleRules.length > 0,
    staleRules,
    ruleCodes: [...codes],
  };
}
