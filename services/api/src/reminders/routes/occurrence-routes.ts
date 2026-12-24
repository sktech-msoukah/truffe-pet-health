// Occurrence routes of `api-reminders` (T016) [US-032] [US-034] [US-035] [FR-086] [FR-088] [FR-093] [FR-094] [FR-095]
// [FR-096] [NFR-034]:
//   GET    /v1/occurrences/{occurrenceId}              materialised or projected, `ETag`
//   PATCH  /v1/occurrences/{occurrenceId}              edit this / this and following, `If-Match`
//   POST   /v1/occurrences/{occurrenceId}/done         `Idempotency-Key`, no `If-Match`; replay -> 200 + `Idempotent-Replay`
//   POST   /v1/occurrences/{occurrenceId}/snooze       `If-Match`
//   DELETE /v1/occurrences/{occurrenceId}/snooze       `If-Match`
//   POST   /v1/occurrences/{occurrenceId}/skip         `If-Match`
//   POST   /v1/occurrences/{occurrenceId}/reschedule   `If-Match`
// The id `<petId>.<seriesId>.<seq>` is decoded here; an undecodable id, a foreign pet or series is a 404 (the domain
// functions load the pet through `loadOwnedPet`). Read-only reasons (`pet_not_active`, `occurrence_closed`,
// `occurrence_not_current`) and the 409 `VERSION_CONFLICT` with `details.current` come from the domain errors.
// The ETag of a projected occurrence is the series version. The router (T027) registers `occurrenceRoutes`.
import {
  DoneInputSchema,
  OccurrenceEditSchema,
  OccurrenceIdParamsSchema,
  RescheduleInputSchema,
  ReminderIdempotencyKeySchema,
  SkipInputSchema,
  SnoozeInputSchema,
  type DoneInput,
  type OccurrenceEdit,
  type RescheduleInput,
  type SkipInput,
  type SnoozeInput,
} from '@truffe-pet-health/shared/api/reminders';
import {
  KeyFormatError,
  decodeOccurrenceRef,
  type OccurrenceRef,
} from '@truffe-pet-health/shared/model/keys';
import { REMINDER_LIMITS, REMINDER_RATE_SCOPES } from '@truffe-pet-health/shared/reminders/limits';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import { NotFoundError } from '../../platform/errors.ts';
import { ok } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import type { RateLimitOptions } from '../../platform/middleware/rate-limit.ts';
import { validationFailed } from '../../platform/middleware/validate.ts';
import type { HttpRoute } from '../../platform/router.ts';
import {
  doneOccurrence,
  editOccurrence,
  getOccurrence,
  rescheduleOccurrence,
  skipOccurrence,
  snoozeOccurrence,
  unsnoozeOccurrence,
} from '../occurrences.ts';

/** Every occurrence write counts against the reminder write budget of the account (CL-14). */
export const OCCURRENCE_WRITE_RATE_LIMITS: readonly RateLimitOptions[] = [
  {
    scope: REMINDER_RATE_SCOPES.writePerAccount,
    key: 'sub',
    ...REMINDER_LIMITS.writePerAccount,
  },
];

export interface OccurrenceRouteDeps {
  now: () => Date;
}
const defaultDeps: OccurrenceRouteDeps = { now: () => new Date() };
let deps: OccurrenceRouteDeps = defaultDeps;
/** Tests only. */
export const setOccurrenceRouteDeps = (next: Partial<OccurrenceRouteDeps> | undefined): void => {
  deps = { ...defaultDeps, ...next };
};

interface PathParams {
  occurrenceId: string;
}

/** Composite id to reference; anything undecodable is a 404 (no hint about what exists). */
const refOf = (occurrenceId: string): OccurrenceRef => {
  try {
    return decodeOccurrenceRef(occurrenceId);
  } catch (err) {
    if (err instanceof KeyFormatError) throw new NotFoundError();
    throw err;
  }
};

const header = (headers: Record<string, string | undefined>, name: string): string | undefined =>
  headers[name] ?? headers[name.toLowerCase()];

const idempotencyKeyOf = (headers: Record<string, string | undefined>): string => {
  const raw = header(headers, 'idempotency-key');
  const parsed = ReminderIdempotencyKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw validationFailed([
      {
        path: ['header', 'Idempotency-Key'],
        code: raw === undefined || raw === '' ? 'required' : 'invalid_format',
      },
    ]);
  }
  return parsed.data;
};

