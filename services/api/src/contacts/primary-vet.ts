// Primary vet of a pet (006-Q; D10, data-model 2.5) [FR-174] [NFR-010].
// Writes `Pet.primaryVetContactId` without a pet `version` bump. A set is one transaction [ConditionCheck CONTACT#,
// Update META] so a contact deleted in between cannot be set.
import {
  PrimaryVetResponseSchema,
  type PrimaryVetResponse,
} from '@truffe-pet-health/shared/api/contacts';
import { isTransactionCanceled, transact } from '../pets/common.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { clearPetPrimary, contactCheckItem, petSetPrimaryItem } from './repository.ts';

export interface PrimaryVetOptions {
  now?: Date;
  correlationId?: string | undefined;
}

/** `contactId: null` clears. Idempotent, last write wins. */
export async function setPrimaryVet(
  sub: string,
  petId: string,
  contactId: string | null,
  options: PrimaryVetOptions = {},
): Promise<PrimaryVetResponse> {
  const now = (options.now ?? new Date()).toISOString();
  // Ownership read: strongly consistent, never cached. Setting needs an active pet; clearing works on any pet.
  const pet = await loadOwnedPet(sub, petId, { requireActive: contactId !== null });

  if (contactId === null) {
    const current = pet.primaryVetContactId;
    if (typeof current === 'string' && current !== '') {
      await clearPetPrimary(sub, petId, current, now);
    }
    logger.info('primary vet cleared', {
      event: 'PrimaryVetWritten',
      correlationId: options.correlationId,
      petId,
    });
    return PrimaryVetResponseSchema.parse({ petId });
  }

  try {
    await transact([
      contactCheckItem(sub, contactId),
      petSetPrimaryItem(sub, petId, contactId, now),
    ]);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const [check, meta] = cancellationReasons(err);
    if (meta?.code === 'ConditionalCheckFailed') {
      if (meta.item?.ownerId !== sub || meta.item.status === 'deleting') throw new NotFoundError();
      throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
    }
    if (check?.code === 'ConditionalCheckFailed') {
      throw new NotFoundError({ details: { reason: 'contact_not_found' } });
    }
    throw err;
  }
  logger.info('primary vet set', {
    event: 'PrimaryVetWritten',
    correlationId: options.correlationId,
    petId,
    contactId,
  });
  return PrimaryVetResponseSchema.parse({ petId, primaryVetContactId: contactId });
}
