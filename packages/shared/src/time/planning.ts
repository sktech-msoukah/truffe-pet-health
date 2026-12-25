// Planning of notification entries (CL-07, CL-12, CL-18; data-model §5.1) [FR-098] [FR-101] [NFR-023].
// Pure: one entry per current occurrence x lead, in the owner's zone.
import { leadSeg, slotFloor } from '../model/keys.ts';
import { addDays, isValidLocalTime, localToUtc } from './zone.ts';

export type PlanLead = 0 | 1 | 3 | 7 | 14 | 30 | 60 | 'F1' | 'F7' | 'SNOOZE';
export type PlanKind = 'reminder' | 'followup' | 'snooze';
/** Kind of the owning series: `dose` and `appointment` are record-managed (005 CL-09). */
export type PlanSeriesKind = 'reminder' | 'dose' | 'appointment';

export interface PlanOccurrence {
  dueDate: string;
  dueTime?: string | null | undefined;
  /** Local date, exclusive end of the snooze window (CL-07). */
  snoozedUntil?: string | null | undefined;
}

export interface PlanInput {
  occurrence: PlanOccurrence;
  leadDays: readonly number[];
  channels: readonly string[];
  /** PROFILE.timeZone. */
  timeZone: string;
  /** notify.sendTime 'HH:MM'. */
  sendTime: string;
  now: Date;
  /** Default 'reminder'. dose: lead 0 at the dose time only; dose and appointment: no F1/F7 (005). */
  seriesKind?: PlanSeriesKind | undefined;
}

export interface PlannedEntry {
  lead: PlanLead;
  /** Key segment: L000 ... L060, F001, F007, S001. */
  segment: string;
  kind: PlanKind;
  localDate: string;
  /** Local time of the send; for a timed lead 0 it is the due time. */
  localTime: string;
  /** Present only when the time comes from the due time (timed lead 0), for re-planning (§5.3). */
  timed: boolean;
  sendAt: Date;
  sendAtUtc: string;
  slot: string;
  channels: string[];
}

const LEADS: readonly number[] = [0, 1, 3, 7, 14, 30, 60];

/** Sort-key segment of a lead; the single mapping lives in keys.ts (`leadSeg`). */
export function leadSegment(lead: PlanLead): string {
  return leadSeg(lead);
}

export interface ComputedSend {
  sendAt: Date;
  sendAtUtc: string;
  slot: string;
}

/** Instant and 5-minute slot of a local date and time (also used to re-plan an entry, §5.3). */
export function computeSend(localDate: string, localTime: string, zone: string): ComputedSend {
  const sendAt = localToUtc(localDate, localTime, zone);
  return { sendAt, sendAtUtc: sendAt.toISOString(), slot: slotFloor(sendAt) };
}

/**
 * Entries of one occurrence. Rules:
 * - L<d>: dueDate - d at sendTime, or at dueTime when d = 0 and the occurrence is timed (OQ-4);
 * - F1 / F7: dueDate + 1 / + 7 at sendTime; S001 at snoozedUntil (sendTime) when snoozed;
 * - entries whose local date is before snoozedUntil are not planned (CL-07);
 * - an entry is planned only when its slot is after the current slot (past leads are dropped, not moved).
 * Sorted by send instant.
 */
export function planEntries(input: PlanInput): PlannedEntry[] {
  const { occurrence, timeZone, sendTime, now } = input;
  if (!isValidLocalTime(sendTime)) throw new RangeError(`invalid send time: ${sendTime}`);
  const dueTime = occurrence.dueTime ?? null;
  if (dueTime !== null && !isValidLocalTime(dueTime))
    throw new RangeError(`invalid due time: ${dueTime}`);
  const snoozedUntil = occurrence.snoozedUntil ?? null;
  const currentSlot = slotFloor(now);

  const seriesKind = input.seriesKind ?? 'reminder';
  const isDose = seriesKind === 'dose';
  if (isDose && dueTime === null) throw new RangeError('a dose needs a due time');

  const candidates: {
    lead: PlanLead;
    kind: PlanKind;
    localDate: string;
    localTime: string;
    timed: boolean;
  }[] = [];
  for (const d of isDose ? [0] : [...new Set(input.leadDays)]) {
    if (!LEADS.includes(d)) throw new RangeError(`invalid lead: ${d}`);
    const timed = d === 0 && dueTime !== null;
    candidates.push({
      lead: d as PlanLead,
      kind: 'reminder',
      localDate: addDays(occurrence.dueDate, -d),
      localTime: timed ? dueTime : sendTime,
      timed,
    });
  }
  if (seriesKind === 'reminder')
    candidates.push(
      {
        lead: 'F1',
        kind: 'followup',
        localDate: addDays(occurrence.dueDate, 1),
        localTime: sendTime,
        timed: false,
      },
      {
        lead: 'F7',
        kind: 'followup',
        localDate: addDays(occurrence.dueDate, 7),
        localTime: sendTime,
        timed: false,
      },
    );
  if (snoozedUntil !== null && snoozedUntil !== '') {
    candidates.push({
      lead: 'SNOOZE',
      kind: 'snooze',
      localDate: snoozedUntil,
      localTime: sendTime,
      timed: false,
    });
  }

  const out: PlannedEntry[] = [];
  for (const c of candidates) {
    if (
      c.kind !== 'snooze' &&
      snoozedUntil !== null &&
      snoozedUntil !== '' &&
      c.localDate < snoozedUntil
    )
      continue;
    const send = computeSend(c.localDate, c.localTime, timeZone);
    if (send.slot <= currentSlot) continue;
    out.push({
      ...c,
      segment: leadSegment(c.lead),
      ...send,
      channels: [...input.channels],
    });
  }
  return out.sort(
    (a, b) => a.sendAt.getTime() - b.sendAt.getTime() || a.segment.localeCompare(b.segment),
  );
}
