// Species capability map (CL-09) [FR-058]. 003 uses `frenchCategory`; 005 uses the rest (FR-062, FR-067).

export const SPECIES = ['dog', 'cat', 'ferret'] as const;
export type Species = (typeof SPECIES)[number];

export const ANTIPARASITIC_TYPES = ['internal', 'external', 'combined', 'echinococcus'] as const;
export type AntiparasiticType = (typeof ANTIPARASITIC_TYPES)[number];

export interface SpeciesCapabilities {
  /** The French dangerous-dog category applies (still needs an owner whose home country is FR, CL-08). */
  readonly frenchCategory: boolean;
  readonly antiparasiticTypes: readonly AntiparasiticType[];
  /** Vaccine valence codes of FR-062 (the UI labels come from the catalogues). */
  readonly vaccineValences: readonly string[];
}

export const SPECIES_CAPABILITIES: Readonly<Record<Species, SpeciesCapabilities>> = {
  dog: {
    frenchCategory: true,
    antiparasiticTypes: ['internal', 'external', 'combined', 'echinococcus'],
    vaccineValences: [
      'rabies',
      'distemper',
      'hepatitis',
      'parvovirus',
      'leptospirosis',
      'parainfluenza',
      'kennel_cough',
      'lyme',
      'leishmaniasis',
      'other',
    ],
  },
  cat: {
    frenchCategory: false,
    antiparasiticTypes: ['internal', 'external', 'combined'],
    vaccineValences: [
      'rabies',
      'panleukopenia',
      'calicivirus',
      'herpesvirus',
      'feline_leukaemia',
      'chlamydia',
      'other',
    ],
  },
  ferret: {
    frenchCategory: false,
    antiparasiticTypes: ['internal', 'external', 'combined'],
    vaccineValences: ['rabies', 'distemper', 'other'],
  },
};

/** The French category is offered for dogs of owners living in France (CL-08). */
export function isFrenchCategoryApplicable(
  species: Species,
  homeCountry: string | undefined,
): boolean {
  return SPECIES_CAPABILITIES[species].frenchCategory && homeCountry === 'FR';
}
