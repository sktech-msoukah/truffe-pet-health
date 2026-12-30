// RULE-TRV-1 scope and RULE-NB-1 animal count [FR-169].
import type { RuleParamsByCode } from '@truffe-pet-health/shared/rules/version';
import type { TravelItem, TravelPetFacts, Trip } from './types.ts';

export const item = (
  ruleCode: TravelItem['ruleCode'],
  status: TravelItem['status'],
  reason: string,
  params: TravelItem['params'] = {},
  deadlines: TravelItem['deadlines'] = [],
): TravelItem => ({
  ruleCode,
  status,
  explanationKey: `rules:check.${ruleCode}.${reason}`,
  params,
  deadlines,
});

/** True when origin, destination and every species are inside the pack. */
export function inScope(
  trip: Trip,
  pets: readonly TravelPetFacts[],
  coverage: { origins: string[]; destinations: string[] },
  params: RuleParamsByCode['RULE-TRV-1'],
): boolean {
  return (
    coverage.origins.includes(trip.originCountry) &&
    coverage.destinations.includes(trip.destinationCountry) &&
    pets.every((p) => params.species.includes(p.species))
  );
}

export function scopeItem(covered: boolean): TravelItem {
  return covered
    ? item('RULE-TRV-1', 'pass', 'pass')
    : item('RULE-TRV-1', 'not_applicable', 'not_covered');
}

export function countItem(count: number, params: RuleParamsByCode['RULE-NB-1']): TravelItem {
  const p = { count, maxAnimals: params.maxAnimals };
  return count > params.maxAnimals
    ? item('RULE-NB-1', 'action_needed', 'too_many', p)
    : item('RULE-NB-1', 'pass', 'pass', p);
}
