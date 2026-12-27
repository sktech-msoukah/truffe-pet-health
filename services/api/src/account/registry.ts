// Export and purge registry views (architecture §12, FR-020, FR-024) built on `DATA_REGISTRY`, plus the
// account-level hooks other features call (notification cancellation, preference change).
import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  ATTR,
  DATA_REGISTRY,
  SK_PREFIX,
  keys,
  type DataLocation,
  type EntityType,
  type ExportFileSource,
} from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';

export interface ExportPlanEntry {
  entityType: EntityType;
  location: DataLocation;
  files?: ExportFileSource;
  /** Only these attributes are exported (metadata projection, 007 `Import`, CL-33). */
  projection?: readonly string[];
}

/** Entity types included in the GDPR export, grouped by where the walk finds them (FR-020). */
export function exportPlan(): ExportPlanEntry[] {
  return (Object.entries(DATA_REGISTRY) as [EntityType, (typeof DATA_REGISTRY)[EntityType]][])
    .filter(([, entry]) => entry.exported)
    .map(([entityType, entry]) => ({
      entityType,
      location: entry.location,
      ...(entry.files !== undefined && { files: entry.files }),
      ...(entry.projection !== undefined && { projection: entry.projection }),
    }));
}

/** Purge units of the `account-purge` state machine, in execution order (CL-11). `identity` is always first. */
export const PURGE_UNITS = [
  'identity',
  'pets',
  'imports',
  'grants',
  'lookups',
  's3',
  'user-partition',
  'complete',
] as const;
export type PurgeUnit = (typeof PURGE_UNITS)[number];

const UNIT_BY_LOCATION: Partial<Record<DataLocation, PurgeUnit>> = {
  'pet-partition': 'pets',
  'import-partition': 'imports',
  'grant-received': 'grants',
  lookup: 'lookups',
  'user-lookup': 'lookups',
  'user-partition': 'user-partition',
};

/** Entity types each purge unit removes, derived from the registry (`global`, `retained`, `ttl-only` are not purged). */
export function purgePlan(): Record<PurgeUnit, EntityType[]> {
  const plan: Record<PurgeUnit, EntityType[]> = {
    identity: [],
    pets: [],
    imports: [],
    grants: [],
    lookups: [],
    s3: [],
    'user-partition': [],
    complete: [],
  };
  for (const [entityType, entry] of Object.entries(DATA_REGISTRY) as [
    EntityType,
    (typeof DATA_REGISTRY)[EntityType],
  ][]) {
    const unit = UNIT_BY_LOCATION[entry.location];
    if (unit !== undefined) plan[unit].push(entityType);
    if (/\bS3\b/.test(entry.purge)) plan.s3.push(entityType);
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export interface NotifyPreferencesChange {
  sub: string;
  changed: readonly string[];
}
type NotifyListener = (change: NotifyPreferencesChange) => Promise<void> | void;
const notifyListeners: NotifyListener[] = [];

/** 004 registers here to recompute scheduled reminders. Returns an unsubscribe function. */
export function registerNotifyPreferencesListener(listener: NotifyListener): () => void {
  notifyListeners.push(listener);
  return () => {
    const i = notifyListeners.indexOf(listener);
    if (i >= 0) notifyListeners.splice(i, 1);
  };
}

/** Called when time zone, send time or email reminders change (CL-06). A no-op until 004 registers. */
export async function onNotifyPreferencesChanged(change: NotifyPreferencesChange): Promise<void> {
  for (const listener of [...notifyListeners]) await listener(change);
}

/**
 * Pending `NE#` entries lose `GSI2PK/GSI2SK` so no sender picks them up (CL-10 step 3). Returns the count.
 * A no-op before 004 creates entries.
 */
export async function cancelUserNotifications(sub: string): Promise<number> {
  const client = getDocClient();
  const TableName = mainTableName();
  let cancelled = 0;
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await client.send(
      new QueryCommand({
        TableName,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :p)',
        FilterExpression: 'attribute_exists(#g)',
        ExpressionAttributeNames: { '#pk': ATTR.PK, '#sk': ATTR.SK, '#g': ATTR.GSI2PK },
        ExpressionAttributeValues: {
          ':pk': keys.userProfile(sub).PK,
          ':p': SK_PREFIX.notificationEntry,
        },
        ProjectionExpression: '#pk, #sk',
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      await client.send(
        new UpdateCommand({
          TableName,
          Key: { PK: item[ATTR.PK] as string, SK: item[ATTR.SK] as string },
          UpdateExpression: 'REMOVE #g1, #g2',
          ExpressionAttributeNames: { '#g1': ATTR.GSI2PK, '#g2': ATTR.GSI2SK },
        }),
      );
      cancelled += 1;
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey !== undefined);
  return cancelled;
}
