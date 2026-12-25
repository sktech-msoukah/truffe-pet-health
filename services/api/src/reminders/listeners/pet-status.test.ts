// Tests of the FR-099 pet-status listener [FR-099] [US-022] (plan D15, CL-13).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ cancel: vi.fn() }));
vi.mock('../series.ts', () => ({ cancelSeriesForPet: h.cancel }));
vi.mock('../../platform/logger.ts', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { onPetStatusChanged } from '../../pets/hooks.ts';
import {
  PET_STATUS_LISTENER_ID,
  cancelRemindersOfInactivePet,
  registerPetStatusReminderListener,
} from './pet-status.ts';

registerPetStatusReminderListener();

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const change = (from: string, to: string) =>
  ({ sub: SUB, petId: PET, from, to }) as Parameters<typeof onPetStatusChanged>[0];

beforeEach(() => {
  h.cancel.mockReset().mockResolvedValue({ cancelledSeries: 1 });
});

describe('FR-099 pet-status listener', () => {
  it('[FR-099] registration is idempotent: a second call adds no second listener', async () => {
    registerPetStatusReminderListener();
    registerPetStatusReminderListener();
    expect(PET_STATUS_LISTENER_ID).toBe('reminders.pet-status-listener');
    await onPetStatusChanged(change('active', 'deceased'));
    expect(h.cancel).toHaveBeenCalledTimes(1);
  });

  it.each(['deceased', 'rehomed'])(
    '[FR-099] [US-022] registered by registerPetStatusReminderListener(): active -> %s cancels the reminders of the pet',
    async (to) => {
      await onPetStatusChanged(change('active', to));
      expect(h.cancel).toHaveBeenCalledWith(SUB, PET);
      expect(h.cancel).toHaveBeenCalledTimes(1);
    },
  );

  it('[FR-099] reactivation, a no-op transition and deletion do not cancel here (the purge handles deletion)', async () => {
    await onPetStatusChanged(change('deceased', 'active'));
    await onPetStatusChanged(change('rehomed', 'deceased'));
    await onPetStatusChanged(change('active', 'deleting'));
    await onPetStatusChanged(change('active', 'active'));
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('[FR-099] [NFR-006] a failure is swallowed by the hook (the status change is already durable)', async () => {
    h.cancel.mockRejectedValue(new Error('boom'));
    await expect(onPetStatusChanged(change('active', 'deceased'))).resolves.toBeUndefined();
    expect(h.cancel).toHaveBeenCalled();
  });

  it('[FR-099] the listener itself rethrows, so the hook can log it', async () => {
    h.cancel.mockRejectedValue(new Error('boom'));
    await expect(cancelRemindersOfInactivePet(change('active', 'rehomed'))).rejects.toThrow('boom');
  });
});
