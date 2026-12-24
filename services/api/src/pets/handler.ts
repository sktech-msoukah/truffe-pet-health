// Lambda `truffe-pet-health-<env>-api-pets` [US-020] [US-021] [US-022] [US-023] [FR-048] [FR-054] [FR-055] [NFR-009] [NFR-011].
// The 19 routes of contracts/openapi.yaml (003) behind one `withPlatform` router (correlation id, no-store, error model).
// No route uses `allowPendingAcceptances`: every pet route needs accepted terms (the session guard answers 409).
import {
  PetDeletionRequestSchema,
  PetIdParamsSchema,
  StatusChangeRequestSchema,
} from '@truffe-pet-health/shared/api/pets';
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { json, ok } from '../platform/http.ts';
import { route, withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { registerPetStatusReminderListener } from '../reminders/listeners/pet-status.ts'; // FR-099: registers the reminder cancellation (plan D15)
import { deletePet } from './deletion.ts';
import { checkIdentification, deleteIdentification, putIdentification } from './identification.ts';
import { deletePassport, putPassport } from './passport.ts';
import { getPet, listPets, loadPetDetail, patchPet, postPet } from './pets.ts';
import { photoRoutes } from './photo-routes.ts';
import { registerPetPhotoUrls } from './photo-urls.ts';
import { changePetStatus } from './status.ts';
import { etagHeaders, expectedVersion } from './common.ts';
import { WEIGHT_ROUTES } from './weights.ts';

initRateLimitDeps();
registerPetPhotoUrls();
registerPetStatusReminderListener();

/** POST /v1/pets/{petId}/status: `If-Match` required, 200 `PetDetail` (an unchanged status is a 200 no-op). */
export const postPetStatus = route<
  { petId: string },
  undefined,
  { status: 'active' | 'deceased' | 'rehomed' }
>(
  { schemas: { path: PetIdParamsSchema, body: StatusChangeRequestSchema } },
  async ({ auth, path, body, event, correlationId }) => {
    const { pet } = await changePetStatus({
      sub: auth.sub,
      petId: path.petId,
      status: body.status,
      expectedVersion: expectedVersion(event.headers ?? {}),
    });
    const detail = await loadPetDetail(auth.sub, pet, { consistent: true });
    return ok(detail, { correlationId, headers: etagHeaders(Number(pet.version)) });
  },
);

/** POST /v1/pets/{petId}/deletion: 202 `{ petId, status: 'deleting' }`. */
export const postPetDeletion = route<{ petId: string }, undefined, { confirmName: string }>(
  { schemas: { path: PetIdParamsSchema, body: PetDeletionRequestSchema } },
  async ({ auth, path, body, correlationId }) =>
    json(
      202,
      await deletePet({
        sub: auth.sub,
        petId: path.petId,
        confirmName: body.confirmName,
        correlationId: correlationId ?? '',
      }),
      { correlationId },
    ),
);

export const routes: HttpRoute[] = [
  { method: 'GET', path: '/v1/pets', handler: listPets },
  { method: 'POST', path: '/v1/pets', handler: postPet },
  { method: 'GET', path: '/v1/pets/{petId}', handler: getPet },
  { method: 'PATCH', path: '/v1/pets/{petId}', handler: patchPet },
  { method: 'POST', path: '/v1/pets/identification-check', handler: checkIdentification },
  { method: 'PUT', path: '/v1/pets/{petId}/identification', handler: putIdentification },
  { method: 'DELETE', path: '/v1/pets/{petId}/identification', handler: deleteIdentification },
  { method: 'PUT', path: '/v1/pets/{petId}/passport', handler: putPassport },
  { method: 'DELETE', path: '/v1/pets/{petId}/passport', handler: deletePassport },
  { method: 'POST', path: '/v1/pets/{petId}/status', handler: postPetStatus },
  { method: 'POST', path: '/v1/pets/{petId}/deletion', handler: postPetDeletion },
  ...photoRoutes,
  ...WEIGHT_ROUTES,
];

export const handler = withPlatform(httpRouter(routes));
