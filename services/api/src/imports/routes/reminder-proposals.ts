// Reminder proposal routes of `api-imports` (contract /v1/imports/{importId}/reminder-proposals) [US-049] [FR-146]
// [FR-147] [NFR-010]:
//   GET  /v1/imports/{importId}/reminder-proposals                         list (empty before `confirmed`)
//   POST /v1/imports/{importId}/reminder-proposals/{reminderProposalId}    accept (optionally edited) or decline
// Accept creates the 004/005 series with DETERMINISTIC ids (booster and recurrence from the record's import key,
// doses from the course id), links the record, then settles the `RPROP#` (`version` + `undecided` condition, 007-V).
// Every step is replay-safe, so a second accept, a second device or a crash in the middle converges on one series.
// An `update` proposal edits the pending occurrence of the equivalent reminder through the 004 `editOccurrence`
// (409 `VERSION_CONFLICT` when it changed meanwhile). Ownership: an import of another user or an expired item is 404.
// Nothing here logs a title or a date: ids, kinds, decisions only.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import {
  ImportIdParamsSchema,
  ReminderProposalDecisionSchema,
  ReminderProposalListSchema,
  ReminderProposalParamsSchema,
  ReminderProposalViewSchema,
  type ReminderProposalDecision,
  type ReminderProposalView,
} from '@truffe-pet-health/shared/api/imports';
import { decodeOccurrenceRef, keys } from '@truffe-pet-health/shared/model/keys';
import { boosterSeriesId, createBoosterSeries } from '../../records/linked-series.ts';
import {
  RecordVersionConflict,
  getRecordItem,
  updateRecordItem,
} from '../../records/repository.ts';
import { createDoseSeries } from '../../reminders/doses.ts';
import { editOccurrence } from '../../reminders/occurrences.ts';
import { createSeries, getOccurrenceItem } from '../../reminders/series.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { ConflictError, NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { validationFailed } from '../../platform/middleware/validate.ts';
import { loadOwnedPet } from '../../platform/ownership.ts';
import type { HttpRoute } from '../../platform/router.ts';
import { IMPORT_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { getOwnedImport, queryReminderProposals, updateReminderProposal } from '../repository.ts';
import { cleanLeads, importRecordKey, toReminderProposalView } from '../reminder-proposals.ts';

const CHANNELS = ['inapp', 'email'] as ('inapp' | 'email')[];
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The confirmed import of `sub` (404 otherwise: nothing can be decided before `confirmed`). */
async function confirmedImport(sub: string, importId: string, now: Date): Promise<PlainItem> {
  const meta = await getOwnedImport(sub, importId, { now });
  if (meta.status !== 'confirmed') throw new NotFoundError();
  return meta;
}

/** `GET`: the views, soonest due date first (empty before confirmation, 404 for a foreign or expired import). */
export async function listReminderProposalViews(
  sub: string,
  importId: string,
  now: Date = new Date(),
): Promise<ReminderProposalView[]> {
  const meta = await getOwnedImport(sub, importId, { now });
  if (meta.status !== 'confirmed') return [];
  const items = await queryReminderProposals(importId, { now });
  return items
    .map(toReminderProposalView)
    .sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.reminderProposalId.localeCompare(b.reminderProposalId),
    );
}

async function getReminderProposalItem(
  importId: string,
  reminderProposalId: string,
  now: Date,
): Promise<PlainItem> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.reminderProposal(importId, reminderProposalId),
      ConsistentRead: true,
    }),
  );
  const item = out.Item;
  if (item?.entityType !== 'ReminderProposal') throw new NotFoundError();
  if (typeof item.expiresAt === 'number' && item.expiresAt <= Math.floor(now.getTime() / 1000)) {
    throw new NotFoundError();
  }
  return item;
}

// ---------------------------------------------------------------------------
// Series creation (deterministic, replay-safe)
// ---------------------------------------------------------------------------

interface AcceptContext {
  sub: string;
  importId: string;
  item: PlainItem;
  title: string;
  dueDate: string;
  leadDays: number[];
  now: Date;
  correlationId?: string | undefined;
}

/** Sets `attr` on the record once (never replaces another series); one retry on a version race. */
async function linkRecord(
  ctx: AcceptContext,
  attr: 'reminderSeriesId' | 'doseSeriesId',
  seriesId: string,
): Promise<void> {
  const petId = String(ctx.item.petId);
  const recordId = String(ctx.item.recordId);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const record = await getRecordItem(petId, recordId);
    if (record?.ownerId !== ctx.sub) return;
    if (record[attr] !== undefined) return; // already linked (this accept or an earlier one): nothing to change
    try {
      await updateRecordItem({
        sub: ctx.sub,
        petId,
        recordId,
        expectedVersion: Number(record.version),
        set: { [attr]: seriesId },
        now: ctx.now.toISOString(),
      });
      return;
    } catch (err) {
      if (!(err instanceof RecordVersionConflict) || attempt === 1) throw err;
    }
  }
}

