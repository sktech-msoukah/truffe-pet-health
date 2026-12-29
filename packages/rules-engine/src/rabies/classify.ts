// Status of the latest counting vaccination at the date D (spec 009 CL-06) [FR-152] [FR-154] [FR-155].
import { daysBetween } from '../dates.ts';
import type { RabiesAction, RabiesMissing, RabiesStatusValue } from '../types.ts';
import type { ChainEntry } from './chain.ts';

export interface StatusOutcome {
  status: RabiesStatusValue;
  /** The vaccination the status comes from. */
  entry: ChainEntry;
  validFrom?: string | undefined;
  validUntil?: string | undefined;
  daysLeft?: number | undefined;
  endedOn?: string | undefined;
  missing: RabiesMissing[];
  actions: RabiesAction[];
}

/**
 * `chain` holds the counting vaccinations dated on or before `date`, oldest first (never empty). Precedence:
 * unknown (first dose only, previous end unknown, no "valid until": nothing is assumed), then expired
 * (`date > validUntil`), not yet valid (only when no earlier window covers the date), valid. "Valid until" is
 * inclusive.
 */
export function classifyRabiesStatus(chain: readonly ChainEntry[], date: string): StatusOutcome {
  const last = chain[chain.length - 1];
  if (last === undefined) throw new RangeError('empty chain');
  if (last.kind === 'dose1') {
    return {
      status: 'unknown',
      entry: last,
      missing: ['primary_dose_2'],
      actions: ['add_vaccination'],
    };
  }
  if (last.kind === 'unknown' || last.window === null) {
    return {
      status: 'unknown',
      entry: last,
      missing: ['previous_valid_until'],
      actions: ['enter_valid_until'],
    };
  }
  const { validFrom, validUntil } = last.window;
  if (validUntil === undefined) {
    return {
      status: 'unknown',
      entry: last,
      validFrom,
      missing: ['valid_until'],
      actions: ['enter_valid_until'],
    };
  }
  if (date > validUntil) {
    return {
      status: 'expired',
      entry: last,
      validFrom,
      endedOn: validUntil,
      missing: [],
      actions: [],
    };
  }
  if (date < validFrom) {
    // An earlier window that already covers the date keeps the pet valid.
    for (let i = chain.length - 2; i >= 0; i--) {
      const e = chain[i];
      const w = e?.window;
      if (e && w?.validUntil !== undefined && w.validFrom <= date && date <= w.validUntil) {
        return {
          status: 'valid',
          entry: e,
          validFrom: w.validFrom,
          validUntil: w.validUntil,
          daysLeft: daysBetween(date, w.validUntil),
          missing: [],
          actions: [],
        };
      }
    }
    return {
      status: 'not_yet_valid',
      entry: last,
      validFrom,
      validUntil,
      missing: [],
      actions: [],
    };
  }
  return {
    status: 'valid',
    entry: last,
    validFrom,
    validUntil,
    daysLeft: daysBetween(date, validUntil),
    missing: [],
    actions: [],
  };
}
