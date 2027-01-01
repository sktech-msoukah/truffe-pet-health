// Travel evaluation, shared by the API and the re-evaluator (spec 010 CL-04 to CL-06, CL-09 to CL-11, CL-14; D2, D7,
// D14) [FR-160] [FR-161] [FR-162] [FR-163] [FR-166] [FR-167] [FR-169] [FR-170] [NFR-004].
//   1. ownership of the pets (typed `pet_unavailable`, F-16);
//   2. the version of the ENTRY DATE (009 `selectForDate`, `current_fallback` when none was in force), one version for
//      the whole trip; nothing published or invalid content gives `rules_unavailable` (CL-11);
//   3. the entry instant in the destination zone (CL-06): a nonexistent local time and a missing required time are
//      typed `invalid` outcomes, an ambiguous time takes the earlier instant, no time means 12:00;
//   4. origin, destination or species outside the pack: `not_covered`, no checklist, no facts read (D14);
//   5. facts (AP-74), `evaluateTravel`, `buildChecklist`, `rulesUsed`, staleness per item (CL-10), `resultHash`.
// No rule value is written here: every number, date and zone comes from the published version. Logs: ids and codes.
import { DateTime } from 'luxon';
import {
  ENGINE_VERSION,
  buildChecklist,
  effectiveLastVerified,
  evaluateTravel,
  inScope,
  isStale,
  oldestLastVerified,
  rabiesEvaluatorFor,
  rulesUsed,
  worstStatus,
  type ChecklistItem,
  type EngineVersion,
  type RuleCode,
  type TravelFacts,
  type TravelPetFacts,
  type Trip,
} from '@truffe-pet-health/rules-engine';
import type { Overall, RulesSummary } from '@truffe-pet-health/shared/api/travel';
import { RULE_CODES, type RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { readOwnerContext } from '../platform/owner-context.ts';
import { logger } from '../platform/logger.ts';
import { RulesContentInvalid, readCatalog, resolveEngineVersion } from '../rules/catalog.ts';
import { rulesNow, rulesToday } from '../rules/common.ts';
import {
  liteFacts,
  loadFactsFor,
  loadOwnedPets,
  resolveLocalInstant,
  summaryOf,
  toZInstant,
  type LoadedPet,
  type PetSummary,
  type PetUnavailable,
} from './facts.ts';
import {
  computeResultHash,
  type ResultCore,
  type StoredItem,
  type StoredPetResult,
} from './hash.ts';

/** The rules the rabies items rest on (CL-10), besides the item's own rule. */
const RABIES_RULES: readonly RuleCode[] = [
  'RULE-ID-1',
  'RULE-RAB-1',
  'RULE-RAB-2',
  'RULE-RAB-3',
  'RULE-RAB-4',
  'RULE-RAB-5',
];

/**
 * National notes that concern a pet attribute rather than the destination alone (CL-14). The ids are those of the
 * published content; the predicate decides whether the note is also listed under the pet.
 */
const PET_ATTRIBUTE_NOTES: Record<string, (pet: TravelPetFacts) => boolean> = {
  'fr-category-1-dogs': (pet) => pet.frenchCategory === 1,
};

export interface TripInput {
  origin: string;
  destination: string;
  /** Default `true` (CL-01). */
  directFromOrigin?: boolean | undefined;
  entryDate: string;
  entryTime?: string | null | undefined;
  returnDate?: string | null | undefined;
}

export interface EvaluateArgs {
  sub: string;
  petIds: readonly string[];
  trip: TripInput;
  /** The owner's zone; read (SC) when absent. */
  profileZone?: string | undefined;
}

/** The entry as the trip stores it (`entryZone`, `entryAtUtc`), computed whatever the result. */
export interface EntryPoint {
  zone: string;
  /** UTC instant `...Z` of `entryDate` + (`entryTime` ?? default) in `zone`. */
  at: string;
  localDate: string;
  /** Wall-clock time used (`entryTime` or the default). */
  time: string;
  /** The wall-clock time happens twice that day: the earlier instant is used (the form shows the offset). */
  ambiguous: boolean;
}

export interface Evaluation {
  core: ResultCore;
  /** SHA-256 hex of `core` (CL-12). */
  resultHash: string;
  entryPoint: EntryPoint;
  /** Europe/Paris today used for staleness. */
  today: string;
  /** The version content used (`null` when rules are unavailable): the source of `view.ts`. */
  content: RulesVersionContent | null;
  /** The pets, for the view (never stored, never logged). */
  pets: PetSummary[];
  /** Pet attribute facts needed by no other reader (kept for tests and the worker). */
  versionId: string | null;
}

export type EvaluateOutcome =
  | PetUnavailable
  | {
      status: 'invalid';
      field: 'entryTime';
      code: 'nonexistent_local_time' | 'entry_time_required';
    }
  | { status: 'ok'; evaluation: Evaluation };

const reasonOf = (reasonKey: string): string => reasonKey.slice(reasonKey.lastIndexOf('.') + 1);

function storedItem(ci: ChecklistItem, version: EngineVersion, today: string): StoredItem {
  const codes = ci.item.startsWith('rabies') ? [ci.ruleCode, ...RABIES_RULES] : [ci.ruleCode];
  const lastVerifiedOn = oldestLastVerified(codes.map((c) => effectiveLastVerified(version, c)));
  return {
    item: ci.item as StoredItem['item'],
    ruleCode: ci.ruleCode,
    status: ci.status as StoredItem['status'],
    reasonKey: reasonOf(ci.reasonKey),
    params: ci.params,
    deadlines: ci.deadlines.map((d) =>
      'at' in d ? { kind: d.kind, at: d.at } : { kind: d.kind, date: d.date },
    ),
    actions: ci.actions,
    ...(ci.warning === undefined ? {} : { warning: ci.warning as 'rabies_expires_during_stay' }),
    lastVerifiedOn,
    stale: isStale(lastVerifiedOn, today),
  };
}

function summaryRules(
  version: EngineVersion,
  items: readonly StoredItem[],
  today: string,
): RulesSummary {
  const used = new Set<RuleCode>(items.map((i) => i.ruleCode));
  if (items.some((i) => i.item.startsWith('rabies'))) for (const c of RABIES_RULES) used.add(c);
  if (used.size === 0) used.add('RULE-TRV-1');
  const codes = RULE_CODES.filter((c) => used.has(c));
  const { ruleCodes: _codes, ...summary } = rulesUsed(version, codes, today);
  return summary;
}

const unavailableCore = (): ResultCore => ({
  engineVersion: ENGINE_VERSION,
  rules: null,
  overall: 'cannot_determine',
  reason: 'rules_unavailable',
  entry: null,
  tripItems: [],
  pets: [],
  nationalNoteIds: [],
});

async function selectVersion(entryDate: string, today: string): Promise<EngineVersion | null> {
  try {
    return await resolveEngineVersion(await readCatalog(), entryDate, today);
  } catch (err) {
    if (err instanceof RulesContentInvalid) return null; // logged by the 009 loader (CL-11)
    throw err;
  }
}

function entryPointOf(trip: TripInput, zone: string): EntryPoint & { nonexistent: boolean } {
  const time = trip.entryTime ?? TRAVEL_LIMITS.defaultEntryTime;
  const resolved = resolveLocalInstant(trip.entryDate, time, zone);
  return {
    zone,
    at: toZInstant(resolved.ms),
    localDate: trip.entryDate,
    time,
    ambiguous: resolved.ambiguous,
    nonexistent: resolved.nonexistent,
  };
}

/** The engine reads `entryLocal` in the zone with Luxon, which takes the LATER instant of an ambiguous time (CL-06 wants the earlier): an explicit offset pins it. */
const pinnedLocal = (ms: number, zone: string): string =>
  DateTime.fromMillis(ms, { zone }).toISO({ suppressMilliseconds: true })!;

export async function evaluateTrip(args: EvaluateArgs): Promise<EvaluateOutcome> {
  const { sub, trip: input } = args;
  const today = rulesToday(rulesNow());
  const profileZone = args.profileZone ?? (await readOwnerContext(sub)).timeZone;

  const owned = await loadOwnedPets(sub, args.petIds);
  if (owned.status !== 'ok') return owned;
  const loaded: LoadedPet[] = owned.pets;
  const pets = loaded.map(summaryOf);

  const version = await selectVersion(input.entryDate, today);
  if (version === null) {
    const { nonexistent: _n, ...entryPoint } = entryPointOf(input, profileZone);
    const core = unavailableCore();
    logger.info('TravelEvaluated', {
      event: 'TravelEvaluated',
      overall: core.overall,
      reason: 'rules_unavailable',
      petCount: pets.length,
    });
    return {
      status: 'ok',
      evaluation: {
        core,
        resultHash: computeResultHash(core),
        entryPoint,
        today,
        content: null,
        pets,
        versionId: null,
      },
    };
  }

  const content = version.content;
  const rules = content.rules;
  const destinationZone = content.countryZones[input.destination];
  const trip: Trip = {
    originCountry: input.origin,
    destinationCountry: input.destination,
    entryLocal: '',
    directMovementFrom: input.directFromOrigin === false ? null : input.origin,
    exitDate: input.returnDate ?? null,
  };
  const lite = loaded.map(liteFacts);
  const covered =
    destinationZone !== undefined &&
    inScope(trip, lite, content.coverage, rules['RULE-TRV-1'].params);
  const zone = destinationZone ?? profileZone;
  const { nonexistent, ...entryPoint } = entryPointOf(input, zone);

  if (covered) {
    const ech = rules['RULE-ECH-1'].params;
    const exempt =
      trip.directMovementFrom !== null && ech.territories.includes(trip.directMovementFrom);
    const timeRequired =
      lite.some((p) => ech.species.includes(p.species)) &&
      ech.territories.includes(input.destination) &&
      !exempt;
    if (timeRequired && (input.entryTime === null || input.entryTime === undefined)) {
      return { status: 'invalid', field: 'entryTime', code: 'entry_time_required' };
    }
    if (nonexistent && input.entryTime !== null && input.entryTime !== undefined) {
      return { status: 'invalid', field: 'entryTime', code: 'nonexistent_local_time' };
    }
  }

  const factsPets = covered
    ? await loadFactsFor(loaded, {
        entryDate: input.entryDate,
        profileZone,
        maxHours: rules['RULE-ECH-1'].params.maxHours,
        today,
      })
    : lite;
  const pinned = pinnedLocal(Date.parse(entryPoint.at), zone);
  const facts: TravelFacts = { pets: factsPets, trip: { ...trip, entryLocal: pinned } };
  const result = evaluateTravel(facts, version.content, {
    today,
    rabies: rabiesEvaluatorFor(version, today),
  });
  const checklist = buildChecklist(result, facts, version.content);

  let core: ResultCore;
  if (checklist.overall === 'not_covered' || result.entry === null) {
    core = {
      engineVersion: ENGINE_VERSION,
      rules: summaryRules(version, [], today),
      overall: 'not_covered',
      reason: null,
      entry: null,
      tripItems: [],
      pets: [],
      nationalNoteIds: [],
    };
  } else {
    const tripItems = checklist.trip.map((i) => storedItem(i, version, today));
    const noteIds = result.nationalNotes.map((n) => n.noteId);
    const petResults: StoredPetResult[] = checklist.pets.map((p) => {
      const items = p.items.map((i) => storedItem(i, version, today));
      const facts1 = factsPets.find((f) => f.petId === p.petId);
      const petNotes = noteIds.filter(
        (id) => facts1 !== undefined && PET_ATTRIBUTE_NOTES[id]?.(facts1) === true,
      );
      return {
        petId: p.petId,
        overall: worstStatus(items.map((i) => i.status)) as Overall,
        items,
        ...(petNotes.length > 0 ? { nationalNoteIds: petNotes } : {}),
      };
    });
    core = {
      engineVersion: ENGINE_VERSION,
      rules: summaryRules(version, [...tripItems, ...petResults.flatMap((p) => p.items)], today),
      overall: checklist.overall,
      reason: null,
      entry: result.entry,
      tripItems,
      pets: petResults,
      nationalNoteIds: noteIds,
    };
  }

  logger.info('TravelEvaluated', {
    event: 'TravelEvaluated',
    versionId: version.version,
    selection: version.selection,
    overall: core.overall,
    stale: core.rules?.stale ?? false,
    petCount: pets.length,
  });
  return {
    status: 'ok',
    evaluation: {
      core,
      resultHash: computeResultHash(core),
      entryPoint,
      today,
      content,
      pets,
      versionId: version.version,
    },
  };
}