async function acceptBooster(ctx: AcceptContext): Promise<string> {
  const petId = String(ctx.item.petId);
  const recordId = String(ctx.item.recordId);
  const key = importRecordKey(ctx.importId, String(ctx.item.proposalId));
  await createBoosterSeries({
    sub: ctx.sub,
    petId,
    recordId,
    idempotencyKey: key,
    now: ctx.now,
    correlationId: ctx.correlationId,
    booster: { title: ctx.title, dueDate: ctx.dueDate, leadDays: ctx.leadDays },
  } as Parameters<typeof createBoosterSeries>[0]);
  const seriesId = boosterSeriesId(ctx.sub, key);
  await linkRecord(ctx, 'reminderSeriesId', seriesId);
  return seriesId;
}

const UNIT_TO_SERIES = { days: 'day', weeks: 'week', months: 'month' } as const;

async function acceptRecurrence(ctx: AcceptContext): Promise<string> {
  const petId = String(ctx.item.petId);
  const recordId = String(ctx.item.recordId);
  const interval = ctx.item.interval as { unit: 'days' | 'weeks' | 'months'; every: number };
  const key = importRecordKey(ctx.importId, String(ctx.item.proposalId));
  const created = await createSeries({
    sub: ctx.sub,
    idempotencyKey: `${key}#recurrence`,
    now: ctx.now,
    ...(ctx.correlationId === undefined ? {} : { correlationId: ctx.correlationId }),
    body: {
      petId,
      title: ctx.title,
      category: 'antiparasitic',
      dueDate: ctx.dueDate,
      recurrence: {
        type: 'every',
        every: interval.every,
        unit: UNIT_TO_SERIES[interval.unit],
        ends: { type: 'never' },
      },
      repeatFrom: 'completion',
      leadDays: ctx.leadDays,
      channels: [...CHANNELS],
      sourceRecordId: recordId,
    },
  } as Parameters<typeof createSeries>[0]);
  await linkRecord(ctx, 'reminderSeriesId', created.seriesId);
  return created.seriesId;
}

async function acceptDoses(ctx: AcceptContext): Promise<string> {
  const petId = String(ctx.item.petId);
  const recordId = String(ctx.item.recordId);
  const record = await getRecordItem(petId, recordId);
  if (record?.ownerId !== ctx.sub || record.category !== 'medication') throw new NotFoundError();
  const created = await createDoseSeries({
    sub: ctx.sub,
    petId,
    recordId,
    key: recordId, // same key as the 005 course creation: `courseSeriesId(sub, recordId)`
    title: String(record.medication),
    dosageText: String(record.dosageText),
    schedule: record.schedule as Parameters<typeof createDoseSeries>[0]['schedule'],
    start: String(record.start),
    courseEnd: str(record.stoppedOn) ?? str(record.lastDay) ?? null,
    channels: record.doseEmails === true ? ['inapp', 'email'] : ['inapp'],
    now: ctx.now,
    ...(ctx.correlationId === undefined ? {} : { correlationId: ctx.correlationId }),
  });
  await linkRecord(ctx, 'doseSeriesId', created.seriesId);
  return created.seriesId;
}

/** `update` (FR-147): moves the pending occurrence of the equivalent reminder; replay-safe, conflict when it moved. */
async function acceptUpdate(ctx: AcceptContext): Promise<string> {
  const existing = ctx.item.existing as {
    seriesId: string;
    occurrenceId: string;
    version: number;
  };
  const ref = decodeOccurrenceRef(existing.occurrenceId);
  const occ = await getOccurrenceItem(ref);
  if (occ?.ownerId !== ctx.sub) throw new NotFoundError();
  const applied = occ.dueDate === ctx.dueDate;
  if (!applied) {
    if (occ.state !== 'pending' || Number(occ.version) !== Number(existing.version)) {
      throw new ConflictError({ details: { reason: 'reminder_changed' } });
    }
    await editOccurrence({
      sub: ctx.sub,
      ref,
      expectedVersion: Number(existing.version),
      body: { scope: 'this', changes: { dueDate: ctx.dueDate } },
      now: ctx.now,
    });
  }
  return existing.seriesId;
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

const alreadyDecided = (): ResourceReadOnlyError =>
  new ResourceReadOnlyError({ details: { reason: 'already_decided' } });

/**
 * Writes the decision (`version` + `undecided`, 007-V). A lost race re-reads once: the same decision is a replay (200),
 * the other one is `already_decided`, a mere version bump is retried.
 */
async function settle(
  importId: string,
  item: PlainItem,
  decision: 'accepted' | 'declined',
  set: Record<string, unknown>,
  now: Date,
): Promise<PlainItem> {
  let current = item;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await updateReminderProposal({
      importId,
      sk: String(item.SK),
      expectedVersion: Number(current.version),
      set: { ...set, decision, decidedAt: now.toISOString() },
    });
    if (result.outcome === 'updated') return result.item;
    if (result.outcome === 'not_found') throw new NotFoundError();
    current = result.current;
    if (current.decision === decision) return current;
    if (current.decision !== 'undecided') throw alreadyDecided();
  }
  throw new ConflictError();
}

