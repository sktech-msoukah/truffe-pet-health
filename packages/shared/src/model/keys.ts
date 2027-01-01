// DynamoDB key model for Truffe (single source of truth for key formats).
// Spec: docs/architecture/data-model.md (global data model), ADR-0002, ADR-0006, ADR-0007.
// Pure TypeScript: no AWS SDK, no Node-only APIs. Usable from services/api, workers, infra tests and apps/web.
//
// Conventions
// - Key segments are joined with '#'. A segment MUST NOT contain '#' and MUST NOT be empty (checked by seg()).
// - Ids: Cognito `sub` (UUID) for users, ULID (26 chars, Crockford base32) for every other generated id,
//   deterministic ids where idempotency needs them (import confirmation, notification entries).
// - Local dates are 'YYYY-MM-DD', months 'YYYY-MM', instants ISO-8601 UTC with 'Z'.
// - TTL attribute `expiresAt` is epoch SECONDS (Number).

import { downloadFileName } from '../documents/filename.ts';

// ---------------------------------------------------------------------------
// Attribute and index names
// ---------------------------------------------------------------------------

export const ATTR = {
  PK: 'PK',
  SK: 'SK',
  GSI1PK: 'GSI1PK',
  GSI1SK: 'GSI1SK',
  GSI2PK: 'GSI2PK',
  GSI2SK: 'GSI2SK',
  LSI1SK: 'LSI1SK',
  LSI2SK: 'LSI2SK',
  TTL: 'expiresAt',
  ENTITY_TYPE: 'entityType',
  VERSION: 'version',
  CREATED_AT: 'createdAt',
  UPDATED_AT: 'updatedAt',
} as const;

/** Index names of the main table `truffe-pet-health-<env>-main`. */
export const MAIN_INDEX = {
  /** GSI1: owner collection index (PK = USER#<sub>), projection ALL. */
  GSI1: 'GSI1',
  /** GSI2: sparse lookup and work-queue index, projection KEYS_ONLY. */
  GSI2: 'GSI2',
  /** LSI1: alternative sort "by date / by name" inside a partition, projection ALL. */
  LSI1: 'LSI1',
  /** LSI2: health records by category then date inside a pet partition, projection ALL. */
  LSI2: 'LSI2',
} as const;

/** Index names of the audit table `truffe-pet-health-<env>-audit`. */
export const AUDIT_INDEX = {
  /** GSI1: entries by actor. */
  BY_ACTOR: 'GSI1',
  /** GSI2: entries by target. */
  BY_TARGET: 'GSI2',
} as const;

export type MainIndexName = (typeof MAIN_INDEX)[keyof typeof MAIN_INDEX];
export type AuditIndexName = (typeof AUDIT_INDEX)[keyof typeof AUDIT_INDEX];

// ---------------------------------------------------------------------------
// Tunables that are part of the key format (changing them needs a migration note)
// ---------------------------------------------------------------------------

/** Notification send slots are quantised to this many minutes (ADR-0006). */
export const SLOT_MINUTES = 5;
/** Write shards of the notification slot index (GSI2 `SLOT#<slot>#<shard>`). */
export const SLOT_SHARDS = 4;
/** Shards of the audit day partition. 1 in the MVP; readers always loop over 0..AUDIT_SHARDS-1. */
export const AUDIT_SHARDS = 1;
/** Sweep catch-up window (FR-107). */
export const SWEEP_CATCH_UP_HOURS = 24;
/** Maximum horizon of travel plans, in months, used by the AP-35 fan-out. */
export const TRIP_HORIZON_MONTHS = 24;

// ---------------------------------------------------------------------------
// Entity types (value of the `entityType` attribute on every item)
// ---------------------------------------------------------------------------

