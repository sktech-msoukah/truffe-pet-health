// Helpers shared by the trip plan routes (010 CL-15, CL-19) [FR-164] [NFR-034]: the evaluation outcome mapping, the 409
// answers and the write rate limit applied AFTER the replay check.
import type { TravelPlanInput } from '@truffe-pet-health/shared/api/travel';
import {
  ConflictError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '../platform/errors.ts';
import { errorResponse, type HttpResponse } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { rateLimit, type HttpEvent, type PlatformContext } from '../platform/middleware/index.ts';
import type { EvaluateOutcome, Evaluation, TripInput } from './evaluate.ts';
import type { TravelProfile } from './profile.ts';
import { TRAVEL_WRITE_RATE_LIMIT } from './rate-limits.ts';
import { buildPlanView } from './plan-view.ts';
import type { TripItem } from './repository.ts';
import type { TripFields } from './write.ts';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';

/** The trip fields the evaluation reads, from a stored trip. */
export const tripInputOf = (trip: TripItem): TripInput => ({
  origin: String(trip.origin),
  destination: String(trip.destination),
  directFromOrigin: trip.directFromOrigin !== false,
  entryDate: String(trip.entryDate),
  entryTime: typeof trip.entryTime === 'string' ? trip.entryTime : null,
  returnDate: typeof trip.returnDate === 'string' ? trip.returnDate : null,
});

/** `pet_unavailable` is a 404 (no oracle), an `invalid` entry time a 400 on `entryTime`. */
export function evaluationOrThrow(outcome: EvaluateOutcome): Evaluation {
  if (outcome.status === 'ok') return outcome.evaluation;
  if (outcome.status === 'invalid') {
    throw new ValidationError({
      details: { issues: [{ path: ['body', outcome.field], code: outcome.code }] },
    });
  }
  throw new NotFoundError();
}

/** SC-m9 / NFR-014: `TravelCheckFailed` (the Logs Insights widget), codes only: never a trip, pet or destination name. */
export function logCheckFailed(
  outcome: Exclude<EvaluateOutcome, { status: 'ok' }>,
  surface: 'quick_check' | 'view',
  correlationId: string | undefined,
): void {
  logger.warn('TravelCheckFailed', {
    event: 'TravelCheckFailed',
    correlationId,
    surface,
    status: outcome.status,
    code: outcome.status === 'invalid' ? outcome.code : 'pet_unavailable',
  });
}

export const tripHashOf = (trip: TripItem): string | undefined =>
  (trip.latest as { resultHash?: string } | undefined)?.resultHash;

export const idempotencyKeyReused = (): ConflictError =>
  new ConflictError({ details: { reason: 'idempotency_key_reused' } });

/** 409 `VERSION_CONFLICT` with `details.current` = the current plan view (stored result, nothing evaluated). */
export async function versionConflict(
  sub: string,
  current: TripItem,
  profile: TravelProfile,
  now: Date,
): Promise<ConflictError> {
  const view = await buildPlanView({
    sub,
    trip: current,
    profile,
    today: todayInZone(profile.timeZone, now),
    now,
  });
  return new ConflictError({ details: { current: view } });
}

export const planFields = (
  body: TravelPlanInput,
): Pick<
  TripFields,
  | 'name'
  | 'petIds'
  | 'origin'
  | 'destination'
  | 'directFromOrigin'
  | 'entryDate'
  | 'entryTime'
  | 'returnDate'
> => ({
  name: body.name,
  petIds: [...body.petIds],
  origin: body.origin,
  destination: body.destination,
  directFromOrigin: body.directFromOrigin !== false,
  entryDate: body.entryDate,
  entryTime: body.entryTime ?? null,
  returnDate: body.returnDate ?? null,
});

/** Applies the write rate limit (`travel-write-sub`); a 429 response with `Retry-After`, or `undefined` when admitted. */
export async function admitWrite(
  event: HttpEvent,
  context: PlatformContext,
  correlationId: string | undefined,
): Promise<HttpResponse | undefined> {
  try {
    const limiter = rateLimit(TRAVEL_WRITE_RATE_LIMIT);
    await (limiter.before as (request: unknown) => Promise<void>)({ event, context });
    return undefined;
  } catch (err) {
    if (!(err instanceof RateLimitedError)) throw err;
    const retryAfter = Number(err.details?.retryAfter);
    return errorResponse(429, err.toApiError(), {
      correlationId,
      ...(Number.isFinite(retryAfter) && { headers: { 'retry-after': String(retryAfter) } }),
    });
  }
}
