// RULE-YNG-1 young or not-yet-protected animals [FR-169]: derogations depend on the destination, so the answer is
// "cannot determine" when the animal is within the waiting period, or too young to have a valid vaccination yet.
import { daysBetween, endOfMonth } from './time.ts';
import { item } from './scope.ts';
import type { TravelItem, TravelPetFacts, TravelRabiesSummary } from './types.ts';

export function ageDaysOn(birthDate: TravelPetFacts['birthDate'], date: string): number | null {
  if (birthDate === null) return null;
  // Approximate month: the youngest possible age (last day of the month), the cautious reading.
  const birth = typeof birthDate === 'string' ? birthDate : endOfMonth(birthDate.month);
  return Math.max(0, daysBetween(birth, date));
}

export function youngItem(
  pet: Pick<TravelPetFacts, 'birthDate' | 'vaccinations'>,
  rabies: TravelRabiesSummary,
  entryDate: string,
  minAgeDays: number,
  waitingDays: number,
): TravelItem {
  if (rabies.status === 'not_yet_valid') {
    return item('RULE-YNG-1', 'cannot_determine', 'within_wait', {
      waitingDays,
      ...(rabies.validFrom ? { validFrom: rabies.validFrom } : {}),
    });
  }
  const vaccinated = pet.vaccinations.some((v) => v.date <= entryDate);
  const ageDays = ageDaysOn(pet.birthDate, entryDate);
  if (!vaccinated && ageDays !== null && ageDays < minAgeDays + waitingDays) {
    return item('RULE-YNG-1', 'cannot_determine', 'too_young', {
      ageDays,
      minAgeDays,
      waitingDays,
    });
  }
  return item('RULE-YNG-1', 'not_applicable', 'not_applicable');
}
