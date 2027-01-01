// Reminder proposals of 007 (CL-28, D13) [FR-146] [FR-147] [FR-156] [US-049].
// `deriveReminderProposals(sub, importId, now)` is called by the confirm (T019, `confirm/index.ts`, step 6) after every
// record is saved and BEFORE `META -> confirmed`. It re-reads the SAVED records (never the extraction) and writes one
// `RPROP#` per proposal with a deterministic id, so a second confirm or a resume converges. Nothing is proposed that the
// document does not state: a booster needs a future `validUntil`, a recurrence needs a confirmed, parsed `intervalText`
// ("every N days/weeks/months"), doses need a complete schedule of a course that still runs. An equivalent pending
// reminder of the same pet and category within +-7 days turns a `create` into an `update` (FR-147).
// Reads go through `repository.ts` and the 004/005 helpers; the extracted values never reach a log.
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { IntlMessageFormat } from 'intl-messageformat';
import { DEFAULT_NOTIFY_PREFERENCES } from '@truffe-pet-health/shared/api/account';
import {
  DEFAULT_LANG,
  isSupportedLang,
  type SupportedLang,
} from '@truffe-pet-health/shared/i18n/langs';
import enImports from '@truffe-pet-health/shared/i18n/en/imports.json';
import frImports from '@truffe-pet-health/shared/i18n/fr/imports.json';
import type { ReminderProposalView } from '@truffe-pet-health/shared/api/imports';
import { parseInterval, type ParsedInterval } from '@truffe-pet-health/shared/imports/interval';
import {
  ID_SCOPES,
  MAIN_INDEX,
  encodeOccurrenceRef,
  keys,
  pk,
  ttl,
} from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { RECORD_LIMITS } from '@truffe-pet-health/shared/records/limits';
import { shiftDate, daysBetween } from '@truffe-pet-health/shared/time/zone';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';
import { courseSeriesId } from '../records/courses.ts';
import { recurrenceAnchor } from '../records/linked-series.ts';
import { getRecordItem } from '../records/repository.ts';
import { getSeriesItem } from '../reminders/series.ts';
import { isManagedSeries } from '../reminders/view.ts';
import {
  getImportMeta,
  proposalIdOf,
  putReminderProposals,
  queryProposals,
  queryReminderProposals,
} from './repository.ts';

// Only the `imports` namespace is bundled (CL-25), not the whole i18n index.
const resources: Readonly<Record<SupportedLang, { imports: typeof frImports }>> = {
  fr: { imports: frImports },
  en: { imports: enImports },
};

/** Default leads of a rabies booster (FR-156). */
export const RABIES_BOOSTER_LEADS: readonly number[] = [60, 30, 7];
/** FR-147: an equivalent reminder is one due within this many days of the proposed date. */
export const EQUIVALENT_WINDOW_DAYS = 7;
/** Most proposals of one import (contract `ReminderProposalList.maxItems`). */
export const MAX_REMINDER_PROPOSALS = 120;

const TITLE_MAX = 120;
const MAX_QUERY_PAGES = 5;
const ENTITY = 'ReminderProposal';
const PROPOSAL_ID_SCOPE = 'reminder-proposal';

type Kind = 'booster' | 'doses' | 'recurrence';
type Category = 'vaccination' | 'antiparasitic';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const epoch = (d: Date): number => Math.floor(d.getTime() / 1000);
const clip = (text: string, max = TITLE_MAX): string => text.trim().slice(0, max).trim();

/** Deterministic id of a reminder proposal: `Id26(sha256(importId#proposalId#kind))` (data-model 007 section 4). */
export const reminderProposalIdOf = (
  sub: string,
  importId: string,
  proposalId: string,
  kind: Kind,
): string => idFromKey(sub, PROPOSAL_ID_SCOPE, `${importId}#${proposalId}#${kind}`);

/** The idempotency key the confirm gives the record of a proposal (`imp-<importId>-<proposalId>`, data-model 007 section 9). */
export const importRecordKey = (importId: string, proposalId: string): string =>
  `imp-${importId}-${proposalId}`;

// ---------------------------------------------------------------------------
// FR-147: equivalent pending reminders (007-J)
// ---------------------------------------------------------------------------

/**
 * Pending occurrences of `category` of the pet due in `[from, to]` (LSI1 `OCC#<due>#<seriesId>#<seq>`, strongly
 * consistent; the current occurrence of a series is always stored). The state and the category are filtered.
 */
