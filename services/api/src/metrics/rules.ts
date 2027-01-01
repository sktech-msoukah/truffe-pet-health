// Metrics aggregator rules (011 CL-11, CL-13, data-model 011 section 3, 4; T003 F-01 to F-09, F-13) [US-070] [FR-206] [NFR-021].
// Pure: one DynamoDB stream record becomes counter increments and marker requests. Nothing here reads or writes.
// The stream filter cannot compare images, so the allow-lists of data-model section 4 are decided here.
// Invariant (NFR-021): a key is built from a catalogue name and a closed-enum dimension only, never from an id or a text.
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import {
  METRIC_CATALOGUE,
  METRIC_OUTCOMES,
  METRIC_SPECIES,
  METRIC_SUPPRESSION_REASONS,
  importSecondsBucket,
  isMetricName,
  isValidMetricDimension,
} from '@truffe-pet-health/shared/metrics/catalogue';
import { keys, type PrimaryKey } from '@truffe-pet-health/shared/model/keys';
import { canonicalJson } from '@truffe-pet-health/shared/rules/version';
import type { DynamoDBRecord } from 'aws-lambda';

type Image = Record<string, unknown>;

/** A counter change: `month` is the partition month of a `month` scope metric, `undefined` for a stock. */
export interface Increment {
  name: string;
  dim: string;
  month?: string;
  delta: number;
}

/** A conditional marker of data-model 2.2, executed by `markers.ts` before its counters. */
export type MarkerRequest =
  | { marker: 'verified'; sub: string; createdAt: string; eventMonth: string }
  | { marker: 'firstPet'; sub: string; eventAt: string }
  | { marker: 'firstTrip'; sub: string; eventAt: string }
  | { marker: 'retained30'; sub: string; lastSignInAt: string }
  | { marker: 'importMonth'; sub: string; month: string };

export interface RecordEffect {
  increments: Increment[];
  markers: MarkerRequest[];
  /** `name#dim` of every increment refused by the catalogue (logged `MetricUnknown`, never written). */
  unknown: string[];
}

export interface RuleContext {
  /** ISO instant of `METRICS#META/COLLECTION` (or "now" before the first write): pre-collection items never decrement (F-13). */
  collectedFrom: string;
}

const DAY_MS = 86_400_000;
const MONTH_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const SUB_RE = /^USER#([A-Za-z0-9._:-]+)$/;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Set)
    ? (v as Record<string, unknown>)
    : undefined;

export const imageOf = (
  record: DynamoDBRecord,
  which: 'NewImage' | 'OldImage',
): Image | undefined => {
  const raw = record.dynamodb?.[which];
  return raw === undefined ? undefined : unmarshall(raw as Record<string, AttributeValue>);
};

const subOf = (img: Image | undefined): string | undefined => {
  const pk = str(img?.PK);
  return pk === undefined ? undefined : SUB_RE.exec(pk)?.[1];
};

const isoMs = (iso: string | undefined): number | undefined => {
  if (iso === undefined) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
};

/** UTC `yyyy-mm` of an ISO instant or date, when well formed. */
export const monthOf = (iso: string | undefined): string | undefined => {
  const m = iso?.slice(0, 7);
  return m !== undefined && MONTH_RE.test(m) ? m : undefined;
};

/** The instant of a stream record: `ApproximateCreationDateTime` (epoch seconds), else `fallback`. */
export const eventInstant = (record: DynamoDBRecord, fallback: Date): string => {
  const secs = record.dynamodb?.ApproximateCreationDateTime;
  const d = typeof secs === 'number' ? new Date(secs * 1000) : fallback;
  return Number.isNaN(d.getTime()) ? fallback.toISOString() : d.toISOString();
};

/** Key of an increment, or `undefined` when the catalogue refuses the name, the dimension or the scope. */
export function incrementKey(inc: Increment): PrimaryKey | undefined {
  if (!isMetricName(inc.name) || !isValidMetricDimension(inc.name, inc.dim)) return undefined;
  const def = METRIC_CATALOGUE[inc.name];
  if (def.scope === 'stock')
    return inc.month === undefined ? keys.metricStock(inc.name, inc.dim) : undefined;
  if (inc.month === undefined || !MONTH_RE.test(inc.month)) return undefined;
  return keys.metric(inc.month, inc.name, inc.dim);
}

