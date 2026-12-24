// Weekly digest content and next-Monday entry (CL-21, AP-22) [FR-104] [FR-102] [NFR-006].
// The content is computed at send time from the owner's agenda (GSI1 `AGD#P#` up to today + 7 days, overdue
// included), plus the projected occurrences of the active series in the same window, across active pets.
// An empty digest sends nothing (the entry becomes `skipped: empty`). Only ids, counts and dates are logged.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  GSI1_PREFIX,
  MAIN_INDEX,
  encodeOccurrenceRef,
  pk,
} from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import {
  expandSeries,
  isSnoozed,
  occurrenceState,
  shiftDate,
} from '@truffe-pet-health/shared/time/index';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { asArray, seriesIdOf, seriesSchedule } from '../reminders/view.ts';
import { buildDigestEntry, writeDigestEntry, type PlanningProfile } from './materialise.ts';
import type { DigestSection, ReminderEmailItem } from './templates.ts';

const MAX_PAGES = 5;
export const DIGEST_WINDOW_DAYS = 7;

type Item = Record<string, unknown>;

async function queryAll(
  values: Record<string, unknown>,
  condition: string,
  names?: Record<string, string>,
): Promise<Item[]> {
  const out: Item[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI1,
        KeyConditionExpression: condition,
        ...(names === undefined ? {} : { ExpressionAttributeNames: names }),
        ExpressionAttributeValues: values,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    out.push(...((res.Items ?? []) as Item[]));
    startKey = res.LastEvaluatedKey;
    if (startKey === undefined) return out;
  }
  throw new ServiceUnavailableError();
}

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** Overdue and "this week" items of the user, for the "This week" section. Both lists empty = nothing to send. */
export async function computeDigest(
  sub: string,
  timeZone: string,
  now: Date,
): Promise<DigestSection> {
  const today = todayInZone(timeZone, now);
  const to = shiftDate(today, { days: DIGEST_WINDOW_DAYS });
  const owner = pk.user(sub);

  const [pending, series, pets] = await Promise.all([
    queryAll(
      {
        ':pk': owner,
        ':lo': GSI1_PREFIX.agendaPending,
        ':hi': `${GSI1_PREFIX.agendaPending}${to}#~`,
      },
      'GSI1PK = :pk AND GSI1SK BETWEEN :lo AND :hi',
    ),
    queryAll(
      { ':pk': owner, ':p': GSI1_PREFIX.activeSeries },
      'GSI1PK = :pk AND begins_with(GSI1SK, :p)',
    ),
    queryAll(
      { ':pk': owner, ':p': GSI1_PREFIX.activePet },
      'GSI1PK = :pk AND begins_with(GSI1SK, :p)',
    ),
  ]);

  const petNames = new Map<string, string>();
  for (const pet of pets) {
    const id = String(pet.GSI1SK).slice(GSI1_PREFIX.activePet.length);
    petNames.set(id, str(pet.name) ?? '');
  }

  const items: ReminderEmailItem[] = [];
  const seen = new Set<string>();
  for (const occ of pending) {
    const petId = str(occ.petId);
    const seriesId = str(occ.seriesId);
    const dueDate = str(occ.dueDate);
    if (petId === undefined || seriesId === undefined || dueDate === undefined) continue;
    const petName = petNames.get(petId);
    if (petName === undefined) continue; // pet not active
    const stateInput = {
      state: 'pending' as const,
      dueDate,
      snoozedUntil: str(occ.snoozedUntil) ?? null,
    };
    const occurrenceId = encodeOccurrenceRef({ petId, seriesId, seq: Number(occ.seq) });
    seen.add(occurrenceId);
    if (isSnoozed(stateInput, today)) continue;
    items.push({
      occurrenceId,
      petId,
      petName,
      title: str(occ.title) ?? '',
      dueDate,
      ...(str(occ.dueTime) === undefined ? {} : { dueTime: str(occ.dueTime) }),
      state: occurrenceState(stateInput, today),
    });
  }

  for (const s of series) {
    const petId = str(s.petId);
    const petName = petId === undefined ? undefined : petNames.get(petId);
    if (petId === undefined || petName === undefined) continue;
    const currentSeq = typeof s.currentSeq === 'number' ? s.currentSeq : 0;
    for (const p of expandSeries(seriesSchedule(s), today, to, {
      today,
      startSeq: currentSeq + 1,
      materialisedSeqs: new Set(asArray<number>(s.materialisedSeqs)),
    })) {
      const occurrenceId = encodeOccurrenceRef({ petId, seriesId: seriesIdOf(s), seq: p.seq });
      if (seen.has(occurrenceId)) continue;
      items.push({
        occurrenceId,
        petId,
        petName,
        title: str(s.title) ?? '',
        dueDate: p.dueDate,
        ...(str(s.dueTime) === undefined ? {} : { dueTime: str(s.dueTime) }),
        state: occurrenceState({ state: 'pending', dueDate: p.dueDate }, today),
      });
    }
  }

  const byDate = (a: ReminderEmailItem, b: ReminderEmailItem): number =>
    a.dueDate.localeCompare(b.dueDate) || (a.dueTime ?? '').localeCompare(b.dueTime ?? '');
  return {
    overdue: items.filter((i) => i.state === 'overdue').sort(byDate),
    upcoming: items.filter((i) => i.state !== 'overdue').sort(byDate),
  };
}

export const isDigestEmpty = (digest: DigestSection): boolean =>
  digest.overdue.length === 0 && digest.upcoming.length === 0;

/** Puts the entry of the Monday after the one just processed (`attribute_not_exists`, so a replay is a no-op). */
export async function scheduleNextDigest(
  sub: string,
  profile: PlanningProfile,
  processedMonday: string,
  now: Date,
): Promise<boolean> {
  return writeDigestEntry(buildDigestEntry({ sub, profile, now, afterMonday: processedMonday }));
}
