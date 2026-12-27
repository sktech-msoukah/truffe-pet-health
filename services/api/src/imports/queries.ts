// Cross-context read of 007 (plan D23, CL-29) [US-044] [FR-047]: the owner's imports that wait for a decision, for
// the dashboard card. Shared code imported by `api-reminders` (no cross-Lambda call). One GSI1 query
// (`begins_with IMPORT#`, newest first, at most 20 items), never a Scan; expired items are filtered out on read.
// The owner's pet names are resolved by the caller from the pet list it already holds. Nothing is logged here.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { ImportStatus } from '@truffe-pet-health/shared/imports/limits';
import { MAIN_INDEX, isExpired } from '@truffe-pet-health/shared/model/keys';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { deletesOn } from './status.ts';

/** Statuses shown on the dashboard card (CL-29). */
export const PENDING_IMPORT_STATUSES = [
  'ready_for_review',
  'partially_completed',
  'confirming',
] as const;
export type PendingImportStatus = (typeof PENDING_IMPORT_STATUSES)[number];

/** Items read from GSI1 per dashboard load (CL-29). */
export const PENDING_IMPORTS_READ_LIMIT = 20;
/** Items returned to the card. */
export const PENDING_IMPORTS_MAX = 5;

export interface PendingImportSummary {
  importId: string;
  status: PendingImportStatus;
  deletesOn: string;
  fileCount: number;
  petId?: string;
}

export interface PendingImports {
  /** Newest first, at most 5. */
  items: PendingImportSummary[];
  /** Pending imports among the 20 newest (the card says "See all" beyond 5). */
  total: number;
}

const isPending = (status: unknown): status is PendingImportStatus =>
  (PENDING_IMPORT_STATUSES as readonly string[]).includes(status as ImportStatus);

/** Pending imports of `sub` for the dashboard. `timeZone` is the owner's zone (`deletesOn` is a local date). */
export async function listPendingImports(
  sub: string,
  timeZone: string,
  now: Date = new Date(),
): Promise<PendingImports> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: MAIN_INDEX.GSI1,
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
      ExpressionAttributeNames: { '#pk': 'GSI1PK', '#sk': 'GSI1SK' },
      ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':prefix': 'IMPORT#' },
      ScanIndexForward: false,
      Limit: PENDING_IMPORTS_READ_LIMIT,
    }),
  );
  const pending: PendingImportSummary[] = [];
  for (const item of (out.Items ?? []) as PlainItem[]) {
    if (item.ownerId !== sub || !isPending(item.status)) continue;
    if (isExpired(typeof item.expiresAt === 'number' ? item.expiresAt : undefined, now)) continue;
    const date = deletesOn(item, timeZone);
    if (date === undefined) continue;
    const target = item.target as { kind?: string; petId?: unknown } | undefined;
    pending.push({
      importId: String(item.PK).replace(/^IMPORT#/, ''),
      status: item.status,
      deletesOn: date,
      fileCount: Number(item.fileCount),
      ...(target?.kind === 'pet' && typeof target.petId === 'string' && { petId: target.petId }),
    });
  }
  return { items: pending.slice(0, PENDING_IMPORTS_MAX), total: pending.length };
}
