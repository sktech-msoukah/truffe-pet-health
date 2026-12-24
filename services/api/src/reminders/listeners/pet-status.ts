// FR-099 listener (plan D15, CL-13) [FR-099] [US-022]: a pet that becomes `deceased` or `rehomed` loses its future
// reminders. Registered at module load in the `api-pets` bundle (`pets/handler.ts` imports this file). It runs after
// the status transaction committed; a failure is logged by `onPetStatusChanged` and never fails the request (the
// sender's `PET_NOT_ACTIVE` check is the safety net). Reactivation does not restore cancelled series (CL-13).
// Deletion is not handled here: the pet purge removes the series, occurrences, entries and reminder notifications.
import { registerPetStatusListener, type PetStatusChange } from '../../pets/hooks.ts';
import { cancelSeriesForPet } from '../series.ts';

/** `active → deceased | rehomed` cancels every active series of the pet and deletes its `NE#<petId>#` entries. */
export async function cancelRemindersOfInactivePet(change: PetStatusChange): Promise<void> {
  if (change.from !== 'active') return;
  if (change.to !== 'deceased' && change.to !== 'rehomed') return;
  await cancelSeriesForPet(change.sub, change.petId);
}

registerPetStatusListener(cancelRemindersOfInactivePet);