export const ENTITY_TYPES = [
  // user partition USER#<sub>
  'UserProfile',
  'UserCounters',
  'UserActivity',
  'SignInLockout',
  'ConsentRecord',
  'Document',
  'VetContact',
  'TravelPlan',
  'CheckResult',
  'NotificationEntry',
  'SentMarker',
  'Notification',
  'CalendarFilter', // 004: persisted calendar filter (CL-14)
  'AiQuotaUsage',
  'MonthlyActive',
  'DataExport',
  'ExportGate',
  'PendingEmailChange', // 002: email change awaiting the code sent to the new address
  'LegalNoticeMarker', // 002: one per user and material legal campaign (FR-029), kept with the account
  'PendingSignUp', // 001: consents captured before the Cognito account exists
  'EmailCapFlag', // 001: global flag, Cognito default-email daily cap reached (until 09:00 UTC)
  'SummaryJob',
  'Feedback',
  'CalendarFeed', // v1.1 F-023
  'PushDevice', // v1.1 F-022 / v2 F-045
  // pet partition PET#<petId>
  'Pet',
  'PetIdentification',
  'Passport',
  'WeightEntry',
  'PetPhotoUpload', // 003: transient photo processing state, TTL 1 day
  'HealthRecord',
  'ReminderSeries',
  'ReminderOccurrence',
  'PetDocumentLink',
  'RecordDocumentLink',
  'PetTripLink',
  'ShareGrant', // v1.1 F-037
  // import partition IMPORT#<importId>
  'Import',
  'ImportFile',
  'ImportPageResult',
  'ExtractionProposal',
  'ReminderProposal', // 007: reminder proposals derived from confirmed import records
  // lookups (own partitions, owned by a user)
  'CalendarFeedLookup', // v1.1
  'ShareInvite', // v1.1
  // global / staff-managed partitions (legal documents are repository content, ADR-0018)
  'RulesCatalog', // 009: RULES#<packId>/CATALOG read model (data-model 009 section 2.1)
  'RulesVersion',
  'RulesVerificationState', // 009: never written (replaced by RulesCatalog.verification)
  'RulesVerification',
  'ReferenceCase', // 009: never written in the MVP (cases are repository fixtures)
  'ReferenceCaseRun',
  'AiConfig',
  'AiConfigHistory',
  'AppConfig',
  'AiSpend',
  'MetricAggregate',
  'SweepWatermark',
  'JobWatermark',
  'RateLimitWindow',
  'DeletionEvidence',
  'IdempotencyRecord', // written by Powertools Idempotency (no entityType attribute in practice)
  // audit table
  'AuditEntry',
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

// ---------------------------------------------------------------------------
// Domain enums that appear inside keys
// ---------------------------------------------------------------------------

export type PetStatus = 'active' | 'deceased' | 'rehomed' | 'deleting';
/** Health record categories (005, FR-062 to FR-078). Order is the display order of the filter chips. */
export const HEALTH_RECORD_CATEGORIES = [
  'vaccination',
  'antiparasitic',
  'medication',
  'visit',
  'condition',
] as const;
export type HealthRecordCategory = (typeof HEALTH_RECORD_CATEGORIES)[number];
/** Kinds of ReminderSeries: `dose` and `appointment` are record-managed (005, data-model v1.8). */
export const SERIES_KIND_VALUES = ['reminder', 'dose', 'appointment'] as const;
export type SeriesKind = (typeof SERIES_KIND_VALUES)[number];
/**
 * Scopes passed to `idFromKey(sub, scope, key)` for deterministic ids. 005 adds `record` and `dose`
 * (the dose series id uses `<recordId>` as key). Scopes with a suffix (`weight#<petId>`) keep their prefix here.
 */
export const ID_SCOPES = {
  pet: 'pet',
  passport: 'passport',
  weight: 'weight',
  reminder: 'reminder',
  record: 'record',
  dose: 'dose',
  /** 006: `<docId>` / `<contactId>` are deterministic ids from the idempotency key (CL-01). */
  document: 'document',
  contact: 'contact',
  /** 007: `importId` from the Idempotency-Key; `fileId` from `<importId>#<index>` (CL-01). */
  import: 'import',
  importFile: 'import-file',
  /** 008: `feedbackId` from the Idempotency-Key (data-model 2.5). */
  feedback: 'feedback',
  /** 010: `tripId` from the Idempotency-Key (data-model 010 section 2). */
  trip: 'trip',
} as const;
/** Attribute names of the `COUNTERS` item (`userCounters`). 010 adds `tripCount` (<= 100). */
export const COUNTERS = { tripCount: 'tripCount' } as const;
export type IdScope = (typeof ID_SCOPES)[keyof typeof ID_SCOPES];

// ---------------------------------------------------------------------------
// Documents bucket keys of 006 (data-model.md section 2.10) [FR-114] [FR-119]
// ---------------------------------------------------------------------------

const DOC_SUB = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DOC_ID26 = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function docSub(sub: string): string {
  if (!DOC_SUB.test(sub)) throw new KeyFormatError('invalid sub');
  return sub;
}
function docId26(docId: string): string {
  if (!DOC_ID26.test(docId)) throw new KeyFormatError('invalid docId');
  return docId;
}

/** S3 keys of one document: staging (browser upload) and vault (processed, scan-status=clean). */
export const documentS3Keys = {
  staging: (sub: string, docId: string): string => `uploads/${docSub(sub)}/docs/${docId26(docId)}`,
  original: (sub: string, docId: string): string =>
    `vault/${docSub(sub)}/${docId26(docId)}/original`,
  /** `n` is the 1-based page number. */
  page: (sub: string, docId: string, n: number): string => {
    if (!Number.isInteger(n) || n < 1) throw new KeyFormatError('invalid page number');
    return `vault/${docSub(sub)}/${docId26(docId)}/pages/${n}.webp`;
  },
  thumb: (sub: string, docId: string): string =>
    `vault/${docSub(sub)}/${docId26(docId)}/thumb.webp`,
  /** Prefix holding every vault object of one document (delete, purge). */
  vaultPrefix: (sub: string, docId: string): string => `vault/${docSub(sub)}/${docId26(docId)}/`,
  /** Prefix holding every vault object of an account. */
  accountVaultPrefix: (sub: string): string => `vault/${docSub(sub)}/`,
} as const;

// ---------------------------------------------------------------------------
// Import bucket keys of 007 (CL-05, data-model 007 section 1)
// ---------------------------------------------------------------------------

function importSub(sub: string): string {
  return docSub(sub);
}
function importId26(value: string, name: string): string {
  if (!DOC_ID26.test(value)) throw new KeyFormatError(`invalid ${name}`);
  return value;
}

/** S3 keys of the imports pipeline: browser staging (scanned) and processed outputs (`scan-status=clean`). */
export const s3Keys = {
  importStaging: (sub: string, importId: string, fileId: string): string =>
    `uploads/${importSub(sub)}/imports/${importId26(importId, 'importId')}/${importId26(fileId, 'fileId')}`,
  importOriginal: (sub: string, importId: string, fileId: string): string =>
    `imports/${importSub(sub)}/${importId26(importId, 'importId')}/${importId26(fileId, 'fileId')}/original`,
  /** `n` is the 1-based page number. */
  importPage: (sub: string, importId: string, fileId: string, n: number): string => {
    if (!Number.isInteger(n) || n < 1) throw new KeyFormatError('invalid page number');
    return `imports/${importSub(sub)}/${importId26(importId, 'importId')}/${importId26(fileId, 'fileId')}/pages/${n}.webp`;
  },
  /** Prefix of every processed object of one uploaded file (deterministic delete, no listing needed beyond it). */
  importFilePrefix: (sub: string, importId: string, fileId: string): string =>
    `imports/${importSub(sub)}/${importId26(importId, 'importId')}/${importId26(fileId, 'fileId')}/`,
  /** Prefix of every processed object of one import. */
  importPrefix: (sub: string, importId: string): string =>
    `imports/${importSub(sub)}/${importId26(importId, 'importId')}/`,
  /** Account purge prefixes (CL-33): processed outputs and staging uploads of imports. */
  accountImportsPrefix: (sub: string): string => `imports/${importSub(sub)}/`,
  accountImportStagingPrefix: (sub: string): string => `uploads/${importSub(sub)}/imports/`,
} as const;

const IMPORT_STAGING_KEY = /^uploads\/([^/]+)\/imports\/([^/]+)\/([^/]+)$/;

/** Parses an exact import staging key; anything else (extra segments, bad ids, other prefixes) gives undefined. */
export function parseImportStagingKey(
  key: string,
): { sub: string; importId: string; fileId: string } | undefined {
  const m = IMPORT_STAGING_KEY.exec(key);
  const [, sub, importId, fileId] = m ?? [];
  if (sub === undefined || importId === undefined || fileId === undefined) return undefined;
  if (!DOC_SUB.test(sub) || !DOC_ID26.test(importId) || !DOC_ID26.test(fileId)) return undefined;
  return { sub, importId, fileId };
}

const DOC_STAGING_KEY = /^uploads\/([^/]+)\/docs\/([^/]+)$/;

/** Parses an exact document staging key; anything else (extra segments, bad ids, other prefixes) gives undefined. */
export function parseDocumentStagingKey(key: string): { sub: string; docId: string } | undefined {
  const m = DOC_STAGING_KEY.exec(key);
  const [, sub, docId] = m ?? [];
  if (sub === undefined || docId === undefined) return undefined;
  if (!DOC_SUB.test(sub) || !DOC_ID26.test(docId)) return undefined;
  return { sub, docId };
}

/** `sortDate` of a Document (LSI1): the document date, else the owner's local date at creation (data-model 2.1). */
export function documentSortDate(docDate: string | undefined, ownerLocalDate: string): string {
  return docDate ?? ownerLocalDate;
}

export type ReminderCategory =
  'vaccination' | 'antiparasitic' | 'medication' | 'appointment' | 'travel' | 'weight' | 'other';
export type OccurrenceState = 'pending' | 'done' | 'skipped' | 'cancelled';
export type NotificationChannel = 'inapp' | 'email' | 'webpush' | 'native';
/** Lead time in days (FR-090) or an overdue follow-up (FR-098: +1 and +7 days). */
export type NotificationLead = 0 | 1 | 3 | 7 | 14 | 30 | 60 | 'F1' | 'F7' | 'SNOOZE';
export type ConsentDocType = 'terms' | 'privacy' | 'disc1' | 'disc2' | 'age15';
export type ProfileStatus = 'active' | 'disabled' | 'deleting';
export type Lang = 'fr' | 'en';
export type FeedbackStatus = 'open' | 'resolved';
export type AuditTargetType =
  | 'user'
  | 'pet'
  | 'import'
  | 'config'
  | 'rules'
  | 'feedback'
  | 'role'
  | 'export'
  | 'deletion'
  | 'legal'
  | 'system'
  | 'email';

// ---------------------------------------------------------------------------
// Key shapes
// ---------------------------------------------------------------------------

export interface PrimaryKey {
  PK: string;
  SK: string;
}
export interface Gsi1Key {
  GSI1PK: string;
  GSI1SK: string;
}
export interface Gsi2Key {
  GSI2PK: string;
  GSI2SK: string;
}
export interface Lsi1Key {
  LSI1SK: string;
}
export interface Lsi2Key {
  LSI2SK: string;
}

/** Thrown when a key segment is invalid. Handlers map it to 400 VALIDATION_ERROR. */
export class KeyFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyFormatError';
  }
}

// ---------------------------------------------------------------------------
// Segment validation helpers (pure)
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const SLOT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Validates one key segment: non-empty, no '#', no control characters, at most 512 chars. */
export function seg(value: string, name: string): string {
  if (value.length === 0 || value.length > 512) {
    throw new KeyFormatError(`${name} must be 1..512 characters`);
  }
  if (value.includes('#')) {
    throw new KeyFormatError(`${name} must not contain '#'`);
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new KeyFormatError(`${name} must not contain control characters`);
    }
  }
  return value;
}

