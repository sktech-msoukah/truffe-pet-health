// Trip reminders (spec 010 CL-20, CL-21, D10; data-model 010 section 2.4, AP-80, T002 F-12) [US-056] [FR-171] [FR-172]
// [NFR-034]. Everything is a 004 series created with `createSeries` (deterministic Idempotency-Keys, so a retry or
// "create all" never duplicates) and cancelled with the 004 `cancelSeriesByKey` (petId-keyed; never the GSI1 `cancelSeries`, T032). No series code lives here.
//   Default reminder (kind `trip`): `planDefaultReminder` (pure) gives the `defaultReminder` field to put in the trip
//     create transaction and the `createSeries` input; `createDefaultReminder` runs it after the commit (also on a
//     create replay, F-12). `resolveDefaultReminderUpdate` + `applyDefaultReminderChange` re-anchor on update: only an
//     unchanged pending series (version 1, active) is moved or cancelled, a deleted one is never recreated.
//   Deadline reminders (kind `trip_deadline`): `deriveProposals` from the latest stored result, `withCreatedFlags`
//     (AP-80 BatchGetItem), `createDeadlineReminders`.
// Logs carry ids, codes and counts only (CL-29): never a trip, pet or destination name.
import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { IntlMessageFormat } from 'intl-messageformat';
import { DateTime } from 'luxon';
import type { DeadlineProposal, TripReminderRef } from '@truffe-pet-health/shared/api/travel';
import type { SupportedLang } from '@truffe-pet-health/shared/i18n';
import enTravel from '@truffe-pet-health/shared/i18n/en/travel.json';
import frTravel from '@truffe-pet-health/shared/i18n/fr/travel.json';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { REMINDER_FIELD_LIMITS } from '@truffe-pet-health/shared/reminders/limits';
import { addDays, todayInZone } from '@truffe-pet-health/shared/time/zone';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { logger } from '../platform/logger.ts';
import {
  cancelSeriesByKey,
  createSeries,
  getSeriesItem,
  querySeriesOfPet,
  type CreateSeriesInput,
  type CreateSeriesResult,
} from '../reminders/series.ts';
import { toZInstant } from './facts.ts';
import type { TravelProfile } from './profile.ts';
import type { StoredResultRecord } from './view.ts';

type Item = Record<string, unknown>;

const TRAVEL = { en: enTravel, fr: frTravel } as const;

/** Lead days of the default trip reminder (CL-20), before the filter on future send dates. */
export const DEFAULT_TRIP_LEADS: readonly number[] = [30, 7];
/** Lead days of a deadline reminder by proposal kind (data-model 2.4), before the future filter. */
export const PROPOSAL_LEADS: Readonly<Record<DeadlineProposal['kind'], readonly number[]>> = {
  ech_window_opens: [0],
  ech_window_closes_soon: [0],
  vaccinate_by: [7, 0],
  passport_before: [30, 7],
};
/** "N hours before the window closes" (US-056) expressed as one day, in milliseconds. */
const CLOSES_SOON_MS = 86_400_000;
/** The proposal id keeps this many Crockford characters of the digest (CL-21). */
const PROPOSAL_ID_LENGTH = 16;
const PROPOSAL_ID_SCOPE = 'trip-proposal';
const ID_BATCH = 100;

// ---------------------------------------------------------------------------
// Keys and titles
// ---------------------------------------------------------------------------

export const defaultReminderKey = (tripId: string, entryDate: string): string =>
  `trip#${tripId}#default#${entryDate}`;
export const deadlineReminderKey = (tripId: string, proposalId: string): string =>
  `trip#${tripId}#${proposalId}`;
export const defaultReminderSeriesId = (sub: string, tripId: string, entryDate: string): string =>
  idFromKey(sub, 'reminder', defaultReminderKey(tripId, entryDate));
export const deadlineSeriesId = (sub: string, tripId: string, proposalId: string): string =>
  idFromKey(sub, 'reminder', deadlineReminderKey(tripId, proposalId));

