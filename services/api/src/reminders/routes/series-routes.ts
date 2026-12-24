// Reminder series routes of `api-reminders` (contract /v1/reminders) [US-033] [US-035] [FR-090] [FR-091] [FR-097]
// [NFR-010] [NFR-011]:
//   POST   /v1/reminders                     create (Idempotency-Key; 201, or 200 + Idempotent-Replay on a retry)
//   GET    /v1/reminders                     list (?petId, ?state)
//   GET    /v1/reminders/{seriesId}          series, current occurrence, history (ETag)
//   DELETE /v1/reminders/{seriesId}          If-Match; 204, or 202 `{status: deleting}` for a very large series
//   POST   /v1/reminders/{seriesId}/cancel   If-Match; 200 (also when already cancelled)
// Ownership (`loadOwnedPet`, `findOwnedSeries`: 404 without oracle) and the archived-pet rules live in the domain
// functions of `../series.ts`. The router (`reminders/handler.ts`, T027) registers `seriesRoutes`.
import {
  ListRemindersQuerySchema,
  ReminderCreateSchema,
  ReminderIdempotencyKeySchema,
  ReminderListSchema,
  ReminderSeriesDetailSchema,
  SeriesIdParamsSchema,
  type ListRemindersQuery,
  type ReminderCreate,
} from '@truffe-pet-health/shared/api/reminders';
import { REMINDER_LIMITS, REMINDER_RATE_SCOPES } from '@truffe-pet-health/shared/reminders/limits';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import { json, noContent, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import type { RateLimitOptions } from '../../platform/middleware/rate-limit.ts';
import { validationFailed } from '../../platform/middleware/validate.ts';
import type { HttpRoute } from '../../platform/router.ts';
import {
  cancelSeries,
  createSeries,
  deleteSeries,
  getSeries,
  listSeries,
  type SeriesDetailResult,
} from '../series.ts';

export const REMINDER_WRITE_RATE_LIMIT: RateLimitOptions = {
  scope: REMINDER_RATE_SCOPES.writePerAccount,
  key: 'sub',
  ...REMINDER_LIMITS.writePerAccount,
};

const idempotencyKeyOf = (headers: Record<string, string | undefined>): string => {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  const parsed = ReminderIdempotencyKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw validationFailed([
      {
        path: ['header', 'Idempotency-Key'],
        code: raw === undefined ? 'required' : 'invalid_format',
      },
    ]);
  }
  return parsed.data;
};

const detailBody = (result: SeriesDetailResult) =>
  parseResponseBody(ReminderSeriesDetailSchema, {
    series: result.series,
    current: result.current,
    history: result.history,
  });

export const postReminder = route<undefined, undefined, ReminderCreate>(
  { schemas: { body: ReminderCreateSchema }, rateLimit: [REMINDER_WRITE_RATE_LIMIT] },
  async ({ auth, body, event, correlationId }) => {
    const result = await createSeries({
      sub: auth.sub,
      idempotencyKey: idempotencyKeyOf(event.headers ?? {}),
      body,
      ...(correlationId === undefined ? {} : { correlationId }),
    });
    const headers = etagHeaders(result.series.version);
    if (result.replay) {
      return json(200, detailBody(result), {
        correlationId,
        headers: { ...headers, 'idempotent-replay': 'true' },
      });
    }
    return json(201, detailBody(result), {
      correlationId,
      headers: { ...headers, location: `/v1/reminders/${result.seriesId}` },
    });
  },
);

export const listReminders = route<undefined, ListRemindersQuery>(
  { schemas: { query: ListRemindersQuerySchema } },
  async ({ auth, query, correlationId }) => {
    const items = await listSeries({
      sub: auth.sub,
      state: query.state,
      ...(query.petId === undefined ? {} : { petId: query.petId }),
    });
    return json(200, parseResponseBody(ReminderListSchema, { items }), { correlationId });
  },
);

export const getReminder = route<{ seriesId: string }>(
  { schemas: { path: SeriesIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const result = await getSeries(auth.sub, path.seriesId);
    return json(200, detailBody(result), {
      correlationId,
      headers: etagHeaders(result.version),
    });
  },
);

export const deleteReminder = route<{ seriesId: string }>(
  { schemas: { path: SeriesIdParamsSchema }, rateLimit: [REMINDER_WRITE_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    const result = await deleteSeries({
      sub: auth.sub,
      seriesId: path.seriesId,
      expectedVersion: expectedVersion(event.headers ?? {}),
      ...(correlationId === undefined ? {} : { correlationId }),
    });
    if (result.status === 'deleting') return json(202, { status: 'deleting' }, { correlationId });
    return noContent({ correlationId });
  },
);

export const cancelReminder = route<{ seriesId: string }>(
  { schemas: { path: SeriesIdParamsSchema }, rateLimit: [REMINDER_WRITE_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    const result = await cancelSeries({
      sub: auth.sub,
      seriesId: path.seriesId,
      expectedVersion: expectedVersion(event.headers ?? {}),
      ...(correlationId === undefined ? {} : { correlationId }),
    });
    return json(200, detailBody(result), {
      correlationId,
      headers: etagHeaders(result.version),
    });
  },
);

/** Routes for the `reminders/handler.ts` router (T027). */
export const seriesRoutes: HttpRoute[] = [
  { method: 'POST', path: '/v1/reminders', handler: postReminder },
  { method: 'GET', path: '/v1/reminders', handler: listReminders },
  { method: 'GET', path: '/v1/reminders/{seriesId}', handler: getReminder },
  { method: 'DELETE', path: '/v1/reminders/{seriesId}', handler: deleteReminder },
  { method: 'POST', path: '/v1/reminders/{seriesId}/cancel', handler: cancelReminder },
];
