// Shared rate limit of every health-record write [NFR-011]: scope `health-write-sub`, per account (300 per hour).
import { RECORD_RATE_LIMITS, RECORD_RATE_SCOPES } from '@truffe-pet-health/shared/records/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

export const RECORD_WRITE_RATE_LIMIT: RateLimitOptions = {
  scope: RECORD_RATE_SCOPES.healthWritePerAccount,
  key: 'sub',
  ...RECORD_RATE_LIMITS.healthWritePerAccount,
};
