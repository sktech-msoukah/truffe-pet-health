// Limits of 010 travel readiness [FR-158] [FR-164] [FR-171] [FR-172] [FR-046] (spec CL-02, CL-19; data-model section 6).
import { TRIP_HORIZON_MONTHS } from '../model/keys.ts';

export { TRIP_HORIZON_MONTHS };

/** Longest stay in days (return minus entry). */
export const TRIP_MAX_STAY_DAYS = 365;
/** `TRIPMONTH#` buckets are keyed on the lastDay month: horizon plus a 12 month stay (data-model 010 F-01). */
export const TRIP_FANOUT_MONTHS = TRIP_HORIZON_MONTHS + 12;
/**
 * Extra buckets queried on each side of `anchor .. anchor + TRIP_FANOUT_MONTHS` (CR-05): the horizon is checked in the
 * destination zone and `TRIPMONTH#` is keyed on the month of `lastDay`, so a trip can sit one month either side of the UTC window
 * (39 buckets in all: anchor - 1 to anchor + TRIP_FANOUT_MONTHS + 1).
 */
export const TRIP_FANOUT_MARGIN_MONTHS = 1;

export const TRAVEL_LIMITS = {
  /** Pets per trip. */
  petsPerTrip: 10,
  /** Trips per account (`COUNTERS.tripCount`), 409 `LIMIT_REACHED` with `limit: trips`. */
  tripsPerAccount: 100,
  /** Longest stay, in days (return date minus entry date). */
  stayMaxDays: TRIP_MAX_STAY_DAYS,
  /** Entry date at most this many months after today. */
  horizonMonths: TRIP_HORIZON_MONTHS,
  nameMax: 80,
  /** Wall clock used when no entry time is given and RULE-ECH-1 does not apply. */
  defaultEntryTime: '12:00',
  /** Rate limit scopes, per Cognito `sub`, per hour. */
  rateScopes: { check: 'travel-check-sub', write: 'travel-write-sub' },
  rateLimitPerHour: 60,
  /** Stored results kept per trip. */
  resultsKept: 10,
  /** Trips shown on the dashboard. */
  dashboardTrips: 3,
  /** Trip keys per fan-out chunk (re-evaluation). */
  fanOutChunk: 100,
  /** Plans per list page. */
  listPageSize: 20,
  /** Deadline proposals per plan, and ids per create-reminders call. */
  proposalsMax: 40,
  proposalIdsMax: 20,
} as const;
