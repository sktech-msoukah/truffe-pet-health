// Pure dose planning helpers (dose plan of a stored series, the single lead-0 notification entry of a dose).
// Leaf module (FU5-02, CL-25): `notifications/materialise.ts` needs `buildDoseEntryItem` and `reminders/doses.ts` needs
// the materialiser, so the helper lives here and neither module imports the other at run time.
import {
  TTL_SECONDS,
  encodeOccurrenceRef,
  gsi2,
  keys,
  slotFloor,
  slotToDate,
  ttlFrom,
  type OccurrenceRef,
} from '@truffe-pet-health/shared/model/keys';
import {
  doseSendSlot,
  doseSlot,
  localToUtc,
  type DoseSchedule,
} from '@truffe-pet-health/shared/time/index';
import type { PlainItem } from '../platform/ddb-errors.ts';
import type { EntryItem, PlanningProfile } from '../notifications/materialise.ts';

export interface DosePlan {
  schedule: DoseSchedule;
  /** First local day of the course. */
  start: string;
  /** Last local day (`stoppedOn` after a stop), null = ongoing. */
  courseEnd: string | null;
}

/** Schedule, start and last day of a stored dose series. */
export function dosePlanOf(series: PlainItem): DosePlan {
  return {
    schedule: series.doseSchedule as DoseSchedule,
    start: String(series.courseStart ?? series.anchorDate),
    courseEnd: typeof series.courseEnd === 'string' ? series.courseEnd : null,
  };
}

export const seriesIdOf = (series: PlainItem): string => String(series.SK).slice('RSER#'.length);
export const refOf = (series: PlainItem, seq: number): OccurrenceRef => ({
  petId: String(series.petId),
  seriesId: seriesIdOf(series),
  seq,
});
export const asStrings = (value: unknown): string[] =>
  value instanceof Set
    ? [...(value as Set<string>)]
    : Array.isArray(value)
      ? (value as string[])
      : [];

/**
 * The single lead-0 entry of dose `seq` (data-model 2.4). Its slot is the dose's SEND slot (`doseSendSlot`, strictly
 * increasing, A3). Null when that slot is not after `slotFloor(now)` (the materialiser would drop it): callers choose
 * `seq` with `nextDoseSeq(…, now)` so it is not null.
 */
export function buildDoseEntryItem(input: {
  sub: string;
  series: PlainItem;
  seq: number;
  profile: PlanningProfile;
  now: Date;
}): EntryItem | null {
  const { sub, series, seq, profile, now } = input;
  const plan = dosePlanOf(series);
  const slotLocal = doseSlot(plan.schedule, plan.start, seq, plan.courseEnd);
  if (slotLocal === null) return null;
  const slot = doseSendSlot(plan.schedule, plan.start, seq, profile.timeZone);
  if (slot <= slotFloor(now)) return null;
  const exact = localToUtc(slotLocal.dueDate, slotLocal.dueTime, profile.timeZone);
  const sendAt = slotFloor(exact) === slot ? exact : slotToDate(slot);
  const ref = refOf(series, seq);
  const key = keys.notificationEntry(sub, ref, 0);
  return {
    ...key,
    ...gsi2.slot(slot, sub, key.SK),
    entityType: 'NotificationEntry',
    kind: 'reminder',
    status: 'pending',
    channels: new Set(asStrings(series.channels)),
    petId: ref.petId,
    occurrenceId: encodeOccurrenceRef(ref),
    localDate: slotLocal.dueDate,
    localTime: slotLocal.dueTime,
    sendAtUtc: sendAt.toISOString(),
    slot,
    computedWith: { timeZone: profile.timeZone, sendTime: profile.sendTime },
    attempts: 0,
    expiresAt: ttlFrom(sendAt, TTL_SECONDS.pendingEntry),
    createdAt: now.toISOString(),
    version: 1,
  };
}
