// Limits and rate limits of 003 (data-model.md section 2.7 and 2.8, CL-03, CL-14) [FR-057] [NFR-011].
import type { RateLimit } from '../identity/limits.ts';

const HOUR = 3600;

/** Defaults used when `CONFIG#app/CURRENT` is absent or lacks the attribute. */
export const PETS_DEFAULTS = {
  maxActivePets: 20,
  maxWeightEntriesPerPet: 1000,
  /** Cache of the config limits per container; a refusal re-reads uncached first (plan D3). */
  configCacheSeconds: 60,
} as const;

export const PETS_LIMITS = {
  photoPerAccount: { limit: 20, windowSec: HOUR }, // scope pet-photo-sub
  photoPerIp: { limit: 60, windowSec: HOUR }, // scope pet-photo-ip
  createPerAccount: { limit: 30, windowSec: HOUR }, // scope pet-create-sub
  weightPerAccount: { limit: 120, windowSec: HOUR }, // scope pet-weight-sub
} as const satisfies Record<string, RateLimit>;

/** Rate-limit scope names (RateLimitWindow PK) of 003. */
export const PETS_RATE_SCOPES = {
  photoPerAccount: 'pet-photo-sub',
  photoPerIp: 'pet-photo-ip',
  createPerAccount: 'pet-create-sub',
  weightPerAccount: 'pet-weight-sub',
} as const;

export const PETS_FIELD_LIMITS = {
  nameMax: 60,
  breedMax: 80,
  colourMax: 120,
  notesMax: 2000,
  identificationNumberMax: 32,
  identificationLocationMax: 80,
  passportNumberMax: 40,
  issuingVetMax: 120,
  weightNoteMax: 500,
  weightMinKg: 0.1,
  weightMaxKg: 150,
  archivedPageDefault: 20,
  archivedPageMax: 50,
} as const;
