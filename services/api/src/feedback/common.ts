// Helpers shared by the feedback routes (008) [FR-211] [FR-212] [NFR-014]: injected clock, staff role helpers and the
// 503 mapping of audit and infrastructure failures (`AuditWriteError` is a plain `Error` the platform maps to 500; the
// contract says 503, data-model 008 section 4).
import type { StaffGroup } from '@truffe-pet-health/shared/api/whoami';
import { AuditWriteError } from '../platform/audit.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import type { HttpResponse } from '../platform/http.ts';
import { unavailableResponse } from '../imports/routes/common.ts';
import { logger } from '../platform/logger.ts';

let clock: () => Date = () => new Date();

/** Current time of the feedback routes. */
export const feedbackNow = (): Date => clock();

/** Tests only: pass `undefined` to restore the system clock. */
export const setFeedbackClock = (fn: (() => Date) | undefined): void => {
  clock = fn ?? (() => new Date());
};

/** Roles that see every category (`support`, `admin`); a rules editor alone sees `rule_error` only (CL-20). */
export const seesAllCategories = (roles: readonly string[]): boolean =>
  roles.includes('support') || roles.includes('admin');

/** Roles that may resolve (CL-22). */
export const mayResolve = (roles: readonly string[]): boolean =>
  roles.includes('support') || roles.includes('admin');

export const mayViewPage = (roles: readonly string[]): boolean => roles.includes('support');

export const asRoles = (roles: readonly StaffGroup[] | undefined): readonly StaffGroup[] =>
  roles ?? [];

/** An audit failure must not let data or a URL leave: it becomes a 503 (details `retryAfter`, never the cause). */
export const toUnavailable = (err: unknown): unknown =>
  err instanceof AuditWriteError
    ? new ServiceUnavailableError({ details: { retryAfter: 2 }, cause: err })
    : err;

/** Data-free log line of a 503 (CR-09): the action, the correlation id and the error class only. */
export const logAuditWriteFailed = (
  action: string,
  correlationId: string | undefined,
  err: unknown,
): void => {
  logger.error('AuditWriteFailed', {
    event: 'AuditWriteFailed',
    action,
    correlationId: correlationId ?? 'unknown',
    errorName: err instanceof Error ? err.name : 'unknown',
  });
};

/**
 * Runs a route body: an `AuditWriteError` or a `ServiceUnavailableError` becomes a 503 response with `Retry-After`;
 * any other error is rethrown to the platform error handler.
 */
export async function guarded(
  correlationId: string | undefined,
  body: () => Promise<HttpResponse>,
  action = 'feedback',
): Promise<HttpResponse> {
  try {
    return await body();
  } catch (err) {
    const unavailable = unavailableResponse(toUnavailable(err), correlationId);
    if (unavailable !== undefined) {
      logAuditWriteFailed(action, correlationId, err);
      return unavailable;
    }
    throw err;
  }
}
