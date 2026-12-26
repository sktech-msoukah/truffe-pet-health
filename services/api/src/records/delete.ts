// Record deletion (005-B; CL-14, CL-15) [FR-082] [FR-213] [NFR-034].
// `DELETE ...?reminders=cancel|keep` with `If-Match`. Order: linked series first, the record LAST, so that a retried
// DELETE (after a crash or a `deleting` answer) still finds its series:
//   - record-managed series (dose, appointment): always deleted with their occurrences and entries (004 delete,
//     bounded loop; a large course answers `deleting` and finishes on the retry);
//   - an ACTIVE user-managed series (booster, recurrence): `reminders` is required (`reminders_choice_required`):
//     `cancel` cancels it (history kept), `keep` keeps it; both remove its `sourceRecordId` (OQ-11);
//   - a series that is not active (ended, cancelled): no choice needed, only detached.
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { seriesIdOf } from '../reminders/view.ts';
import {
  cancelUserSeries,
  detachSeriesFromRecord,
  readLinkedSeries,
  removeManagedSeries,
  toLinkedRow,
} from './linked-series.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { unlinkAllForRecord } from '../documents/links.ts';
import {
  RecordLinksPending,
  RecordVersionConflict,
  deleteRecordItem,
  getOwnedRecordItem,
  readRecordOwnerContext,
} from './repository.ts';
import { recordConflict } from './update.ts';

export interface DeleteRecordInput {
  sub: string;
  petId: string;
  recordId: string;
  /** Version of the `If-Match` header. */
  expectedVersion: number;
  reminders?: 'cancel' | 'keep' | undefined;
  now?: Date;
  correlationId?: string;
}

export type DeleteRecordResult = { status: 'deleted' } | { status: 'deleting' };

const isManaged = (series: PlainItem): boolean => toLinkedRow(series)?.managed === true;

export async function deleteRecord(input: DeleteRecordInput): Promise<DeleteRecordResult> {
  const now = input.now ?? new Date();
  await loadOwnedPet(input.sub, input.petId, { requireActive: true });
  const owner = await readRecordOwnerContext(input.sub);
  const today = todayInZone(owner.timeZone, now);
  const stored = await getOwnedRecordItem(input.sub, input.petId, input.recordId);
  if (stored.version !== input.expectedVersion) throw await recordConflict(stored, today);

  const series = await readLinkedSeries(input.petId, stored);
  const managed = series.filter(isManaged);
  const userManaged = series.filter((s) => !isManaged(s));
  const needsChoice = userManaged.some((s) => s.state === 'active');
  if (needsChoice && input.reminders === undefined) {
    throw validationFailed([{ path: ['query', 'reminders'], code: 'reminders_choice_required' }]);
  }

  // 006-R (step 0): the record's document links go first (documents stay); the final delete below is conditioned on
  // `docLinkCount`, so a link written in between fails it and step 0 is re-run once.
  await unlinkAllForRecord({ sub: input.sub, petId: input.petId, recordId: input.recordId });

  for (const s of managed) {
    const result = await removeManagedSeries({
      sub: input.sub,
      petId: input.petId,
      seriesId: seriesIdOf(s),
      correlationId: input.correlationId,
    });
    if (result.status === 'deleting') return { status: 'deleting' };
  }
  for (const s of userManaged) {
    const seriesId = seriesIdOf(s);
    if (s.state === 'active' && input.reminders === 'cancel') {
      await cancelUserSeries({
        sub: input.sub,
        petId: input.petId,
        seriesId,
        now,
        correlationId: input.correlationId,
      });
    }
    await detachSeriesFromRecord(input.sub, input.petId, seriesId);
  }

  const finalDelete = (): Promise<void> =>
    deleteRecordItem({
      sub: input.sub,
      petId: input.petId,
      recordId: input.recordId,
      expectedVersion: input.expectedVersion,
    });
  try {
    try {
      await finalDelete();
    } catch (err) {
      if (!(err instanceof RecordLinksPending)) throw err;
      await unlinkAllForRecord({ sub: input.sub, petId: input.petId, recordId: input.recordId });
      await finalDelete();
    }
  } catch (err) {
    if (err instanceof RecordVersionConflict) throw await recordConflict(err.current, today);
    if (err instanceof RecordLinksPending) throw new ServiceUnavailableError();
    throw err;
  }
  logger.info('health record written', {
    event: 'RecordWritten',
    correlationId: input.correlationId,
    petId: input.petId,
    category: String(stored.category),
    op: 'delete',
    outcome: 'deleted',
    managedSeries: managed.length,
    userSeries: userManaged.length,
  });
  return { status: 'deleted' };
}
