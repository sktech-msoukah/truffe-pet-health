// Atomic change record of the AI configuration (008 D4, data-model section 4, AP-58) [FR-196] [FR-197] [FR-198] [FR-194].
// One `TransactWriteItems` of 3 items across the main and the audit table: Put `CURRENT` (version condition), Put
// `HIST#<changedAt>#<version6>`, Put the `ai_config.updated` audit entry. The items are built once; every retry resends
// the identical request with the same `ClientRequestToken`, so a retry after a lost response is a success, not a false 409.
import { createHash } from 'node:crypto';
import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AiConfigDocument } from '@truffe-pet-health/shared/ai/config';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { TTL_SECONDS, ttlFrom, keys } from '@truffe-pet-health/shared/model/keys';
import { AuditWriteError, buildAuditItem } from '../platform/audit.ts';
import { auditTableName, getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  cancellationReasons,
  hasRetryableCancellation,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { ConflictError, ServiceUnavailableError } from '../platform/errors.ts';
import type { AiConfigWireKey } from './validate.ts';

export const MAX_TRANSACTION_RETRIES = 3;

export interface WriteAiConfigInput {
  /** Staff `sub` (a UUID). */
  staffSub: string;
  actorRoles?: readonly string[];
  /** The `If-Match` version (0 = never saved). */
  expectedVersion: number;
  /** Validated document (`validateAiConfigUpdate().document`). */
  document: AiConfigDocument;
  /** The document read for the validation (`AiRuntimeConfig.document`): the history `before`. */
  before: AiConfigDocument;
  changed: readonly AiConfigWireKey[];
  reason: string;
  correlationId: string;
  sourceIpHash?: string;
}

export interface WriteAiConfigDeps {
  client?: Pick<DynamoDBDocumentClient, 'send'>;
  mainTable?: string;
  auditTable?: string;
  now?: () => Date;
  newId?: (at: Date) => string;
  sleep?: (ms: number) => Promise<void>;
}

export interface WriteAiConfigResult {
  version: number;
  changedAt: string;
  auditId: string;
  /** Contract `AiConfigHistoryEntry`: the PUT response puts it first without re-reading. */
  history: {
    changedAt: string;
    by: string;
    fromVersion: number;
    toVersion: number;
    changed: AiConfigWireKey[];
    reason: string;
  };
}

/** 409 `VERSION_CONFLICT` without `details`: the caller adds `details.current` from a fresh consistent read. */
export class AiConfigVersionConflict extends ConflictError {
  /** The stored item the condition saw (plain), when DynamoDB returned it. */
  readonly currentItem: PlainItem | undefined;
  constructor(currentItem?: PlainItem) {
    super();
    this.currentItem = currentItem;
  }
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Writes the change. Throws `AiConfigVersionConflict` (stale `If-Match`), `ServiceUnavailableError` (conflicts persist
 * after 3 retries, or a non-version cancellation) and `AuditWriteError` (invalid audit input, before any write).
 */
export async function writeAiConfig(
  input: WriteAiConfigInput,
  deps: WriteAiConfigDeps = {},
): Promise<WriteAiConfigResult> {
  const at = (deps.now ?? (() => new Date()))();
  const changedAt = at.toISOString();
  const fromVersion = input.expectedVersion;
  const toVersion = fromVersion + 1;
  const changed = [...input.changed];

  const audit = buildAuditItem(
    {
      action: AuditAction.AI_CONFIG_UPDATED,
      actorId: input.staffSub,
      targetType: 'config',
      targetId: 'ai',
      correlationId: input.correlationId,
      reason: input.reason,
      ...(input.sourceIpHash !== undefined && { sourceIpHash: input.sourceIpHash }),
      ...(input.actorRoles !== undefined && { actorRoles: input.actorRoles }),
      details: {
        changed: changed.join(','),
        fromVersion: String(fromVersion),
        toVersion: String(toVersion),
        activeModelId: input.document.activeModelId,
      },
    },
    { now: at, ...(deps.newId !== undefined && { newId: deps.newId }) },
  );

  const mainTable = deps.mainTable ?? mainTableName();
  let auditTable = deps.auditTable;
  if (auditTable === undefined) {
    try {
      auditTable = auditTableName();
    } catch {
      throw new AuditWriteError('AUDIT_TABLE_NAME is not set');
    }
  }

  const current = {
    ...keys.aiConfig(),
    entityType: 'AiConfig',
    ...input.document,
    version: toVersion,
    updatedAt: changedAt,
    updatedBy: input.staffSub,
  };
  const history = {
    ...keys.aiConfigHistory(changedAt, toVersion),
    entityType: 'AiConfigHistory',
    fromVersion,
    toVersion,
    changed,
    before: input.before,
    after: input.document,
    by: input.staffSub,
    reason: input.reason,
    auditId: audit.auditId,
    createdAt: changedAt,
    expiresAt: ttlFrom(at, TTL_SECONDS.aiConfigHistory),
  };
  // Derived from the built items (auditId is new per request): in-request retries resend the same token, a new request never reuses one.
  const token = sha256(`${audit.auditId}|${fromVersion}`).slice(0, 32);

  const command = new TransactWriteCommand({
    ClientRequestToken: token,
    TransactItems: [
      {
        Put: {
          TableName: mainTable,
          Item: current,
          ...(fromVersion === 0
            ? { ConditionExpression: 'attribute_not_exists(PK)' }
            : {
                ConditionExpression: '#version = :v',
                ExpressionAttributeNames: { '#version': 'version' },
                ExpressionAttributeValues: { ':v': fromVersion },
              }),
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Put: {
          TableName: mainTable,
          Item: history,
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      {
        Put: {
          TableName: auditTable,
          Item: audit,
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    ],
  });

  const client = deps.client ?? getDocClient();
  const sleep = deps.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await client.send(command);
      break;
    } catch (err) {
      // Not expected with an items-derived token; never a false 409 (the version did not move): ask to retry.
      if ((err as { name?: string } | null)?.name === 'IdempotentParameterMismatchException') {
        throw new ServiceUnavailableError({ cause: err });
      }
      const reasons = cancellationReasons(err);
      if (reasons[0]?.code === 'ConditionalCheckFailed') {
        throw new AiConfigVersionConflict(reasons[0].item);
      }
      if (hasRetryableCancellation(err) && attempt < MAX_TRANSACTION_RETRIES) {
        await sleep(25 * 2 ** attempt);
        continue;
      }
      throw new ServiceUnavailableError({ cause: err });
    }
  }

  return {
    version: toVersion,
    changedAt,
    auditId: audit.auditId,
    history: {
      changedAt,
      by: input.staffSub,
      fromVersion,
      toVersion,
      changed,
      reason: input.reason,
    },
  };
}
