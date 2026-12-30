// Version selection by date (spec 009 CL-08, FR-169): the published version in force on D, else the current one.
import { compareDates } from './dates.ts';
import type { VersionSelection } from './types.ts';

/** A published catalogue entry as far as selection is concerned (any other key is carried through). */
export interface SelectableVersion {
  effectiveFrom: string;
  publishedAt: string;
}

export interface VersionSelectionResult<T extends SelectableVersion> {
  entry: T;
  selection: VersionSelection;
}

/** Greatest `(effectiveFrom, publishedAt)`: the version published last wins on the same effective date. */
function newest<T extends SelectableVersion>(entries: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const e of entries) {
    if (best === undefined) best = e;
    else {
      const c = compareDates(e.effectiveFrom, best.effectiveFrom);
      if (c > 0 || (c === 0 && Date.parse(e.publishedAt) > Date.parse(best.publishedAt))) best = e;
    }
  }
  return best;
}

function earliest<T extends SelectableVersion>(entries: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const e of entries) {
    if (best === undefined) best = e;
    else {
      const c = compareDates(e.effectiveFrom, best.effectiveFrom);
      if (c < 0 || (c === 0 && Date.parse(e.publishedAt) < Date.parse(best.publishedAt))) best = e;
    }
  }
  return best;
}

/**
 * Among the published versions: the one in force on `date` (`effective`); if none, the one in force on `today`
 * (`current_fallback`); if none either (only future versions), the earliest published (`current_fallback`).
 * `null` when nothing is published. Drafts never reach this function.
 */
export function selectVersion<T extends SelectableVersion>(
  catalog: readonly T[],
  date: string,
  today: string = date,
): VersionSelectionResult<T> | null {
  const inForce = newest(catalog.filter((e) => e.effectiveFrom <= date));
  if (inForce !== undefined) return { entry: inForce, selection: 'effective' };
  const current = newest(catalog.filter((e) => e.effectiveFrom <= today));
  if (current !== undefined) return { entry: current, selection: 'current_fallback' };
  const first = earliest(catalog);
  return first === undefined ? null : { entry: first, selection: 'current_fallback' };
}
