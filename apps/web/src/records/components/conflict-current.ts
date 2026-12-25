// The current record carried by a 409 `VERSION_CONFLICT` (`details.current`), parsed; null when absent or unreadable.
import { RecordViewSchema, type RecordView } from '@truffe-pet-health/shared/api/records';
import { recordErrorState } from '../../api/records.ts';

export function conflictCurrent(error: unknown): RecordView | null {
  const state = recordErrorState(error);
  if (state.kind !== 'version_conflict' || state.current === undefined) return null;
  const parsed = RecordViewSchema.safeParse(state.current);
  return parsed.success ? parsed.data : null;
}
