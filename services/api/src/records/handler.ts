// Lambda `truffe-pet-health-<env>-api-records` [US-024] [US-025] [US-026] [US-027] [US-028] [US-029] [US-030]
// [FR-082] [FR-213] [NFR-010] [NFR-011]. The 10 routes of contracts/openapi.yaml (005, tag `records`, `courses`,
// `appointments`) behind one `withPlatform` router (correlation id, no-store, error model):
//   GET    /v1/pets/{petId}/records                          timeline (filters, signed cursor)
//   POST   /v1/pets/{petId}/records                          create (Idempotency-Key; 201, or 200 + Idempotent-Replay)
//   GET    /v1/pets/{petId}/records/{recordId}               one record (ETag)
//   PATCH  /v1/pets/{petId}/records/{recordId}               edit (If-Match)
//   DELETE /v1/pets/{petId}/records/{recordId}               delete (If-Match; 204, or 202 `{status: deleting}`)
//   POST   /v1/pets/{petId}/records/{recordId}/stop          stop a course (If-Match)
//   GET    /v1/pets/{petId}/records/{recordId}/doses         doses of a course in a date range
//   POST   /v1/pets/{petId}/records/{recordId}/complete      planned appointment becomes a visit (If-Match)
//   POST   /v1/pets/{petId}/records/{recordId}/cancel        cancel a planned appointment (If-Match)
//   GET    /v1/pets/{petId}/health-status                    vaccination status, conditions, courses, rabies slot
//   GET    /v1/pets/{petId}/rabies-status?date=              009: rabies status computed on read (T018)
// Every route is authenticated (JWT claims + session guard). Another owner's pet or record is 404 (no oracle).
// Logs carry ids and outcome codes only (CL-21): the domain services log, the router never logs request content.
import {
  CancelAppointmentInputSchema,
  CompleteAppointmentInputSchema,
  DeleteRecordQuerySchema,
  DosesQuerySchema,
  RecordCreateSchema,
  RecordIdParamsSchema,
  RecordPatchSchema,
  StopCourseInputSchema,
  TimelineQuerySchema,
  type CompleteAppointmentInput,
  type DeleteRecordQuery,
  type DosesQuery,
  type RecordCreate,
  type RecordPatch,
  type StopCourseInput,
  type TimelineQuery,
} from '@truffe-pet-health/shared/api/records';
import { PetIdParamsSchema } from '@truffe-pet-health/shared/api/pets';
import { ReminderIdempotencyKeySchema } from '@truffe-pet-health/shared/api/reminders';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { etagHeaders, expectedVersion } from '../pets/common.ts';
import { json, noContent } from '../platform/http.ts';
import { route, withPlatform } from '../platform/middleware/index.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import {
  completeAppointment,
  cancelAppointment,
  planAppointment,
  updatePlannedVisit,
} from './appointments.ts';
import {
  courseStatusFor,
  createCourse,
  listCourseDoses,
  stopCourse,
  updateCourse,
} from './courses.ts';
import { createRecord, type RecordCreateExtensions } from './create.ts';
import { deleteRecord } from './delete.ts';
import { getHealthStatus } from './health-status.ts';
import { RECORD_WRITE_RATE_LIMIT } from './rate-limits.ts';
import { getOwnedRecordItem, readRecordOwnerContext } from './repository.ts';
import { getRabiesStatus } from './routes/rabies-status.ts';
import { listTimeline } from './timeline.ts';
import { updateRecord, type RecordUpdateExtensions } from './update.ts';
import { loadRecordView } from './view.ts';

export { RECORD_WRITE_RATE_LIMIT };

// ---------------------------------------------------------------------------
// Hooks (plan D15): explicit registration, called at module load
// ---------------------------------------------------------------------------

let createExtensions: RecordCreateExtensions = {};
let updateExtensions: RecordUpdateExtensions = {};

/**
 * Wires the course and appointment engines (T014) into the generic create and edit services (R-10). Without it the
 * services answer 500 for medication and planned visits and write nothing. Idempotent. Returns a marker for check-bundles.
 */
export const registerRecordHooks = (): string => {
  createExtensions = { createCourse, planAppointment };
  updateExtensions = { updateCourse, updatePlannedVisit };
  return 'records.hooks-registered';
};

registerRecordHooks();
initRateLimitDeps();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

interface PetPath {
  petId: string;
}
interface RecordPath {
  petId: string;
  recordId: string;
}

const withCorrelation = (correlationId: string | undefined): { correlationId?: string } =>
  correlationId === undefined ? {} : { correlationId };

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const listRecords = route<PetPath, TimelineQuery>(
  { schemas: { path: PetIdParamsSchema, query: TimelineQuerySchema } },
  async ({ auth, path, query, correlationId }) => {
    await loadOwnedPet(auth.sub, path.petId);
    const page = await listTimeline({ sub: auth.sub, petId: path.petId, query });
    return json(200, page, { correlationId });
  },
);

