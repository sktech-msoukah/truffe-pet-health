// Rate limits of the import routes (CL-30, ADR-0012) [NFR-011]: create per account and per IP, writes per account,
// confirm per account. Scope names and numbers live in `packages/shared/src/imports/limits.ts`.
import { IMPORT_RATE_LIMITS, IMPORT_RATE_SCOPES } from '@truffe-pet-health/shared/imports/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

export const IMPORT_CREATE_SUB_RATE_LIMIT: RateLimitOptions = {
  scope: IMPORT_RATE_SCOPES.createPerAccount,
  key: 'sub',
  ...IMPORT_RATE_LIMITS.createPerAccount,
  failOpen: false, // CL-26: paid/abusable scope, 503 when the limiter store is down
};

export const IMPORT_CREATE_IP_RATE_LIMIT: RateLimitOptions = {
  scope: IMPORT_RATE_SCOPES.createPerIp,
  key: 'ip',
  ...IMPORT_RATE_LIMITS.createPerIp,
  failOpen: false, // CL-26: paid/abusable scope, 503 when the limiter store is down
};

/** Autosave, decisions, groups, discard, retry, submit, reminder decisions (900/hour per account). */
export const IMPORT_WRITE_RATE_LIMIT: RateLimitOptions = {
  scope: IMPORT_RATE_SCOPES.writePerAccount,
  key: 'sub',
  ...IMPORT_RATE_LIMITS.writePerAccount,
};

/** Submit and retry start a paid AI run: same window as the other writes, but fail closed (CL-26). */
export const IMPORT_AI_RUN_RATE_LIMIT: RateLimitOptions = {
  ...IMPORT_WRITE_RATE_LIMIT,
  failOpen: false,
};

export const IMPORT_CONFIRM_RATE_LIMIT: RateLimitOptions = {
  scope: IMPORT_RATE_SCOPES.confirmPerAccount,
  key: 'sub',
  ...IMPORT_RATE_LIMITS.confirmPerAccount,
};