const norm = (v: unknown): unknown => (v instanceof Set ? [...(v as Set<unknown>)].sort() : v);
const same = (a: unknown, b: unknown): boolean =>
  canonicalJson(norm(a) ?? null) === canonicalJson(norm(b) ?? null);

const TRIP_USER_FIELDS = [
  'name',
  'petIds',
  'origin',
  'destination',
  'directFromOrigin',
  'entryDate',
  'entryTime',
  'entryZone',
  'returnDate',
  'defaultReminder',
] as const;

const toStrings = (v: unknown): string[] | undefined => {
  const arr = v instanceof Set ? [...(v as Set<unknown>)] : Array.isArray(v) ? v : undefined;
  return arr?.every((x) => typeof x === 'string') ? arr : undefined;
};

/** F-08: a user edit grew `version` and changed a user field, unless the only change is `petIds` shrinking (pet purge). */
export function isTripUserEdit(prev: Image, next: Image): boolean {
  const before = typeof prev.version === 'number' ? prev.version : 0;
  const after = typeof next.version === 'number' ? next.version : 0;
  if (after <= before) return false;
  const changed = TRIP_USER_FIELDS.filter((f) => !same(prev[f], next[f]));
  if (changed.length === 0) return false;
  if (changed.length === 1 && changed[0] === 'petIds') {
    const oldIds = toStrings(prev.petIds);
    const newIds = toStrings(next.petIds);
    if (oldIds !== undefined && newIds !== undefined) {
      const old = new Set(oldIds);
      if (newIds.length < oldIds.length && newIds.every((id) => old.has(id))) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------

const empty = (): RecordEffect => ({ increments: [], markers: [], unknown: [] });

/**
 * The effect of one stream record. `eventAt` is the ISO instant of the record (`eventInstant`).
 * Returns an empty effect for a record outside the allow-lists; never throws on a well-formed record.
 */
export function effectOf(record: DynamoDBRecord, eventAt: string, ctx: RuleContext): RecordEffect {
  const out = empty();
  const name = record.eventName;
  if (name === undefined) return out;
  // TTL and service removals (and any service write) never count (010 rule, F-02).
  if ((record.userIdentity as { type?: unknown } | undefined)?.type === 'Service') return out;
  if (name === 'REMOVE' && record.userIdentity !== undefined) return out;

  const prev = imageOf(record, 'OldImage');
  const next = imageOf(record, 'NewImage');
  const current = name === 'REMOVE' ? prev : next;
  const entity = str(current?.entityType);
  if (entity === undefined) return out;
  const month = monthOf(eventAt);
  if (month === undefined) return out;

  const add = (metric: string, dim: string, delta: number, at?: string): void => {
    const inc: Increment = {
      name: metric,
      dim,
      delta,
      ...(at === 'stock' ? {} : { month: at ?? month }),
    };
    if (incrementKey(inc) === undefined) out.unknown.push(`${metric}#${dim}`);
    else out.increments.push(inc);
  };

  switch (entity) {
    case 'UserProfile':
      return userProfile(name, prev, next, ctx, month, add, out);
    case 'UserActivity':
      return userActivity(name, prev, next, month, add, out);
    case 'Pet':
      return pet(name, prev, next, ctx, eventAt, add, out);
    case 'Import':
      return importRules(name, prev, next, month, add, out);
    case 'ExtractionProposal':
      return proposal(name, prev, next, add, out);
    case 'NotificationEntry':
      return notificationEntry(name, prev, next, add, out);
    case 'SentMarker':
      if (name === 'MODIFY' && prev?.state !== 'sent' && next?.state === 'sent')
        add('emailsSent', '_', 1);
      return out;
    case 'DataExport':
      if (name === 'INSERT') add('exportRequests', '_', 1);
      return out;
    case 'DeletionEvidence':
      if (name === 'INSERT') add('deletionRequests', '_', 1);
      return out;
    case 'HealthRecord': {
      // Real shape (records/create.ts `importOriginAttributes`): `origin` is the string 'ai-import' | 'manual',
      // `confirmedBy` is a top-level attribute.
      if (
        name === 'INSERT' &&
        next?.origin === 'ai-import' &&
        str(next.confirmedBy) === undefined
      ) {
        add('g7Unconfirmed', '_', 1);
      }
      return out;
    }
    case 'TravelPlan':
      return travelPlan(name, prev, next, eventAt, add, out);
    case 'ReminderOccurrence':
      return occurrence(name, prev, next, add, out);
    default:
      return out;
  }
}

type Add = (metric: string, dim: string, delta: number, at?: string) => void;

function userProfile(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  ctx: RuleContext,
  month: string,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  if (name === 'INSERT') {
    const sub = subOf(next);
    const createdAt = str(next?.createdAt);
    // The counters follow the marker (idempotent on a redelivery): see `markers.ts`, `verifiedCounters`.
    if (sub !== undefined && createdAt !== undefined) {
      out.markers.push({ marker: 'verified', sub, createdAt, eventMonth: month });
    }
  } else if (name === 'REMOVE') {
    const createdAt = str(prev?.createdAt);
    if (createdAt !== undefined && createdAt >= ctx.collectedFrom)
      add('verifiedUsers', '_', -1, 'stock');
  } else if (name === 'MODIFY') {
    const at = str(next?.emailSuppressedAt);
    if (at !== undefined && at !== str(prev?.emailSuppressedAt)) {
      const reason = str(next?.emailSuppressedReason) ?? '';
      if ((METRIC_SUPPRESSION_REASONS as readonly string[]).includes(reason)) {
        add('emailSuppressed', reason, 1);
      } else out.unknown.push(`emailSuppressed#${reason === '' ? '_' : 'invalid'}`);
    }
  }
  return out;
}

function userActivity(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  month: string,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  if (name === 'REMOVE') return out;
  const last = str(next?.lastSignInAt);
  if (last === undefined) return out;
  const before = str(prev?.lastSignInAt);
  if (name === 'MODIFY' && before === last) return out;
  const sub = subOf(next);
  if (sub === undefined) return out;
  // F-01: once per user and month, `lastSignInAt` only moves forward.
  if (name === 'INSERT' || monthOf(before) !== monthOf(last)) add('mau', '_', 1, month);
  out.markers.push({ marker: 'retained30', sub, lastSignInAt: last });
  return out;
}

function pet(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  ctx: RuleContext,
  eventAt: string,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  if (name === 'INSERT') {
    const species = str(next?.species) ?? '';
    if (!(METRIC_SPECIES as readonly string[]).includes(species)) {
      out.unknown.push('petsCreated#invalid');
    } else {
      add('petsCreated', species, 1);
      add('pets', species, 1, 'stock');
    }
    const owner = str(next?.ownerId);
    if (owner !== undefined) out.markers.push({ marker: 'firstPet', sub: owner, eventAt });
  } else if (name === 'REMOVE') {
    const species = str(prev?.species) ?? '';
    const createdAt = str(prev?.createdAt);
    if (
      (METRIC_SPECIES as readonly string[]).includes(species) &&
      createdAt !== undefined &&
      createdAt >= ctx.collectedFrom
    ) {
      add('pets', species, -1, 'stock');
    }
  }
  return out;
}

function importRules(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  month: string,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  if (name !== 'MODIFY' || prev === undefined || next === undefined) return out;
  if (str(prev.submittedAt) === undefined && str(next.submittedAt) !== undefined) {
    add('importsSubmitted', '_', 1);
  }
  if (str(prev.readyAt) === undefined && str(next.readyAt) !== undefined) {
    add('importsReady', '_', 1);
    const submitted = isoMs(str(next.submittedAt));
    const triggered = isoMs(str(next.triggeredAt));
    const ready = isoMs(str(next.readyAt));
    if (
      submitted !== undefined &&
      triggered !== undefined &&
      ready !== undefined &&
      triggered - submitted <= 600_000
    ) {
      add('importSeconds', importSecondsBucket(Math.max(0, (ready - submitted) / 1000)), 1);
    }
  }
  if (prev.status !== next.status) {
    if (next.status === 'failed') add('importsFailed', '_', 1);
    if (next.status === 'confirmed' && prev.status === 'confirming') {
      add('importsConfirmed', '_', 1);
      const owner = str(next.ownerId);
      if (owner !== undefined) out.markers.push({ marker: 'importMonth', sub: owner, month });
    }
  }
  return out;
}

function proposal(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  if (name !== 'MODIFY' || next === undefined) return out;
  if (prev?.confirmState === 'done' || next.confirmState !== 'done') return out;
  if (next.decision !== 'accepted' || str(next.skippedReason) !== undefined) return out;
  const fields = rec(next.fields) ?? {};
  const found = Object.entries(fields)
    .filter(([, f]) => rec(f)?.status === 'found')
    .map(([k]) => k);
  const foundSet = new Set(found);
  const edited = Object.keys(rec(next.edited) ?? {}).filter((k) => foundSet.has(k)).length;
  if (found.length > 0) add('fieldsFound', '_', found.length);
  if (edited > 0) add('fieldsEdited', '_', edited);
  return out;
}

function notificationEntry(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  if (name !== 'MODIFY' || prev?.status !== 'pending' || next?.status !== 'sent') return out;
  if (next.kind !== 'reminder') return out;
  const outcomes = rec(next.outcomes) ?? {};
  for (const channel of METRIC_OUTCOMES) {
    if (outcomes[channel] === 'sent') add('remindersSent', channel, 1);
  }
  return out;
}

function travelPlan(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  eventAt: string,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  if (next === undefined) return out;
  if (name === 'INSERT') {
    add('travelChecks', 'trip', 1);
    const owner = str(next.ownerId);
    // Same guard as CL-27c: the owner attribute must match the partition.
    if (owner !== undefined && owner === subOf(next)) {
      out.markers.push({ marker: 'firstTrip', sub: owner, eventAt });
    }
  } else if (name === 'MODIFY' && prev !== undefined && isTripUserEdit(prev, next)) {
    add('travelChecks', 'trip', 1);
  }
  return out;
}

const dayDiff = (later: string, earlier: string): number | undefined => {
  const a = isoMs(later.slice(0, 10));
  const b = isoMs(earlier.slice(0, 10));
  return a === undefined || b === undefined ? undefined : Math.round((a - b) / DAY_MS);
};

const resolvedOn = (img: Image): string | undefined =>
  str(img.completedOn) ?? str(img.closedAt)?.slice(0, 10);

function occurrence(
  name: string,
  prev: Image | undefined,
  next: Image | undefined,
  add: Add,
  out: RecordEffect,
): RecordEffect {
  const closed = (s: unknown): boolean => s === 'done' || s === 'skipped';
  const resolved7 = (img: Image, dueMonth: string): void => {
    const due = str(img.dueDate);
    const on = resolvedOn(img);
    if (due === undefined || on === undefined) return;
    const diff = dayDiff(on, due);
    if (diff !== undefined && diff <= 7) add('g4Resolved7', dueMonth, 1, dueMonth);
  };
  if (name === 'INSERT' && next !== undefined) {
    const dueMonth = monthOf(str(next.dueDate));
    if (dueMonth === undefined || !(next.state === 'pending' || closed(next.state))) return out;
    add('g4Due', dueMonth, 1, dueMonth);
    if (closed(next.state)) resolved7(next, dueMonth);
  } else if (
    name === 'MODIFY' &&
    prev !== undefined &&
    next !== undefined &&
    prev.state === 'pending'
  ) {
    const oldMonth = monthOf(str(prev.dueDate));
    const newMonth = monthOf(str(next.dueDate));
    if (next.state === 'cancelled') {
      if (oldMonth !== undefined) add('g4Due', oldMonth, -1, oldMonth);
    } else if (next.state === 'pending') {
      if (oldMonth !== undefined && newMonth !== undefined && oldMonth !== newMonth) {
        add('g4Due', oldMonth, -1, oldMonth);
        add('g4Due', newMonth, 1, newMonth);
      }
    } else if (closed(next.state) && oldMonth !== undefined) {
      resolved7(next, monthOf(str(next.dueDate)) ?? oldMonth);
    }
  } else if (name === 'REMOVE' && prev?.state === 'pending') {
    const dueMonth = monthOf(str(prev.dueDate));
    if (dueMonth !== undefined) add('g4Due', dueMonth, -1, dueMonth);
  }
  return out;
}