export async function findPendingOccurrences(
  petId: string,
  category: string,
  from: string,
  to: string,
): Promise<PlainItem[]> {
  const found: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI1,
        KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :lo AND :hi',
        FilterExpression: '#state = :pending AND #category = :category',
        ExpressionAttributeNames: {
          '#pk': 'PK',
          '#sk': 'LSI1SK',
          '#state': 'state',
          '#category': 'category',
        },
        ExpressionAttributeValues: {
          ':pk': pk.pet(petId),
          ':lo': `OCC#${from}`,
          ':hi': `OCC#${to}~`,
          ':pending': 'pending',
          ':category': category,
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    found.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) break;
  }
  return found;
}

interface ExistingReminder {
  seriesId: string;
  occurrenceId: string;
  title: string;
  dueDate: string;
  version: number;
}

/** The closest unmanaged, active series of the pet and category with a pending occurrence within +-7 days. */
async function findEquivalent(input: {
  sub: string;
  petId: string;
  recordId: string;
  category: Category;
  dueDate: string;
}): Promise<ExistingReminder | undefined> {
  const occurrences = await findPendingOccurrences(
    input.petId,
    input.category,
    shiftDate(input.dueDate, { days: -EQUIVALENT_WINDOW_DAYS }),
    shiftDate(input.dueDate, { days: EQUIVALENT_WINDOW_DAYS }),
  );
  const ranked = occurrences
    .filter((o) => o.ownerId === input.sub && str(o.seriesId) !== undefined)
    .map((o) => ({ o, gap: Math.abs(daysBetween(input.dueDate, String(o.dueDate))) }))
    .sort((a, b) => a.gap - b.gap || String(a.o.seriesId).localeCompare(String(b.o.seriesId)));
  for (const { o } of ranked) {
    const series = await getSeriesItem(input.petId, String(o.seriesId));
    if (series?.ownerId !== input.sub || series.state !== 'active') continue;
    if (isManagedSeries(series) || series.sourceRecordId === input.recordId) continue;
    return {
      seriesId: String(o.seriesId),
      occurrenceId: encodeOccurrenceRef({
        petId: input.petId,
        seriesId: String(o.seriesId),
        seq: Number(o.seq),
      }),
      title: clip(str(o.title) ?? str(series.title) ?? ''),
      dueDate: String(o.dueDate),
      version: Number(o.version),
    };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Owner planning (zone and default leads)
// ---------------------------------------------------------------------------

interface OwnerPlanning {
  language: SupportedLang;
  timeZone: string;
  defaultLeadDays: number[];
}

const validZone = (v: unknown): v is string => {
  if (typeof v !== 'string' || v === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

/** Normalises lead days: integers 0-365, unique, descending, at most 5. */
export const cleanLeads = (leads: readonly unknown[]): number[] =>
  [
    ...new Set(
      leads.filter(
        (n): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 365,
      ),
    ),
  ]
    .sort((a, b) => b - a)
    .slice(0, 5);

async function readOwnerPlanning(sub: string): Promise<OwnerPlanning> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: '#tz, #notify, #lang',
      ExpressionAttributeNames: { '#tz': 'timeZone', '#notify': 'notify', '#lang': 'language' },
      ConsistentRead: true,
    }),
  );
  const item = out.Item as
    { timeZone?: unknown; language?: unknown; notify?: { defaultLeadDays?: unknown } } | undefined;
  const stored = item?.notify?.defaultLeadDays;
  const leads = Array.isArray(stored) ? cleanLeads(stored) : [];
  return {
    language: isSupportedLang(item?.language) ? item.language : DEFAULT_LANG,
    timeZone: validZone(item?.timeZone) ? item.timeZone : DEFAULT_TIME_ZONE,
    defaultLeadDays: leads.length > 0 ? leads : [...DEFAULT_NOTIFY_PREFERENCES.defaultLeadDays],
  };
}

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

/** The text of a field the owner confirmed: their edit, else the extracted value. */
function confirmedText(proposal: PlainItem, field: string): string | undefined {
  const edited = (proposal.edited as Record<string, unknown> | undefined)?.[field];
  if (typeof edited === 'string') return edited.trim() === '' ? undefined : edited;
  const f = (
    proposal.fields as Record<string, { status?: unknown; value?: unknown }> | undefined
  )?.[field];
  return f?.status === 'found' && typeof f.value === 'string' && f.value !== ''
    ? f.value
    : undefined;
}

interface Derived {
  kind: Kind;
  action: 'create' | 'update';
  petId: string;
  recordId: string;
  category: string;
  proposalId: string;
  title: string;
  dueDate: string;
  leadDays: number[];
  interval?: ParsedInterval;
  existing?: ExistingReminder;
}

