// Status hook of the pet context (plan D10, CL-11) [FR-054] [FR-099].
// 004 registers the cancellation of the reminders of an archived pet here; until then the registry is empty (no-op).
// Listeners run AFTER the status transaction committed. A failing listener is logged (ids only) and never fails the
// request: the status change itself is already durable.
import type { PetStatus } from '@truffe-pet-health/shared/model/keys';
import { logger } from '../platform/logger.ts';

export interface PetStatusChange {
  sub: string;
  petId: string;
  from: PetStatus;
  to: PetStatus;
}
export type PetStatusListener = (change: PetStatusChange) => void | Promise<void>;

const listeners: PetStatusListener[] = [];

/** Registers a listener; returns the function that removes it (tests). */
export function registerPetStatusListener(listener: PetStatusListener): () => void {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };
}

/** Calls every listener in registration order; errors are logged by listener index and swallowed. */
export async function onPetStatusChanged(change: PetStatusChange): Promise<void> {
  for (const [index, listener] of [...listeners].entries()) {
    try {
      await listener(change);
    } catch (error) {
      logger.error('pet status listener failed', {
        event: 'PetStatusListenerFailed',
        petId: change.petId,
        from: change.from,
        to: change.to,
        listener: index,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
}