export function dateSeg(value: string, name = 'date'): string {
  if (!DATE_RE.test(value)) throw new KeyFormatError(`${name} must be YYYY-MM-DD`);
  return value;
}

export function monthSeg(value: string, name = 'month'): string {
  if (!MONTH_RE.test(value)) throw new KeyFormatError(`${name} must be YYYY-MM`);
  return value;
}

export function slotSeg(value: string): string {
  if (!SLOT_RE.test(value)) throw new KeyFormatError('slot must be YYYY-MM-DDTHH:MM (UTC)');
  return value;
}

/** Zero-pads a non-negative integer (sequence numbers inside sort keys). */
export function padSeq(n: number, width = 6): string {
  if (!Number.isInteger(n) || n < 0)
    throw new KeyFormatError('sequence must be a non-negative integer');
  const s = String(n);
  if (s.length > width) throw new KeyFormatError(`sequence exceeds ${width} digits`);
  return s.padStart(width, '0');
}

/** Lead time segment: L000..L060 for days, F001/F007 for overdue follow-ups, S001 for a snooze wake-up (004). */
export function leadSeg(lead: NotificationLead): string {
  if (lead === 'F1') return 'F001';
  if (lead === 'F7') return 'F007';
  if (lead === 'SNOOZE') return 'S001';
  return `L${padSeq(lead, 3)}`;
}

const DAY_LEADS: readonly number[] = [0, 1, 3, 7, 14, 30, 60];

/** Inverse of `leadSeg`. Throws `KeyFormatError` for any other segment. */
export function parseLeadSeg(value: string): NotificationLead {
  if (value === 'F001') return 'F1';
  if (value === 'F007') return 'F7';
  if (value === 'S001') return 'SNOOZE';
  const m = /^L(\d{3})$/.exec(value);
  const days = m?.[1] === undefined ? -1 : Number(m[1]);
  if (!DAY_LEADS.includes(days)) throw new KeyFormatError('invalid lead segment');
  return days as NotificationLead;
}

// ---------------------------------------------------------------------------
// Time-ordered deterministic notification id (004, data-model 2.5)
// ---------------------------------------------------------------------------

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure SHA-256 of a UTF-8 string (keys.ts must stay free of Node-only APIs; the test compares with node:crypto). */
export function sha256Hex(input: string): string {
  return Array.from(sha256(input), (b) => b.toString(16).padStart(2, '0')).join('');
}

function sha256(input: string): Uint8Array {
  const data = new TextEncoder().encode(input);
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((data.length * 8) / 0x100000000));
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as number[] as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i++) {
      const t1 =
        (hh +
          (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
          ((e & f) ^ (~e & g)) +
          SHA256_K[i]! +
          w[i]!) >>>
        0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    const add = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i]! + add[i]!) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]!);
  return out;
}

/**
 * Deterministic, time-ordered `Id26` of a notification: 10 Crockford characters of the instant (48-bit
 * milliseconds, as a ULID) + 16 characters of SHA-256(dedupeKey). A retry with the same inputs rewrites the
 * same key; newer notifications sort later (read newest first with `ScanIndexForward=false`).
 */
export function notificationIdAt(atIso: string, dedupeKey: string): string {
  const ms = Date.parse(atIso);
  if (!Number.isFinite(ms) || ms < 0 || ms >= 2 ** 48) throw new KeyFormatError('invalid instant');
  if (dedupeKey.length === 0) throw new KeyFormatError('empty dedupe key');
  let time = '';
  let rest = ms;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }
  const digest = sha256(dedupeKey);
  let bits = 0;
  let acc = 0;
  let tail = '';
  for (let i = 0; i < 10; i++) {
    acc = (acc << 8) | digest[i]!;
    bits += 8;
    while (bits >= 5) {
      tail += CROCKFORD.charAt((acc >>> (bits - 5)) & 31);
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return time + tail;
}

/** 'YYYY-MM' of a 'YYYY-MM-DD' local date or an ISO instant. */
export function monthOf(dateOrInstant: string): string {
  return monthSeg(dateOrInstant.slice(0, 7));
}

/**
 * Normalises a free-text name for key use (contact clinic names, AP-32):
 * NFKD, diacritics removed, lower case, non-alphanumerics collapsed to single spaces, trimmed, max 120 chars.
 */
export function normaliseName(value: string): string {
  const out = value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 120);
  return seg(out.length > 0 ? out : '_', 'normalisedName');
}

/** Normalises an identification number (AP-09): upper case, spaces, dots and dashes removed. */
export function normaliseIdNumber(value: string): string {
  return seg(value.toUpperCase().replace(/[\s.-]/g, ''), 'identificationNumber');
}

/**
 * Sortable rules version: '2026.1' -> '2026.0001', '2026.12' -> '2026.0012'.
 * Display versions stay as typed; only the sort key is padded.
 */
export function rulesVersionSortKey(version: string): string {
  const m = /^(\d{4})\.(\d{1,4})$/.exec(version);
  if (m?.[1] === undefined || m[2] === undefined) {
    throw new KeyFormatError("rules version must look like '2026.1'");
  }
  return `${m[1]}.${m[2].padStart(4, '0')}`;
}

// ---------------------------------------------------------------------------
// Notification slots (ADR-0006)
// ---------------------------------------------------------------------------

