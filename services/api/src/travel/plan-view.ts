// Wire views of travel plans (spec 010 CL-12, CL-15, CL-19 to CL-21) [FR-164] [FR-171] [FR-172]: the list summary and the
// full `TravelPlanView` (result, deadline proposals, reminders, pets). Nothing is stored here and nothing personal is
// logged. A past trip shows its latest STORED result; an upcoming one shows the fresh evaluation the route passes in.
import {
  TravelPlanSummarySchema,
  TravelPlanViewSchema,
  type DeadlineProposal,
  type TravelPlanSummary,
  type TravelPlanView,
  type TripReminderRef,
} from '@truffe-pet-health/shared/api/travel';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { parseResponseBody } from '../platform/http.ts';
import { loadOwnedPets, summaryOf, type PetSummary } from './facts.ts';
import type { ResultCore } from './hash.ts';
import type { TravelProfile } from './profile.ts';
import {
  defaultReminderView,
  deriveProposals,
  listTripDeadlineSeries,
  withCreatedFlags,
  type DefaultReminderField,
  type ReminderPet,
  type TripReminderSource,
} from './reminders.ts';
import { getLatestResult, type TripItem } from './repository.ts';
import { loadResultContent, resultFromItem, toCheckResultView } from './view.ts';

/** A fresh evaluation to show instead of the stored result (an upcoming trip, CL-15). */
export interface FreshResult {
  core: ResultCore;
  evaluatedAt: string;
  content: RulesVersionContent | null;
  pets: PetSummary[];
}

const asLatest = (trip: TripItem): TravelPlanSummary['latest'] => {
  const l = (trip.latest ?? {}) as Record<string, unknown>;
  return {
    evaluatedAt: String(l.evaluatedAt),
    overall: l.overall as TravelPlanSummary['latest']['overall'],
    reason: (l.reason ?? null) as 'rules_unavailable' | null,
    rulesVersion: typeof l.rulesVersion === 'string' ? l.rulesVersion : null,
    stale: l.stale === true,
    ...(typeof l.petOverall === 'object' && l.petOverall !== null
      ? { petOverall: l.petOverall as Record<string, never> }
      : {}),
  };
};

export const isPast = (trip: TripItem, today: string): boolean => String(trip.lastDay) < today;

/** `TravelPlanSummary` of a stored trip (the list item and the head of the view). */
export const toSummary = (trip: TripItem, today: string): TravelPlanSummary =>
  parseResponseBody(TravelPlanSummarySchema, {
    tripId: trip.tripId,
    name: trip.name,
    petIds: trip.petIds,
    origin: trip.origin,
    destination: trip.destination,
    directFromOrigin: trip.directFromOrigin !== false,
    entryDate: trip.entryDate,
    entryTime: typeof trip.entryTime === 'string' ? trip.entryTime : null,
    entryZone: trip.entryZone,
    entryAt: trip.entryAtUtc,
    returnDate: typeof trip.returnDate === 'string' ? trip.returnDate : null,
    past: isPast(trip, today),
    latest: asLatest(trip),
    version: trip.version,
  });

const sourceOf = (trip: TripItem): TripReminderSource => ({
  tripId: String(trip.tripId),
  destination: String(trip.destination),
  entryDate: String(trip.entryDate),
  entryTime: typeof trip.entryTime === 'string' ? trip.entryTime : null,
  entryAtUtc: String(trip.entryAtUtc),
  petIds: (trip.petIds as string[] | undefined) ?? [],
  defaultReminder: trip.defaultReminder as DefaultReminderField | undefined,
});

export interface PlanViewArgs {
  sub: string;
  trip: TripItem;
  profile: TravelProfile;
  today: string;
  now: Date;
  /** The fresh evaluation; absent for a past trip or when it could not be evaluated (the stored result is shown). */
  fresh?: FreshResult | undefined;
}

/** `TravelPlanView`: stored or fresh result, deadline proposals with `created`, reminders, default reminder, pets. */
export async function buildPlanView(args: PlanViewArgs): Promise<TravelPlanView> {
  const { sub, trip, profile } = args;
  const tripId = String(trip.tripId);
  let core: ResultCore;
  let evaluatedAt: string;
  let content: RulesVersionContent | null;
  let pets: PetSummary[];
  if (args.fresh !== undefined) {
    ({ core, evaluatedAt, content, pets } = args.fresh);
  } else {
    const item = await getLatestResult(sub, tripId);
    const record = item === undefined ? undefined : resultFromItem(item);
    if (record === undefined) {
      core = {
        engineVersion: 'none',
        rules: null,
        overall: 'cannot_determine',
        reason: 'rules_unavailable',
        entry: null,
        tripItems: [],
        pets: [],
        nationalNoteIds: [],
      };
      evaluatedAt = String(asLatest(trip).evaluatedAt);
      content = null;
    } else {
      core = record;
      evaluatedAt = record.evaluatedAt;
      content = await loadResultContent(record.rules);
    }
    const owned = await loadOwnedPets(sub, (trip.petIds as string[] | undefined) ?? []);
    pets = owned.status === 'ok' ? owned.pets.map(summaryOf) : [];
  }

  const reminderPets: ReminderPet[] = pets.map((p) => ({
    petId: p.petId,
    status: p.status,
    name: p.name,
  }));
  const upcoming = !isPast(trip, args.today);
  const source = sourceOf(trip);
  const proposals: DeadlineProposal[] = upcoming
    ? await withCreatedFlags(
        sub,
        tripId,
        deriveProposals({
          sub,
          trip: source,
          result: core,
          pets: reminderPets,
          owner: profile,
          now: args.now,
        }),
      )
    : [];
  const def = await defaultReminderView(source, profile.timeZone);
  // CL-21: a deadline reminder whose proposal no longer exists stays the user's and is listed as outdated.
  const matched = new Set(proposals.flatMap((p) => (p.created && p.seriesId ? [p.seriesId] : [])));
  const outdated: TripReminderRef[] = (
    await listTripDeadlineSeries({
      sub,
      tripId,
      petIds: (trip.petIds as string[] | undefined) ?? [],
    })
  )
    .map((series) => ({ series, seriesId: String(series.SK).replace(/^RSER#/, '') }))
    .filter(({ seriesId }) => !matched.has(seriesId))
    .map(({ series, seriesId }): TripReminderRef => ({
      seriesId,
      petId: String(series.petId),
      kind: 'trip_deadline',
      dueDate: String(series.anchorDate),
      dueTime: typeof series.dueTime === 'string' ? series.dueTime : null,
      state: 'active',
      matchesChecklist: false,
    }));
  const reminders: TripReminderRef[] = [
    ...(def === undefined || def.deleted
      ? []
      : [
          {
            seriesId: def.seriesId,
            petId: def.petId,
            kind: 'trip' as const,
            dueDate: source.defaultReminder?.entryDate ?? source.entryDate,
            matchesChecklist: def.matchesEntry,
          },
        ]),
    ...proposals
      .filter((p) => p.created && p.seriesId !== undefined)
      .map((p): TripReminderRef => ({
        seriesId: p.seriesId!,
        petId: p.petId,
        kind: 'trip_deadline',
        proposalId: p.proposalId,
        dueDate: p.dueDate,
        dueTime: p.dueTime,
        state: 'active',
        matchesChecklist: true,
      })),
    ...outdated,
  ];

  return parseResponseBody(TravelPlanViewSchema, {
    ...toSummary(trip, args.today),
    result: toCheckResultView(core, evaluatedAt, content, profile.lang),
    deadlineProposals: proposals,
    reminders,
    ...(def === undefined ? {} : { defaultReminder: def }),
    pets,
  });
}
