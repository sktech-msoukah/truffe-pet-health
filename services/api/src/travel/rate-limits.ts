// Rate limits of the travel routes (010 CL-25) [NFR-011]: scope names and numbers live in the shared package.
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

const HOUR_SEC = 3600;

/** Quick check (`POST /v1/travel-checks`): 60 per hour per `sub`. */
export const TRAVEL_CHECK_RATE_LIMIT: readonly RateLimitOptions[] = [
  {
    scope: TRAVEL_LIMITS.rateScopes.check,
    key: 'sub',
    limit: TRAVEL_LIMITS.rateLimitPerHour,
    windowSec: HOUR_SEC,
  },
];

/** Create, update, delete and deadline reminders: 60 per hour per `sub`. Reads use the stage throttle. */
export const TRAVEL_WRITE_RATE_LIMIT: readonly RateLimitOptions[] = [
  {
    scope: TRAVEL_LIMITS.rateScopes.write,
    key: 'sub',
    limit: TRAVEL_LIMITS.rateLimitPerHour,
    windowSec: HOUR_SEC,
  },
];