function two(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Formats a Date as a UTC slot 'YYYY-MM-DDTHH:MM' after flooring to SLOT_MINUTES. */
export function slotFloor(at: Date): string {
  const ms = at.getTime();
  if (Number.isNaN(ms)) throw new KeyFormatError('invalid date');
  const step = SLOT_MINUTES * 60_000;
  const d = new Date(Math.floor(ms / step) * step);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** Smallest slot strictly after `now` (materialisers never write a slot the sweep may already have passed). */
export function nextSlotAfter(now: Date): string {
  const step = SLOT_MINUTES * 60_000;
  return slotFloor(new Date(Math.floor(now.getTime() / step) * step + step));
}

/** Slot for a send instant: the floored slot, or the next slot when that one is not after `now`. */
export function sendSlot(sendAt: Date, now: Date): string {
  const floored = slotFloor(sendAt);
  const next = nextSlotAfter(now);
  return floored > slotFloor(now) ? floored : next;
}

/** Parses a slot back to a Date (UTC). */
export function slotToDate(slot: string): Date {
  return new Date(`${slotSeg(slot)}:00.000Z`);
}

/** Lists the slots in (fromExclusive, toInclusive], oldest first. Used by the sweep from its watermark. */
export function slotsBetween(fromExclusive: string, toInclusive: string): string[] {
  const step = SLOT_MINUTES * 60_000;
  const out: string[] = [];
  let t = slotToDate(fromExclusive).getTime() + step;
  const end = slotToDate(toInclusive).getTime();
  while (t <= end) {
    out.push(slotFloor(new Date(t)));
    t += step;
  }
  return out;
}

/** FNV-1a 32-bit hash (deterministic, dependency-free). */
export function fnv1a32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Shard of a user in the slot index. All entries of one user in one slot land in the same shard (FR-102 grouping). */
export function slotShard(userSub: string, shards: number = SLOT_SHARDS): number {
  return fnv1a32(userSub) % shards;
}

// ---------------------------------------------------------------------------
// Public composite references (route ids for pet-scoped children addressed without the pet path)
// ---------------------------------------------------------------------------

export interface OccurrenceRef {
  petId: string;
  seriesId: string;
  seq: number;
}

/** '/v1/occurrences/{occurrenceId}' id: '<petId>.<seriesId>.<seq>'. */
export function encodeOccurrenceRef(ref: OccurrenceRef): string {
  return `${seg(ref.petId, 'petId')}.${seg(ref.seriesId, 'seriesId')}.${padSeq(ref.seq)}`;
}

export function decodeOccurrenceRef(value: string): OccurrenceRef {
  const parts = value.split('.');
  const [petId, seriesId, seqText] = parts;
  if (
    parts.length !== 3 ||
    petId === undefined ||
    seriesId === undefined ||
    seqText === undefined ||
    !/^\d{6}$/.test(seqText)
  ) {
    throw new KeyFormatError('invalid occurrence id');
  }
  return { petId: seg(petId, 'petId'), seriesId: seg(seriesId, 'seriesId'), seq: Number(seqText) };
}

// ---------------------------------------------------------------------------
// Partition keys
// ---------------------------------------------------------------------------

export const pk = {
  user: (sub: string): string => `USER#${seg(sub, 'sub')}`,
  pet: (petId: string): string => `PET#${seg(petId, 'petId')}`,
  import: (importId: string): string => `IMPORT#${seg(importId, 'importId')}`,
  rules: (packId: string): string => `RULES#${seg(packId, 'packId')}`,
  config: (name: 'ai' | 'app'): string => `CONFIG#${name}`,
  aiSpend: (month: string): string => `AISPEND#${monthSeg(month)}`,
  metrics: (month: string): string => `METRICS#${monthSeg(month)}`,
  system: (): string => 'SYS#JOBS',
  rate: (scope: string, subjectHash: string): string =>
    `RATE#${seg(scope, 'scope')}#${seg(subjectHash, 'subjectHash')}`,
  deletionEvidence: (pseudoId: string): string => `DELETION#${seg(pseudoId, 'pseudoId')}`,
  pendingSignUp: (emailHmac: string): string => `SIGNUP#${seg(emailHmac, 'emailHmac')}`,
  emailCap: (): string => 'SYSTEM#EMAIL_CAP',
  unknownLockout: (emailHmac: string): string => `LOCKOUT#${seg(emailHmac, 'emailHmac')}`,
  calendarFeedLookup: (tokenHash: string): string => `ICS#${seg(tokenHash, 'tokenHash')}`,
  shareInvite: (tokenHash: string): string => `INVITE#${seg(tokenHash, 'tokenHash')}`,
  /** Powertools Idempotency static partition per function (`staticPkValue`). */
  idempotency: (functionName: string): string => `IDEMP#${seg(functionName, 'functionName')}`,
  auditDay: (day: string, shard: number): string => `AUDIT#${dateSeg(day, 'day')}#${shard}`,
} as const;

// ---------------------------------------------------------------------------
// Sort-key prefixes used in Query begins_with conditions
// ---------------------------------------------------------------------------

export const SK_PREFIX = {
  consent: 'CONSENT#',
  document: 'DOC#',
  contact: 'CONTACT#',
  trip: 'TRIP#',
  notificationEntry: 'NE#',
  sentMarker: 'SENT#',
  notification: 'NOTIF#',
  aiQuota: 'QUOTA#',
  monthlyActive: 'ACTIVE#',
  legalNotice: 'LEGALNOTICE#',
  dataExport: 'EXPORT#',
  summaryJob: 'SUMMARY#',
  feedback: 'FEEDBACK#',
  calendarFeed: 'ICS#',
  pushDevice: 'DEVICE#',
  weight: 'WEIGHT#',
  photoUpload: 'PHOTOUP#',
  record: 'REC#',
  series: 'RSER#',
  occurrence: 'OCC#',
  petDocument: 'PDOC#',
  link: 'LINK#',
  tripLink: 'TRIPREF#',
  passport: 'PASSPORT#',
  grant: 'GRANT#',
  importFile: 'FILE#',
  importPage: 'PAGE#',
  proposal: 'PROP#',
  reminderProposal: 'RPROP#',
  rulesVersion: 'VER#',
  rulesVerification: 'VERIFY#',
  referenceCase: 'CASE#',
  referenceRun: 'RUN#',
  configHistory: 'HIST#',
} as const;

// ---------------------------------------------------------------------------
// Primary keys per entity
// ---------------------------------------------------------------------------

export const keys = {
  /** Marker of a started publication fan-out chain (010 CR-06): one per rules version. */
  fanoutMarker: (versionId: string): PrimaryKey => ({
    PK: `USER#FANOUT#${versionId.replace(/[^A-Za-z0-9._-]/g, '_')}`,
    SK: 'MARKER',
  }),
  // ----- user partition -----
  userProfile: (sub: string): PrimaryKey => ({ PK: pk.user(sub), SK: 'PROFILE' }),
  userCounters: (sub: string): PrimaryKey => ({ PK: pk.user(sub), SK: 'COUNTERS' }),
  userActivity: (sub: string): PrimaryKey => ({ PK: pk.user(sub), SK: 'ACTIVITY' }),
  signInLockout: (sub: string): PrimaryKey => ({ PK: pk.user(sub), SK: 'LOCKOUT' }),
  consentRecord: (sub: string, docType: ConsentDocType, acceptedAtIso: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `CONSENT#${docType}#${seg(acceptedAtIso, 'acceptedAt')}`,
  }),
  document: (sub: string, docId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `DOC#${seg(docId, 'docId')}`,
  }),
  vetContact: (sub: string, contactId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `CONTACT#${seg(contactId, 'contactId')}`,
  }),
  travelPlan: (sub: string, tripId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `TRIP#${seg(tripId, 'tripId')}`,
  }),
  checkResult: (sub: string, tripId: string, evaluatedAtIso: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `TRIP#${seg(tripId, 'tripId')}#RES#${seg(evaluatedAtIso, 'evaluatedAt')}`,
  }),
  /** One entry per occurrence x lead (004 plan D5: the channels are an attribute, not a key segment). */
  notificationEntry: (sub: string, occ: OccurrenceRef, lead: NotificationLead): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `NE#${seg(occ.petId, 'petId')}#${seg(occ.seriesId, 'seriesId')}#${padSeq(occ.seq)}#${leadSeg(lead)}`,
  }),
  digestEntry: (sub: string, mondayDate: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `NE#DIGEST#${dateSeg(mondayDate, 'mondayDate')}`,
  }),
  /** 010 trip change email entry (data-model 010 F-02): one per notification. */
  tripChangeEntry: (sub: string, tripId: string, notificationId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `NE#TRIPCHG#${seg(tripId, 'tripId')}#${seg(notificationId, 'notificationId')}`,
  }),
  /** Persisted calendar filter (004 CL-14). */
  calendarFilter: (sub: string): PrimaryKey => ({ PK: pk.user(sub), SK: 'CALFILTER' }),
  sentMarker: (sub: string, slot: string, channel: NotificationChannel): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `SENT#${slotSeg(slot)}#${channel}`,
  }),
  notification: (sub: string, notificationUlid: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `NOTIF#${seg(notificationUlid, 'notificationId')}`,
  }),
  aiQuotaUsage: (sub: string, month: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `QUOTA#${monthSeg(month)}`,
  }),
  monthlyActive: (sub: string, month: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `ACTIVE#${monthSeg(month)}`,
  }),
  dataExport: (sub: string, exportId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `EXPORT#${seg(exportId, 'exportId')}`,
  }),
  exportGate: (sub: string): PrimaryKey => ({ PK: pk.user(sub), SK: 'EXPORTGATE' }),
  pendingEmailChange: (sub: string): PrimaryKey => ({ PK: pk.user(sub), SK: 'EMAILCHANGE' }),
  /** 002 legal notice marker (FR-029): `<docType>#<seq4>`, e.g. `LEGALNOTICE#terms#0002`. */
  legalNotice: (sub: string, docType: string, seq: number): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `LEGALNOTICE#${seg(docType, 'docType')}#${padSeq(seq, 4)}`,
  }),
  summaryJob: (sub: string, jobId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `SUMMARY#${seg(jobId, 'jobId')}`,
  }),
  feedback: (sub: string, feedbackId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `FEEDBACK#${seg(feedbackId, 'feedbackId')}`,
  }),
  calendarFeed: (sub: string, feedId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `ICS#${seg(feedId, 'feedId')}`,
  }),
  pushDevice: (sub: string, deviceId: string): PrimaryKey => ({
    PK: pk.user(sub),
    SK: `DEVICE#${seg(deviceId, 'deviceId')}`,
  }),

  // ----- pet partition -----
  pet: (petId: string): PrimaryKey => ({ PK: pk.pet(petId), SK: 'META' }),
  petIdentification: (petId: string): PrimaryKey => ({ PK: pk.pet(petId), SK: 'IDENT' }),
  passport: (petId: string, passportId: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `PASSPORT#${seg(passportId, 'passportId')}`,
  }),
  weightEntry: (petId: string, weightId: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `WEIGHT#${seg(weightId, 'weightId')}`,
  }),
  petPhotoUpload: (petId: string, photoId: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `PHOTOUP#${seg(photoId, 'photoId')}`,
  }),
  healthRecord: (petId: string, recordId: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `REC#${seg(recordId, 'recordId')}`,
  }),
  reminderSeries: (petId: string, seriesId: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `RSER#${seg(seriesId, 'seriesId')}`,
  }),
  reminderOccurrence: (occ: OccurrenceRef): PrimaryKey => ({
    PK: pk.pet(occ.petId),
    SK: `OCC#${seg(occ.seriesId, 'seriesId')}#${padSeq(occ.seq)}`,
  }),
  petDocumentLink: (petId: string, docId: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `PDOC#${seg(docId, 'docId')}`,
  }),
  /** Both directions of a record-document link (AP-26). Write both in one TransactWrite. */
  recordDocumentLinks: (
    petId: string,
    recordId: string,
    docId: string,
  ): readonly [PrimaryKey, PrimaryKey] => [
    { PK: pk.pet(petId), SK: `LINK#REC#${seg(recordId, 'recordId')}#DOC#${seg(docId, 'docId')}` },
    { PK: pk.pet(petId), SK: `LINK#DOC#${seg(docId, 'docId')}#REC#${seg(recordId, 'recordId')}` },
  ],
  petTripLink: (petId: string, lastDay: string, tripId: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `TRIPREF#${dateSeg(lastDay, 'lastDay')}#${seg(tripId, 'tripId')}`,
  }),
  shareGrant: (petId: string, viewerSub: string): PrimaryKey => ({
    PK: pk.pet(petId),
    SK: `GRANT#${seg(viewerSub, 'viewerSub')}`,
  }),

  // ----- import partition -----
  import: (importId: string): PrimaryKey => ({ PK: pk.import(importId), SK: 'META' }),
  importFile: (importId: string, fileId: string): PrimaryKey => ({
    PK: pk.import(importId),
    SK: `FILE#${seg(fileId, 'fileId')}`,
  }),
  importPageResult: (importId: string, fileId: string, page: number): PrimaryKey => ({
    PK: pk.import(importId),
    SK: `PAGE#${seg(fileId, 'fileId')}#${padSeq(page, 3)}`,
  }),
  extractionProposal: (
    importId: string,
    petGroup: string,
    recordType: string,
    proposalId: string,
  ): PrimaryKey => ({
    PK: pk.import(importId),
    SK: `PROP#${seg(petGroup, 'petGroup')}#${seg(recordType, 'recordType')}#${seg(proposalId, 'proposalId')}`,
  }),

  reminderProposal: (importId: string, reminderProposalId: string): PrimaryKey => ({
    PK: pk.import(importId),
    SK: `RPROP#${seg(reminderProposalId, 'reminderProposalId')}`,
  }),

  // ----- lookups -----
  calendarFeedLookup: (tokenHash: string): PrimaryKey => ({
    PK: pk.calendarFeedLookup(tokenHash),
    SK: 'FEED',
  }),
  shareInvite: (tokenHash: string): PrimaryKey => ({ PK: pk.shareInvite(tokenHash), SK: 'INVITE' }),

  // ----- global -----
  /** 009: catalogue read model of a pack (published versions, open draft, verification overlay). */
  rulesCatalog: (packId: string): PrimaryKey => ({ PK: pk.rules(packId), SK: 'CATALOG' }),
  rulesVersion: (packId: string, version: string): PrimaryKey => ({
    PK: pk.rules(packId),
    SK: `VER#${rulesVersionSortKey(version)}`,
  }),
  /** Deprecated (009): never written, replaced by `RulesCatalog.verification`. */
  rulesVerificationState: (packId: string, version: string): PrimaryKey => ({
    PK: pk.rules(packId),
    SK: `VERIFYSTATE#${rulesVersionSortKey(version)}`,
  }),
  rulesVerification: (
    packId: string,
    version: string,
    ruleCode: string,
    verifiedAtIso: string,
  ): PrimaryKey => ({
    PK: pk.rules(packId),
    SK: `VERIFY#${rulesVersionSortKey(version)}#${seg(ruleCode, 'ruleCode')}#${seg(verifiedAtIso, 'verifiedAt')}`,
  }),
  /** Deprecated (009): never written, reference cases are repository fixtures (OQ-9). */
  referenceCase: (packId: string, caseId: string): PrimaryKey => ({
    PK: pk.rules(packId),
    SK: `CASE#${seg(caseId, 'caseId')}`,
  }),
  /** `RUN#<yyyy.nnnn>#<runAt>[#<runId>]`: with the run id two runs of the same instant never collide (009 BUG-T038-2). */
  referenceCaseRun: (
    packId: string,
    version: string,
    runAtIso: string,
    runId?: string,
  ): PrimaryKey => ({
    PK: pk.rules(packId),
    SK: `RUN#${rulesVersionSortKey(version)}#${seg(runAtIso, 'runAt')}${runId === undefined ? '' : `#${seg(runId, 'runId')}`}`,
  }),
  aiConfig: (): PrimaryKey => ({ PK: pk.config('ai'), SK: 'CURRENT' }),
  /** `HIST#<changedAt>#<version6>`: two saves in the same millisecond cannot collide (008 data-model 2.2). */
  aiConfigHistory: (changedAtIso: string, version: number): PrimaryKey => ({
    PK: pk.config('ai'),
    SK: `HIST#${seg(changedAtIso, 'changedAt')}#${padSeq(version, 6)}`,
  }),
  appConfig: (): PrimaryKey => ({ PK: pk.config('app'), SK: 'CURRENT' }),
  aiSpend: (month: string): PrimaryKey => ({ PK: pk.aiSpend(month), SK: 'TOTAL' }),
  metricAggregate: (month: string, metric: string, dimension = '_'): PrimaryKey => ({
    PK: pk.metrics(month),
    SK: `${seg(metric, 'metric')}#${seg(dimension, 'dimension')}`,
  }),
  /** 011: `METRICS#<yyyy-mm>` / `<metric>#<dimension>` (cohort and due-month counters use that month). */
  metric: (month: string, name: string, dimension = '_'): PrimaryKey => ({
    PK: pk.metrics(month),
    SK: `${seg(name, 'metric')}#${seg(dimension, 'dimension')}`,
  }),
  /** 011: stock counters (may go down) in `METRICS#ALL`. */
  metricStock: (name: string, dimension = '_'): PrimaryKey => ({
    PK: 'METRICS#ALL',
    SK: `${seg(name, 'metric')}#${seg(dimension, 'dimension')}`,
  }),
  /** 011: `collectedFrom` marker. */
  metricsCollection: (): PrimaryKey => ({ PK: 'METRICS#META', SK: 'COLLECTION' }),
  sweepWatermark: (): PrimaryKey => ({ PK: pk.system(), SK: 'notification-sweep' }),
  jobWatermark: (jobName: string): PrimaryKey => ({ PK: pk.system(), SK: seg(jobName, 'jobName') }),
  rateLimitWindow: (
    scope: string,
    subjectHash: string,
    windowStartEpochSec: number,
  ): PrimaryKey => ({
    PK: pk.rate(scope, subjectHash),
    SK: `W#${padSeq(windowStartEpochSec, 10)}`,
  }),
  pendingSignUp: (emailHmac: string): PrimaryKey => ({
    PK: pk.pendingSignUp(emailHmac),
    SK: 'SIGNUP',
  }),
  emailCapFlag: (): PrimaryKey => ({ PK: pk.emailCap(), SK: 'EMAIL_CAP' }),
  unknownSignInLockout: (emailHmac: string): PrimaryKey => ({
    PK: pk.unknownLockout(emailHmac),
    SK: 'LOCKOUT',
  }),
  deletionEvidence: (pseudoId: string): PrimaryKey => ({
    PK: pk.deletionEvidence(pseudoId),
    SK: 'EVIDENCE',
  }),

  // ----- audit table -----
  auditEntry: (day: string, shard: number, tsIso: string, auditId: string): PrimaryKey => ({
    PK: pk.auditDay(day, shard),
    SK: `${seg(tsIso, 'ts')}#${seg(auditId, 'auditId')}`,
  }),
} as const;

