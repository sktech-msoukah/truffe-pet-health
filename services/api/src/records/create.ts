// Record creation (005-A; CL-01 to CL-07, CL-10, CL-11; plan D5) [FR-062] [FR-064] [FR-065] [FR-067] [FR-068]
// [FR-075] [FR-078] [FR-082] [NFR-034].
// Two-step write with replay healing: (1) the record transaction (`ConditionCheck META` + `Put REC`), (2) the linked
// series through the 004 internal API. Ids derive from the same `Idempotency-Key`, so a retry completes a missing
// step and answers the stored record with `replay: true`.
// Handled here: vaccination (booster), antiparasitic (recurrence), condition, completed visit. A medication course
// and a planned appointment are created by T014 (`courses.ts`, `appointments.ts`) through `RecordCreateExtensions`.
import type { CourseStatus, RecordCreate, RecordView } from '@truffe-pet-health/shared/api/records';
import { ID_SCOPES } from '@truffe-pet-health/shared/model/keys';
import type { Species } from '@truffe-pet-health/shared/pets/species';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { idFromKey } from '../platform/deterministic-id.ts';
import { InternalError, ResourceReadOnlyError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet, type PetMetaItem } from '../platform/ownership.ts';
import { conditionCreateAttributes } from './conditions.ts';
import { collectIssues, createAttributes, isFieldCategory, type FieldContext } from './fields.ts';
import {
  assertBoosterInWindow,
  assertRecurrenceInWindow,
  boosterSeriesId,
  createBoosterSeries,
  createRecurrenceSeries,
  linkedRowOfCreated,
  recurrenceSeriesId,
  type LinkedReminderRow,
} from './linked-series.ts';
import {
  buildRecordItem,
  getRecordItem,
  putRecord,
  readRecordOwnerContext,
  type RecordItem,
  type RecordOwnerContext,
} from './repository.ts';
import { assertVetContact } from './vet-contact.ts';
import { loadRecordView } from './view.ts';

/** 007 (CL-23, FR-143): the origin of a record saved by an import confirmation. Stored next to `origin = 'ai-import'`. */
export interface ImportRecordOrigin {
  importId: string;
  proposalId?: string | undefined;
  confirmedAt: string;
  confirmedBy: string;
  editedFields?: readonly string[] | undefined;
  sourceDocumentId?: string | undefined;
  sourcePage?: number | undefined;
}

/** Attributes written on the record item for an import origin (read back by `view.ts` `originOf`). */
export const importOriginAttributes = (o: ImportRecordOrigin): Record<string, unknown> => ({
  origin: 'ai-import',
  importId: o.importId,
  confirmedAt: o.confirmedAt,
  confirmedBy: o.confirmedBy,
  ...(o.proposalId === undefined ? {} : { proposalId: o.proposalId }),
  ...(o.editedFields === undefined || o.editedFields.length === 0
    ? {}
    : { editedFields: [...o.editedFields] }),
  ...(o.sourceDocumentId === undefined ? {} : { sourceDocumentId: o.sourceDocumentId }),
  ...(o.sourcePage === undefined ? {} : { sourcePage: o.sourcePage }),
});

export interface CreateRecordInput {
  sub: string;
  petId: string;
  /** `Idempotency-Key` of the request (the record id and the linked series ids derive from it). Never logged. */
  idempotencyKey: string;
  /** Parsed `RecordCreate`. */
  body: RecordCreate;
  now?: Date;
  correlationId?: string;
  /** 007: stored as the record origin (`ai-import`); absent for a manual record. */
  origin?: ImportRecordOrigin | undefined;
}

export interface CreateRecordResult {
  record: RecordView;
  /** True when the same key had already created this record (answer 200 + `Idempotent-Replay: true`). */
  replay: boolean;
}

/** Everything a category creator needs (T014 builds on it). */
export interface CreateContext {
  sub: string;
  petId: string;
  recordId: string;
  idempotencyKey: string;
  /** `META` of the pet (owned, any status except `deleting`). */
  pet: PetMetaItem;
  owner: RecordOwnerContext;
  /** The owner's local date at `now`. */
  today: string;
  now: Date;
  correlationId?: string | undefined;
  /** 007: import origin of the record. */
  origin?: ImportRecordOrigin | undefined;
  /** 007: no dose series for a course (see `RecordCreateExtensions.deferDoseSeries`). */
  deferDoseSeries?: boolean | undefined;
}

/** What a category creator hands back (the record is already written). */
export interface CreateOutcome {
  item: RecordItem;
  replay: boolean;
  linked?: readonly LinkedReminderRow[] | undefined;
  course?: CourseStatus | undefined;
}

/** Creators of the categories whose series are record-managed (T014). */
export interface RecordCreateExtensions {
  createCourse?: (
    ctx: CreateContext,
    body: Extract<RecordCreate, { category: 'medication' }>,
  ) => Promise<CreateOutcome>;
  planAppointment?: (
    ctx: CreateContext,
    body: Extract<RecordCreate, { category: 'visit' }>,
  ) => Promise<CreateOutcome>;
  /**
   * 007 (CL-28): a medication course is saved WITHOUT its dose series (`doseSeries = 'deferred'`, no `doseSeriesId`);
   * the series is created when the owner accepts the dose reminder proposal. Default false (005 behaviour).
   */
  deferDoseSeries?: boolean;
}

export const fieldContextOf = (ctx: CreateContext): FieldContext => ({
  species: ctx.pet.species as Species,
  today: ctx.today,
  timeZone: ctx.owner.timeZone,
});

/**
 * Writes the record (step 1). A pet that is not `active` still answers a replay of an existing record (the replay
 * reason wins, 003 F-10), else 409 `pet_not_active`. Exported for the T014 creators.
 */
