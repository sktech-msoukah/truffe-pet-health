import { describe, expect, it } from 'vitest';
import {
  ALL_VACCINE_VALENCES,
  defaultBoosterLeadDays,
  duplicateValences,
  isValenceAllowed,
  valencesForSpecies,
  valencesNotForSpecies,
} from './valences.ts';
import {
  RECORD_LIMITS,
  RECORD_RATE_LIMITS,
  RECORD_RATE_SCOPES,
  RECORD_TEXT_MAX,
} from './limits.ts';

describe('[FR-062] valence lists', () => {
  it('[FR-062] lists per species', () => {
    expect(valencesForSpecies('dog')).toHaveLength(10);
    expect(valencesForSpecies('cat')).toContain('panleukopenia');
    expect(valencesForSpecies('ferret')).toEqual(['rabies', 'distemper', 'other']);
  });
  it('[FR-062] allows and rejects per species (valence_not_for_species)', () => {
    expect(isValenceAllowed('ferret', 'rabies')).toBe(true);
    expect(isValenceAllowed('ferret', 'parvovirus')).toBe(false);
    expect(valencesNotForSpecies('cat', ['rabies', 'lyme', 'lyme', 'other'])).toEqual(['lyme']);
  });
  it('[FR-062] union has no duplicate and keeps other', () => {
    expect(new Set(ALL_VACCINE_VALENCES).size).toBe(ALL_VACCINE_VALENCES.length);
    expect(ALL_VACCINE_VALENCES).toContain('other');
  });
  it('[FR-062] detects duplicates (duplicate_valence)', () => {
    expect(duplicateValences(['rabies', 'distemper', 'rabies'])).toEqual(['rabies']);
    expect(duplicateValences(['rabies'])).toEqual([]);
  });
  it('[FR-065] default booster lead days', () => {
    expect(defaultBoosterLeadDays(['rabies', 'other'])).toEqual([60, 30, 7]);
    expect(defaultBoosterLeadDays(['distemper'])).toEqual([30, 7]);
  });
  it('[FR-156] the rabies default is 60/30/7 whatever the order of the valences', () => {
    expect(defaultBoosterLeadDays(['other', 'rabies'])).toEqual([60, 30, 7]);
    expect(defaultBoosterLeadDays(['rabies', 'other'])).toEqual([60, 30, 7]);
  });
});

describe('[FR-062] record limits (CL-02, CL-20)', () => {
  it('[FR-062] text maxima', () => {
    expect(RECORD_TEXT_MAX.notes).toBe(2000);
    expect(RECORD_TEXT_MAX.batch).toBe(40);
    expect(RECORD_TEXT_MAX.dosageText).toBe(500);
    expect(RECORD_LIMITS.minDate).toBe('1995-01-01');
  });
  it('[NFR-011] health-write-sub is 300 per hour', () => {
    expect(RECORD_RATE_SCOPES.healthWritePerAccount).toBe('health-write-sub');
    expect(RECORD_RATE_LIMITS.healthWritePerAccount).toEqual({ limit: 300, windowSec: 3600 });
  });
});
