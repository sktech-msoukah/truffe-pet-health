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