/** `YYYY-MM-DD` to `DD/MM/YYYY` (the product's date format, FR and EN). */
const displayDate = (date: string): string => date.split('-').reverse().join('/');

const clip = (text: string): string =>
  [...text].slice(0, REMINDER_FIELD_LIMITS.titleMax).join('').trim();

const format = (lang: SupportedLang, message: string, params: Record<string, string>): string =>
  clip(String(new IntlMessageFormat(message, lang).format(params)));

/** Destination name in the owner's language; the code itself when the runtime has no name for it. */
export function destinationName(code: string, lang: SupportedLang): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export const tripTitle = (lang: SupportedLang, destination: string, entryDate: string): string =>
  format(lang, TRAVEL[lang].reminders.tripTitle, {
    destination: destinationName(destination, lang),
    entryDate: displayDate(entryDate),
  });

// ---------------------------------------------------------------------------
// Owner planning (zone, language)
// ---------------------------------------------------------------------------

/** Zone and language of the owner: `readTravelProfile` (`profile.ts`, one SC GetItem). */
export type OwnerPlanning = TravelProfile;

/** Entry date, and time when the trip has one, in the **owner's** zone (CL-20). */
export function ownerEntry(
  entryAtUtc: string,
  entryTime: string | null | undefined,
  timeZone: string,
): { date: string; time?: string } {
  const local = DateTime.fromISO(entryAtUtc, { zone: 'utc' }).setZone(timeZone);
  const date = local.toFormat('yyyy-MM-dd');
  return entryTime === null || entryTime === undefined
    ? { date }
    : { date, time: local.toFormat('HH:mm') };
}

/** Leads whose send date (`due - lead`) is today or later in the owner's zone. */
export const futureLeads = (leads: readonly number[], dueDate: string, today: string): number[] =>
  leads.filter((lead) => addDays(dueDate, -lead) >= today);

// ---------------------------------------------------------------------------
// Default reminder (CL-20)
// ---------------------------------------------------------------------------

/** The `TRIP#.defaultReminder` attribute. `deleted: true` is written by the trip view / update (never recreated). */
export interface DefaultReminderField {
  petId: string;
  seriesId: string;
  entryDate: string;
  deleted?: true;
}

export interface TripReminderSource {
  tripId: string;
  destination: string;
  entryDate: string;
  entryTime?: string | null;
  entryAtUtc: string;
  petIds: readonly string[];
  /** The stored attribute (update only). */
  defaultReminder?: DefaultReminderField | undefined;
}

export interface ReminderPet {
  petId: string;
  status: 'active' | 'archived';
  name?: string;
}

export interface DefaultReminderPlan {
  /** Goes into the trip create / update transaction (data-model F-12). */
  field: DefaultReminderField;
  /** The 004 `createSeries` input; run it with `createDefaultReminder` after the commit. */
  input: CreateSeriesInput;
}

/** The first active pet of the trip, in the user's order (CL-20); `undefined` when none is active. */
export const anchorPetOf = (
  petIds: readonly string[],
  pets: readonly ReminderPet[],
): string | undefined => petIds.find((id) => pets.find((p) => p.petId === id)?.status === 'active');

/**
 * Pure. The default series of a trip, or `undefined` when no lead has a send date today or later, or no pet of the trip
 * is active (CL-20). `pets` are the trip's pets (any order).
 */
