// Limits, bounds, rate scopes and cache TTLs of the rules engine (spec 009 CL-15 to CL-27) [FR-168] [FR-200]
// [FR-201] [FR-202] [FR-203] [NFR-023]. Pure TypeScript (no Node API).
import type { RateLimit } from '../identity/limits.ts';

const HOUR = 3600;

export const RULES_PACK_ID = 'eu-internal';

/** Version ids `2026.1` (contract `RulesVersionId`). */
export const RULES_VERSION_ID_PATTERN = /^[0-9]{4}\.[0-9]{1,4}$/;

export const RULES_LIMITS = {
  /** FR and EN texts, titles, citations, link labels: 1 to 2,000 code points. */
  textMin: 1,
  textMax: 2000,
  linkUrlMax: 500,
  linksMax: 10,
  legalBasisMax: 10,
  nationalNotesMax: 100,
  celexPattern: /^[0-9A-Z()]{6,20}$/,
  notePattern: /^[a-z0-9-]{3,40}$/,
  justificationMin: 10,
  justificationMax: 1000,
  sourceMin: 3,
  sourceMax: 200,
  noteMax: 500,
  reasonMax: 500,
  zoneMax: 64,
  /** Entries of `countryZones` (like `coverage`: at most 300 countries). */
  countryZonesMax: 300,
  verificationRulesMax: 12,
  /** Content stored as gzip: 413 `PAYLOAD_TOO_LARGE` above (data-model 2.2). */
  contentMaxCompressedBytes: 300 * 1024,
  /** Dates inside content (CL-18). */
  contentDateMin: '2000-01-01',
  contentDateMax: '2100-12-31',
  /** `date` query of the rabies status (CL-10): from this date to today + `statusDateMaxYears` years. */
  statusDateMin: '2000-01-01',
  statusDateMaxYears: 5,
} as const;

/** Parameter bounds (CL-18). */
export const RULES_PARAM_BOUNDS = {
  waitingDays: { min: 0, max: 90 },
  minAgeDays: { min: 0, max: 365 },
  hours: { min: 0, max: 240 },
  maxAnimals: { min: 1, max: 20 },
} as const;

export const RULES_RATE_SCOPES = {
  adminWriteSub: 'rules-admin-write-sub',
  runSub: 'rules-run-sub',
} as const;

export const RULES_RATE_LIMITS = {
  adminWriteSub: { limit: 60, windowSec: HOUR },
  runSub: { limit: 30, windowSec: HOUR },
} as const satisfies Record<string, RateLimit>;

/** The `RulesCatalog` item is cached per container for at most this long (CL-14). */
export const RULES_CATALOG_CACHE_MS = 10_000;

/** Public response `Cache-Control: public, max-age=300` (CL-15). */
export const RULES_PUBLIC_MAX_AGE_SEC = 300;

/** Staleness thresholds in months (FR-170, CL-09, CL-16). */
export const RULES_STALE_MONTHS = { warn: 6, stale: 12 } as const;