// ---------------------------------------------------------------------------
// GSI1: owner collection index (PK USER#<sub>)
// ---------------------------------------------------------------------------

export const gsi1 = {
  pet: (ownerSub: string, status: PetStatus, petId: string): Gsi1Key => ({
    GSI1PK: pk.user(ownerSub),
    GSI1SK: `PET#${status}#${seg(petId, 'petId')}`,
  }),
  identificationNumber: (ownerSub: string, idNumber: string, petId: string): Gsi1Key => ({
    GSI1PK: pk.user(ownerSub),
    GSI1SK: `CHIP#${normaliseIdNumber(idNumber)}#${seg(petId, 'petId')}`,
  }),
  /** Only on series that can still produce occurrences (sparse: removed when ended or cancelled). */
  activeSeries: (ownerSub: string, petId: string, seriesId: string): Gsi1Key => ({
    GSI1PK: pk.user(ownerSub),
    GSI1SK: `RSER#${seg(petId, 'petId')}#${seg(seriesId, 'seriesId')}`,
  }),
  /** Agenda key of an occurrence. Pending -> 'AGD#P#', done/skipped/cancelled -> 'AGD#H#'. dueTime 'HH:MM' or undefined. */
  agenda: (
    ownerSub: string,
    state: OccurrenceState,
    dueDate: string,
    dueTime: string | undefined,
    occ: OccurrenceRef,
  ): Gsi1Key => {
    if (dueTime !== undefined && !TIME_RE.test(dueTime))
      throw new KeyFormatError('dueTime must be HH:MM');
    const bucket = state === 'pending' ? 'P' : 'H';
    return {
      GSI1PK: pk.user(ownerSub),
      GSI1SK: `AGD#${bucket}#${dateSeg(dueDate, 'dueDate')}#${dueTime ?? '--:--'}#${seg(occ.petId, 'petId')}#${seg(occ.seriesId, 'seriesId')}#${padSeq(occ.seq)}`,
    };
  },
  import: (ownerSub: string, createdAtIso: string, importId: string): Gsi1Key => ({
    GSI1PK: pk.user(ownerSub),
    GSI1SK: `IMPORT#${seg(createdAtIso, 'createdAt')}#${seg(importId, 'importId')}`,
  }),
  /** v1.1: grants received by a viewer, written on the ShareGrant item in the pet partition. */
  grantReceived: (viewerSub: string, petId: string): Gsi1Key => ({
    GSI1PK: pk.user(viewerSub),
    GSI1SK: `GRANT#${seg(petId, 'petId')}`,
  }),
} as const;

