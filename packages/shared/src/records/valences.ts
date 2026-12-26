// Vaccine valences per species (FR-062, CL-03). The lists live in the 003 species capability map
// (single source); this module is the 005 entry point with validation helpers.
import { SPECIES_CAPABILITIES, type Species } from '../pets/species.ts';

export type VaccineValence = string;

/** Valence codes offered for a species, in display order; `other` is always last. */
export function valencesForSpecies(species: Species): readonly VaccineValence[] {
  return SPECIES_CAPABILITIES[species].vaccineValences;
}

/**
 * Union of every species list, without duplicates, `other` last. Single source of the wire enum `Valence` of the
 * contract (api/records.ts derives `ValenceSchema` from it; a test pins it to the contract list).
 */
export const ALL_VACCINE_VALENCES: readonly [string, ...string[]] = (() => {
  const all = [...new Set(Object.values(SPECIES_CAPABILITIES).flatMap((c) => c.vaccineValences))];
  const ordered = [...all.filter((v) => v !== 'other'), 'other'];
  return ordered as unknown as [string, ...string[]];
})();

export function isValenceAllowed(species: Species, valence: string): boolean {
  return SPECIES_CAPABILITIES[species].vaccineValences.includes(valence);
}

/** Valences that are not allowed for the species, in input order, each once (`valence_not_for_species`). */
export function valencesNotForSpecies(species: Species, valences: readonly string[]): string[] {
  return [...new Set(valences.filter((v) => !isValenceAllowed(species, v)))];
}

/** Valences present more than once in the input (`duplicate_valence`). */
export function duplicateValences(valences: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const v of valences) (seen.has(v) ? dup : seen).add(v);
  return [...dup];
}

/** Default booster lead times in days (FR-065, CL-05): rabies 60/30/7, other valences 30/7. */
export function defaultBoosterLeadDays(valences: readonly string[]): number[] {
  return valences.includes('rabies') ? [60, 30, 7] : [30, 7];
}
