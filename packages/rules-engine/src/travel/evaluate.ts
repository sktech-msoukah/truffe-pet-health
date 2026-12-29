// evaluateTravel: the travel rule kinds of spec 009 CL-01 for feature 010 (pure, no API, no storage) [FR-169]
// [NFR-028]. RULE-TRV-1 and RULE-NB-1 are trip items; RULE-TRV-2, RULE-PSP-1, RULE-ECH-1 and RULE-YNG-1 are per pet.
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { echinococcusItem } from './echinococcus.ts';
import { nationalNotesFor } from './notes.ts';
import { passportItem } from './passport.ts';
import { countItem, inScope, item, scopeItem } from './scope.ts';
import { entryDateTime, toInstant } from './time.ts';
import type {
  TravelContext,
  TravelFacts,
  TravelItem,
  TravelItemStatus,
  TravelOverall,
  TravelPetFacts,
  TravelPetResult,
  TravelRabiesSummary,
  TravelResult,
} from './types.ts';
import { youngItem } from './young.ts';

/** Worst first. `not_required` and `not_applicable` never count. */
const SEVERITY: Partial<Record<TravelItemStatus, number>> = {
  fail: 3,
  cannot_determine: 2,
  action_needed: 1,
  pass: 0,
};

export function worstStatus(statuses: readonly TravelItemStatus[]): TravelItemStatus {
  let worst: TravelItemStatus = 'pass';
  for (const s of statuses) {
    const sev = SEVERITY[s];
    if (sev !== undefined && sev > (SEVERITY[worst] ?? 0)) worst = s;
  }
  return worst;
}

/** RULE-TRV-2: valid identification, valid rabies vaccination on the entry date, a passport. */
export function generalConditionsItem(
  rabies: TravelRabiesSummary,
  passport: TravelPetFacts['passport'],
  youngApplies: boolean,
): TravelItem {
  const params = {
    ...(rabies.validFrom ? { validFrom: rabies.validFrom } : {}),
    ...(rabies.validUntil ? { validUntil: rabies.validUntil } : {}),
  };
  const parts: { status: TravelItemStatus; reason: string }[] = [];
  const id = rabies.identification;
  parts.push(
    id === 'fail'
      ? { status: 'fail', reason: 'identification' }
      : id === 'to_verify'
        ? { status: 'cannot_determine', reason: 'identification_to_verify' }
        : id === 'unknown' || id === 'not_applicable'
          ? { status: 'action_needed', reason: 'identification_missing' }
          : { status: 'pass', reason: 'pass' },
  );
  switch (rabies.status) {
    case 'valid':
      break;
    case 'expired':
    case 'invalid':
      parts.push({ status: 'fail', reason: `rabies_${rabies.status}` });
      break;
    case 'not_yet_valid':
      // Derogations for animals within the waiting period belong to RULE-YNG-1.
      parts.push({ status: 'cannot_determine', reason: 'rabies_not_yet_valid' });
      break;
    case 'unknown':
      parts.push(
        youngApplies
          ? { status: 'cannot_determine', reason: 'rabies_young' }
          : { status: 'action_needed', reason: 'rabies_unknown' },
      );
      break;
  }
  if (passport === null) parts.push({ status: 'action_needed', reason: 'passport_missing' });

  const status = worstStatus(parts.map((p) => p.status));
  const reason = parts.find((p) => p.status === status && p.reason !== 'pass')?.reason ?? 'pass';
  return item('RULE-TRV-2', status, reason, params);
}

export function evaluateTravel(
  facts: TravelFacts,
  version: RulesVersionContent,
  ctx: TravelContext,
): TravelResult {
  const { trip, pets } = facts;
  const rules = version.rules;

  const covered = inScope(trip, pets, version.coverage, rules['RULE-TRV-1'].params);
  const zone = version.countryZones[trip.destinationCountry];
  if (!covered || zone === undefined) {
    return {
      overall: 'not_covered',
      tripItems: [scopeItem(false)],
      pets: [],
      nationalNotes: [],
      entry: null,
    };
  }

  const entry = entryDateTime(trip.entryLocal, zone);
  const entryDate = entry.toISODate()!;
  const tripItems = [scopeItem(true), countItem(pets.length, rules['RULE-NB-1'].params)];
  const { minAgeDays } = rules['RULE-RAB-2'].params;
  const { waitingDays } = rules['RULE-RAB-3'].params;

  const petResults = pets.map((pet): TravelPetResult => {
    const rabies = ctx.rabies(pet, entryDate);
    const young = youngItem(pet, rabies, entryDate, minAgeDays, waitingDays);
    const youngApplies = young.status === 'cannot_determine';
    const items = [
      generalConditionsItem(rabies, pet.passport, youngApplies),
      passportItem(pet.passport, entryDate, rules['RULE-PSP-1'].params),
      echinococcusItem(pet, trip, entry, ctx.today, rules['RULE-ECH-1'].params),
      young,
    ];
    const notes =
      rabies.status === 'valid' &&
      rabies.validUntil !== undefined &&
      trip.exitDate !== null &&
      trip.exitDate !== undefined &&
      trip.exitDate > rabies.validUntil
        ? ['rabies_expires_during_stay']
        : [];
    return { petId: pet.petId, rabies, items, notes };
  });

  const overall = worstStatus([
    ...tripItems.map((i) => i.status),
    ...petResults.flatMap((p) => p.items.map((i) => i.status)),
  ]) as TravelOverall;

  return {
    overall,
    tripItems,
    pets: petResults,
    nationalNotes: nationalNotesFor(version.nationalNotes, trip.destinationCountry),
    entry: { at: toInstant(entry.toMillis()), localDate: entryDate, zone },
  };
}
