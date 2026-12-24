// Shared rate limit of every reminder, occurrence, calendar-filter and notification-read write [NFR-011]:
// scope `reminder-write-sub`, per account.
import { REMINDER_LIMITS, REMINDER_RATE_SCOPES } from '@truffe-pet-health/shared/reminders/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

export const REMINDER_WRITE_RATE_LIMIT: RateLimitOptions = {
  scope: REMINDER_RATE_SCOPES.writePerAccount,
  key: 'sub',
  ...REMINDER_LIMITS.writePerAccount,
};
