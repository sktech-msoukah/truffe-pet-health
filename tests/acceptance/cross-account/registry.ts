/**
 * Cross-account route registry [PFR-026, NFR-010].
 *
 * NFR-010: no user may read or modify another user's resources, and such attempts
 * MUST return "not found" (HTTP 404, never 403, so the existence of the resource is not revealed).
 *
 * How to add an entry (from slice 001 onwards): in the slice that introduces an
 * owner-scoped route, append an object to `crossAccountRegistry` below:
 *
 *   {
 *     routeKey: 'GET /pets/{petId}',
 *     buildRequest: (owner) => ({ method: 'GET', path: `/pets/${owner.resourceIds['petId']}` }),
 *     expectedStatus: 404,
 *   }
 *
 * `buildRequest` receives identifiers of resources owned by user A and returns the request
 * that user B (a different, signed-in user) will send. The suite asserts the response is 404.
 * `routeKey` is `METHOD /path` and must be unique in the registry.
 */
import { readFileSync } from 'node:fs';

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** Identifiers of the resources owned by user A, supplied by the acceptance environment. */
export interface OwnerIds {
  readonly ownerId: string;
  /** Extra resource ids keyed by name, e.g. `petId`. */
  readonly resourceIds: Readonly<Record<string, string>>;
}

