// Rate limits of the rules routes (009 CL-15 to CL-27, ADR-0012) [NFR-011]. Scope names and numbers live in the shared
// packages. The public route has no per-caller limit here: API Gateway throttles it (route rate 5 / burst 10, T035).
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { RULES_RATE_LIMITS, RULES_RATE_SCOPES } from '@truffe-pet-health/shared/rules/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

/** Back office reads (overview, version view): the shared staff read budget, per account. */
export const RULES_ADMIN_READ_RATE_LIMIT: readonly RateLimitOptions[] = [
  { scope: ACCOUNT_RATE_SCOPES.adminRead, key: 'sub', ...ACCOUNT_LIMITS.adminRead },
];

/** Draft create, update, discard, publication and verification (T021, T022, T023). */
export const RULES_ADMIN_WRITE_RATE_LIMIT: readonly RateLimitOptions[] = [
  { scope: RULES_RATE_SCOPES.adminWriteSub, key: 'sub', ...RULES_RATE_LIMITS.adminWriteSub },
];

/** Reference case runs (T022). */
export const RULES_RUN_RATE_LIMIT: readonly RateLimitOptions[] = [
  { scope: RULES_RATE_SCOPES.runSub, key: 'sub', ...RULES_RATE_LIMITS.runSub },
];