export function planDefaultReminder(args: {
  sub: string;
  trip: TripReminderSource;
  pets: readonly ReminderPet[];
  owner: OwnerPlanning;
  now: Date;
  correlationId?: string | undefined;
}): DefaultReminderPlan | undefined {
  const { sub, trip, pets, owner, now } = args;
  const anchor = anchorPetOf(trip.petIds, pets);
  if (anchor === undefined) return undefined;
  const entry = ownerEntry(trip.entryAtUtc, trip.entryTime, owner.timeZone);
  const leadDays = futureLeads(DEFAULT_TRIP_LEADS, entry.date, todayInZone(owner.timeZone, now));
  if (leadDays.length === 0) return undefined;
  const key = defaultReminderKey(trip.tripId, entry.date);
  return {
    field: {
      petId: anchor,
      seriesId: idFromKey(sub, 'reminder', key),
      entryDate: entry.date,
    },
    input: {
      sub,
      idempotencyKey: key,
      kind: 'trip',
      sourceTripId: trip.tripId,
      now,
      ...(args.correlationId === undefined ? {} : { correlationId: args.correlationId }),
      body: {
        petId: anchor,
        title: tripTitle(owner.lang, trip.destination, entry.date),
        category: 'travel',
        dueDate: entry.date,
        ...(entry.time === undefined ? {} : { dueTime: entry.time }),
        recurrence: { type: 'none' },
        repeatFrom: 'completion',
        leadDays: leadDays as CreateSeriesInput['body']['leadDays'],
        channels: ['inapp', 'email'],
      },
    },
  };
}

/** Creates the planned series (idempotent by key: also run it again on a create replay, F-12). */
export function createDefaultReminder(plan: DefaultReminderPlan): Promise<CreateSeriesResult> {
  return createSeries(plan.input);
}

export interface DefaultReminderChange {
  /** The attribute after the update: `undefined` = REMOVE. */
  field: DefaultReminderField | undefined;
  /** False when `field` equals the stored attribute (no write needed). */
  changed: boolean;
  /** An unchanged pending series to cancel (004 `cancelSeriesByKey`) after the commit. */
  cancel?: { petId: string; seriesId: string };
  /** The series to create after the commit. */
  create?: DefaultReminderPlan;
}

const sameField = (a: DefaultReminderField | undefined, b: DefaultReminderField | undefined) =>
  a?.petId === b?.petId &&
  a?.seriesId === b?.seriesId &&
  a?.entryDate === b?.entryDate &&
  (a?.deleted ?? false) === (b?.deleted ?? false);

const userCancelled = (series: Item): boolean =>
  series.state === 'cancelled' && series.cancelReason !== 'pet_inactive';

/**
 * What a trip update does to the default reminder (CL-20), for the trip as it will be after the update (`trip`).
 * Moved or cancelled only when the series is unchanged (`version` 1, active) and the entry date moved or its anchor
 * pet left the trip or became inactive. A series the user deleted or cancelled is never recreated. One strongly
 * consistent read of the old series.
 */
export async function resolveDefaultReminderUpdate(args: {
  sub: string;
  trip: TripReminderSource;
  pets: readonly ReminderPet[];
  owner: OwnerPlanning;
  now: Date;
  correlationId?: string | undefined;
}): Promise<DefaultReminderChange> {
  const { trip } = args;
  const old = trip.defaultReminder;
  const fresh = (): DefaultReminderChange => {
    const create = planDefaultReminder(args);
    return {
      field: create?.field,
      changed: !sameField(create?.field, old),
      ...(create === undefined ? {} : { create }),
    };
  };
  if (old === undefined) return fresh();
  const keep: DefaultReminderChange = { field: old, changed: false };
  if (old.deleted === true) return keep;

  const series = await getSeriesItem(old.petId, old.seriesId);
  if (series === undefined || userCancelled(series)) {
    return { field: { ...old, deleted: true }, changed: true };
  }
  const entry = ownerEntry(trip.entryAtUtc, trip.entryTime, args.owner.timeZone);
  const anchorActive =
    trip.petIds.includes(old.petId) &&
    args.pets.find((p) => p.petId === old.petId)?.status === 'active';
  const moved = old.entryDate !== entry.date;
  if (series.state === 'cancelled') return fresh(); // pet_inactive: re-anchor on this save
  if (anchorActive && !moved) return keep;
  const unchanged = series.state === 'active' && Number(series.version) === 1;
  if (!unchanged) return keep; // the user's edit stays as set; the view flags `matchesEntry: false`
  const next = fresh();
  return { ...next, cancel: { petId: old.petId, seriesId: old.seriesId } };
}