export const postRecord = route<PetPath, undefined, RecordCreate>(
  {
    schemas: { path: PetIdParamsSchema, body: RecordCreateSchema },
    rateLimit: [RECORD_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const result = await createRecord(
      {
        sub: auth.sub,
        petId: path.petId,
        idempotencyKey: idempotencyKeyOf(event.headers ?? {}),
        body,
        ...withCorrelation(correlationId),
      },
      createExtensions,
    );
    const headers = etagHeaders(result.record.version);
    if (result.replay) {
      return json(200, result.record, {
        correlationId,
        headers: { ...headers, 'idempotent-replay': 'true' },
      });
    }
    return json(201, result.record, {
      correlationId,
      headers: {
        ...headers,
        location: `/v1/pets/${path.petId}/records/${result.record.recordId}`,
      },
    });
  },
);

export const getRecord = route<RecordPath>(
  { schemas: { path: RecordIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const pet = await loadOwnedPet(auth.sub, path.petId);
    const item = await getOwnedRecordItem(auth.sub, path.petId, path.recordId);
    const owner = await readRecordOwnerContext(auth.sub);
    const today = todayInZone(owner.timeZone);
    const course = item.category === 'medication' ? await courseStatusFor(item, today) : undefined;
    const view = await loadRecordView(item, { today, course, pet });
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const patchRecord = route<RecordPath, undefined, RecordPatch>(
  {
    schemas: { path: RecordIdParamsSchema, body: RecordPatchSchema },
    rateLimit: [RECORD_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const view = await updateRecord(
      {
        sub: auth.sub,
        petId: path.petId,
        recordId: path.recordId,
        expectedVersion: expectedVersion(event.headers ?? {}),
        body,
        ...withCorrelation(correlationId),
      },
      updateExtensions,
    );
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const removeRecord = route<RecordPath, DeleteRecordQuery>(
  {
    schemas: { path: RecordIdParamsSchema, query: DeleteRecordQuerySchema },
    rateLimit: [RECORD_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, query, event, correlationId }) => {
    const result = await deleteRecord({
      sub: auth.sub,
      petId: path.petId,
      recordId: path.recordId,
      expectedVersion: expectedVersion(event.headers ?? {}),
      reminders: query.reminders,
      ...withCorrelation(correlationId),
    });
    if (result.status === 'deleting') return json(202, { status: 'deleting' }, { correlationId });
    return noContent({ correlationId });
  },
);

export const postStop = route<RecordPath, undefined, StopCourseInput>(
  {
    schemas: { path: RecordIdParamsSchema, body: StopCourseInputSchema },
    rateLimit: [RECORD_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const view = await stopCourse({
      sub: auth.sub,
      petId: path.petId,
      recordId: path.recordId,
      expectedVersion: expectedVersion(event.headers ?? {}),
      body,
      ...withCorrelation(correlationId),
    });
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const listDoses = route<RecordPath, DosesQuery>(
  { schemas: { path: RecordIdParamsSchema, query: DosesQuerySchema } },
  async ({ auth, path, query, correlationId }) => {
    const doses = await listCourseDoses({
      sub: auth.sub,
      petId: path.petId,
      recordId: path.recordId,
      from: query.from,
      to: query.to,
    });
    return json(200, doses, { correlationId });
  },
);

export const postComplete = route<RecordPath, undefined, CompleteAppointmentInput>(
  {
    schemas: { path: RecordIdParamsSchema, body: CompleteAppointmentInputSchema },
    rateLimit: [RECORD_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const view = await completeAppointment({
      sub: auth.sub,
      petId: path.petId,
      recordId: path.recordId,
      expectedVersion: expectedVersion(event.headers ?? {}),
      body,
      ...withCorrelation(correlationId),
    });
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const postCancel = route<RecordPath, undefined, Record<string, never> | undefined>(
  {
    // The body is optional (`{}` or absent); anything else is refused.
    schemas: { path: RecordIdParamsSchema, body: CancelAppointmentInputSchema.optional() },
    rateLimit: [RECORD_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, event, correlationId }) => {
    const view = await cancelAppointment({
      sub: auth.sub,
      petId: path.petId,
      recordId: path.recordId,
      expectedVersion: expectedVersion(event.headers ?? {}),
      ...withCorrelation(correlationId),
    });
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const getStatus = route<PetPath>(
  { schemas: { path: PetIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const pet = await loadOwnedPet(auth.sub, path.petId);
    const status = await getHealthStatus({
      sub: auth.sub,
      petId: path.petId,
      species: String(pet.species),
      pet,
    });
    return json(200, status, { correlationId });
  },
);

export const routes: HttpRoute[] = [
  { method: 'GET', path: '/v1/pets/{petId}/records', handler: listRecords },
  { method: 'POST', path: '/v1/pets/{petId}/records', handler: postRecord },
  { method: 'GET', path: '/v1/pets/{petId}/records/{recordId}', handler: getRecord },
  { method: 'PATCH', path: '/v1/pets/{petId}/records/{recordId}', handler: patchRecord },
  { method: 'DELETE', path: '/v1/pets/{petId}/records/{recordId}', handler: removeRecord },
  { method: 'POST', path: '/v1/pets/{petId}/records/{recordId}/stop', handler: postStop },
  { method: 'GET', path: '/v1/pets/{petId}/records/{recordId}/doses', handler: listDoses },
  { method: 'POST', path: '/v1/pets/{petId}/records/{recordId}/complete', handler: postComplete },
  { method: 'POST', path: '/v1/pets/{petId}/records/{recordId}/cancel', handler: postCancel },
  { method: 'GET', path: '/v1/pets/{petId}/health-status', handler: getStatus },
  { method: 'GET', path: '/v1/pets/{petId}/rabies-status', handler: getRabiesStatus },
];

export const handler = withPlatform(httpRouter(routes));