export async function commitRecord(
  ctx: CreateContext,
  item: RecordItem,
): Promise<{ item: RecordItem; replay: boolean }> {
  if (ctx.pet.status !== 'active') {
    const existing = await getRecordItem(ctx.petId, ctx.recordId);
    if (existing?.ownerId === ctx.sub) return { item: existing, replay: true };
    throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
  }
  const prepared = withImportExtras(ctx, item);
  const result = await putRecord({ sub: ctx.sub, petId: ctx.petId, item: prepared });
  return result.replay ? { item: result.item, replay: true } : { item: prepared, replay: false };
}

/** 007: import origin attributes and the deferred dose series, applied to the item just before it is written. */
function withImportExtras(ctx: CreateContext, item: RecordItem): RecordItem {
  let out = item;
  if (ctx.origin !== undefined) out = { ...out, ...importOriginAttributes(ctx.origin) };
  if (ctx.deferDoseSeries === true && out.category === 'medication') {
    const rest = { ...out };
    delete rest.doseSeriesId;
    out = { ...rest, doseSeries: 'deferred' };
  }
  return out;
}

export async function createRecord(
  input: CreateRecordInput,
  extensions: RecordCreateExtensions = {},
): Promise<CreateRecordResult> {
  const now = input.now ?? new Date();
  const pet = await loadOwnedPet(input.sub, input.petId);
  const owner = await readRecordOwnerContext(input.sub);
  const ctx: CreateContext = {
    sub: input.sub,
    petId: input.petId,
    recordId: idFromKey(input.sub, ID_SCOPES.record, input.idempotencyKey),
    idempotencyKey: input.idempotencyKey,
    pet,
    owner,
    today: todayInZone(owner.timeZone, now),
    now,
    correlationId: input.correlationId,
    origin: input.origin,
    deferDoseSeries: extensions.deferDoseSeries === true,
  };
  const body = input.body;

  let outcome: CreateOutcome;
  if (body.category === 'medication') {
    if (extensions.createCourse === undefined) throw new InternalError();
    outcome = await extensions.createCourse(ctx, body);
  } else if (body.category === 'visit' && body.status === 'planned') {
    if (extensions.planAppointment === undefined) throw new InternalError();
    outcome = await extensions.planAppointment(ctx, body);
  } else {
    outcome = await createSimpleRecord(ctx, body);
  }

  logger.info('health record written', {
    event: 'RecordWritten',
    correlationId: input.correlationId,
    petId: input.petId,
    category: body.category,
    op: 'create',
    outcome: outcome.replay ? 'replay' : 'created',
  });
  const record = await loadRecordView(outcome.item, {
    today: ctx.today,
    knownLinked: outcome.linked,
    course: outcome.course,
    pet,
  });
  return { record, replay: outcome.replay };
}

type SimpleBody = Exclude<RecordCreate, { category: 'medication' }>;

/** Vaccination, antiparasitic, condition and completed visit: record, then the booster or the recurrence. */
async function createSimpleRecord(ctx: CreateContext, body: SimpleBody): Promise<CreateOutcome> {
  const field = fieldContextOf(ctx);
  let date: string;
  let attributes: Record<string, unknown>;
  if (body.category === 'condition') {
    ({ date, attributes } = conditionCreateAttributes(body, ctx.today));
  } else {
    if (!isFieldCategory(body.category)) throw new InternalError();
    date = body.date;
    attributes = createAttributes(body.category, body, field);
    if (body.category === 'antiparasitic' && body.recurrence !== undefined) {
      attributes.recurrence = { every: body.recurrence.every, unit: body.recurrence.unit };
    }
  }

  const issues = collectIssues({ category: body.category, date, ...attributes }, field);
  if (issues.length > 0) throw validationFailed(issues);
  await assertVetContact(ctx.sub, attributes.vetContactId);

  const booster = body.category === 'vaccination' ? (body.booster ?? undefined) : undefined;
  const recurrence = body.category === 'antiparasitic' ? body.recurrence : undefined;
  // The 004 create checks its due-date window: refuse BEFORE the record is written, so nothing is left behind.
  if (booster !== undefined) assertBoosterInWindow(booster, ctx.today);
  if (recurrence !== undefined) assertRecurrenceInWindow(date, recurrence, ctx.today);

  const reminderSeriesId =
    booster !== undefined
      ? boosterSeriesId(ctx.sub, ctx.idempotencyKey)
      : recurrence !== undefined
        ? recurrenceSeriesId(ctx.sub, ctx.idempotencyKey)
        : undefined;

  const written = await commitRecord(
    ctx,
    buildRecordItem({
      sub: ctx.sub,
      petId: ctx.petId,
      recordId: ctx.recordId,
      category: body.category,
      date,
      attributes,
      reminderSeriesId,
      now: ctx.now.toISOString(),
    }),
  );

  // Step 2 (idempotent: a replay of the key re-runs it and heals a missing series).
  const base = {
    sub: ctx.sub,
    petId: ctx.petId,
    recordId: ctx.recordId,
    idempotencyKey: ctx.idempotencyKey,
    now: ctx.now,
    correlationId: ctx.correlationId,
  };
  let linked: LinkedReminderRow[] = [];
  if (booster !== undefined) {
    linked = [linkedRowOfCreated(await createBoosterSeries({ ...base, booster }))];
  } else if (recurrence !== undefined && body.category === 'antiparasitic' && body.reminder) {
    linked = [
      linkedRowOfCreated(
        await createRecurrenceSeries({ ...base, date, recurrence, reminder: body.reminder }),
      ),
    ];
  }
  // A replay re-reads the series: they may have moved on since the first answer (done, snooze, cancel).
  return {
    item: written.item,
    replay: written.replay,
    linked: written.replay ? undefined : linked,
  };
}
