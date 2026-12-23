import { describe, expect, it } from 'vitest';
import { SPECIES_CAPABILITIES, isFrenchCategoryApplicable } from './species.ts';

describe('[FR-058] species capabilities (CL-09)', () => {
  it('[FR-058] the French category is for dogs only', () => {
    expect(SPECIES_CAPABILITIES.dog.frenchCategory).toBe(true);
    expect(SPECIES_CAPABILITIES.cat.frenchCategory).toBe(false);
    expect(SPECIES_CAPABILITIES.ferret.frenchCategory).toBe(false);
  });
  it('[FR-058] [FR-067] echinococcus treatment is for dogs only', () => {
    expect(SPECIES_CAPABILITIES.dog.antiparasiticTypes).toContain('echinococcus');
    expect(SPECIES_CAPABILITIES.cat.antiparasiticTypes).not.toContain('echinococcus');
    expect(SPECIES_CAPABILITIES.ferret.antiparasiticTypes).toEqual([
      'internal',
      'external',
      'combined',
    ]);
  });
  it('[FR-058] [FR-062] valence lists per species', () => {
    expect(SPECIES_CAPABILITIES.dog.vaccineValences).toHaveLength(10);
    expect(SPECIES_CAPABILITIES.dog.vaccineValences).toContain('leishmaniasis');
    expect(SPECIES_CAPABILITIES.cat.vaccineValences).toEqual([
      'rabies',
      'panleukopenia',
      'calicivirus',
      'herpesvirus',
      'feline_leukaemia',
      'chlamydia',
      'other',
    ]);
    expect(SPECIES_CAPABILITIES.ferret.vaccineValences).toEqual(['rabies', 'distemper', 'other']);
    for (const s of Object.values(SPECIES_CAPABILITIES))
      expect(s.vaccineValences.at(-1)).toBe('other');
  });
  it('[FR-051] [FR-058] category applies to a dog of a FR owner only (CL-08)', () => {
    expect(isFrenchCategoryApplicable('dog', 'FR')).toBe(true);
    expect(isFrenchCategoryApplicable('dog', 'BE')).toBe(false);
    expect(isFrenchCategoryApplicable('dog', undefined)).toBe(false);
    expect(isFrenchCategoryApplicable('cat', 'FR')).toBe(false);
  });
});
