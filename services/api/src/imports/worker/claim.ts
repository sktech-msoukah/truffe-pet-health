// Worker claim (ADR-0019, D2 and D4, data-model 007 section 4.1 step 5) [US-044] [FR-126] [FR-133] [NFR-008].
// The claim itself is `repository.claimRun` (lease, request id, continuation clause). This module validates the event,
// takes the claim and loads the files of the import. A failed claim ends the run quietly: another run owns the import.
import { Id26Schema } from '@truffe-pet-health/shared/api/pets';
import { z } from 'zod';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { claimRun, getImportDetail } from '../repository.ts';

export const MAX_CONTINUATIONS = 3;

/** Payload of `import-worker` (`trigger.ts`): the import and the run number (0 = first run, then 1 to 3). */
export const WorkerEventSchema = z.strictObject({
  importId: Id26Schema,
  continuation: z.number().int().min(0).max(MAX_CONTINUATIONS).default(0),
});
export type WorkerEvent = z.infer<typeof WorkerEventSchema>;

export interface ClaimedRun {
  importId: string;
  sub: string;
  requestId: string;
  continuation: number;
  /** `META` as written by the claim (flags, pins, `quotaMonth`). */
  meta: PlainItem;
  /** `FILE#` items by upload index. */
  files: PlainItem[];
}

export type ClaimOutcome =
  | { outcome: 'claimed'; run: ClaimedRun }
  | { outcome: 'not_claimed'; reason: 'invalid_event' | 'lease' | 'gone' };

/**
 * Claims the import for this run. A continuation run claims one millisecond later than the previous run released its
 * lease (`leaseUntil = <release instant>` is compared with `<`), so a same-millisecond release is never a missed claim.
 */
export async function claimImport(
  rawEvent: unknown,
  requestId: string,
  now: Date,
): Promise<ClaimOutcome> {
  const parsed = WorkerEventSchema.safeParse(rawEvent);
  if (!parsed.success) return { outcome: 'not_claimed', reason: 'invalid_event' };
  const { importId, continuation } = parsed.data;
  const claim = await claimRun({
    importId,
    requestId,
    continuation,
    now: continuation > 0 ? new Date(now.getTime() + 1) : now,
  });
  if (claim.outcome !== 'claimed') return { outcome: 'not_claimed', reason: 'lease' };
  const sub = String(claim.meta.ownerId);
  const detail = await getImportDetail(sub, importId, { now });
  if (detail === undefined) return { outcome: 'not_claimed', reason: 'gone' };
  const files = [...detail.files]
    .filter((f) => String(f.SK).startsWith('FILE#'))
    .sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0));
  return {
    outcome: 'claimed',
    run: { importId, sub, requestId, continuation, meta: claim.meta, files },
  };
}
