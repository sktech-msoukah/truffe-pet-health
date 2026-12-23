// Pet ownership guard (plan D3, D10) [US-022] [FR-053] [FR-054] [NFR-010] [NFR-034].
// One `GetItem PET#<petId>/META` per request, strongly consistent by default (data-model.md section 8, F-03: an
// eventually consistent read right after create or reactivation can answer a spurious 404, a deny that outlives its
// cause). NEVER cached: neither the item nor a "not found".
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { PetStatus } from '@truffe-pet-health/shared/model/keys';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from './ddb.ts';
import { NotFoundError, ResourceReadOnlyError } from './errors.ts';

/** `Pet` `META` item as stored (unmarshalled by the DocumentClient); other attributes are carried untouched. */
export interface PetMetaItem extends Record<string, unknown> {
  PK: string;
  SK: string;
  ownerId: string;
  status: PetStatus;
}

export interface LoadOwnedPetOptions {
  /** Defaults to true: ownership reads are always strongly consistent. Pass false only for a non-deciding read. */
  consistent?: boolean;
  /** Writes pass true: a pet that is not `active` is read-only (409 `RESOURCE_READ_ONLY`). */
  requireActive?: boolean;
}

/**
 * Returns the pet `META` when `sub` owns it. Missing, other owner and `deleting` are all `NotFoundError` (no
 * existence oracle). With `requireActive`, `deceased`/`rehomed` raise `ResourceReadOnlyError { reason: 'pet_not_active' }`.
 */
export async function loadOwnedPet(
  sub: string,
  petId: string,
  options: LoadOwnedPetOptions = {},
): Promise<PetMetaItem> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.pet(petId),
      ConsistentRead: options.consistent ?? true,
    }),
  );
  const item = out.Item as PetMetaItem | undefined;
  if (item?.ownerId !== sub || item.status === 'deleting') {
    throw new NotFoundError();
  }
  if (options.requireActive === true && item.status !== 'active') {
    throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
  }
  return item;
}