export const GSI1_PREFIX = {
  pet: 'PET#',
  activePet: 'PET#active#',
  identificationNumber: (idNumber: string): string => `CHIP#${normaliseIdNumber(idNumber)}#`,
  activeSeries: 'RSER#',
  agendaPending: 'AGD#P#',
  agendaHistory: 'AGD#H#',
  import: 'IMPORT#',
  grantReceived: 'GRANT#',
} as const;

// ---------------------------------------------------------------------------
// GSI2: sparse lookup and work-queue index (KEYS_ONLY)
// ---------------------------------------------------------------------------

/** GSI2 partition keys that are constants. */
export const GSI2_PK = {
  petPurge: 'PETPURGE',
} as const;

export const gsi2 = {
  /** Document being deleted (006, 011 CL-29, AP-93): sparse, removed when the item is deleted. */
  docDelete: (deleteRequestedAt: string, sub: string, docId: string): Gsi2Key => ({
    GSI2PK: 'DOCDELETE',
    GSI2SK: `${seg(deleteRequestedAt, 'deleteRequestedAt')}#${seg(sub, 'sub')}#${seg(docId, 'docId')}`,
  }),
  /** Pending notification entry in its UTC send slot (AP-20, AP-22). */
  slot: (slot: string, ownerSub: string, entrySk: string): Gsi2Key => ({
    GSI2PK: `SLOT#${slotSeg(slot)}#${slotShard(ownerSub)}`,
    GSI2SK: `${seg(ownerSub, 'sub')}#${entrySk}`,
  }),
  slotPartition: (slot: string, shard: number): string => `SLOT#${slotSeg(slot)}#${shard}`,
  /** Exact email lookup (AP-02). emailHmac = HMAC-SHA256(normalised email) hex, key in SSM. */
  email: (emailHmac: string): Gsi2Key => ({
    GSI2PK: `EMAIL#${seg(emailHmac, 'emailHmac')}`,
    GSI2SK: 'PROFILE',
  }),
  /** Last sign-in month bucket (AP-06), on the UserActivity item. */
  inactive: (lastSignInMonth: string, sub: string): Gsi2Key => ({
    GSI2PK: `INACTIVE#${monthSeg(lastSignInMonth)}`,
    GSI2SK: seg(sub, 'sub'),
  }),
  /** After the 36-month warning: purge due date bucket (FR-215). */
  purgeDue: (purgeDate: string, sub: string): Gsi2Key => ({
    GSI2PK: `PURGEDUE#${dateSeg(purgeDate, 'purgeDate')}`,
    GSI2SK: seg(sub, 'sub'),
  }),
  /** Deletion evidence while the purge runs (002, reconciler AP-41): sparse, removed at completion. */
  purgePending: (requestedAt: string, hmac: string): Gsi2Key => ({
    GSI2PK: 'PURGEPENDING',
    GSI2SK: `${seg(requestedAt, 'requestedAt')}#${seg(hmac, 'hmac')}`,
  }),
  /** In-progress data export (002, reconciler AP-42): sparse, removed when the export leaves `pending`. */
  exportPending: (requestedAt: string, exportId: string): Gsi2Key => ({
    GSI2PK: 'EXPORTPENDING',
    GSI2SK: `${seg(requestedAt, 'requestedAt')}#${seg(exportId, 'exportId')}`,
  }),
  /** Pet being deleted (003, reconciler AP 003-M): sparse, on the Pet META while `status = deleting`. */
  petPurgePending: (requestedAtIso: string, petId: string): Gsi2Key => ({
    GSI2PK: GSI2_PK.petPurge,
    GSI2SK: `${seg(requestedAtIso, 'requestedAt')}#${seg(petId, 'petId')}`,
  }),
  /** Travel plan month bucket on its last day (AP-35). */
  tripMonth: (lastDay: string, entryAtIso: string, ownerSub: string, tripId: string): Gsi2Key => ({
    GSI2PK: `TRIPMONTH#${monthOf(dateSeg(lastDay, 'lastDay'))}`,
    GSI2SK: `${seg(entryAtIso, 'entryAt')}#${seg(ownerSub, 'sub')}#${seg(tripId, 'tripId')}`,
  }),
  feedback: (
    status: FeedbackStatus,
    createdAtIso: string,
    category: string,
    ownerSub: string,
    feedbackId: string,
  ): Gsi2Key => ({
    GSI2PK: `FEEDBACK#${status}`,
    GSI2SK: `${seg(createdAtIso, 'createdAt')}#${seg(category, 'category')}#${seg(ownerSub, 'sub')}#${seg(feedbackId, 'feedbackId')}`,
  }),
  /**
   * Unconfirmed import expiry day (AP-30 safety net, next to TTL).
   * @deprecated 007 T002: the IMPEXP# bucket is dropped; expiry is TTL + isExpired.
   */
  importExpiry: (expiryDate: string, importId: string): Gsi2Key => ({
    GSI2PK: `IMPEXP#${dateSeg(expiryDate, 'expiryDate')}`,
    GSI2SK: seg(importId, 'importId'),
  }),
  /**
   * Planned appointment day (FR-077 follow-up job), on visit records with status 'planned'.
   * @deprecated unused since 005 (data-model v1.8): FR-077 reads the appointment series' pending occurrence
   * through GSI1 `AGD#P#`. Nothing writes the `APPT#` bucket.
   */
  appointmentDue: (date: string, ownerSub: string, petId: string, recordId: string): Gsi2Key => ({
    GSI2PK: `APPT#${dateSeg(date)}`,
    GSI2SK: `${seg(ownerSub, 'sub')}#${seg(petId, 'petId')}#${seg(recordId, 'recordId')}`,
  }),
} as const;

