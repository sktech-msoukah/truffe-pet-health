// Helpers shared by the rules routes (009): injected clock, the Europe/Paris day, the roles of the back office and the
// 503 mapping of an unusable stored content (fail safe: nothing is guessed, CL-14).
import { PARIS_ZONE, todayInZone } from '@truffe-pet-health/rules-engine';
import type { StaffGroup } from '@truffe-pet-health/shared/api/whoami';
import { unavailableResponse } from '../imports/routes/common.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import type { HttpResponse } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { RulesContentInvalid } from './catalog.ts';

/** Staff roles of every rules administration route (matrix: rules-editor and admin; support gets 404). */
export const RULES_STAFF_ROLES: readonly StaffGroup[] = ['rules-editor', 'admin'];

let clock: () => Date = () => new Date();

/** Current time of the rules routes. */
export const rulesNow = (): Date => clock();

/** Tests only: pass `undefined` to restore the system clock. */
export const setRulesClock = (fn: (() => Date) | undefined): void => {
  clock = fn ?? (() => new Date());
};

/** Today's date in Europe/Paris (the platform day of the public page and the back office). */
export const rulesToday = (now: Date = rulesNow()): string => todayInZone(PARIS_ZONE, now);

/**
 * Runs a route body: a stored content that cannot be used (`RulesContentInvalid`) or a `ServiceUnavailableError` becomes
 * a 503 with `Retry-After`; any other error goes to the platform error handler. Logs ids and reasons only.
 */
export async function guarded(
  correlationId: string | undefined,
  body: () => Promise<HttpResponse>,
): Promise<HttpResponse> {
  try {
    return await body();
  } catch (err) {
    const mapped =
      err instanceof RulesContentInvalid
        ? new ServiceUnavailableError({ details: { retryAfter: 2 }, cause: err })
        : err;
    const response = unavailableResponse(mapped, correlationId);
    if (response === undefined) throw err;
    logger.error('RulesUnavailable', {
      event: 'RulesUnavailable',
      correlationId: correlationId ?? 'unknown',
      errorName: err instanceof Error ? err.name : 'unknown',
      ...(err instanceof RulesContentInvalid
        ? { versionId: err.versionId, reason: err.reason }
        : {}),
    });
    return response;
  }
}
