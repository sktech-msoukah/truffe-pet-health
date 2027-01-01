// Rate limits of `POST /v1/feedback` (CL-17, ADR-0012) [NFR-011]: 10/hour per account and 30/hour per IP. Scope names and
// numbers live in `packages/shared/src/feedback/limits.ts`.
import {
  FEEDBACK_RATE_LIMITS,
  FEEDBACK_RATE_SCOPES,
} from '@truffe-pet-health/shared/feedback/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

export const FEEDBACK_CREATE_SUB_RATE_LIMIT: RateLimitOptions = {
  scope: FEEDBACK_RATE_SCOPES.createSub,
  key: 'sub',
  ...FEEDBACK_RATE_LIMITS.createSub,
  failOpen: false, // CL-26: paid/abusable scope, 503 when the limiter store is down
};

export const FEEDBACK_CREATE_IP_RATE_LIMIT: RateLimitOptions = {
  scope: FEEDBACK_RATE_SCOPES.createIp,
  key: 'ip',
  ...FEEDBACK_RATE_LIMITS.createIp,
  failOpen: false, // CL-26: paid/abusable scope, 503 when the limiter store is down
};
