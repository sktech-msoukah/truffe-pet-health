// Record edit (AP-13 refined; CL-02, CL-11, CL-14, CL-15) [FR-062] [FR-064] [FR-067] [FR-075] [FR-078] [FR-082]
// [FR-213] [NFR-019] [NFR-034].
// `PATCH` with `If-Match`: the category's editable fields only (not `category`, not `origin`, not the linked series).
// A date change rewrites `LSI1SK` / `LSI2SK` in the same update; any text change rewrites `searchText` (set, or
// removed when nothing is left, T002 A1). A stale version answers 409 with the current view (`ALL_OLD`).
// A medication course (CL-08 edit rules) and a planned appointment (reschedule) are edited by T014 through
// `RecordUpdateExtensions`.
import type { CourseStatus, RecordPatch, RecordView } from '@truffe-pet-health/shared/api/records';
import { lsi1, lsi2, type HealthRecordCategory } from '@truffe-pet-health/shared/model/keys';
import type { Species } from '@truffe-pet-health/shared/pets/species';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { ConflictError, InternalError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet, type PetMetaItem } from '../platform/ownership.ts';
import { conditionPatchChanges } from './conditions.ts';
import {
  collectIssues,
  isFieldCategory,
  mergeChanges,
  patchChanges,
  searchTextChange,
  type Changes,
  type FieldContext,
} from './fields.ts';
import {
  RecordVersionConflict,
  getOwnedRecordItem,
  readRecordOwnerContext,
  updateRecordItem,
  type RecordItem,
  type RecordOwnerContext,
} from './repository.ts';
import { assertVetContact } from './vet-contact.ts';
import { loadRecordView } from './view.ts';

export interface UpdateRecordInput {
  sub: string;
  petId: string;
  recordId: string;
  /** Version of the `If-Match` header. */
  expectedVersion: number;
  /** Parsed `RecordPatch`. */
  body: RecordPatch;
  now?: Date;
  correlationId?: string;
}

/** Everything a category editor needs (T014 builds on it). */
export interface UpdateContext {
  sub: string;
  petId: string;
  recordId: string;
  expectedVersion: number;
  pet: PetMetaItem;
  owner: RecordOwnerContext;
  today: string;
  now: Date;
  /** The stored record (strongly consistent read). */
  stored: RecordItem;
  correlationId?: string | undefined;
}

/** Editors of the categories whose series are record-managed (T014): they answer the updated view. */
export interface RecordUpdateExtensions {
  updateCourse?: (
    ctx: UpdateContext,
    body: Extract<RecordPatch, { category: 'medication' }>,
  ) => Promise<{ item: RecordItem; course?: CourseStatus | undefined }>;
  updatePlannedVisit?: (
    ctx: UpdateContext,
    body: Extract<RecordPatch, { category: 'visit' }>,
  ) => Promise<{ item: RecordItem }>;
}

/** 409 `VERSION_CONFLICT` with `details.current` = the current record view (CL-15). */
export async function recordConflict(current: PlainItem, today: string): Promise<ConflictError> {
  const view = await loadRecordView(current, { today });
  return new ConflictError({ details: { current: view } });
}

export async function updateRecord(
  input: UpdateRecordInput,
  extensions: RecordUpdateExtensions = {},
): Promise<RecordView> {
  const now = input.now ?? new Date();
  const pet = await loadOwnedPet(input.sub, input.petId, { requireActive: true });
  const owner = await readRecordOwnerContext(input.sub);
  const today = todayInZone(owner.timeZone, now);
  const stored = await getOwnedRecordItem(input.sub, input.petId, input.recordId);
  const body = input.body;
  if (body.category !== stored.category) {
    throw validationFailed([{ path: ['body', 'category'], code: 'invalid_category' }]);
  }
  const ctx: UpdateContext = {
    sub: input.sub,
    petId: input.petId,
    recordId: input.recordId,
    expectedVersion: input.expectedVersion,
    pet,
    owner,
    today,
    now,
    stored,
    correlationId: input.correlationId,
  };
  if (stored.version !== input.expectedVersion) throw await recordConflict(stored, today);

  try {
    let updated: RecordItem;
    let course: CourseStatus | undefined;
    if (body.category === 'medication') {
      if (extensions.updateCourse === undefined) throw new InternalError();
      ({ item: updated, course } = await extensions.updateCourse(ctx, body));
    } else if (body.category === 'visit' && stored.status === 'planned') {
      if (extensions.updatePlannedVisit === undefined) throw new InternalError();
      ({ item: updated } = await extensions.updatePlannedVisit(ctx, body));
    } else {
      updated = await updateSimpleRecord(ctx, body);
    }
    logger.info('health record written', {
      event: 'RecordWritten',
      correlationId: input.correlationId,
      petId: input.petId,
      category: body.category,
      op: 'update',
      outcome: 'updated',
    });
    return await loadRecordView(updated, { today, course, pet });
  } catch (err) {
    if (err instanceof RecordVersionConflict) throw await recordConflict(err.current, today);
    throw err;
  }
}

/** Vaccination, antiparasitic, condition, completed or cancelled visit. */
async function updateSimpleRecord(
  ctx: UpdateContext,
  body: Exclude<RecordPatch, { category: 'medication' }>,
): Promise<RecordItem> {
  const field: FieldContext = {
    species: ctx.pet.species as Species,
    today: ctx.today,
    timeZone: ctx.owner.timeZone,
  };
  const category = ctx.stored.category as HealthRecordCategory;
  let changes: Changes;
  let date: string | undefined;
  if (body.category === 'condition') {
    const c = conditionPatchChanges(ctx.stored, body, ctx.today);
    changes = { set: c.set, remove: c.remove };
    date = c.date;
  } else {
    if (!isFieldCategory(body.category)) throw new InternalError();
    changes = patchChanges(body.category, ctx.stored, body, field);
    date = typeof body.date === 'string' ? body.date : undefined;
  }
  if (date !== undefined) changes.set.date = date;

  const merged = mergeChanges(ctx.stored, changes);
  const issues = collectIssues(merged, field);
  if (issues.length > 0) throw validationFailed(issues);
  await assertVetContact(ctx.sub, changes.set.vetContactId);

  if (date !== undefined) {
    Object.assign(changes.set, {
      ...lsi1.recordByDate(date, ctx.recordId),
      ...lsi2.recordByCategory(category, date, ctx.recordId),
    });
  }
  const search = searchTextChange(ctx.stored, merged);
  if (search.set !== undefined) changes.set.searchText = search.set;
  if (search.remove === true) changes.remove.push('searchText');

  return updateRecordItem({
    sub: ctx.sub,
    petId: ctx.petId,
    recordId: ctx.recordId,
    expectedVersion: ctx.expectedVersion,
    set: changes.set,
    remove: changes.remove,
    now: ctx.now.toISOString(),
  });
}
