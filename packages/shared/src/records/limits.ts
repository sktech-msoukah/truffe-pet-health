// Limits and constants of 005 (spec CL-02, CL-03, CL-08, CL-12, CL-20) [NFR-011] [FR-062].
import type { RateLimit } from '../identity/limits.ts';
import { REMINDER_FIELD_LIMITS } from '../reminders/limits.ts';

const HOUR = 3_600;

/** Maximum lengths of free texts (CL-02, CL-03, CL-08). `dosageText` is never trimmed. */
export const RECORD_TEXT_MAX = {
  /** Generic single-line text (product, medication, vet, clinic, condition name, ...). */
  shortText: 120,
  product: 120,
  manufacturer: 120,
  medication: 120,
  prescriber: 120,
  vetName: 120,
  clinic: 120,
  conditionName: 120,
  batch: 40,
  reason: 500,
  dosageText: 500,
  notes: 2_000,
  stopReason: 200,
  otherLabel: 60,
  boosterTitle: 120,
} as const;

export const RECORD_LIMITS = {
  /** Valences per vaccination (CL-03). */
  valencesMin: 1,
  valencesMax: 10,
  /** Earliest record date, inclusive (CL-02). */
  minDate: '1995-01-01',
  /** A record date may be at most this many years after today in the owner's zone (CL-02). */
  maxYearsAhead: 2,
  /** Medication start window around today (CL-08). */
  courseStartYearsBack: 1,
  courseStartYearsAhead: 1,
  courseDaysMax: 365,
  /** Search `q` length (CL-12). */
  searchMin: 1,
  searchMax: 100,
  /** Timeline page size (CL-12). */
  timelineDefaultLimit: 50,
  timelineMaxLimit: 100,
  /** Vaccination status: `expiring` when valid until is within this many days (CL-06). */
  expiringDays: 30,
  /** Latest items on the pet profile (CL-19). */
  profileLatest: 5,
  /** Recurrence input of an antiparasitic record (CL-05): `every` maximum per unit, and the unit length in days. */
  recurrenceEveryMax: { days: 366, weeks: 52, months: 24 },
  recurrenceUnitDays: { days: 1, weeks: 7, months: REMINDER_FIELD_LIMITS.everyUnitDays.month },
  /** Doses endpoint: widest range in days, and the most items it can return (12 doses x 92 days). */
  dosesRangeMaxDays: 92,
  dosesMaxItems: 1104,
  /** Opaque cursor length. */
  cursorMax: 2048,
} as const;

/** Rate-limit scope names (RateLimitWindow PK `RATE#<scope>#<hash>`) of 005 (CL-20). */
export const RECORD_RATE_SCOPES = {
  /** Create, edit, delete, stop, complete and cancel of health records, per account. */
  healthWritePerAccount: 'health-write-sub',
} as const;

export const RECORD_RATE_LIMITS = {
  healthWritePerAccount: { limit: 300, windowSec: HOUR },
} as const satisfies Record<string, RateLimit>;