const issue = (code: string) => validationFailed([{ path: ['body', 'edits'], code }]);

/** Accepts (with the owner's edits) or declines. Idempotent: the same decision again answers the stored state. */
export async function decideReminderProposal(input: {
  sub: string;
  importId: string;
  reminderProposalId: string;
  body: ReminderProposalDecision;
  now?: Date;
  correlationId?: string | undefined;
}): Promise<ReminderProposalView> {
  const now = input.now ?? new Date();
  await confirmedImport(input.sub, input.importId, now);
  const item = await getReminderProposalItem(input.importId, input.reminderProposalId, now);
  if (item.decision !== 'undecided') {
    if (item.decision === input.body.decision) return toReminderProposalView(item);
    throw alreadyDecided();
  }

  if (input.body.decision === 'declined') {
    const declined = await settle(input.importId, item, 'declined', {}, now);
    logger.info('reminder proposal decided', {
      event: 'ReminderProposalDecided',
      correlationId: input.correlationId,
      importId: input.importId,
      kind: item.kind,
      decision: 'declined',
    });
    return toReminderProposalView(declined);
  }

  const edits = input.body.edits ?? {};
  const kind = String(item.kind);
  const isUpdate = item.action === 'update';
  // Doses follow the course (record-managed series): nothing to edit. An update moves the date and renames only.
  if (kind === 'doses' && Object.values(edits).some((v) => v !== undefined))
    throw issue('edits_not_allowed');
  if (isUpdate && edits.leadDays !== undefined) throw issue('edits_not_allowed');
  if (isUpdate && edits.title !== undefined) throw issue('edits_not_allowed');

  await loadOwnedPet(input.sub, String(item.petId));
  const ctx: AcceptContext = {
    sub: input.sub,
    importId: input.importId,
    item,
    title: edits.title ?? String(item.title),
    dueDate: edits.dueDate ?? String(item.dueDate),
    leadDays:
      edits.leadDays === undefined ? (item.leadDays as number[]) : cleanLeads(edits.leadDays),
    now,
    correlationId: input.correlationId,
  };
  const seriesId = isUpdate
    ? await acceptUpdate(ctx)
    : kind === 'booster'
      ? await acceptBooster(ctx)
      : kind === 'recurrence'
        ? await acceptRecurrence(ctx)
        : await acceptDoses(ctx);

  const accepted = await settle(
    input.importId,
    item,
    'accepted',
    {
      createdSeriesId: seriesId,
      ...(kind === 'doses'
        ? {}
        : { title: ctx.title, dueDate: ctx.dueDate, leadDays: ctx.leadDays }),
    },
    now,
  );
  logger.info('reminder proposal decided', {
    event: 'ReminderProposalDecided',
    correlationId: input.correlationId,
    importId: input.importId,
    kind,
    decision: 'accepted',
    action: item.action,
  });
  return toReminderProposalView(accepted);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const listReminderProposalsRoute = route<{ importId: string }>(
  { schemas: { path: ImportIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const items = await listReminderProposalViews(auth.sub, path.importId);
    return json(200, parseResponseBody(ReminderProposalListSchema, { items }), {
      correlationId,
      headers: { 'cache-control': 'no-store' },
    });
  },
);

export const decideReminderProposalRoute = route<
  { importId: string; reminderProposalId: string },
  undefined,
  ReminderProposalDecision
>(
  {
    schemas: { path: ReminderProposalParamsSchema, body: ReminderProposalDecisionSchema },
    rateLimit: [IMPORT_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, correlationId }) => {
    const view = await decideReminderProposal({
      sub: auth.sub,
      importId: path.importId,
      reminderProposalId: path.reminderProposalId,
      body,
      ...(correlationId === undefined ? {} : { correlationId }),
    });
    return json(200, parseResponseBody(ReminderProposalViewSchema, view), { correlationId });
  },
);

/** Routes for the `imports/handler.ts` router (T018). */
export const reminderProposalRoutes: HttpRoute[] = [
  {
    method: 'GET',
    path: '/v1/imports/{importId}/reminder-proposals',
    handler: listReminderProposalsRoute,
  },
  {
    method: 'POST',
    path: '/v1/imports/{importId}/reminder-proposals/{reminderProposalId}',
    handler: decideReminderProposalRoute,
  },
];
