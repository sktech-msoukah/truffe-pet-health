// Test fixture (not a test file) of the depth suite T037: the real reminder, materialise, sweep and sender modules over
// one in-memory table. Only AWS is faked: DynamoDB (FakeTable), SES (`deliver`), Cognito (`getEmail`).
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ReminderCreateSchema, type ReminderCreate } from '@truffe-pet-health/shared/api/reminders';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { vi, type Mock } from 'vitest';
import { setTransactSleep } from '../../pets/common.ts';
import { resetDocClient } from '../../platform/ddb.ts';
import { doneOccurrence } from '../../reminders/occurrences.ts';
import { createSeries } from '../../reminders/series.ts';
import { PET, SUB } from '../../reminders/test-helpers.ts';
import { FakeTable, type Row } from '../fake-table.ts';
import { seedPet, seedProfile } from '../scenario.ts';
import { processUserGroup, type SenderDeps } from '../sender.ts';
import { runSweep, type RunSummary, type SweepDeps } from '../sweep.ts';

export { PET, SUB };

export interface World {
  table: FakeTable;
  deliver: Mock<SenderDeps['mailer']['deliver']>;
  /** The sender clock, moved by the scenarios. */
  clock: { now: Date };
}

export interface WorldOptions {
  timeZone?: string;
  sendTime?: string;
}

/** Fresh table, profile and pet; call in `beforeEach`. */
export function resetWorld(
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  options: WorldOptions = {},
): World {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
  const table = new FakeTable();
  table.install(ddb);
  seedProfile(table, {
    timeZone: options.timeZone ?? 'Europe/Paris',
    notify: { sendTime: options.sendTime ?? '09:00', emailReminders: true },
  });
  seedPet(table);
  const deliver = vi
    .fn<SenderDeps['mailer']['deliver']>()
    .mockResolvedValue({ outcome: 'sent', messageId: 'm1' });
  return { table, deliver, clock: { now: new Date('2027-01-01T00:00:00.000Z') } };
}

/** Changes the profile (what PATCH /v1/me/profile commits before the re-plan). */
export function setProfile(world: World, timeZone: string, sendTime: string): void {
  const old = world.table.get(`USER#${SUB}`, 'PROFILE')!;
  world.table.put({ ...old, timeZone, notify: { sendTime, emailReminders: true } });
}

export const body = (over: Record<string, unknown> = {}): ReminderCreate =>
  ReminderCreateSchema.parse({
    petId: PET,
    title: 'Vermifuge',
    category: 'antiparasitic',
    dueDate: '2027-06-10',
    recurrence: { type: 'none' },
    repeatFrom: 'due',
    leadDays: [0],
    channels: ['inapp', 'email'],
    ...over,
  });

let keyCounter = 0;
export const nextKey = (): string => `scenario-key-${String(++keyCounter).padStart(8, '0')}`;

export const create = (
  over: Record<string, unknown>,
  now: Date,
  key = nextKey(),
): ReturnType<typeof createSeries> =>
  createSeries({ sub: SUB, idempotencyKey: key, body: body(over), now });

export const done = (
  seriesId: string,
  seq: number,
  now: Date,
  completedOn?: string,
  key = nextKey(),
): ReturnType<typeof doneOccurrence> =>
  doneOccurrence({
    sub: SUB,
    ref: { petId: PET, seriesId, seq },
    idempotencyKey: key,
    ...(completedOn === undefined ? {} : { completedOn }),
    now,
  });

/** Entries (`NE#`) of the table, optionally only the pending ones. */
export const entries = (table: FakeTable, status?: string): Row[] =>
  table
    .all('NE#')
    .filter((r) => status === undefined || r.status === status)
    .sort((a, b) => String(a.SK).localeCompare(String(b.SK)));

/** The entries of one lead (`L000`, `L001`, `F001`...). */
export const leadEntries = (table: FakeTable, seg: string, status = 'pending'): Row[] =>
  entries(table, status).filter((r) => String(r.SK).endsWith(`#${seg}`));

export const sweepDeps = (world: World, owner: string): SweepDeps => ({
  makeProcessor: () => (sub: string, sks: readonly string[]) =>
    processUserGroup(sub, sks, senderDeps(world)),
  now: () => world.clock.now,
  owner,
  allowClockOverride: false,
});

export const senderDeps = (world: World): SenderDeps => ({
  mailer: { deliver: world.deliver },
  getEmail: () => Promise.resolve({ email: 'owner@example.com', verified: true }),
  now: () => world.clock.now,
  config: { webBase: 'https://app.example.com', apiBase: 'https://api.example.com', env: 'dev' },
  groupPace: () => Promise.resolve(),
  sendPace: () => Promise.resolve(),
});

/** Runs the real sweep with the clock 2 minutes into `slot` ('YYYY-MM-DDTHH:MM', UTC). */
export function sweepSlot(world: World, slot: string, owner = 'req-1'): Promise<RunSummary> {
  world.clock.now = new Date(new Date(`${slot}:00.000Z`).getTime() + 2 * 60_000);
  return runSweep(sweepDeps(world, owner));
}
