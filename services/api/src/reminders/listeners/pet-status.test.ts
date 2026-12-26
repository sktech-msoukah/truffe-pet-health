// Tests of the FR-099 pet-status listener [FR-099] [US-022] (plan D15, CL-13).
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SeriesModule0 from '../series.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

// `real` switches the mocked series module to the real `cancelSeriesForPet` (005 T019 dose and appointment cases).
type SeriesModule = typeof SeriesModule0;
const h = vi.hoisted(() => ({ cancel: vi.fn(), real: false }));
vi.mock('../series.ts', async (importOriginal) => {
  const actual = await importOriginal<SeriesModule>();
  return {
    ...actual,
    cancelSeriesForPet: (...args: Parameters<SeriesModule['cancelSeriesForPet']>) =>
      h.real
        ? actual.cancelSeriesForPet(...args)
        : (h.cancel(...args) as ReturnType<SeriesModule['cancelSeriesForPet']>),
  };
});
vi.mock('../../platform/logger.ts', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { onPetStatusChanged } from '../../pets/hooks.ts';
import {
  DOSE_SERIES,
  PET as TEST_PET,
  SERIES,
  installDb,
  makeDoseOcc,
  makeSeries,
  newDb,
  seed,
  seedDose,
  type Db,
} from '../test-helpers.ts';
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

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  h.real = false;
  expectAllCommandsSafe(ddb);
});

beforeEach(() => {
  h.real = false;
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

describe('[FR-099] [US-022] [NFR-020] 005: the listener cancels dose and appointment series (CL-24)', () => {
  const APPT_SERIES = '01JFA2B3C4D5E6F7G8H9J0K1A1';
  let db: Db;
  const updates = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
  const seriesCancels = () =>
    updates().filter((u) => String((u.Key as { SK: string }).SK).startsWith('RSER#'));

  beforeEach(() => {
    ddb.reset();
    process.env.MAIN_TABLE_NAME = 'main';
    h.real = true;
    db = newDb();
    installDb(ddb, db);
  });

  it('active -> deceased cancels a dose series, a planned appointment series and a plain reminder, reason pet_inactive', async () => {
    expect(PET).toBe(TEST_PET);
    seedDose(db);
    seed(
      db,
      makeSeries({
        SK: `RSER#${APPT_SERIES}`,
        kind: 'appointment',
        managedBy: 'record',
        seriesKind: 'appointment',
      }),
    );
    seed(db, makeSeries());
    await onPetStatusChanged(change('active', 'deceased'));
    const cancels = seriesCancels();
    expect(cancels.map((u) => (u.Key as { SK: string }).SK).sort()).toEqual(
      [`RSER#${APPT_SERIES}`, `RSER#${DOSE_SERIES}`, `RSER#${SERIES}`].sort(),
    );
    for (const u of cancels) {
      expect(u.ExpressionAttributeValues).toMatchObject({
        ':cancelled': 'cancelled',
        ':reason': 'pet_inactive',
      });
    }
  });

  it('cancels the pending dose occurrences and deletes the NE# entries of the pet, with no Scan', async () => {
    seedDose(db);
    seed(
      db,
      makeSeries({ SK: `RSER#${DOSE_SERIES}`, kind: 'dose', managedBy: 'record' }),
      makeDoseOcc(11, '2026-12-25', '08:00'),
    );
    db.entries = [{ PK: `USER#${SUB}`, SK: `NE#${PET}#${DOSE_SERIES}#00000010#L000` }];
    await onPetStatusChanged(change('active', 'rehomed'));
    const occUpdates = updates().filter((u) =>
      String((u.Key as { SK: string }).SK).startsWith('OCC#'),
    );
    expect(occUpdates.length).toBeGreaterThanOrEqual(1);
    const prefixes = ddb
      .commandCalls(QueryCommand)
      .map((c) => String(c.args[0].input.ExpressionAttributeValues?.[':prefix']));
    expect(prefixes).toContain(`NE#${PET}#`);
  });

  it('a series that is not active (ended, already cancelled) and a series of another owner are left alone', async () => {
    seedDose(db, { state: 'ended' });
    seed(db, makeSeries({ ownerId: '7c0d1e2f-3a4b-4c5d-8e6f-0a1b2c3d4e5f' }));
    await onPetStatusChanged(change('active', 'deceased'));
    expect(seriesCancels()).toHaveLength(0);
  });

  it('reactivation does not restore a cancelled dose series (CL-13) and writes nothing', async () => {
    seedDose(db, { state: 'cancelled' });
    await onPetStatusChanged(change('deceased', 'active'));
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });
});
