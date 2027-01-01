// evaluateTravel: the travel rule kinds of spec 009 CL-01 for feature 010 (pure, no API, no storage) [FR-169]
// [NFR-028]. RULE-TRV-1 and RULE-NB-1 are trip items; RULE-TRV-2, RULE-PSP-1, RULE-ECH-1 and RULE-YNG-1 are per pet.
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { echinococcusItem } from './echinococcus.ts';
import { nationalNotesFor } from './notes.ts';
import { passportItem } from './passport.ts';
import { countItem, inScope, item, scopeItem } from './scope.ts';
import { entryDateTime, minusDays, toInstant } from './time.ts';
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

/**
 * Init-time marker of this module (010 T031). `sideEffects: false` lets esbuild drop an unused export, so the
 * bundle check (infra/scripts/check-bundles.mjs) asserts this string in the reevaluator bundle (`-trip-reevaluator`).
 * The call below runs when the module loads, as the 009 rabies registration does.
 */
export const EVALUATE_TRAVEL_MARKER = 'rules-engine.evaluate-travel';
export const registerTravelEvaluator = (): string => EVALUATE_TRAVEL_MARKER;
registerTravelEvaluator();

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

interface Part {
  status: TravelItemStatus;
  reason: string;
}

/** Identification part of RULE-TRV-2 (verdict of RULE-ID-1). Missing identification is cannot_determine (CL-05, SC-m6). */
export function identificationPart(id: TravelRabiesSummary['identification']): Part {
  return id === 'fail'
    ? { status: 'fail', reason: 'identification' }
    : id === 'to_verify'
      ? { status: 'cannot_determine', reason: 'identification_to_verify' }
      : id === 'unknown' || id === 'not_applicable'
        ? { status: 'cannot_determine', reason: 'identification_missing' }
        : { status: 'pass', reason: 'pass' };
}

/** Rabies-on-the-entry-date part of RULE-TRV-2. Missing data (`unknown`) is `cannot_determine` (OQ-3, engine 1.1.0). */
export function rabiesEntryPart(rabies: TravelRabiesSummary, youngApplies: boolean): Part {
  switch (rabies.status) {
    case 'valid':
      return { status: 'pass', reason: 'pass' };
    case 'expired':
    case 'invalid':
      return { status: 'fail', reason: `rabies_${rabies.status}` };
    case 'not_yet_valid':
      // Derogations for animals within the waiting period belong to RULE-YNG-1.
      return { status: 'cannot_determine', reason: 'rabies_not_yet_valid' };
    case 'unknown':
      return {
        status: 'cannot_determine',
        reason: youngApplies
          ? 'rabies_young'
          : rabies.actions?.includes('enter_valid_until')
            ? 'rabies_valid_until_missing' // a record exists but lacks its valid-until date (CR-10)
            : 'rabies_unknown',
      };
  }
}

/** CL-13 (CR-03): `vaccinate_by` applies to unknown, expired and invalid rabies of an animal that is not young. */
export function needsVaccinateBy(
  status: TravelRabiesSummary['status'],
  youngApplies: boolean,
): boolean {
  return !youngApplies && (status === 'unknown' || status === 'expired' || status === 'invalid');
}

/** FR-161 `vaccinate_by`: the entry date minus the waiting days of RULE-RAB-3. */
export function vaccinateByDate(entryDate: string, waitingDays: number): string {
  return minusDays(entryDate, waitingDays);
}

/**
 * RULE-TRV-2: valid identification, valid rabies vaccination on the entry date, a passport. `vaccinateBy` (FR-161)
 * is attached as a deadline when the rabies status is unknown, expired or invalid and the animal is not a young one.
 */
export function generalConditionsItem(
  rabies: TravelRabiesSummary,
  passport: TravelPetFacts['passport'],
  youngApplies: boolean,
  vaccinateBy?: string,
): TravelItem {
  const params = {
    ...(rabies.validFrom ? { validFrom: rabies.validFrom } : {}),
    ...(rabies.validUntil ? { validUntil: rabies.validUntil } : {}),
  };
  const parts: Part[] = [
    identificationPart(rabies.identification),
    rabiesEntryPart(rabies, youngApplies),
  ];
  if (passport === null) parts.push({ status: 'action_needed', reason: 'passport_missing' });

  const status = worstStatus(parts.map((p) => p.status));
  const reason = parts.find((p) => p.status === status && p.reason !== 'pass')?.reason ?? 'pass';
  const deadlines: TravelItem['deadlines'] =
    needsVaccinateBy(rabies.status, youngApplies) && vaccinateBy !== undefined
      ? [{ ruleCode: 'RULE-TRV-2', kind: 'vaccinate_by', date: vaccinateBy }]
      : [];
  return item('RULE-TRV-2', status, reason, params, deadlines);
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
      generalConditionsItem(
        rabies,
        pet.passport,
        youngApplies,
        vaccinateByDate(entryDate, waitingDays),
      ),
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
