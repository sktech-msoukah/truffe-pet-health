// Limits and rate limits of 006 vet contacts (CL-14, CL-20) [FR-174] [NFR-011].
import type { RateLimit } from '../identity/limits.ts';

export const CONTACT_LIMITS = {
  clinicNameMax: 120,
  vetNameMax: 120,
  phoneMax: 30,
  emailMax: 254,
  addressMax: 300,
  websiteMax: 300,
  notesMax: 2000,
  /** At most 100 contacts per account (409 LIMIT_REACHED `contacts`). */
  maxContactsPerAccount: 100,
} as const;

export const CONTACT_RATE_LIMITS = {
  writePerAccount: { limit: 120, windowSec: 3600 },
} as const satisfies Record<string, RateLimit>;

export const CONTACT_RATE_SCOPES = {
  writePerAccount: 'contacts-write-sub',
} as const;
