// Merge into an existing record at confirm (007 CL-21) [FR-141]: only the attributes that are ABSENT on the existing record
// are filled, through the 005 update path with a re-read of the current `version` (retried once on a conflict); an existing
// value is never overwritten. A medication course or a record of another category is not merged (the proposal is kept as
// is and nothing is written). Returns the id of the record the proposal was merged into, or undefined when it cannot be
// (the existing record is gone): the caller then creates the record instead.
import type { RecordPatch } from '@truffe-pet-health/shared/api/records';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { ConflictError, ValidationError } from '../../platform/errors.ts';
import { logger } from '../../platform/logger.ts';
import { STORED_FIELDS, isFieldCategory } from '../../records/fields.ts';
import { getRecordItem } from '../../records/repository.ts';
import { updateRecord } from '../../records/update.ts';
import { recordBodyOf } from './records.ts';

const empty = (v: unknown): boolean =>
  v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Attributes of the proposal body that the existing record does not have. */
export function fillableFields(
  body: Record<string, unknown>,
  existing: PlainItem,
): Record<string, unknown> {
  const category = String(body.category);
  if (!isFieldCategory(category)) return {};
  const patch: Record<string, unknown> = {};
  for (const name of STORED_FIELDS[category] as readonly string[]) {
    if (body[name] !== undefined && empty(existing[name])) patch[name] = body[name];
  }
  return patch;
}

export async function mergeProposalInto(input: {
  sub: string;
  petId: string;
  recordId: string;
  proposal: PlainItem;
  vetContactId?: string | undefined;
  now: Date;
  correlationId?: string | undefined;
}): Promise<string | undefined> {
  const body = recordBodyOf(input.proposal, input.vetContactId) as Record<string, unknown>;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const existing = await getRecordItem(input.petId, input.recordId, true);
    if (existing?.ownerId !== input.sub) return undefined;
    if (existing.category !== body.category) return input.recordId;
    const patch = fillableFields(body, existing);
    if (Object.keys(patch).length === 0) return input.recordId;
    try {
      await updateRecord({
        sub: input.sub,
        petId: input.petId,
        recordId: input.recordId,
        expectedVersion: Number(existing.version),
        body: { category: body.category, ...patch } as RecordPatch,
        now: input.now,
        ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
      });
      return input.recordId;
    } catch (err) {
      if (err instanceof ConflictError && attempt === 0) continue;
      if (err instanceof ValidationError) {
        // The merged record would break a 005 rule (for example a valid-until before the date): keep it as it is.
        logger.warn('import merge skipped', {
          event: 'ImportMergeSkipped',
          correlationId: input.correlationId,
          reason: 'validation',
        });
        return input.recordId;
      }
      throw err;
    }
  }
  return input.recordId;
}