export const getOccurrenceRoute = route<PathParams>(
  { schemas: { path: OccurrenceIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const { etagVersion, ...detail } = await getOccurrence(
      auth.sub,
      refOf(path.occurrenceId),
      deps.now(),
    );
    return ok(detail, { correlationId, headers: etagHeaders(etagVersion) });
  },
);

export const patchOccurrenceRoute = route<PathParams, undefined, OccurrenceEdit>(
  {
    schemas: { path: OccurrenceIdParamsSchema, body: OccurrenceEditSchema },
    rateLimit: OCCURRENCE_WRITE_RATE_LIMITS,
  },
  async ({ auth, event, path, body, correlationId }) => {
    const version = expectedVersion(event.headers ?? {});
    const { etagVersion, ...result } = await editOccurrence({
      sub: auth.sub,
      ref: refOf(path.occurrenceId),
      expectedVersion: version,
      body,
      now: deps.now(),
    });
    return ok(result, { correlationId, headers: etagHeaders(etagVersion) });
  },
);

export const postDone = route<PathParams, undefined, DoneInput | undefined>(
  {
    schemas: { path: OccurrenceIdParamsSchema, body: DoneInputSchema.optional() },
    rateLimit: OCCURRENCE_WRITE_RATE_LIMITS,
  },
  async ({ auth, event, path, body, correlationId }) => {
    const idempotencyKey = idempotencyKeyOf(event.headers ?? {});
    const { etagVersion, result, replay } = await doneOccurrence({
      sub: auth.sub,
      ref: refOf(path.occurrenceId),
      idempotencyKey,
      ...(body?.completedOn !== undefined && { completedOn: body.completedOn }),
      now: deps.now(),
      ...(correlationId !== undefined && { correlationId }),
    });
    return ok(result, {
      correlationId,
      headers: { ...etagHeaders(etagVersion), ...(replay && { 'idempotent-replay': 'true' }) },
    });
  },
);

export const postSnooze = route<PathParams, undefined, SnoozeInput>(
  {
    schemas: { path: OccurrenceIdParamsSchema, body: SnoozeInputSchema },
    rateLimit: OCCURRENCE_WRITE_RATE_LIMITS,
  },
  async ({ auth, event, path, body, correlationId }) => {
    const version = expectedVersion(event.headers ?? {});
    const { etagVersion, ...result } = await snoozeOccurrence({
      sub: auth.sub,
      ref: refOf(path.occurrenceId),
      expectedVersion: version,
      snooze: body,
      now: deps.now(),
    });
    return ok(result, { correlationId, headers: etagHeaders(etagVersion) });
  },
);

export const deleteSnooze = route<PathParams>(
  { schemas: { path: OccurrenceIdParamsSchema }, rateLimit: OCCURRENCE_WRITE_RATE_LIMITS },
  async ({ auth, event, path, correlationId }) => {
    const version = expectedVersion(event.headers ?? {});
    const { etagVersion, ...result } = await unsnoozeOccurrence({
      sub: auth.sub,
      ref: refOf(path.occurrenceId),
      expectedVersion: version,
      now: deps.now(),
    });
    return ok(result, { correlationId, headers: etagHeaders(etagVersion) });
  },
);

export const postSkip = route<PathParams, undefined, SkipInput | undefined>(
  {
    schemas: { path: OccurrenceIdParamsSchema, body: SkipInputSchema.optional() },
    rateLimit: OCCURRENCE_WRITE_RATE_LIMITS,
  },
  async ({ auth, event, path, body, correlationId }) => {
    const version = expectedVersion(event.headers ?? {});
    const { etagVersion, ...result } = await skipOccurrence({
      sub: auth.sub,
      ref: refOf(path.occurrenceId),
      expectedVersion: version,
      ...(body !== undefined && { body }),
      now: deps.now(),
      ...(correlationId !== undefined && { correlationId }),
    });
    return ok(result, { correlationId, headers: etagHeaders(etagVersion) });
  },
);

export const postReschedule = route<PathParams, undefined, RescheduleInput>(
  {
    schemas: { path: OccurrenceIdParamsSchema, body: RescheduleInputSchema },
    rateLimit: OCCURRENCE_WRITE_RATE_LIMITS,
  },
  async ({ auth, event, path, body, correlationId }) => {
    const version = expectedVersion(event.headers ?? {});
    const { etagVersion, ...result } = await rescheduleOccurrence({
      sub: auth.sub,
      ref: refOf(path.occurrenceId),
      expectedVersion: version,
      body,
      now: deps.now(),
    });
    return ok(result, { correlationId, headers: etagHeaders(etagVersion) });
  },
);

/** Routes for the `reminders/handler.ts` router (T027). */
export const occurrenceRoutes: HttpRoute[] = [
  { method: 'GET', path: '/v1/occurrences/{occurrenceId}', handler: getOccurrenceRoute },
  { method: 'PATCH', path: '/v1/occurrences/{occurrenceId}', handler: patchOccurrenceRoute },
  { method: 'POST', path: '/v1/occurrences/{occurrenceId}/done', handler: postDone },
  { method: 'POST', path: '/v1/occurrences/{occurrenceId}/snooze', handler: postSnooze },
  { method: 'DELETE', path: '/v1/occurrences/{occurrenceId}/snooze', handler: deleteSnooze },
  { method: 'POST', path: '/v1/occurrences/{occurrenceId}/skip', handler: postSkip },
  { method: 'POST', path: '/v1/occurrences/{occurrenceId}/reschedule', handler: postReschedule },
];
