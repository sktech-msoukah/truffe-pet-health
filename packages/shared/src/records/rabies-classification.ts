// PROVISIONAL rabies classification (CL-04, FR-063, OQ-3). RULE-RAB-4 reading only: 009 replaces this module
// (same signature, `provisional: false`). The computed value is never stored.

export const provisional = true as const;

export interface RabiesVaccinationLike {
  recordId: string;
  /** YYYY-MM-DD */
  date: string;
  /** YYYY-MM-DD */
  validUntil?: string | undefined;
}

export type ComputedRabiesClassification = 'booster' | 'primary' | 'unknown';

function isEarlier(a: RabiesVaccinationLike, than: RabiesVaccinationLike): boolean {
  if (a.date !== than.date) return a.date < than.date;
  return a.recordId < than.recordId;
}

/**
 * The latest earlier rabies vaccination (by date, then id) with `validUntil >= record.date` gives `booster`;
 * none, or an expired one, gives `primary`; a previous one without `validUntil` gives `unknown`.
 * `history` may contain `record` itself and non-earlier items: they are ignored.
 */
export function classifyRabies(
  history: readonly RabiesVaccinationLike[],
  record: RabiesVaccinationLike,
): ComputedRabiesClassification {
  let previous: RabiesVaccinationLike | undefined;
  for (const h of history) {
    if (h.recordId === record.recordId || !isEarlier(h, record)) continue;
    if (!previous || isEarlier(previous, h)) previous = h;
  }
  if (!previous) return 'primary';
  if (!previous.validUntil) return 'unknown';
  return previous.validUntil >= record.date ? 'booster' : 'primary';
}