// ---------------------------------------------------------------------------
// LSI1 / LSI2: alternative sort keys inside a partition
// ---------------------------------------------------------------------------

export const lsi1 = {
  recordByDate: (recordDate: string, recordId: string): Lsi1Key => ({
    LSI1SK: `REC#${dateSeg(recordDate, 'recordDate')}#${seg(recordId, 'recordId')}`,
  }),
  weightByDate: (date: string, weightId: string): Lsi1Key => ({
    LSI1SK: `WEIGHT#${dateSeg(date)}#${seg(weightId, 'weightId')}`,
  }),
  /** dueLocal 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM'. */
  occurrenceByDue: (dueLocal: string, occ: OccurrenceRef): Lsi1Key => ({
    LSI1SK: `OCC#${seg(dueLocal, 'dueLocal')}#${seg(occ.seriesId, 'seriesId')}#${padSeq(occ.seq)}`,
  }),
  documentByDate: (docDate: string, docId: string): Lsi1Key => ({
    LSI1SK: `DOC#${dateSeg(docDate, 'docDate')}#${seg(docId, 'docId')}`,
  }),
  /** PetDocumentLink (PET#<petId>/PDOC#<docId>): sortDate = Document sortDate (006-C pet list). */
  petDocumentByDate: (sortDate: string, docId: string): Lsi1Key => ({
    LSI1SK: `PDOC#${dateSeg(sortDate, 'sortDate')}#${seg(docId, 'docId')}`,
  }),
  contactByName: (clinicName: string, contactId: string): Lsi1Key => ({
    LSI1SK: `CONTACT#${normaliseName(clinicName)}#${seg(contactId, 'contactId')}`,
  }),
  /** lastDay = returnDate ?? entry date (local, destination zone). */
  tripByLastDay: (lastDay: string, tripId: string): Lsi1Key => ({
    LSI1SK: `TRIP#${dateSeg(lastDay, 'lastDay')}#${seg(tripId, 'tripId')}`,
  }),
  /** Deprecated (009): not written, the "effective at D" lookup reads `RulesCatalog`. */
  rulesEffective: (effectiveFrom: string, publishedAtIso: string): Lsi1Key => ({
    LSI1SK: `PUB#${dateSeg(effectiveFrom, 'effectiveFrom')}#${seg(publishedAtIso, 'publishedAt')}`,
  }),
} as const;

export const lsi2 = {
  recordByCategory: (
    category: HealthRecordCategory,
    recordDate: string,
    recordId: string,
  ): Lsi2Key => ({
    LSI2SK: `REC#${category}#${dateSeg(recordDate, 'recordDate')}#${seg(recordId, 'recordId')}`,
  }),
} as const;

// ---------------------------------------------------------------------------
// Audit table indexes
// ---------------------------------------------------------------------------

export const auditIndexKeys = {
  byActor: (actorId: string, tsIso: string, auditId: string): Gsi1Key => ({
    GSI1PK: `ACTOR#${seg(actorId, 'actorId')}`,
    GSI1SK: `${seg(tsIso, 'ts')}#${seg(auditId, 'auditId')}`,
  }),
  byTarget: (
    targetType: AuditTargetType,
    targetId: string,
    tsIso: string,
    auditId: string,
  ): Gsi2Key => ({
    GSI2PK: `TARGET#${targetType}#${seg(targetId, 'targetId')}`,
    GSI2SK: `${seg(tsIso, 'ts')}#${seg(auditId, 'auditId')}`,
  }),
} as const;

// ---------------------------------------------------------------------------
// TTL helpers (epoch seconds)
// ---------------------------------------------------------------------------

export const TTL_SECONDS = {
  rateLimitGrace: 3_600,
  pendingSignUp: 7 * 86_400,
  lockout: 86_400,
  idempotency: 86_400,
  exportGate: 90_000, // 25 h
  summaryJob: 86_400,
  dataExport: 7 * 86_400,
  sentMarker: 30 * 86_400,
  sentEntry: 30 * 86_400,
  /** Pending NotificationEntry, counted from its `sendAtUtc` (004). */
  pendingEntry: 30 * 86_400,
  unconfirmedImport: 30 * 86_400,
  proposalsAfterConfirm: 30 * 86_400,
  /** 007: META of a draft import (CL-04). */
  importDraft: 86_400,
  /** 007: FILE#, PAGE#, PROP#, RPROP# after `confirmedAt` (CL-27). */
  confirmedImportChildren: 30 * 86_400,
  notification: 396 * 86_400, // 13 months
  /** 011 (CL-30): `document_rejected` notifications created from now on. */
  notificationDocumentRejected: 30 * 86_400,
  aiQuota: 396 * 86_400,
  monthlyActive: 396 * 86_400,
  feedbackAfterResolution: 365 * 86_400,
  aiConfigHistory: 365 * 86_400,
  audit: 365 * 86_400,
  deletionEvidence: 3 * 365 * 86_400,
  pendingEmailChange: 24 * 3_600, // Cognito attribute-verification code validity
  grantAfterEnd: 30 * 86_400, // v1.1
  pushDeviceIdle: 90 * 86_400, // v1.1
  petPhotoUpload: 86_400, // 003
} as const;

/** Alias used by the 007 specification (`ttl.importDraft`, `ttl.confirmedImportChildren`). */
export const ttl = TTL_SECONDS;

export function ttlFrom(from: Date, seconds: number): number {
  return Math.floor(from.getTime() / 1000) + seconds;
}

/** TTL deletion is asynchronous (typically within a few days): readers MUST treat expired items as absent. */
export function isExpired(expiresAt: number | undefined, now: Date): boolean {
  return expiresAt !== undefined && expiresAt <= Math.floor(now.getTime() / 1000);
}

// ---------------------------------------------------------------------------
// Export and purge registry (architecture §12: services/api/src/account/registry.ts builds on this)
// ---------------------------------------------------------------------------

export type DataLocation =
  | 'user-partition' // PK = USER#<sub>
  | 'pet-partition' // PK = PET#<petId>, found through GSI1 'PET#'
  | 'import-partition' // PK = IMPORT#<importId>, found through GSI1 'IMPORT#'
  | 'lookup' // own partition keyed by a hashed identifier, no owner pointer (001)
  | 'user-lookup' // own partition, pointer held by a user-partition item
  | 'grant-received' // PET#<other>/GRANT#<sub>, found through GSI1 'GRANT#'
  | 'global' // no personal data
  | 'retained' // personal identifier kept by design (evidence, audit)
  | 'ttl-only'; // short-lived, removed by TTL within the purge SLA