/** The pet a proposal's record belongs to: the group's assignment, else the pet created for the group. */
function petIdOf(
  sub: string,
  importId: string,
  meta: PlainItem,
  proposal: PlainItem,
  proposals: readonly PlainItem[],
): string {
  const groupId = String(proposal.groupId);
  const groups =
    (meta.groups as
      { groupId?: string; assignment?: { kind?: string; petId?: string } }[] | undefined) ?? [];
  const assigned = groups.find((g) => g.groupId === groupId)?.assignment;
  if (assigned?.kind === 'pet' && str(assigned.petId) !== undefined) return assigned.petId!;
  const created = proposals.find((p) => p.groupId === groupId && str(p.createdPetId) !== undefined);
  if (created !== undefined) return String(created.createdPetId);
  return idFromKey(sub, ID_SCOPES.pet, `imp-${importId}-${groupId}`);
}

/**
 * Title of a proposal in the owner's language, from the shared `imports` catalogue (`reminders.title*` keys, CL-28,
 * NFR-023). The stored reminder title is a plain string, so it is rendered here at derivation time.
 */
const titleOf = (
  lang: SupportedLang,
  key: 'titleRabies' | 'titleVaccine' | 'titleBooster' | 'titleAntiparasitic' | 'titleTreatment',
  params: Record<string, string> = {},
): string => {
  const message = resources[lang].imports.reminders[key];
  return clip(String(new IntlMessageFormat(message, lang).format(params)));
};

const valencesTitle = (lang: SupportedLang, record: PlainItem, proposal: PlainItem): string => {
  const valences = Array.isArray(record.valences) ? (record.valences as string[]) : [];
  if (valences.includes('rabies')) return titleOf(lang, 'titleRabies');
  const text =
    confirmedText(proposal, 'valencesText') ??
    valences.map((v) => v.replaceAll('_', ' ')).join(', ');
  return text === ''
    ? titleOf(lang, 'titleVaccine')
    : titleOf(lang, 'titleBooster', { valences: clip(text, TITLE_MAX - 20) });
};

async function deriveOne(
  sub: string,
  importId: string,
  meta: PlainItem,
  proposal: PlainItem,
  proposals: readonly PlainItem[],
  planning: OwnerPlanning,
  today: string,
): Promise<Derived | undefined> {
  const recordId = str(proposal.createdRecordId) ?? str(proposal.mergedInto);
  if (recordId === undefined || proposal.decision !== 'accepted') return undefined;
  const type = String(proposal.recordType);
  const wanted: 'vaccination' | 'antiparasitic' | 'medication' | undefined =
    type === 'rabies_vaccination' || type === 'vaccination'
      ? 'vaccination'
      : type === 'antiparasitic'
        ? 'antiparasitic'
        : type === 'prescription'
          ? 'medication'
          : undefined;
  if (wanted === undefined) return undefined;
  const petId = petIdOf(sub, importId, meta, proposal, proposals);
  const record = await getRecordItem(petId, recordId);
  if (
    record?.ownerId !== sub ||
    record.entityType !== 'HealthRecord' ||
    record.category !== wanted
  ) {
    return undefined;
  }
  const proposalId = proposalIdOf(proposal);
  const base = { petId, recordId, proposalId, category: wanted };

  if (wanted === 'vaccination') {
    const validUntil = str(record.validUntil);
    if (
      validUntil === undefined ||
      validUntil <= today ||
      str(record.reminderSeriesId) !== undefined
    ) {
      return undefined;
    }
    const valences = Array.isArray(record.valences) ? (record.valences as string[]) : [];
    const leadDays = valences.includes('rabies')
      ? [...RABIES_BOOSTER_LEADS]
      : [...planning.defaultLeadDays];
    const existing = await findEquivalent({
      sub,
      petId,
      recordId,
      category: 'vaccination',
      dueDate: validUntil,
    });
    return {
      ...base,
      kind: 'booster',
      action: existing === undefined ? 'create' : 'update',
      title: valencesTitle(planning.language, record, proposal),
      dueDate: validUntil,
      leadDays,
      ...(existing === undefined ? {} : { existing }),
    };
  }

  if (wanted === 'antiparasitic') {
    const interval = parseInterval(confirmedText(proposal, 'intervalText'));
    const date = str(record.date);
    if (
      interval === undefined ||
      date === undefined ||
      str(record.reminderSeriesId) !== undefined
    ) {
      return undefined;
    }
    const dueDate = recurrenceAnchor(date, interval);
    if (dueDate < today) return undefined;
    const days = interval.every * RECORD_LIMITS.recurrenceUnitDays[interval.unit];
    const fitting = planning.defaultLeadDays.filter((d) => d < days);
    const product = str(record.product) ?? confirmedText(proposal, 'product');
    const existing = await findEquivalent({
      sub,
      petId,
      recordId,
      category: 'antiparasitic',
      dueDate,
    });
    return {
      ...base,
      kind: 'recurrence',
      action: existing === undefined ? 'create' : 'update',
      title:
        product === undefined
          ? titleOf(planning.language, 'titleAntiparasitic')
          : titleOf(planning.language, 'titleTreatment', {
              product: clip(product, TITLE_MAX - 20),
            }),
      dueDate,
      leadDays: fitting.length > 0 ? fitting : [0],
      interval,
      ...(existing === undefined ? {} : { existing }),
    };
  }

  // Medication course: a complete schedule, still running, whose dose series does not exist yet (D26).
  const schedule = record.schedule as { kind?: unknown } | undefined;
  const medication = str(record.medication);
  if (schedule === undefined || typeof schedule.kind !== 'string' || medication === undefined)
    return undefined;
  if (str(record.stoppedOn) !== undefined) return undefined;
  const lastDay = str(record.lastDay);
  if (lastDay !== undefined && lastDay < today) return undefined;
  if ((await getSeriesItem(petId, courseSeriesId(sub, recordId))) !== undefined) return undefined;
  const start = str(record.start) ?? str(record.date) ?? today;
  return {
    ...base,
    kind: 'doses',
    action: 'create',
    title: clip(medication),
    dueDate: start > today ? start : today,
    leadDays: [0],
  };
}

