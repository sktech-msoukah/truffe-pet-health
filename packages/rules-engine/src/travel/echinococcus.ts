// RULE-ECH-1 Echinococcus treatment window [FR-169] [NFR-023]. The window is `minHours`..`maxHours` of real
// elapsed time before the scheduled entry in the destination zone, bounds included.
import type { DateTime } from 'luxon';
import type { RuleParamsByCode } from '@truffe-pet-health/shared/rules/version';
import { hoursBetween, hoursToMs, instantMs, localDate, toInstant } from './time.ts';
import { item } from './scope.ts';
import type { TravelItem, TravelPetFacts, Trip } from './types.ts';

export function echinococcusItem(
  pet: Pick<TravelPetFacts, 'species' | 'echinococcusTreatments'>,
  trip: Pick<Trip, 'destinationCountry' | 'directMovementFrom'>,
  entry: DateTime,
  today: string,
  params: RuleParamsByCode['RULE-ECH-1'],
): TravelItem {
  if (!params.species.includes(pet.species)) return item('RULE-ECH-1', 'not_applicable', 'species');
  if (!params.territories.includes(trip.destinationCountry)) {
    return item('RULE-ECH-1', 'not_applicable', 'destination');
  }
  if (trip.directMovementFrom !== null && params.territories.includes(trip.directMovementFrom)) {
    return item('RULE-ECH-1', 'not_required', 'direct_movement');
  }

  const entryMs = entry.toMillis();
  const startMs = entryMs - hoursToMs(params.maxHours);
  const endMs = entryMs - hoursToMs(params.minHours);
  const window = {
    entryAt: toInstant(entryMs),
    windowStart: toInstant(startMs),
    windowEnd: toInstant(endMs),
    minHours: params.minHours,
    maxHours: params.maxHours,
  };
  const deadlines: TravelItem['deadlines'] = [
    { ruleCode: 'RULE-ECH-1', kind: 'window_start', at: window.windowStart },
    { ruleCode: 'RULE-ECH-1', kind: 'window_end', at: window.windowEnd },
  ];

  const past = pet.echinococcusTreatments
    .map((t) => ({ ...t, ms: instantMs(t.administeredAt) }))
    .filter((t) => t.ms <= entryMs)
    .sort((a, b) => b.ms - a.ms);
  const inWindow = past.filter((t) => t.ms >= startMs && t.ms <= endMs);
  const describe = (t: { administeredAt: string; ms: number }) => ({
    ...window,
    administeredAt: toInstant(t.ms),
    hoursBefore: hoursBetween(t.ms, entryMs),
  });

  const byVet = inWindow.find((t) => t.byVet);
  if (byVet) return item('RULE-ECH-1', 'pass', 'pass', describe(byVet), deadlines);
  const owner = inWindow[0];
  if (owner)
    return item('RULE-ECH-1', 'action_needed', 'owner_administered', describe(owner), deadlines);

  const latest = past[0];
  // The window can still be met while today is not after its last day: a plan to do it, not a failure.
  const missed = latest !== undefined && today > localDate(endMs, entry.zoneName ?? 'utc');
  if (latest && missed)
    return item('RULE-ECH-1', 'fail', 'outside_window', describe(latest), deadlines);
  return item('RULE-ECH-1', 'action_needed', 'missing', window, deadlines);
}
