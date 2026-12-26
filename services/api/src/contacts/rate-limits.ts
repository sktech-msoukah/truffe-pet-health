// Shared rate limit of every vet-contact write [NFR-011]: scope `contacts-write-sub`, per account (120 per hour).
import {
  CONTACT_RATE_LIMITS,
  CONTACT_RATE_SCOPES,
} from '@truffe-pet-health/shared/contacts/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

export const CONTACT_WRITE_RATE_LIMIT: RateLimitOptions = {
  scope: CONTACT_RATE_SCOPES.writePerAccount,
  key: 'sub',
  ...CONTACT_RATE_LIMITS.writePerAccount,
};