function toItem(sub: string, importId: string, d: Derived, now: Date): PlainItem {
  const rpId = reminderProposalIdOf(sub, importId, d.proposalId, d.kind);
  return {
    ...keys.reminderProposal(importId, rpId),
    entityType: ENTITY,
    reminderProposalId: rpId,
    proposalId: d.proposalId,
    kind: d.kind,
    action: d.action,
    petId: d.petId,
    recordId: d.recordId,
    category: d.category,
    title: d.title,
    dueDate: d.dueDate,
    leadDays: d.leadDays,
    ...(d.interval === undefined
      ? {}
      : { interval: { unit: d.interval.unit, every: d.interval.every } }),
    ...(d.existing === undefined ? {} : { existing: d.existing }),
    decision: 'undecided',
    version: 1,
    expiresAt: epoch(now) + ttl.confirmedImportChildren,
  };
}

/**
 * Derives and writes the `RPROP#` items of an import from its saved records (confirm step 6, T019). Returns the number
 * of reminder proposals of the import after the write (the `reminderProposals` count of the confirm result). Idempotent:
 * ids are deterministic and an item that was already decided is never overwritten.
 */
export async function deriveReminderProposals(
  sub: string,
  importId: string,
  now: Date = new Date(),
): Promise<number> {
  const meta = await getImportMeta(sub, importId, { now });
  if (meta === undefined) return 0;
  const [proposals, existing, planning] = await Promise.all([
    queryProposals(importId, { now }),
    queryReminderProposals(importId, { now }),
    readOwnerPlanning(sub),
  ]);
  const today = todayInZone(planning.timeZone, now);
  const decided = new Set(
    existing.filter((e) => e.decision !== 'undecided').map((e) => String(e.SK)),
  );
  const derived: Derived[] = [];
  const ordered = [...proposals].sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
  for (const proposal of ordered) {
    const d = await deriveOne(sub, importId, meta, proposal, ordered, planning, today);
    if (d !== undefined) derived.push(d);
  }
  const items = derived
    .slice(0, MAX_REMINDER_PROPOSALS)
    .map((d) => toItem(sub, importId, d, now))
    .filter((i) => !decided.has(String(i.SK)));
  if (items.length > 0) await putReminderProposals(items);
  const total = new Set([...existing.map((e) => String(e.SK)), ...items.map((i) => String(i.SK))]);
  return total.size;
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

/** `ReminderProposalView` of a stored `RPROP#`. */
export function toReminderProposalView(item: PlainItem): ReminderProposalView {
  const existing = item.existing as ExistingReminder | undefined;
  const interval = item.interval as
    { unit?: 'days' | 'weeks' | 'months'; every?: number } | undefined;
  return {
    reminderProposalId: String(item.SK).replace(/^RPROP#/, ''),
    kind: item.kind as Kind,
    action: item.action as 'create' | 'update',
    petId: String(item.petId),
    recordId: String(item.recordId),
    title: String(item.title),
    dueDate: String(item.dueDate),
    leadDays: (item.leadDays as number[] | undefined) ?? [],
    ...(interval === undefined ? {} : { interval }),
    ...(existing === undefined
      ? {}
      : {
          existing: {
            seriesId: existing.seriesId,
            title: existing.title,
            dueDate: existing.dueDate,
          },
        }),
    decision: item.decision as 'undecided' | 'accepted' | 'declined',
    ...(str(item.createdSeriesId) === undefined
      ? {}
      : { createdSeriesId: String(item.createdSeriesId) }),
  };
}