export interface RegistryEntry {
  location: DataLocation;
  /** Included in the GDPR export (FR-020). */
  exported: boolean;
  /** How the account purge removes it (FR-024). */
  purge: string;
  /** Files stored outside the table that the export copies into the archive (002 data-model.md section 2.11). */
  files?: ExportFileSource;
  /** Attributes copied into the export when only a metadata projection is exported (007 `Import`, CL-33). */
  projection?: readonly string[];
}

/** Export file-source descriptor. 003 (photos) and 006 (vault originals) declare theirs. */
export interface ExportFileSource {
  bucket: 'documents' | 'exports';
  /** Attribute of the item that holds the S3 key. */
  keyAttribute: string;
  /** Path of the file inside the archive (`files/...`). */
  archivePath: (item: Record<string, unknown>) => string;
}

export const DATA_REGISTRY: Record<EntityType, RegistryEntry> = {
  UserProfile: {
    location: 'user-partition',
    exported: true,
    purge: 'Query USER#<sub>, delete last',
  },
  UserCounters: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  UserActivity: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  SignInLockout: {
    location: 'user-partition',
    exported: false,
    purge: 'Query USER#<sub>; unknown-user variant LOCKOUT#<emailHmac>: TTL (24 h), hashed subject',
  },
  ConsentRecord: { location: 'user-partition', exported: true, purge: 'Query USER#<sub>' },
  Document: {
    location: 'user-partition',
    exported: true,
    purge: 'Query USER#<sub> + S3 vault/<sub>/',
    files: {
      bucket: 'documents',
      keyAttribute: 's3Key',
      archivePath: (item) =>
        `files/Document/${String(item.SK).replace(/^DOC#/, '')}/${downloadFileName(
          typeof item.title === 'string' ? item.title : '',
          typeof item.mime === 'string' ? item.mime : '',
        )}`,
    },
  },
  VetContact: { location: 'user-partition', exported: true, purge: 'Query USER#<sub>' },
  TravelPlan: { location: 'user-partition', exported: true, purge: 'Query USER#<sub>' },
  CheckResult: { location: 'user-partition', exported: true, purge: 'Query USER#<sub>' },
  NotificationEntry: {
    location: 'user-partition',
    exported: false,
    purge: 'Query USER#<sub> (cancelled first at deletion)',
  },
  SentMarker: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  Notification: { location: 'user-partition', exported: true, purge: 'Query USER#<sub>' },
  CalendarFilter: { location: 'user-partition', exported: true, purge: 'Query USER#<sub>' },
  AiQuotaUsage: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  MonthlyActive: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  DataExport: {
    location: 'user-partition',
    exported: false,
    purge: 'Query USER#<sub> + S3 exports/<sub>/',
  },
  ExportGate: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  PendingEmailChange: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  LegalNoticeMarker: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  SummaryJob: {
    location: 'user-partition',
    exported: false,
    purge: 'Query USER#<sub> + S3 summaries/<sub>/',
  },
  Feedback: {
    location: 'user-partition',
    exported: true,
    purge: 'Query USER#<sub>',
    // 008 CL-24: no page permission dates, no requestHash, no resolver; importRef narrowed to importId + field.
    projection: [
      'feedbackId',
      'category',
      'text',
      'context',
      'importRef',
      'status',
      'createdAt',
      'resolvedAt',
    ],
  },
  CalendarFeed: {
    location: 'user-partition',
    exported: false,
    purge: 'Query USER#<sub>; delete ICS#<tokenHash> first',
  },
  PushDevice: { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' },
  Pet: {
    location: 'pet-partition',
    exported: true,
    purge: 'GSI1 PET# -> Query PET#<id>, delete META last',
    files: {
      bucket: 'documents',
      keyAttribute: 'photoKey',
      archivePath: (item) => `files/Pet/${String(item.PK).replace(/^PET#/, '')}/photo.webp`,
    },
  },
  PetIdentification: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  Passport: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  WeightEntry: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  PetPhotoUpload: {
    location: 'pet-partition',
    exported: false,
    purge: 'Query PET#<id> (TTL 1 day)',
  },
  HealthRecord: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  ReminderSeries: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  ReminderOccurrence: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  PetDocumentLink: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  RecordDocumentLink: { location: 'pet-partition', exported: true, purge: 'Query PET#<id>' },
  PetTripLink: { location: 'pet-partition', exported: false, purge: 'Query PET#<id>' },
  ShareGrant: {
    location: 'pet-partition',
    exported: true,
    purge: 'Query PET#<id>; notify viewers (FR-026)',
  },
  Import: {
    location: 'import-partition',
    exported: true,
    purge: 'GSI1 IMPORT# -> Query IMPORT#<id>, META last + S3 uploads/<sub>/ and imports/<sub>/',
    projection: [
      'importId',
      'status',
      'createdAt',
      'submittedAt',
      'confirmedAt',
      'target',
      'processor',
      'modelId',
      'pageCount',
      'fileCount',
      'keepOriginals',
    ],
  },
  ImportFile: { location: 'import-partition', exported: false, purge: 'Query IMPORT#<id>' },
  ImportPageResult: { location: 'import-partition', exported: false, purge: 'Query IMPORT#<id>' },
  ExtractionProposal: { location: 'import-partition', exported: false, purge: 'Query IMPORT#<id>' },
  ReminderProposal: { location: 'import-partition', exported: false, purge: 'Query IMPORT#<id>' },
  CalendarFeedLookup: {
    location: 'user-lookup',
    exported: false,
    purge: 'DeleteItem from CalendarFeed.tokenHash',
  },
  ShareInvite: {
    location: 'user-lookup',
    exported: false,
    purge: 'DeleteItem from ShareGrant.inviteTokenHash (TTL as backstop)',
  },
  RulesCatalog: { location: 'global', exported: false, purge: 'none' },
  RulesVersion: { location: 'global', exported: false, purge: 'none' },
  RulesVerificationState: { location: 'global', exported: false, purge: 'none' },
  RulesVerification: {
    location: 'global',
    exported: false,
    purge: 'none (staff identifier, audit-grade)',
  },
  ReferenceCase: { location: 'global', exported: false, purge: 'none' },
  ReferenceCaseRun: { location: 'global', exported: false, purge: 'none' },
  AiConfig: { location: 'global', exported: false, purge: 'none' },
  AiConfigHistory: { location: 'global', exported: false, purge: 'none (TTL 1 year)' },
  AppConfig: { location: 'global', exported: false, purge: 'none' },
  AiSpend: { location: 'global', exported: false, purge: 'none' },
  MetricAggregate: { location: 'global', exported: false, purge: 'none (no personal data)' },
  SweepWatermark: { location: 'global', exported: false, purge: 'none' },
  JobWatermark: { location: 'global', exported: false, purge: 'none' },
  RateLimitWindow: {
    location: 'ttl-only',
    exported: false,
    purge: 'TTL (window + 1 h), hashed subject',
  },
  PendingSignUp: {
    location: 'lookup',
    exported: false,
    purge: 'TTL (7 d), deleted at confirmation',
  },
  EmailCapFlag: {
    location: 'global',
    exported: false,
    purge: 'TTL (next 09:00 UTC), no personal data',
  },
  DeletionEvidence: {
    location: 'retained',
    exported: false,
    purge: 'kept 3 years by design (FR-027), TTL',
  },
  IdempotencyRecord: { location: 'ttl-only', exported: false, purge: 'TTL 24 h' },
  AuditEntry: {
    location: 'retained',
    exported: false,
    purge: 'kept 1 year by design (FR-194, NFR-014), TTL',
  },
};
