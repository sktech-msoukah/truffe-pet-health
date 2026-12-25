// Test fixture (not a test file): one user, one pet, reminder series and their entries in a `FakeTable`.
import { gsi1, keys } from '@truffe-pet-health/shared/model/keys';
import type { PlainItem } from '../platform/ddb-errors.ts';
import {
  DOSE_SERIES,
  PET,
  SERIES,
  SUB,
  makeDoseOcc,
  makeDoseSeries,
  makeOcc,
  makeSeries,
} from '../reminders/test-helpers.ts';
import type { FakeTable, Row } from './fake-table.ts';
import { buildEntryItems, type EntryItem } from './materialise.ts';

export { DOSE_SERIES, PET, SERIES, SUB };

/** The sender clock: 09:02 in Paris on 2026-11-24, inside the slot 2026-11-24T08:00. */
export const CLOCK = new Date('2026-11-24T08:02:00.000Z');
export const SLOT = '2026-11-24T08:00';
export const USER_PK = `USER#${SUB}`;

export const seedProfile = (table: FakeTable, over: Row = {}): void =>
  table.put({
    PK: USER_PK,
    SK: 'PROFILE',
    status: 'active',
    timeZone: 'Europe/Paris',
    language: 'en',
    notify: { sendTime: '09:00', emailReminders: true },
    ...over,
  });

export const seedPet = (table: FakeTable, over: Row = {}): void => {
  table.put({ PK: `PET#${PET}`, SK: 'META', ownerId: SUB, status: 'active', name: 'Rex', ...over });
  table.put({
    PK: `PET#${PET}`,
    SK: 'GSI1COPY',
    GSI1PK: USER_PK,
    GSI1SK: `PET#active#${PET}`,
    name: 'Rex',
  });
};

export interface ReminderSeed {
  seriesId?: string;
  seq?: number;
  dueDate?: string;
  leadDays?: number[];
  channels?: string[];
  occurrence?: PlainItem;
  series?: PlainItem;
  /** Planning instant of the entries. */
  now?: string;
}

/** Seeds a series, its current occurrence and the entries; returns the entry items. */
export function seedReminder(table: FakeTable, seed: ReminderSeed = {}): EntryItem[] {
  const seriesId = seed.seriesId ?? SERIES;
  const seq = seed.seq ?? 1;
  const dueDate = seed.dueDate ?? '2026-12-01';
  const channels = seed.channels ?? ['inapp', 'email'];
  table.put({
    ...makeSeries({ channels }),
    SK: `RSER#${seriesId}`,
    state: 'active',
    currentSeq: seq,
    ...seed.series,
  });
  table.put({
    ...makeOcc(seq, { dueDate, state: 'pending' }),
    SK: `OCC#${seriesId}#${String(seq).padStart(6, '0')}`,
    seriesId,
    GSI1SK: gsi1.agenda(SUB, 'pending', dueDate, undefined, { petId: PET, seriesId, seq }).GSI1SK,
    ...seed.occurrence,
  });
  const entries = buildEntryItems({
    sub: SUB,
    petId: PET,
    seriesId,
    seq,
    occurrence: { dueDate },
    leadDays: seed.leadDays ?? [7],
    channels,
    profile: { timeZone: 'Europe/Paris', sendTime: '09:00' },
    now: new Date(seed.now ?? '2026-11-20T10:00:00.000Z'),
  });
  for (const e of entries) table.put(e);
  return entries;
}

export const skOf = (e: EntryItem): string => e.SK;

export const notifications = (table: FakeTable): Row[] => table.all('NOTIF#');
export const entry = (table: FakeTable, sk: string): Row => table.get(USER_PK, sk)!;
export const marker = (table: FakeTable, slot = SLOT): Row | undefined =>
  table.get(USER_PK, keys.sentMarker(SUB, slot, 'email').SK);

export interface DoseSeed {
  /** Series attributes (schedule, channels, dosageText, currentSeq...). */
  series?: PlainItem;
  /** Current dose: seq, local date and time. Default: dose 1 at 09:00 Paris on 2026-11-24 (slot `SLOT`). */
  seq?: number;
  dueDate?: string;
  dueTime?: string;
  occurrence?: PlainItem;
  /** Overrides of the entry item (stale `computedWith`, `slot`...). */
  entry?: Row;
  /** Planning instant of the entry. */
  now?: string;
}

/** Seeds a course (`kind: 'dose'`), its pending current dose and its single lead-0 entry; returns the entry. */
export function seedDose(table: FakeTable, seed: DoseSeed = {}): EntryItem {
  const seq = seed.seq ?? 1;
  const dueDate = seed.dueDate ?? '2026-11-24';
  const dueTime = seed.dueTime ?? '09:00';
  const series = makeDoseSeries({
    anchorDate: '2026-11-24',
    courseStart: '2026-11-24',
    courseEnd: '2026-11-30',
    doseSchedule: { kind: 'times', times: ['09:00'] },
    currentSeq: seq,
    channels: new Set(['inapp']),
    ...seed.series,
  });
  table.put(series);
  table.put({
    ...makeDoseOcc(seq, dueDate, dueTime),
    GSI1SK: gsi1.agenda(SUB, 'pending', dueDate, dueTime, {
      petId: PET,
      seriesId: DOSE_SERIES,
      seq,
    }).GSI1SK,
    ...seed.occurrence,
  });
  const [item] = buildEntryItems({
    sub: SUB,
    petId: PET,
    seriesId: DOSE_SERIES,
    seq,
    occurrence: { dueDate, dueTime },
    leadDays: [0],
    channels: [...(series.channels as Set<string>)],
    profile: { timeZone: 'Europe/Paris', sendTime: '09:00' },
    now: new Date(seed.now ?? '2026-11-20T10:00:00.000Z'),
    seriesKind: 'dose',
    doseSeries: series,
  });
  const entry = { ...item!, ...seed.entry } as EntryItem;
  table.put(entry);
  return entry;
}