/** Runs the 004 side of a change after the trip transaction: cancel, then create. Both are idempotent. */
export async function applyDefaultReminderChange(
  sub: string,
  change: DefaultReminderChange,
  _correlationId?: string,
): Promise<void> {
  if (change.cancel !== undefined) {
    // By key (petId + seriesId): no GSI1 and no BatchGetItem, so `api-travel` needs no extra grant. A gone series is a no-op.
    await cancelSeriesByKey({ sub, ...change.cancel });
  }
  if (change.create !== undefined) await createDefaultReminder(change.create);
}

/**
 * CR3-01 (CL-21 amended): after a trip update removed pets, cancels each removed pet's ACTIVE `trip_deadline` series of
 * this trip (by key, like the default series). Best effort: a failure is logged (code only) and never thrown; the sender
 * skips such an occurrence anyway (`PET_NOT_IN_TRIP`).
 */
export async function cancelRemovedPetsDeadlineSeries(args: {
  sub: string;
  tripId: string;
  removedPetIds: readonly string[];
  correlationId?: string | undefined;
}): Promise<void> {
  for (const petId of args.removedPetIds) {
    try {
      const mine = (await querySeriesOfPet(petId)).filter(
        (s) =>
          s.kind === 'trip_deadline' &&
          s.state === 'active' &&
          s.ownerId === args.sub &&
          s.sourceTripId === args.tripId,
      );
      for (const s of mine) {
        await cancelSeriesByKey({
          sub: args.sub,
          petId,
          seriesId: String(s.SK).slice('RSER#'.length),
        });
      }
    } catch (err) {
      logger.warn('TripDeadlineSeriesCancelFailed', {
        event: 'TripDeadlineSeriesCancelFailed',
        correlationId: args.correlationId,
        errorName: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}

export interface DefaultReminderView {
  seriesId: string;
  petId: string;
  matchesEntry: boolean;
  deleted: boolean;
}

/** The trip view's `defaultReminder` (CL-20): `deleted` when the series is gone or cancelled by the user. */
export async function defaultReminderView(
  trip: TripReminderSource,
  timeZone: string,
): Promise<DefaultReminderView | undefined> {
  const field = trip.defaultReminder;
  if (field === undefined) return undefined;
  const series =
    field.deleted === true ? undefined : await getSeriesItem(field.petId, field.seriesId);
  const deleted = field.deleted === true || series === undefined || userCancelled(series);
  const entry = ownerEntry(trip.entryAtUtc, trip.entryTime, timeZone);
  const matchesEntry = !deleted && field.entryDate === entry.date;
  return { seriesId: field.seriesId, petId: field.petId, matchesEntry, deleted };
}

// ---------------------------------------------------------------------------
// Deadline proposals (CL-21, AP-80)
// ---------------------------------------------------------------------------

export const proposalIdOf = (
  sub: string,
  tripId: string,
  petId: string,
  kind: string,
  atOrDate: string,
): string =>
  idFromKey(sub, PROPOSAL_ID_SCOPE, `${tripId}|${petId}|${kind}|${atOrDate}`).slice(
    0,
    PROPOSAL_ID_LENGTH,
  );

/**
 * Pure. The proposals of the latest result: per pet, window opening and "closing soon", `vaccinate_by`,
 * `passport_before` (due the day before the cut-off). Only those due today or later with at least one future lead
 * (the leads are filtered like the default reminder). `created` is false here: see `withCreatedFlags`.
 */
export function deriveProposals(args: {
  sub: string;
  trip: Pick<TripReminderSource, 'tripId' | 'destination'>;
  result: Pick<StoredResultRecord, 'pets'>;
  pets: readonly ReminderPet[];
  owner: OwnerPlanning;
  now: Date;
}): DeadlineProposal[] {
  const { sub, trip, result, owner } = args;
  const today = todayInZone(owner.timeZone, args.now);
  const destination = destinationName(trip.destination, owner.lang);
  const proposals: DeadlineProposal[] = [];

  const push = (
    petId: string,
    kind: DeadlineProposal['kind'],
    atOrDate: string,
    due: { date: string; time: string | null; at?: string },
  ): void => {
    if (due.date < today) return;
    const leadDays = futureLeads(PROPOSAL_LEADS[kind], due.date, today);
    if (leadDays.length === 0) return;
    const pet = args.pets.find((p) => p.petId === petId);
    proposals.push({
      proposalId: proposalIdOf(sub, trip.tripId, petId, kind, atOrDate),
      kind,
      petId,
      title: format(owner.lang, TRAVEL[owner.lang].reminders.proposal[kind], {
        pet: pet?.name ?? '',
        destination,
      }),
      dueDate: due.date,
      dueTime: due.time,
      ...(due.at === undefined ? {} : { at: due.at }),
      leadDays,
      created: false,
    });
  };

  const atDue = (ms: number): { date: string; time: string; at: string } => {
    const local = DateTime.fromMillis(ms, { zone: owner.timeZone });
    return {
      date: local.toFormat('yyyy-MM-dd'),
      time: local.toFormat('HH:mm'),
      at: toZInstant(ms),
    };
  };

  for (const petResult of result.pets) {
    // SC-m1: only an item that is not passed offers a deadline reminder (FR-171: action deadlines).
    const deadlines = petResult.items
      .filter((item) => item.status !== 'pass' && item.status !== 'not_required')
      .flatMap((item) => item.deadlines);
    const start = deadlines.find((d) => d.kind === 'window_start' && d.at !== undefined)?.at;
    const end = deadlines.find((d) => d.kind === 'window_end' && d.at !== undefined)?.at;
    if (start !== undefined) {
      push(petResult.petId, 'ech_window_opens', start, atDue(Date.parse(start)));
    }
    if (end !== undefined) {
      const closesSoon = Date.parse(end) - CLOSES_SOON_MS;
      if (start === undefined || closesSoon >= Date.parse(start)) {
        push(petResult.petId, 'ech_window_closes_soon', end, atDue(closesSoon));
      }
    }
    for (const d of deadlines) {
      if (d.date === undefined) continue;
      if (d.kind === 'vaccinate_by') {
        push(petResult.petId, 'vaccinate_by', d.date, { date: d.date, time: null });
      } else if (d.kind === 'passport_before') {
        push(petResult.petId, 'passport_before', d.date, {
          date: addDays(d.date, -1),
          time: null,
        });
      }
    }
  }
  return proposals;
}

/** AP-80 second half: `BatchGetItem PET#<petId>/RSER#<seriesId>` per proposal (SC); `created` = exists and active. */
export async function withCreatedFlags(
  sub: string,
  tripId: string,
  proposals: readonly DeadlineProposal[],
): Promise<DeadlineProposal[]> {
  if (proposals.length === 0) return [];
  const table = mainTableName();
  const wanted = proposals.map((p) => ({
    proposal: p,
    seriesId: deadlineSeriesId(sub, tripId, p.proposalId),
  }));
  const found = new Map<string, Item>();
  for (let i = 0; i < wanted.length; i += ID_BATCH) {
    let pending: Item[] = wanted
      .slice(i, i + ID_BATCH)
      .map(({ proposal, seriesId }) => ({ ...keys.reminderSeries(proposal.petId, seriesId) }));
    for (let attempt = 0; pending.length > 0 && attempt < 3; attempt += 1) {
      const out = await getDocClient().send(
        new BatchGetCommand({ RequestItems: { [table]: { Keys: pending, ConsistentRead: true } } }),
      );
      for (const item of out.Responses?.[table] ?? []) found.set(String(item.PK) + item.SK, item);
      pending = (out.UnprocessedKeys?.[table]?.Keys as Item[] | undefined) ?? [];
    }
  }
  return wanted.map(({ proposal, seriesId }) => {
    const key = keys.reminderSeries(proposal.petId, seriesId);
    const series = found.get(String(key.PK) + key.SK);
    const active = series?.ownerId === sub && series.state === 'active';
    return { ...proposal, created: active, ...(active ? { seriesId } : {}) };
  });
}

const SERIES_PAGE_CAP = 10;

/**
 * CL-21: the active deadline series (`trip_deadline`) of a trip, one `Query RSER#` per pet of the trip, with owner and
 * `sourceTripId` checked on every item. The plan view lists those no current proposal matches as outdated.
 */
export async function listTripDeadlineSeries(input: {
  sub: string;
  tripId: string;
  petIds: readonly string[];
}): Promise<Item[]> {
  const found: Item[] = [];
  for (const petId of input.petIds) {
    let startKey: Record<string, unknown> | undefined;
    for (let page = 0; page < SERIES_PAGE_CAP; page += 1) {
      const out = await getDocClient().send(
        new QueryCommand({
          TableName: mainTableName(),
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ProjectionExpression:
            'PK, SK, ownerId, sourceTripId, kind, #st, petId, anchorDate, dueTime',
          ExpressionAttributeNames: { '#st': 'state' },
          ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ':prefix': 'RSER#' },
          ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
        }),
      );
      for (const s of (out?.Items ?? []) as Item[]) {
        if (
          s.ownerId === input.sub &&
          s.sourceTripId === input.tripId &&
          s.kind === 'trip_deadline' &&
          s.state === 'active'
        ) {
          found.push(s);
        }
      }
      startKey = out?.LastEvaluatedKey;
      if (startKey === undefined) break;
      if (page === SERIES_PAGE_CAP - 1) {
        logger.warn('TripDeadlineSeriesCapReached', {
          event: 'TripDeadlineSeriesCapReached',
          tripId: input.tripId,
          pages: SERIES_PAGE_CAP,
        });
      }
    }
  }
  return found;
}

export interface DeadlineRemindersOutcome {
  created: TripReminderRef[];
  existing: TripReminderRef[];
}

const refOf = (
  proposal: DeadlineProposal,
  seriesId: string,
  state: string | undefined,
): TripReminderRef => ({
  seriesId,
  petId: proposal.petId,
  kind: 'trip_deadline',
  proposalId: proposal.proposalId,
  dueDate: proposal.dueDate,
  dueTime: proposal.dueTime,
  ...(state === undefined ? {} : { state }),
  matchesChecklist: true,
});

/**
 * Creates the series of the chosen proposals through `createSeries` (kind `trip_deadline`). A proposal already created
 * (active series) or replayed by the key is reported under `existing`, never duplicated (NFR-034). `chosen` must be
 * taken from the current proposals (the route answers 409 `proposal_outdated` otherwise).
 */
export async function createDeadlineReminders(args: {
  sub: string;
  tripId: string;
  chosen: readonly DeadlineProposal[];
  now: Date;
  correlationId?: string | undefined;
}): Promise<DeadlineRemindersOutcome> {
  const { sub, tripId } = args;
  const created: TripReminderRef[] = [];
  const existing: TripReminderRef[] = [];
  for (const proposal of args.chosen) {
    const seriesId = deadlineSeriesId(sub, tripId, proposal.proposalId);
    if (proposal.created) {
      existing.push(refOf(proposal, seriesId, 'active'));
      continue;
    }
    const result = await createSeries({
      sub,
      idempotencyKey: deadlineReminderKey(tripId, proposal.proposalId),
      kind: 'trip_deadline',
      sourceTripId: tripId,
      now: args.now,
      ...(args.correlationId === undefined ? {} : { correlationId: args.correlationId }),
      body: {
        petId: proposal.petId,
        title: proposal.title,
        category: 'travel',
        dueDate: proposal.dueDate,
        ...(proposal.dueTime === null ? {} : { dueTime: proposal.dueTime }),
        recurrence: { type: 'none' },
        repeatFrom: 'completion',
        leadDays: proposal.leadDays as CreateSeriesInput['body']['leadDays'],
        channels: ['inapp', 'email'],
      },
    });
    const ref = refOf(proposal, result.seriesId, result.series.state);
    (result.replay ? existing : created).push(ref);
  }
  logger.info('trip deadline reminders created', {
    event: 'TripDeadlineRemindersCreated',
    correlationId: args.correlationId,
    tripId,
    created: created.length,
    existing: existing.length,
  });
  return { created, existing };
}
