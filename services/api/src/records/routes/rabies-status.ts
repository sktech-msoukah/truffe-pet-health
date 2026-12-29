// `GET /v1/pets/{petId}/rabies-status?date=` of `api-records` (009 AP-61, CL-10, CL-14) [US-051] [FR-152] [FR-157]
// [NFR-010]. The ownership check comes first (another owner's pet, or a missing one, is 404: no oracle), then the
// `date` range (400 `out_of_range`, from 2000-01-01 to today + 5 years in the owner's zone), then the engine on read.
// Nothing is stored. The response is `no-store` through the platform defaults.
import { PetIdParamsSchema } from '@truffe-pet-health/shared/api/pets';
import {
  RabiesStatusQuerySchema,
  createRabiesStatusQuerySchema,
  type RabiesStatus,
} from '@truffe-pet-health/shared/api/rules';
import { todayInZone } from '@truffe-pet-health/shared/time/zone';
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { toValidationIssues, validationFailed } from '../../platform/middleware/validate.ts';
import { loadOwnedPet } from '../../platform/ownership.ts';
import { computeRabiesStatus } from '../../rules/rabies-status.ts';
import { readRecordOwnerContext } from '../repository.ts';

interface PetPath {
  petId: string;
}

export const getRabiesStatus = route<PetPath, { date?: string | undefined }>(
  { schemas: { path: PetIdParamsSchema, query: RabiesStatusQuerySchema } },
  async ({ auth, path, query, correlationId }) => {
    const pet = await loadOwnedPet(auth.sub, path.petId);
    const owner = await readRecordOwnerContext(auth.sub);
    const bounded = createRabiesStatusQuerySchema(
      todayInZone(owner.timeZone, new Date()),
    ).safeParse(query);
    if (!bounded.success) throw validationFailed(toValidationIssues('query', bounded.error.issues));
    const status: RabiesStatus = await computeRabiesStatus(
      { sub: auth.sub, timeZone: owner.timeZone },
      path.petId,
      bounded.data.date,
      { lang: owner.language === 'en' ? 'en' : 'fr', pet },
    );
    return json(200, status, { correlationId });
  },
);
