// Lambda `truffe-pet-health-<env>-api-contacts` [US-058] [FR-174] [NFR-010] [NFR-011] [NFR-014].
// The 6 routes of contracts/openapi.yaml (006, tag `contacts`) behind one `withPlatform` router:
//   GET    /v1/contacts                     list (emergency first, then by name; <= 100, no pagination)
//   POST   /v1/contacts                     create (Idempotency-Key; 201, or 200 + Idempotent-Replay)
//   GET    /v1/contacts/{contactId}         one contact (ETag)
//   PATCH  /v1/contacts/{contactId}         edit (If-Match)
//   DELETE /v1/contacts/{contactId}         delete (If-Match; 204)
//   PUT    /v1/pets/{petId}/primary-vet     set or clear the primary vet of a pet
// Every route is authenticated (JWT claims + session guard). Another owner's contact or pet is 404 (no oracle).
// Logs carry ids and outcome codes only: the domain services log, the router never logs request content (no name,
// phone, email, address or website).
import {
  ContactCreateSchema,
  ContactIdParamsSchema,
  ContactPatchSchema,
  PrimaryVetParamsSchema,
  PrimaryVetRequestSchema,
  type ContactCreate,
  type ContactPatch,
  type PrimaryVetRequest,
} from '@truffe-pet-health/shared/api/contacts';
import { IdempotencyKeyHeaderSchema } from '@truffe-pet-health/shared/api/idempotency';
import { etagHeaders, expectedVersion } from '../pets/common.ts';
import { RateLimitedError } from '../platform/errors.ts';
import { errorResponse, json, noContent } from '../platform/http.ts';
import {
  rateLimit,
  route,
  withPlatform,
  type HttpEvent,
  type PlatformContext,
} from '../platform/middleware/index.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { setPrimaryVet } from './primary-vet.ts';
import { CONTACT_WRITE_RATE_LIMIT } from './rate-limits.ts';
import { createContact, deleteContact, getContact, listContacts, patchContact } from './service.ts';

export { CONTACT_WRITE_RATE_LIMIT };

// ---------------------------------------------------------------------------
// Hooks (plan D15): explicit registration, called at module load
// ---------------------------------------------------------------------------

/**
 * The contact domain keeps no process-wide hook state today: the services are plain imports. The function exists so
 * that `check-bundles` can assert the marker and so a future hook has one place to be wired (`sideEffects: false`
 * bundles never rely on a bare side-effect import). Idempotent.
 */
export const registerContactHooks = (): string => 'contacts.hooks-registered';

registerContactHooks();
initRateLimitDeps();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const idempotencyKeyOf = (headers: Record<string, string | undefined>): string => {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  const parsed = IdempotencyKeyHeaderSchema.safeParse(raw);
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

interface ContactPath {
  contactId: string;
}
interface PetPath {
  petId: string;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const getContacts = route({ schemas: {} }, async ({ auth, correlationId }) => {
  const items = await listContacts(auth.sub);
  return json(200, { items }, { correlationId });
});

/**
 * The write limit runs AFTER the replay check (003 F-10): `createContact` calls `admit` only when the contact of this
 * `Idempotency-Key` does not exist yet, so a retried create never burns a slot nor gets a 429.
 */
const admitWrite = (event: HttpEvent, context: PlatformContext) => async (): Promise<void> => {
  const limiter = rateLimit([CONTACT_WRITE_RATE_LIMIT]);
  await (limiter.before as (request: unknown) => Promise<void>)({ event, context });
};

export const postContact = route<Record<string, never>, undefined, ContactCreate>(
  { schemas: { body: ContactCreateSchema } },
  async ({ auth, body, event, context, correlationId }) => {
    let result;
    try {
      result = await createContact(auth.sub, body, {
        idempotencyKey: idempotencyKeyOf(event.headers ?? {}),
        correlationId,
        admit: admitWrite(event, context),
      });
    } catch (err) {
      if (err instanceof RateLimitedError) {
        const retryAfter = Number(err.details?.retryAfter);
        return errorResponse(429, err.toApiError(), {
          correlationId,
          ...(Number.isFinite(retryAfter) && { headers: { 'retry-after': String(retryAfter) } }),
        });
      }
      throw err;
    }
    const headers = etagHeaders(result.contact.version);
    if (result.replay) {
      return json(200, result.contact, {
        correlationId,
        headers: { ...headers, 'idempotent-replay': 'true' },
      });
    }
    return json(201, result.contact, {
      correlationId,
      headers: { ...headers, location: `/v1/contacts/${result.contact.contactId}` },
    });
  },
);

export const getOneContact = route<ContactPath>(
  { schemas: { path: ContactIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const view = await getContact(auth.sub, path.contactId);
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const patchOneContact = route<ContactPath, undefined, ContactPatch>(
  {
    schemas: { path: ContactIdParamsSchema, body: ContactPatchSchema },
    rateLimit: [CONTACT_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const view = await patchContact(auth.sub, path.contactId, body, {
      expectedVersion: expectedVersion(event.headers ?? {}),
      correlationId,
    });
    return json(200, view, { correlationId, headers: etagHeaders(view.version) });
  },
);

export const deleteOneContact = route<ContactPath>(
  { schemas: { path: ContactIdParamsSchema }, rateLimit: [CONTACT_WRITE_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    await deleteContact(auth.sub, path.contactId, {
      expectedVersion: expectedVersion(event.headers ?? {}),
      correlationId,
    });
    return noContent({ correlationId });
  },
);

// `setPrimaryVet` loads the pet itself (`loadOwnedPet`, consistent, uncached, `requireActive` only when setting), so
// the router does not read it a second time.
export const putPrimaryVet = route<PetPath, undefined, PrimaryVetRequest>(
  {
    schemas: { path: PrimaryVetParamsSchema, body: PrimaryVetRequestSchema },
    rateLimit: [CONTACT_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, correlationId }) => {
    const result = await setPrimaryVet(auth.sub, path.petId, body.contactId, { correlationId });
    return json(200, result, { correlationId });
  },
);

export const routes: HttpRoute[] = [
  { method: 'GET', path: '/v1/contacts', handler: getContacts },
  { method: 'POST', path: '/v1/contacts', handler: postContact },
  { method: 'GET', path: '/v1/contacts/{contactId}', handler: getOneContact },
  { method: 'PATCH', path: '/v1/contacts/{contactId}', handler: patchOneContact },
  { method: 'DELETE', path: '/v1/contacts/{contactId}', handler: deleteOneContact },
  { method: 'PUT', path: '/v1/pets/{petId}/primary-vet', handler: putPrimaryVet },
];

export const handler = withPlatform(httpRouter(routes));