export interface CrossAccountRequest {
  readonly method: HttpMethod;
  /** Path relative to the API base URL, starting with `/`. */
  readonly path: string;
  readonly body?: unknown;
  /** Extra headers (003: `If-Match`, `Idempotency-Key`), so that header validation never answers before ownership. */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface CrossAccountEntry {
  /** `METHOD /path`, unique across the registry. */
  readonly routeKey: string;
  readonly buildRequest: (ownerIds: OwnerIds) => CrossAccountRequest;
  /** Always 404: cross-account access must look like a missing resource (NFR-010). */
  readonly expectedStatus: 404;
}

/**
 * Slices append their entries here. Empty in 000: the suite is skipped with a note.
 * From 002: the export-by-id routes (user B must get 404 on user A's export, FR-190/NFR-010).
 */
/**
 * 003 [NFR-010] [US-020..US-023]: user B on user A's `petId`, `weightId` and `photoId` (16 id-bearing routes; the 3
 * collection routes act on the token `sub` only and are in `selfOnlyRoutes`). Bodies and headers are valid, so the
 * 404 can only come from the ownership check, never from validation.
 */
function petEntries(): CrossAccountEntry[] {
  const pet = (o: OwnerIds): string => `/v1/pets/${o.resourceIds.petId}`;
  const ifMatch = { 'if-match': '"v1"' };
  const e = (routeKey: string, build: (o: OwnerIds) => CrossAccountRequest): CrossAccountEntry => ({
    routeKey,
    buildRequest: build,
    expectedStatus: 404,
  });
  const weight = { date: '2020-01-01', kg: 10 };
  return [
    e('GET /v1/pets/{petId}', (o) => ({ method: 'GET', path: pet(o) })),
    e('PATCH /v1/pets/{petId}', (o) => ({
      method: 'PATCH',
      path: pet(o),
      body: { name: 'Rex' },
      headers: ifMatch,
    })),
    e('PUT /v1/pets/{petId}/identification', (o) => ({
      method: 'PUT',
      path: `${pet(o)}/identification`,
      body: { type: 'microchip', number: '250268500123456' },
    })),
    e('DELETE /v1/pets/{petId}/identification', (o) => ({
      method: 'DELETE',
      path: `${pet(o)}/identification`,
      headers: ifMatch,
    })),
    e('PUT /v1/pets/{petId}/passport', (o) => ({
      method: 'PUT',
      path: `${pet(o)}/passport`,
      body: { number: 'FR123456' },
    })),
    e('DELETE /v1/pets/{petId}/passport', (o) => ({
      method: 'DELETE',
      path: `${pet(o)}/passport`,
      headers: ifMatch,
    })),
    e('POST /v1/pets/{petId}/status', (o) => ({
      method: 'POST',
      path: `${pet(o)}/status`,
      body: { status: 'deceased' },
      headers: ifMatch,
    })),
    e('POST /v1/pets/{petId}/deletion', (o) => ({
      method: 'POST',
      path: `${pet(o)}/deletion`,
      body: { confirmName: 'Rex' },
    })),
    e('POST /v1/pets/{petId}/photo/uploads', (o) => ({
      method: 'POST',
      path: `${pet(o)}/photo/uploads`,
      body: { contentType: 'image/jpeg', sizeBytes: 1000 },
    })),
    e('GET /v1/pets/{petId}/photo/uploads/{photoId}', (o) => ({
      method: 'GET',
      path: `${pet(o)}/photo/uploads/${o.resourceIds.photoId}`,
    })),
    e('PUT /v1/pets/{petId}/photo/crop', (o) => ({
      method: 'PUT',
      path: `${pet(o)}/photo/crop`,
      body: { photoId: o.resourceIds.photoId, crop: { left: 0, top: 0, size: 1 } },
    })),
    e('DELETE /v1/pets/{petId}/photo', (o) => ({ method: 'DELETE', path: `${pet(o)}/photo` })),
    e('GET /v1/pets/{petId}/weights', (o) => ({ method: 'GET', path: `${pet(o)}/weights` })),
    e('POST /v1/pets/{petId}/weights', (o) => ({
      method: 'POST',
      path: `${pet(o)}/weights`,
      body: weight,
      headers: { 'idempotency-key': 'cross-account-key-0001' },
    })),
    e('PUT /v1/pets/{petId}/weights/{weightId}', (o) => ({
      method: 'PUT',
      path: `${pet(o)}/weights/${o.resourceIds.weightId}`,
      body: weight,
      headers: ifMatch,
    })),
    e('DELETE /v1/pets/{petId}/weights/{weightId}', (o) => ({
      method: 'DELETE',
      path: `${pet(o)}/weights/${o.resourceIds.weightId}`,
      headers: ifMatch,
    })),
  ];
}

/**
 * 004 [NFR-010] [US-031..US-035]: user B on user A's `petId` (create and `?petId` list filter), `seriesId` and
 * `occurrenceId` (12 foreign-id routes). The other 6 authenticated routes (3 calendar, list reminders without petId,
 * 3 notification routes) act
 * on the token `sub` only and are in `selfOnlyRoutes`: a notification id of user A sent by user B is simply not in B's
 * partition, so it is a no-op and never reveals anything. Bodies and headers are valid, so the 404 can only come from
 * the ownership check. `ACCEPTANCE_RESOURCE_IDS` must carry `petId`, `seriesId` and `occurrenceId` of user A.
 */
function reminderEntries(): CrossAccountEntry[] {
  const series = (o: OwnerIds): string => `/v1/reminders/${o.resourceIds.seriesId}`;
  const occ = (o: OwnerIds): string => `/v1/occurrences/${o.resourceIds.occurrenceId}`;
  const ifMatch = { 'if-match': '"v1"' };
  const e = (routeKey: string, build: (o: OwnerIds) => CrossAccountRequest): CrossAccountEntry => ({
    routeKey,
    buildRequest: build,
    expectedStatus: 404,
  });
  return [
    e('POST /v1/reminders', (o) => ({
      method: 'POST',
      path: '/v1/reminders',
      body: {
        petId: o.resourceIds.petId,
        title: 'Rabies booster',
        category: 'vaccination',
        dueDate: '2030-01-01',
        recurrence: { type: 'none' },
        leadDays: [7],
      },
      headers: { 'idempotency-key': 'cross-account-key-0004' },
    })),
    e('GET /v1/reminders?petId={petId}', (o) => ({
      method: 'GET',
      path: `/v1/reminders?petId=${o.resourceIds.petId}`,
    })),
    e('GET /v1/reminders/{seriesId}', (o) => ({ method: 'GET', path: series(o) })),
    e('DELETE /v1/reminders/{seriesId}', (o) => ({
      method: 'DELETE',
      path: series(o),
      headers: ifMatch,
    })),
    e('POST /v1/reminders/{seriesId}/cancel', (o) => ({
      method: 'POST',
      path: `${series(o)}/cancel`,
      headers: ifMatch,
    })),
    e('GET /v1/occurrences/{occurrenceId}', (o) => ({ method: 'GET', path: occ(o) })),
    e('PATCH /v1/occurrences/{occurrenceId}', (o) => ({
      method: 'PATCH',
      path: occ(o),
      body: { scope: 'this', changes: { title: 'Renamed' } },
      headers: ifMatch,
    })),
    e('POST /v1/occurrences/{occurrenceId}/done', (o) => ({
      method: 'POST',
      path: `${occ(o)}/done`,
      body: {},
      headers: { 'idempotency-key': 'cross-account-key-0005' },
    })),
    e('POST /v1/occurrences/{occurrenceId}/snooze', (o) => ({
      method: 'POST',
      path: `${occ(o)}/snooze`,
      body: { preset: '1d' },
      headers: ifMatch,
    })),
    e('DELETE /v1/occurrences/{occurrenceId}/snooze', (o) => ({
      method: 'DELETE',
      path: `${occ(o)}/snooze`,
      headers: ifMatch,
    })),
    e('POST /v1/occurrences/{occurrenceId}/skip', (o) => ({
      method: 'POST',
      path: `${occ(o)}/skip`,
      body: { reason: 'not needed' },
      headers: ifMatch,
    })),
    e('POST /v1/occurrences/{occurrenceId}/reschedule', (o) => ({
      method: 'POST',
      path: `${occ(o)}/reschedule`,
      body: { dueDate: '2030-02-01' },
      headers: ifMatch,
    })),
  ];
}

/**
 * 005 [NFR-010] [US-018] [US-019] [US-024..US-030]: user B on user A's `petId`, `recordId`, and on the dose and
 * appointment occurrences of user A (`doseOccurrenceId`, `appointmentOccurrenceId`).
 * - The 10 `api-records` routes are foreign-id entries (timeline, create, read, edit, delete, stop, doses, complete,
 *   cancel, health status). `GET /v1/dashboard` takes no id and only reads the caller's partition: it is in
 *   `selfOnlyRoutes`, and the dev acceptance suite checks that user B's dashboard never lists user A's items.
 * - The dose and appointment branches of the 004 occurrence routes (done, skip, snooze, edit, reschedule) are the same
 *   routes as 004 with a managed occurrence id: the `?kind=dose` / `?kind=appointment` suffix only keeps the keys
 *   unique (the request path carries no query). User B must get 404 before any `managed_by_record` answer (409).
 * - Also read (`GET` occurrence), snooze removal (`DELETE .../snooze`), appointment snooze and the three series routes
 *   (`GET`, `DELETE`, `POST .../cancel` on `/v1/reminders/{seriesId}`, the 004 contract has no series `PATCH`) with the
 *   dose or appointment `seriesId` (`doseSeriesId`, `appointmentSeriesId`): user B must get 404 before any
 *   `managed_by_record` answer.
 * Bodies, queries and headers are valid, so the 404 can only come from the ownership check.
 * `ACCEPTANCE_RESOURCE_IDS` must carry `petId`, `recordId`, `doseOccurrenceId`, `appointmentOccurrenceId`,
 * `doseSeriesId` and `appointmentSeriesId` of user A.
 */
function recordEntries(): CrossAccountEntry[] {
  const rec = (o: OwnerIds): string => `/v1/pets/${o.resourceIds.petId}/records`;
  const one = (o: OwnerIds): string => `${rec(o)}/${o.resourceIds.recordId}`;
  const ifMatch = { 'if-match': '"v1"' };
  const e = (routeKey: string, build: (o: OwnerIds) => CrossAccountRequest): CrossAccountEntry => ({
    routeKey,
    buildRequest: build,
    expectedStatus: 404,
  });
  const dose = (o: OwnerIds): string => `/v1/occurrences/${o.resourceIds.doseOccurrenceId}`;
  const appointment = (o: OwnerIds): string =>
    `/v1/occurrences/${o.resourceIds.appointmentOccurrenceId}`;
  const doseSeries = (o: OwnerIds): string => `/v1/reminders/${o.resourceIds.doseSeriesId}`;
  const appointmentSeries = (o: OwnerIds): string =>
    `/v1/reminders/${o.resourceIds.appointmentSeriesId}`;
  return [
    e('GET /v1/pets/{petId}/records', (o) => ({ method: 'GET', path: rec(o) })),
    e('POST /v1/pets/{petId}/records', (o) => ({
      method: 'POST',
      path: rec(o),
      body: {
        category: 'condition',
        name: 'Grass allergy',
        conditionType: 'allergy',
      },
      headers: { 'idempotency-key': 'cross-account-key-0006' },
    })),
    e('GET /v1/pets/{petId}/records/{recordId}', (o) => ({ method: 'GET', path: one(o) })),
    e('PATCH /v1/pets/{petId}/records/{recordId}', (o) => ({
      method: 'PATCH',
      path: one(o),
      body: { category: 'condition', notes: 'cross-account' },
      headers: ifMatch,
    })),
    e('DELETE /v1/pets/{petId}/records/{recordId}', (o) => ({
      method: 'DELETE',
      path: one(o),
      headers: ifMatch,
    })),
    e('POST /v1/pets/{petId}/records/{recordId}/stop', (o) => ({
      method: 'POST',
      path: `${one(o)}/stop`,
      body: { stoppedOn: '2030-01-01' },
      headers: ifMatch,
    })),
    e('GET /v1/pets/{petId}/records/{recordId}/doses', (o) => ({
      method: 'GET',
      path: `${one(o)}/doses?from=2030-01-01&to=2030-01-31`,
    })),
    e('POST /v1/pets/{petId}/records/{recordId}/complete', (o) => ({
      method: 'POST',
      path: `${one(o)}/complete`,
      body: { date: '2020-01-01', visitType: 'check_up' },
      headers: ifMatch,
    })),
    e('POST /v1/pets/{petId}/records/{recordId}/cancel', (o) => ({
      method: 'POST',
      path: `${one(o)}/cancel`,
      body: {},
      headers: ifMatch,
    })),
    e('GET /v1/pets/{petId}/health-status', (o) => ({
      method: 'GET',
      path: `/v1/pets/${o.resourceIds.petId}/health-status`,
    })),
    // 009 [NFR-010] [US-051] (CL-10, CL-14): the rabies status is computed on read. The ownership check comes before the
    // `date` range check, so user B gets 404 on user A's pet whatever the date.
    e('GET /v1/pets/{petId}/rabies-status', (o) => ({
      method: 'GET',
      path: `/v1/pets/${o.resourceIds.petId}/rabies-status?date=2026-12-01`,
    })),
    // Dose occurrences (current or past dose: done and skip are allowed for the owner).
    e('POST /v1/occurrences/{occurrenceId}/done?kind=dose', (o) => ({
      method: 'POST',
      path: `${dose(o)}/done`,
      body: {},
      headers: { 'idempotency-key': 'cross-account-key-0007' },
    })),
    e('POST /v1/occurrences/{occurrenceId}/skip?kind=dose', (o) => ({
      method: 'POST',
      path: `${dose(o)}/skip`,
      body: { reason: 'not needed' },
      headers: ifMatch,
    })),
    e('POST /v1/occurrences/{occurrenceId}/snooze?kind=dose', (o) => ({
      method: 'POST',
      path: `${dose(o)}/snooze`,
      body: { preset: '1d' },
      headers: ifMatch,
    })),
    e('PATCH /v1/occurrences/{occurrenceId}?kind=dose', (o) => ({
      method: 'PATCH',
      path: dose(o),
      body: { scope: 'this', changes: { title: 'Renamed' } },
      headers: ifMatch,
    })),
    e('POST /v1/occurrences/{occurrenceId}/reschedule?kind=dose', (o) => ({
      method: 'POST',
      path: `${dose(o)}/reschedule`,
      body: { dueDate: '2030-02-01' },
      headers: ifMatch,
    })),
    e('GET /v1/occurrences/{occurrenceId}?kind=dose', (o) => ({ method: 'GET', path: dose(o) })),
    e('DELETE /v1/occurrences/{occurrenceId}/snooze?kind=dose', (o) => ({
      method: 'DELETE',
      path: `${dose(o)}/snooze`,
      headers: ifMatch,
    })),
    e('GET /v1/reminders/{seriesId}?kind=dose', (o) => ({ method: 'GET', path: doseSeries(o) })),
    e('DELETE /v1/reminders/{seriesId}?kind=dose', (o) => ({
      method: 'DELETE',
      path: doseSeries(o),
      headers: ifMatch,
    })),
    e('POST /v1/reminders/{seriesId}/cancel?kind=dose', (o) => ({
      method: 'POST',
      path: `${doseSeries(o)}/cancel`,
      headers: ifMatch,
    })),
    // Appointment occurrences (managed by the record: done and skip answer managed_by_record to the owner).
    e('POST /v1/occurrences/{occurrenceId}/done?kind=appointment', (o) => ({
      method: 'POST',
      path: `${appointment(o)}/done`,
      body: {},
      headers: { 'idempotency-key': 'cross-account-key-0008' },
    })),
    e('POST /v1/occurrences/{occurrenceId}/skip?kind=appointment', (o) => ({
      method: 'POST',
      path: `${appointment(o)}/skip`,
      body: { reason: 'not needed' },
      headers: ifMatch,
    })),
    e('PATCH /v1/occurrences/{occurrenceId}?kind=appointment', (o) => ({
      method: 'PATCH',
      path: appointment(o),
      body: { scope: 'this', changes: { title: 'Renamed' } },
      headers: ifMatch,
    })),
    e('POST /v1/occurrences/{occurrenceId}/reschedule?kind=appointment', (o) => ({
      method: 'POST',
      path: `${appointment(o)}/reschedule`,
      body: { dueDate: '2030-02-01' },
      headers: ifMatch,
    })),
    e('GET /v1/occurrences/{occurrenceId}?kind=appointment', (o) => ({
      method: 'GET',
      path: appointment(o),
    })),
    e('POST /v1/occurrences/{occurrenceId}/snooze?kind=appointment', (o) => ({
      method: 'POST',
      path: `${appointment(o)}/snooze`,
      body: { preset: '1d' },
      headers: ifMatch,
    })),
    e('DELETE /v1/occurrences/{occurrenceId}/snooze?kind=appointment', (o) => ({
      method: 'DELETE',
      path: `${appointment(o)}/snooze`,
      headers: ifMatch,
    })),
    e('GET /v1/reminders/{seriesId}?kind=appointment', (o) => ({
      method: 'GET',
      path: appointmentSeries(o),
    })),
    e('DELETE /v1/reminders/{seriesId}?kind=appointment', (o) => ({
      method: 'DELETE',
      path: appointmentSeries(o),
      headers: ifMatch,
    })),
    e('POST /v1/reminders/{seriesId}/cancel?kind=appointment', (o) => ({
      method: 'POST',
      path: `${appointmentSeries(o)}/cancel`,
      headers: ifMatch,
    })),
  ];
}

/**
 * 006 [NFR-010] [FR-114..FR-118] [FR-121] [FR-174] [US-042] [US-043] [US-058]: user B on user A's `petId`, `recordId`,
 * `docId` and `contactId`. The 16 routes of 006 are covered once each:
 * - 13 routes are foreign-id entries below (`GET /v1/documents?petId` stands for the list with a foreign pet; the
 *   upload names user A's pet in `petIds`; `POST /v1/contacts` names it in `primaryForPetIds`), and
 * - 3 routes take no foreign id and read the caller's partition only: `GET /v1/documents`, `GET /v1/documents/usage`
 *   and `GET /v1/contacts` are in `selfOnlyRoutes`; `listIsolationRegistry` checks that user B's lists never show
 *   user A's items.
 * Bodies, queries and headers are valid, so the 404 can only come from the ownership check.
 * `ACCEPTANCE_RESOURCE_IDS` must carry `petId`, `recordId`, `docId` and `contactId` of user A.
 */
function documentEntries(): CrossAccountEntry[] {
  const doc = (o: OwnerIds): string => `/v1/documents/${o.resourceIds.docId}`;
  const link = (o: OwnerIds): string =>
    `/v1/pets/${o.resourceIds.petId}/records/${o.resourceIds.recordId}/documents/${o.resourceIds.docId}`;
  const ifMatch = { 'if-match': '"v1"' };
  const e = (routeKey: string, build: (o: OwnerIds) => CrossAccountRequest): CrossAccountEntry => ({
    routeKey,
    buildRequest: build,
    expectedStatus: 404,
  });
  return [
    e('GET /v1/documents?petId={petId}', (o) => ({
      method: 'GET',
      path: `/v1/documents?petId=${o.resourceIds.petId}`,
    })),
    e('POST /v1/documents/uploads', (o) => ({
      method: 'POST',
      path: '/v1/documents/uploads',
      body: {
        files: [
          {
            mime: 'image/jpeg',
            sizeBytes: 1000,
            title: 'Cross-account',
            docType: 'other',
            petIds: [o.resourceIds.petId],
          },
        ],
      },
      headers: { 'idempotency-key': 'cross-account-key-0009' },
    })),
    e('GET /v1/documents/{docId}', (o) => ({ method: 'GET', path: doc(o) })),
    e('PATCH /v1/documents/{docId}', (o) => ({
      method: 'PATCH',
      path: doc(o),
      body: { title: 'Renamed' },
      headers: ifMatch,
    })),
    e('DELETE /v1/documents/{docId}', (o) => ({
      method: 'DELETE',
      path: doc(o),
      headers: ifMatch,
    })),
    e('GET /v1/documents/{docId}/view', (o) => ({ method: 'GET', path: `${doc(o)}/view` })),
    e('GET /v1/documents/{docId}/download', (o) => ({
      method: 'GET',
      path: `${doc(o)}/download`,
    })),
    e('PUT /v1/pets/{petId}/records/{recordId}/documents/{docId}', (o) => ({
      method: 'PUT',
      path: link(o),
    })),
    e('DELETE /v1/pets/{petId}/records/{recordId}/documents/{docId}', (o) => ({
      method: 'DELETE',
      path: link(o),
    })),
  ];
}

function contactEntries(): CrossAccountEntry[] {
  const contact = (o: OwnerIds): string => `/v1/contacts/${o.resourceIds.contactId}`;
  const ifMatch = { 'if-match': '"v1"' };
  const e = (routeKey: string, build: (o: OwnerIds) => CrossAccountRequest): CrossAccountEntry => ({
    routeKey,
    buildRequest: build,
    expectedStatus: 404,
  });
  return [
    e('POST /v1/contacts', (o) => ({
      method: 'POST',
      path: '/v1/contacts',
      body: { clinicName: 'Cross-account clinic', primaryForPetIds: [o.resourceIds.petId] },
      headers: { 'idempotency-key': 'cross-account-key-0010' },
    })),
    e('GET /v1/contacts/{contactId}', (o) => ({ method: 'GET', path: contact(o) })),
    e('PATCH /v1/contacts/{contactId}', (o) => ({
      method: 'PATCH',
      path: contact(o),
      body: { notes: 'cross-account' },
      headers: ifMatch,
    })),
    e('DELETE /v1/contacts/{contactId}', (o) => ({
      method: 'DELETE',
      path: contact(o),
      headers: ifMatch,
    })),
    e('PUT /v1/pets/{petId}/primary-vet', (o) => ({
      method: 'PUT',
      path: `/v1/pets/${o.resourceIds.petId}/primary-vet`,
      body: { contactId: o.resourceIds.contactId },
    })),
  ];
}

/**
 * 007 [NFR-010] [NFR-032] [US-044..US-049] [FR-123..FR-147] (CL-34): user B on user A's `importId`, `fileId`,
 * `proposalId` and `reminderProposalId`. The 14 routes of 007 are covered once each:
 * - 13 routes are foreign-id entries below. `POST /v1/imports` has two entries: B names A's pet as the target
 *   (`target=foreignPet`) or A's vault document in `vaultDocIds` (`vaultDocIds=foreign`): both answer 404 (the
 *   ownership check, after the DISC-2 gate, so user B must have acknowledged DISC-2 first: the acceptance suite posts
 *   it before the run), and
 * - `GET /v1/imports` takes no foreign id and reads the caller's partition only: it is in `selfOnlyRoutes`;
 *   `listIsolationRegistry` checks that user B's import list and dashboard `pendingImports` never show A's imports.
 * Bodies, queries and headers are valid, so the 404 can only come from the ownership check.
 * `ACCEPTANCE_RESOURCE_IDS` must carry `importId`, `fileId`, `proposalId`, `reminderProposalId`, `petId` and `docId`
 * of user A.
 */
function importEntries(): CrossAccountEntry[] {
  const imp = (o: OwnerIds): string => `/v1/imports/${o.resourceIds.importId}`;
  const ifMatch = { 'if-match': '"v1"' };
  const e = (routeKey: string, build: (o: OwnerIds) => CrossAccountRequest): CrossAccountEntry => ({
    routeKey,
    buildRequest: build,
    expectedStatus: 404,
  });
  return [
    e('POST /v1/imports?target=foreignPet', (o) => ({
      method: 'POST',
      path: '/v1/imports',
      body: {
        target: { kind: 'pet', petId: o.resourceIds.petId },
        files: [{ mime: 'image/jpeg', sizeBytes: 1000, estimatedPages: 1 }],
      },
      headers: { 'idempotency-key': 'cross-account-key-0012' },
    })),
    e('POST /v1/imports?vaultDocIds=foreign', (o) => ({
      method: 'POST',
      path: '/v1/imports',
      body: { target: { kind: 'new_pet' }, vaultDocIds: [o.resourceIds.docId] },
      headers: { 'idempotency-key': 'cross-account-key-0013' },
    })),
    e('GET /v1/imports/{importId}', (o) => ({ method: 'GET', path: imp(o) })),
    e('PATCH /v1/imports/{importId}', (o) => ({
      method: 'PATCH',
      path: imp(o),
      body: { keepOriginals: false },
      headers: ifMatch,
    })),
    e('DELETE /v1/imports/{importId}', (o) => ({
      method: 'DELETE',
      path: imp(o),
      headers: ifMatch,
    })),
    e('POST /v1/imports/{importId}/submit', (o) => ({
      method: 'POST',
      path: `${imp(o)}/submit`,
      headers: { 'idempotency-key': 'cross-account-key-0014' },
    })),
    e('POST /v1/imports/{importId}/retry', (o) => ({
      method: 'POST',
      path: `${imp(o)}/retry`,
      headers: { 'idempotency-key': 'cross-account-key-0015' },
    })),
    e('GET /v1/imports/{importId}/review', (o) => ({ method: 'GET', path: `${imp(o)}/review` })),
    e('GET /v1/imports/{importId}/files/{fileId}/pages', (o) => ({
      method: 'GET',
      path: `${imp(o)}/files/${o.resourceIds.fileId}/pages`,
    })),
    e('PATCH /v1/imports/{importId}/proposals/{proposalId}', (o) => ({
      method: 'PATCH',
      path: `${imp(o)}/proposals/${o.resourceIds.proposalId}`,
      body: { decision: 'rejected' },
      headers: ifMatch,
    })),
    e('POST /v1/imports/{importId}/accept-remaining', (o) => ({
      method: 'POST',
      path: `${imp(o)}/accept-remaining`,
      headers: ifMatch,
    })),
    e('POST /v1/imports/{importId}/confirm', (o) => ({
      method: 'POST',
      path: `${imp(o)}/confirm`,
      body: { disc3: true },
      headers: { 'idempotency-key': 'cross-account-key-0016' },
    })),
    e('GET /v1/imports/{importId}/reminder-proposals', (o) => ({
      method: 'GET',
      path: `${imp(o)}/reminder-proposals`,
    })),
    e('POST /v1/imports/{importId}/reminder-proposals/{reminderProposalId}', (o) => ({
      method: 'POST',
      path: `${imp(o)}/reminder-proposals/${o.resourceIds.reminderProposalId}`,
      body: { decision: 'declined' },
    })),
  ];
}

/**
 * 008 [NFR-010] [FR-211] [US-072]: user B reports an extraction problem naming user A's import and proposal. The
 * body is valid for `FeedbackCreateSchema` and the key is valid, so the 404 can only come from the ownership check of
 * the import (CL-18: "another user's import or proposal named in a report"), never from validation. `importId` and
 * `proposalId` of user A come from `ACCEPTANCE_RESOURCE_IDS`.
 */
function feedbackEntries(): CrossAccountEntry[] {
  return [
    {
      routeKey: 'POST /v1/feedback?importRef=foreign',
      buildRequest: (o) => ({
        method: 'POST',
        path: '/v1/feedback',
        body: {
          category: 'extraction_problem',
          text: 'Le numero de lot est A123B',
          importRef: {
            importId: o.resourceIds.importId,
            proposalId: o.resourceIds.proposalId,
            field: 'batch',
            allowPage: true,
          },
        },
        headers: { 'idempotency-key': 'cross-account-key-0017' },
      }),
      expectedStatus: 404,
    },
  ];
}

/**
 * 006 [NFR-010] [CL-17] [CL-23]: user B on B's OWN pet and record, naming a resource of user A. The ownership of the
 * pet and the record passes, so the answer comes from the reference check, and it must not reveal anything:
 * - `vetContactId` of user A's contact on a record create or patch: 400 with the issue `contact_not_found` on
 *   `body.vetContactId` (never a 404 on the record, never the contact);
 * - `PUT .../primary-vet` with user A's contact: 404 (the service answers `details.reason: contact_not_found`);
 * - a link to user A's document from B's own record: 404.
 * `ACCEPTANCE_USER_B_RESOURCE_IDS` must carry `petId` (an active pet of user B) and `recordId` (a `visit` record of
 * that pet, the patch body below uses the `visit` branch); `ACCEPTANCE_RESOURCE_IDS` carries `contactId` and `docId`
 * of user A.
 */
export interface ForeignReferenceEntry {
  readonly routeKey: string;
  readonly buildRequest: (owner: OwnerIds, own: OwnerIds) => CrossAccountRequest;
  readonly expectedStatus: 400 | 404;
  /** Validation issue expected in `details.issues` (400 only). */
  readonly expectedIssue?: { readonly path: readonly (string | number)[]; readonly code: string };
}

export const foreignReferenceRegistry: ForeignReferenceEntry[] = (() => {
  const ifMatch = { 'if-match': '"v1"' };
  const ownRecords = (own: OwnerIds): string => `/v1/pets/${own.resourceIds.petId}/records`;
  const issue = { path: ['body', 'vetContactId'], code: 'contact_not_found' } as const;
  return [
    {
      routeKey: 'POST /v1/pets/{petId}/records?vetContactId=foreign',
      buildRequest: (o, own) => ({
        method: 'POST',
        path: ownRecords(own),
        body: {
          category: 'visit',
          status: 'completed',
          date: '2020-01-01',
          visitType: 'check_up',
          vetContactId: o.resourceIds.contactId,
        },
        headers: { 'idempotency-key': 'cross-account-key-0011' },
      }),
      expectedStatus: 400,
      expectedIssue: issue,
    },
    {
      routeKey: 'PATCH /v1/pets/{petId}/records/{recordId}?vetContactId=foreign',
      buildRequest: (o, own) => ({
        method: 'PATCH',
        path: `${ownRecords(own)}/${own.resourceIds.recordId}`,
        body: { category: 'visit', vetContactId: o.resourceIds.contactId },
        headers: ifMatch,
      }),
      expectedStatus: 400,
      expectedIssue: issue,
    },
    {
      routeKey: 'PUT /v1/pets/{petId}/primary-vet?contactId=foreign',
      buildRequest: (o, own) => ({
        method: 'PUT',
        path: `/v1/pets/${own.resourceIds.petId}/primary-vet`,
        body: { contactId: o.resourceIds.contactId },
      }),
      expectedStatus: 404,
    },
    {
      routeKey: 'PUT /v1/pets/{petId}/records/{recordId}/documents/{docId}?docId=foreign',
      buildRequest: (o, own) => ({
        method: 'PUT',
        path: `${ownRecords(own)}/${own.resourceIds.recordId}/documents/${o.resourceIds.docId}`,
      }),
      expectedStatus: 404,
    },
  ];
})();

/**
 * 006 [NFR-010] [US-042] [US-058]: lists act on the caller's partition only, so user B's lists answer 200 and never
 * contain an id of user A (`foreignIds`). `GET /v1/documents?ids=` names user A's document: unknown ids are omitted.
 */
export interface ListIsolationEntry {
  readonly routeKey: string;
  readonly buildRequest: (owner: OwnerIds) => CrossAccountRequest;
  readonly expectedStatus: 200;
  /** Key of the array in the response body. */
  readonly itemsKey: 'items' | 'pendingImports';
  /** Key of the item holding its id. */
  readonly idKey: 'docId' | 'contactId' | 'importId';
  /** Ids of user A that must not appear. */
  readonly foreignIds: (owner: OwnerIds) => string[];
}

export const listIsolationRegistry: ListIsolationEntry[] = [
  {
    routeKey: 'GET /v1/documents',
    buildRequest: () => ({ method: 'GET', path: '/v1/documents' }),
    expectedStatus: 200,
    itemsKey: 'items',
    idKey: 'docId',
    foreignIds: (o) => [o.resourceIds.docId!],
  },
  {
    routeKey: 'GET /v1/documents?ids={docId}',
    buildRequest: (o) => ({ method: 'GET', path: `/v1/documents?ids=${o.resourceIds.docId}` }),
    expectedStatus: 200,
    itemsKey: 'items',
    idKey: 'docId',
    foreignIds: (o) => [o.resourceIds.docId!],
  },
  {
    routeKey: 'GET /v1/contacts',
    buildRequest: () => ({ method: 'GET', path: '/v1/contacts' }),
    expectedStatus: 200,
    itemsKey: 'items',
    idKey: 'contactId',
    foreignIds: (o) => [o.resourceIds.contactId!],
  },
  // 007 [NFR-010] (CL-34): user B's import list and dashboard `pendingImports` never show user A's imports.
  {
    routeKey: 'GET /v1/imports',
    buildRequest: () => ({ method: 'GET', path: '/v1/imports' }),
    expectedStatus: 200,
    itemsKey: 'items',
    idKey: 'importId',
    foreignIds: (o) => [o.resourceIds.importId!],
  },
  {
    routeKey: 'GET /v1/dashboard',
    buildRequest: () => ({ method: 'GET', path: '/v1/dashboard' }),
    expectedStatus: 200,
    itemsKey: 'pendingImports',
    idKey: 'importId',
    foreignIds: (o) => [o.resourceIds.importId!],
  },
];

/** Throws with every problem of the 006 reference and list entries (unique keys, status, issue for a 400). */
export function assertForeignReferencesValid(
  refs: readonly ForeignReferenceEntry[],
  lists: readonly ListIsolationEntry[],
): void {
  const problems: string[] = [];
  const keys = [...refs, ...lists].map((x) => x.routeKey);
  for (const k of new Set(keys.filter((x, i) => keys.indexOf(x) !== i))) {
    problems.push(`duplicate routeKey "${k}"`);
  }
  for (const r of refs) {
    if (!isValidRouteKey(r.routeKey))
      problems.push(`routeKey "${r.routeKey}" is not "METHOD /path"`);
    if ((r.expectedStatus === 400) !== (r.expectedIssue !== undefined)) {
      problems.push(`${r.routeKey}: a 400 entry names its issue, a 404 entry names none`);
    }
  }
  for (const l of lists) {
    if (!isValidRouteKey(l.routeKey))
      problems.push(`routeKey "${l.routeKey}" is not "METHOD /path"`);
  }
  if (problems.length > 0) {
    throw new Error(`Invalid cross-account 006 entries:\n- ${problems.join('\n- ')}`);
  }
}

/**
 * 010 [NFR-010] [US-052] [US-053] [US-054] [FR-158] [FR-164] [FR-171] (CL-27): user B on user A's `tripId` (6 routes) and
 * user B naming user A's `petId` in a body (the quick check and the create). The 9 routes of 010 are covered once each:
 * - 7 foreign-id entries below (`?petIds=foreign` only keeps the keys unique; the request path carries no query), and
 * - 2 routes take no foreign id and read the caller's partition only: `GET /v1/travel/coverage` (a rules catalogue read)
 *   and `GET /v1/travel-plans` (the caller's list) are in `selfOnlyRoutes`.
 * Bodies, queries and headers are valid (`entryDate` far in the future, `entryTime` given, ids well-formed), so the 404
 * can only come from the ownership check, never from validation. `ACCEPTANCE_RESOURCE_IDS` must carry `petId` and
 * `tripId` of user A.
 */
function travelEntries(): CrossAccountEntry[] {
  const trip = (o: OwnerIds): string => `/v1/travel-plans/${o.resourceIds.tripId}`;
  const ifMatch = { 'if-match': '"v1"' };
  const e = (routeKey: string, build: (o: OwnerIds) => CrossAccountRequest): CrossAccountEntry => ({
    routeKey,
    buildRequest: build,
    expectedStatus: 404,
  });
  const check = (o: OwnerIds): Record<string, unknown> => ({
    petIds: [o.resourceIds.petId],
    origin: 'FR',
    destination: 'IE',
    entryDate: '2030-06-20',
    entryTime: '10:00',
    returnDate: null,
  });
  return [
    e('POST /v1/travel-checks?petIds=foreign', (o) => ({
      method: 'POST',
      path: '/v1/travel-checks',
      body: check(o),
    })),
    e('POST /v1/travel-plans?petIds=foreign', (o) => ({
      method: 'POST',
      path: '/v1/travel-plans',
      body: { ...check(o), name: 'Cross-account trip' },
      headers: { 'idempotency-key': 'cross-account-key-0031' },
    })),
    e('GET /v1/travel-plans/{tripId}', (o) => ({ method: 'GET', path: trip(o) })),
    e('PUT /v1/travel-plans/{tripId}', (o) => ({
      method: 'PUT',
      path: trip(o),
      body: { ...check(o), name: 'Cross-account trip' },
      headers: ifMatch,
    })),
    e('DELETE /v1/travel-plans/{tripId}', (o) => ({
      method: 'DELETE',
      path: trip(o),
      headers: ifMatch,
    })),
    e('GET /v1/travel-plans/{tripId}/results', (o) => ({
      method: 'GET',
      path: `${trip(o)}/results`,
    })),
    e('POST /v1/travel-plans/{tripId}/deadline-reminders', (o) => ({
      method: 'POST',
      path: `${trip(o)}/deadline-reminders`,
      body: { proposalIds: ['0123456789ABCDEF'] },
      headers: { 'idempotency-key': 'cross-account-key-0032' },
    })),
  ];
}

/**
 * 011 [NFR-010] [FR-177] [US-059]: user B on user A's `petId` for the health summary PDF answers 404 (never 403, never
 * a PDF). The body is valid (`SummaryRequestSchema`), so the 404 comes from the ownership check and not from validation.
 * The one 011 route with a foreign id; `GET /v1/admin/metrics` reads aggregates only and is in `staffRoleRegistry011`.
 */
function reportEntries(): CrossAccountEntry[] {
  return [
    {
      routeKey: 'POST /v1/pets/{petId}/summary',
      buildRequest: (o) => ({
        method: 'POST',
        path: `/v1/pets/${o.resourceIds.petId}/summary`,
        body: { language: 'en', sections: ['identification', 'vaccinations', 'contacts'] },
      }),
      expectedStatus: 404,
    },
  ];
}

export const crossAccountRegistry: CrossAccountEntry[] = [
  {
    routeKey: 'GET /v1/me/exports/{exportId}',
    buildRequest: (owner) => ({
      method: 'GET',
      path: `/v1/me/exports/${owner.resourceIds.exportId}`,
    }),
    expectedStatus: 404,
  },
  {
    routeKey: 'GET /v1/me/exports/{exportId}/download',
    buildRequest: (owner) => ({
      method: 'GET',
      path: `/v1/me/exports/${owner.resourceIds.exportId}/download`,
    }),
    expectedStatus: 404,
  },
  ...petEntries(),
  ...reminderEntries(),
  ...recordEntries(),
  ...documentEntries(),
  ...contactEntries(),
  ...importEntries(),
  ...feedbackEntries(),
  ...travelEntries(),
  ...reportEntries(),
];

const ROUTE_KEY_PATTERN = new RegExp(`^(${HTTP_METHODS.join('|')}) /\\S*$`);

export function isValidRouteKey(routeKey: string): boolean {
  return ROUTE_KEY_PATTERN.test(routeKey);
}

/** Returns a list of problems with an entry (empty when valid). */
export function validateEntry(entry: CrossAccountEntry): string[] {
  const problems: string[] = [];
  if (!isValidRouteKey(entry.routeKey)) {
    problems.push(`routeKey "${entry.routeKey}" must have the format "METHOD /path"`);
  }
  if (typeof entry.buildRequest !== 'function') {
    problems.push(`${entry.routeKey}: buildRequest must be a function`);
  }
  if ((entry.expectedStatus as number) !== 404) {
    problems.push(`${entry.routeKey}: expectedStatus must be 404 (NFR-010)`);
  }
  return problems;
}

/** Route keys that appear more than once. */
export function findDuplicateRouteKeys(entries: readonly CrossAccountEntry[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { routeKey } of entries) {
    if (seen.has(routeKey)) duplicates.add(routeKey);
    seen.add(routeKey);
  }
  return [...duplicates];
}

/** Throws with every problem found (invalid entries and duplicates). */
export function assertRegistryValid(entries: readonly CrossAccountEntry[]): void {
  const problems = entries.flatMap(validateEntry);
  for (const key of findDuplicateRouteKeys(entries)) {
    problems.push(`duplicate routeKey "${key}"`);
  }
  if (problems.length > 0) {
    throw new Error(`Invalid cross-account registry:\n- ${problems.join('\n- ')}`);
  }
}

/**
 * Routes that act ONLY on the token `sub` and take no resource identifier (NFR-010, slice 001): there is no
 * user-B-reads-user-A request to build, so they are listed here instead of `crossAccountRegistry`. The identity
 * acceptance suite checks that each of them answers for the caller's own account and ignores any `sub` smuggled
 * in the body.
 */
export const selfOnlyRoutes: readonly string[] = [
  'GET /v1/me/session',
  'PUT /v1/me/language',
  'POST /v1/me/password',
  'POST /v1/me/sign-out-all',
  'POST /v1/me/mfa/setup',
  'POST /v1/me/mfa/enable',
  'POST /v1/me/consents',
  'POST /v1/me/mfa/disable',
  // 002: account privacy. Export-by-id routes are foreign-id entries above, not self-only.
  'GET /v1/me/preferences',
  'PUT /v1/me/preferences',
  'POST /v1/me/email-change',
  'POST /v1/me/email-change/verify',
  'POST /v1/me/exports',
  'GET /v1/me/exports',
  'POST /v1/me/deletion',
  'POST /v1/me/acceptances',
  // 003: pet collection routes act on the token `sub` only (no foreign id to build). The 16 id-bearing pet routes are
  // entries above.
  'GET /v1/pets',
  'POST /v1/pets',
  'POST /v1/pets/identification-check',
  // 004: calendar and notification routes act on the token `sub` only; `GET /v1/reminders` lists the caller's series.
  // The 10 series/occurrence routes (3 series, 7 occurrence), `POST /v1/reminders` and `GET /v1/reminders?petId` (foreign petId) are
  // entries above: 12 foreign-id entries in total. The public
  // `POST /v1/email/unsubscribe` is not authenticated and is not listed.
  'GET /v1/calendar',
  'GET /v1/calendar/filter',
  'PUT /v1/calendar/filter',
  'GET /v1/reminders',
  'GET /v1/notifications',
  'GET /v1/notifications/unread-count',
  'POST /v1/notifications/read',
  // 005: the dashboard reads the caller's partition only (no foreign id). The 10 `api-records` routes are entries above;
  // the dev acceptance suite checks that user B's dashboard never lists user A's items.
  'GET /v1/dashboard',
  // 006: the lists and the usage read the caller's partition only (no foreign id). The 13 other routes are entries
  // above; `listIsolationRegistry` checks that user B's lists never show user A's items.
  'GET /v1/documents',
  'GET /v1/documents/usage',
  'GET /v1/contacts',
  // 007: the import list reads the caller's partition only (no foreign id). The 13 other routes are entries above
  // (`POST /v1/imports` has two: foreign pet and foreign vault document); `listIsolationRegistry` checks that user B's
  // import list and dashboard `pendingImports` never show user A's imports.
  'GET /v1/imports',
  // 008: the allowance reads the caller's own quota, pause and limits from the token `sub` (no path or query input).
  // `POST /v1/feedback` creates under the token `sub`; its one foreign reference (an import of user A named in a
  // report) is the entry `POST /v1/feedback?importRef=foreign` above.
  'GET /v1/me/import-allowance',
  // 010: the coverage reads the published rules catalogue (no foreign id) and the plan list reads the caller's
  // partition only. The 7 other routes are entries above (the quick check and the create name a pet, five routes name a
  // `tripId`).
  'GET /v1/travel/coverage',
  'GET /v1/travel-plans',
];

/**
 * Back-office routes of slice 002 [FR-190]: every `/v1/admin/*` route must answer 404 to a caller without a
 * staff role (the existence of the back office is not revealed). Like `selfOnlyRoutes`, they are listed rather
 * than built, because the non-staff check needs no resource identifier.
 */
export const nonStaffRoutes: readonly string[] = [
  'GET /v1/admin/me',
  'POST /v1/admin/users/search',
  'GET /v1/admin/users/{userId}',
  'POST /v1/admin/users/{userId}/disable',
  'POST /v1/admin/users/{userId}/enable',
  'POST /v1/admin/users/{userId}/resend-verification',
  'POST /v1/admin/users/{userId}/quota-reset',
  'POST /v1/admin/users/{userId}/suppression-clear',
  'POST /v1/admin/users/{userId}/mfa-reset',
  'POST /v1/admin/users/{userId}/deletion',
  'PUT /v1/admin/users/{userId}/roles',
  'GET /v1/admin/audit',
];

/**
 * Staff routes of slice 008 [FR-196] [FR-212] [NFR-013] (CL-11, CL-16, CL-20, CL-21): the 6 back-office operations.
 * A caller without one of `roles` (a non-staff user, or a staff member with another role) gets 404, never 403. The
 * roles are those of `x-staff-roles` in the 008 contract and of the route options (checked by openapi-008.test.ts).
 * Path values are well-formed, so the 404 comes from the staff guard and not from validation.
 */
export interface StaffRouteEntry {
  readonly routeKey: string;
  readonly roles: readonly ('support' | 'rules-editor' | 'admin')[];
  readonly buildRequest: (owner: OwnerIds) => CrossAccountRequest;
}

const feedbackItem = (o: OwnerIds): string =>
  `/v1/admin/feedback/${o.ownerId}/${o.resourceIds.feedbackId ?? '0'.repeat(26)}`;

export const staffRoutes008: readonly StaffRouteEntry[] = [
  {
    routeKey: 'GET /v1/admin/ai-config',
    roles: ['admin'],
    buildRequest: () => ({ method: 'GET', path: '/v1/admin/ai-config' }),
  },
  {
    routeKey: 'PUT /v1/admin/ai-config',
    roles: ['admin'],
    buildRequest: () => ({
      method: 'PUT',
      path: '/v1/admin/ai-config',
      headers: { 'if-match': '"v0"' },
      body: {
        activeModelId: 'eu.amazon.nova-2-lite-v1:0',
        modelSettings: {},
        monthlyImportQuota: 20,
        spendCapUsd: 5,
        fileLimits: { maxFiles: 10, maxPages: 30 },
        reason: 'Cross-account staff check',
      },
    }),
  },
  {
    routeKey: 'GET /v1/admin/feedback',
    roles: ['support', 'admin', 'rules-editor'],
    buildRequest: () => ({ method: 'GET', path: '/v1/admin/feedback' }),
  },
  {
    routeKey: 'GET /v1/admin/feedback/{userId}/{feedbackId}',
    roles: ['support', 'admin', 'rules-editor'],
    buildRequest: (o) => ({ method: 'GET', path: feedbackItem(o) }),
  },
  {
    routeKey: 'GET /v1/admin/feedback/{userId}/{feedbackId}/page',
    roles: ['support'],
    buildRequest: (o) => ({ method: 'GET', path: `${feedbackItem(o)}/page` }),
  },
  {
    routeKey: 'POST /v1/admin/feedback/{userId}/{feedbackId}/resolve',
    roles: ['support', 'admin'],
    buildRequest: (o) => ({
      method: 'POST',
      path: `${feedbackItem(o)}/resolve`,
      headers: { 'if-match': '"v1"' },
    }),
  },
];

/**
 * Staff routes of slice 009 [FR-200] [FR-201] [FR-203] [NFR-013] (CL-25): the 8 rules administration operations. Roles
 * are those of `x-staff-roles` in the 009 contract and of the route options (checked by openapi-009.test.ts). A caller
 * without `rules-editor` or `admin` (a non-staff user, or a support-only member) gets 404, never 403. Path values are
 * well-formed and bodies valid, so the 404 comes from the staff guard and not from validation. The public route
 * `GET /v1/public/rules` has no authorizer and is not listed.
 */
const SEED_CONTENT_URL = new URL(
  '../../../packages/rules-engine/seed/eu-internal-2026.1.json',
  import.meta.url,
);
const rulesDraft = '/v1/admin/rules/drafts/2026.1';

export const staffRoutes009: readonly StaffRouteEntry[] = [
  {
    routeKey: 'GET /v1/admin/rules',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({ method: 'GET', path: '/v1/admin/rules' }),
  },
  {
    routeKey: 'GET /v1/admin/rules/versions/{version}',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({ method: 'GET', path: '/v1/admin/rules/versions/2026.1' }),
  },
  {
    routeKey: 'POST /v1/admin/rules/versions/{version}/verifications',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({
      method: 'POST',
      path: '/v1/admin/rules/versions/2026.1/verifications',
      headers: { 'idempotency-key': 'cross-account-key-0021' },
      body: { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex cross-account check' },
    }),
  },
  {
    routeKey: 'POST /v1/admin/rules/drafts',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({ method: 'POST', path: '/v1/admin/rules/drafts', body: {} }),
  },
  {
    routeKey: 'PUT /v1/admin/rules/drafts/{version}',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({
      method: 'PUT',
      path: rulesDraft,
      headers: { 'if-match': '"v1"' },
      body: { content: JSON.parse(readFileSync(SEED_CONTENT_URL, 'utf8')) as unknown },
    }),
  },
  {
    routeKey: 'DELETE /v1/admin/rules/drafts/{version}',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({ method: 'DELETE', path: rulesDraft, headers: { 'if-match': '"v1"' } }),
  },
  {
    routeKey: 'POST /v1/admin/rules/drafts/{version}/runs',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({ method: 'POST', path: `${rulesDraft}/runs` }),
  },
  {
    routeKey: 'POST /v1/admin/rules/drafts/{version}/publish',
    roles: ['rules-editor', 'admin'],
    buildRequest: () => ({
      method: 'POST',
      path: `${rulesDraft}/publish`,
      headers: { 'if-match': '"v1"' },
      body: { runId: '0'.repeat(26) },
    }),
  },
];

/**
 * Staff roles of slice 011 [NFR-010] [FR-206] [US-070] (CL-13, CL-16): `GET /v1/admin/metrics` is a read open to the three
 * staff roles; every configuration route (the routes reserved to `admin`: AI configuration, role changes, audit log) is
 * closed to `support` and `rules-editor`. The staff guard answers 404 `NOT_FOUND` to a staff member without the route
 * role, as on 002, 008 and 009 (nothing tells a caller the route exists). `roles` are those of the route options
 * (`staff: { roles }`, checked against the source by openapi-011.test.ts).
 */
export interface StaffRoleEntry extends StaffRouteEntry {
  readonly kind: 'read' | 'configuration';
  /** Source file that declares `staff: { roles }` of the route (repository relative). */
  readonly source: string;
}

export const staffRoleRegistry011: readonly StaffRoleEntry[] = [
  {
    routeKey: 'GET /v1/admin/metrics',
    kind: 'read',
    roles: ['support', 'rules-editor', 'admin'],
    source: 'services/api/src/admin/metrics.ts',
    buildRequest: () => ({ method: 'GET', path: '/v1/admin/metrics' }),
  },
  {
    routeKey: 'GET /v1/admin/ai-config',
    kind: 'configuration',
    roles: ['admin'],
    source: 'services/api/src/admin/ai-config.ts',
    buildRequest: () => ({ method: 'GET', path: '/v1/admin/ai-config' }),
  },
  {
    routeKey: 'PUT /v1/admin/ai-config',
    kind: 'configuration',
    roles: ['admin'],
    source: 'services/api/src/admin/ai-config.ts',
    buildRequest: () => ({
      method: 'PUT',
      path: '/v1/admin/ai-config',
      headers: { 'if-match': '"v0"' },
      body: {
        activeModelId: 'eu.amazon.nova-2-lite-v1:0',
        modelSettings: {},
        monthlyImportQuota: 20,
        spendCapUsd: 5,
        fileLimits: { maxFiles: 10, maxPages: 30 },
        reason: 'Staff role registry check',
      },
    }),
  },
  {
    routeKey: 'PUT /v1/admin/users/{userId}/roles',
    kind: 'configuration',
    roles: ['admin'],
    source: 'services/api/src/admin/roles.ts',
    buildRequest: (o) => ({
      method: 'PUT',
      path: `/v1/admin/users/${o.ownerId}/roles`,
      body: { roles: ['support'], reason: 'Staff role registry check' },
    }),
  },
  {
    routeKey: 'GET /v1/admin/audit',
    kind: 'configuration',
    roles: ['admin'],
    source: 'services/api/src/admin/audit-log.ts',
    buildRequest: () => ({ method: 'GET', path: '/v1/admin/audit' }),
  },
];
