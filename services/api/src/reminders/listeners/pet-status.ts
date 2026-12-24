// FR-099 listener (plan D15, CL-13) [FR-099] [US-022]: a pet that becomes `deceased` or `rehomed` loses its future
// reminders. Registered by `registerPetStatusReminderListener()`, called explicitly by `pets/handler.ts` (a bare side-effect import is tree-shaken by esbuild). It runs after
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

/** Marker string kept in the bundle; `infra/scripts/check-bundles.mjs` asserts it is in the api-pets bundle. */
export const PET_STATUS_LISTENER_ID = 'reminders.pet-status-listener';

let registered = false;

/** Idempotent: a second call does nothing. */
export function registerPetStatusReminderListener(): void {
  if (registered) return;
  registered = true;
  const listener = (change: PetStatusChange) => cancelRemindersOfInactivePet(change);
  Object.defineProperty(listener, 'name', { value: PET_STATUS_LISTENER_ID });
  registerPetStatusListener(listener);
}

/** Test helper: lets a test register again after it removed the listener. */
export function resetPetStatusListenerForTests(): void {
  registered = false;
}
