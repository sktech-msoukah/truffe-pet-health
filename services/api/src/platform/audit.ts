// Audit writer of the platform [NFR-014]: one item per security-relevant action in the audit table
// (`AUDIT_TABLE_NAME`, set by the CDK). Entries hold identifiers only: never an email address, password,
// code, token or IP address (only `sourceIpHash`, an HMAC). TTL 1 year (data-model.md §2.7).
import { type DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { Logger } from '@aws-lambda-powertools/logger';
import type { Metrics } from '@aws-lambda-powertools/metrics';
import { isAuditAction, type AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  AUDIT_SHARDS,
  TTL_SECONDS,
  auditIndexKeys,
  keys,
  ttlFrom,
  type AuditTargetType,
} from '@truffe-pet-health/shared/model/keys';
import { ulid } from 'ulid';
import { auditTableName, getDocClient } from './ddb.ts';
import { logger as defaultLogger, metrics as defaultMetrics } from './logger.js';

/** Metric emitted when a best-effort audit write fails. */
export const AUDIT_WRITE_FAILED_METRIC = 'AuditWriteFailed';

const ANON_ACTOR = 'anon';
const SUB_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNKNOWN_ACTOR_PATTERN = /^unknown:[0-9a-f]{16,128}$/i;
const HASH_PATTERN = /^[0-9a-f]{16,128}$/i;
const MAX_REASON_LENGTH = 500;

export class AuditWriteError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AuditWriteError';
  }
}

export interface AuditInput {
  action: AuditAction;
  /** `anon`, a Cognito `sub`, or `unknown:<emailHmac>`. */
  actorId: string;
  targetType: AuditTargetType;
  /** A `sub`, an id, or an `emailHmac` for target type `email`. */
  targetId: string;
  /** HMAC of the IP prefix (label `rate-subject`), never an address. */
  sourceIpHash?: string;
  correlationId: string;
  reason?: string;
  /** Staff roles of the actor (back office entries, CL-21). */
  actorRoles?: readonly string[];
  /** Identifier-only extras (for example the found sub of a search). Never an email address. */
  details?: Readonly<Record<string, string>>;
}

export interface AuditOptions {
  /** Triggers: log and count a failure instead of throwing, so a valid sign-in is never blocked. */
  bestEffort?: boolean;
}

export interface AuditDeps {
  client?: DynamoDBDocumentClient;
  tableName?: string;
  now?: () => Date;
  newId?: (at: Date) => string;
  logger?: Pick<Logger, 'error'>;
  metrics?: Pick<Metrics, 'addMetric'>;
}

/** Actor forms: `anon`, a Cognito sub (UUID), or `unknown:<hex hmac>`. */
export const isValidAuditActor = (actorId: string): boolean =>
  actorId === ANON_ACTOR || SUB_PATTERN.test(actorId) || UNKNOWN_ACTOR_PATTERN.test(actorId);

const validate = (input: AuditInput): void => {
  if (!isAuditAction(input.action)) throw new AuditWriteError('unknown audit action');
  if (!isValidAuditActor(input.actorId)) throw new AuditWriteError('invalid audit actor');
  if (input.targetType === 'email' && !HASH_PATTERN.test(input.targetId)) {
    throw new AuditWriteError('email target must be a hashed subject');
  }
  if (input.sourceIpHash !== undefined && !HASH_PATTERN.test(input.sourceIpHash)) {
    throw new AuditWriteError('sourceIpHash must be a hex HMAC');
  }
  if (input.correlationId.length === 0) throw new AuditWriteError('correlationId is required');
  if (input.reason !== undefined && input.reason.length > MAX_REASON_LENGTH) {
    throw new AuditWriteError('reason too long');
  }
};

export interface BuildAuditOptions {
  /** The instant of the entry (`ts` and the TTL anchor). */
  now: Date;
  newId?: (at: Date) => string;
}

export type AuditItem = Record<string, unknown> & {
  PK: string;
  SK: string;
  auditId: string;
  createdAt: string;
};

/**
 * Pure builder of the audit item (validation, keys, GSI keys, TTL). Used by `writeAudit` and by the transactions that
 * carry the audit item (`Put` with `attribute_not_exists(PK)`); build it once and resend the same item on a retry.
 * Throws `AuditWriteError` on an invalid input.
 */
export function buildAuditItem(input: AuditInput, options: BuildAuditOptions): AuditItem {
  validate(input);
  if (AUDIT_SHARDS < 1) throw new AuditWriteError('invalid shard count');
  const at = options.now;
  const ts = at.toISOString();
  const auditId = (options.newId ?? ((d: Date) => ulid(d.getTime())))(at);
  const day = ts.slice(0, 10);
  const shard = 0;
  return {
    ...keys.auditEntry(day, shard, ts, auditId),
    ...auditIndexKeys.byActor(input.actorId, ts, auditId),
    ...auditIndexKeys.byTarget(input.targetType, input.targetId, ts, auditId),
    entityType: 'AuditEntry',
    auditId,
    action: input.action,
    actorId: input.actorId,
    targetType: input.targetType,
    targetId: input.targetId,
    correlationId: input.correlationId,
    ...(input.sourceIpHash !== undefined && { sourceIpHash: input.sourceIpHash }),
    ...(input.reason !== undefined && { reason: input.reason }),
    ...(input.actorRoles !== undefined && { actorRoles: [...input.actorRoles] }),
    ...(input.details !== undefined && { details: { ...input.details } }),
    createdAt: ts,
    expiresAt: ttlFrom(at, TTL_SECONDS.audit),
  };
}

const write = async (input: AuditInput, deps: AuditDeps): Promise<void> => {
  validate(input);
  let tableName = deps.tableName;
  if (!tableName) {
    try {
      tableName = auditTableName();
    } catch {
      throw new AuditWriteError('AUDIT_TABLE_NAME is not set');
    }
  }
  const item = buildAuditItem(input, {
    now: (deps.now ?? (() => new Date()))(),
    ...(deps.newId !== undefined && { newId: deps.newId }),
  });
  try {
    await (deps.client ?? getDocClient()).send(
      new PutCommand({
        TableName: tableName,
        Item: item,
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  } catch (cause) {
    throw new AuditWriteError('audit write failed', { cause });
  }
};

/**
 * Writes one audit entry. Throws `AuditWriteError` on an invalid input or a DynamoDB failure, unless
 * `bestEffort` is set: then the failure is logged (action and error name only) and counted.
 */
export async function writeAudit(
  input: AuditInput,
  options: AuditOptions = {},
  deps: AuditDeps = {},
): Promise<void> {
  try {
    await write(input, deps);
  } catch (error) {
    if (!options.bestEffort) throw error;
    (deps.logger ?? defaultLogger).error('audit write failed (best effort)', {
      action: input.action,
      correlationId: input.correlationId,
      errorName:
        error instanceof Error
          ? ((error.cause as Error | undefined)?.name ?? error.name)
          : 'unknown',
    });
    (deps.metrics ?? defaultMetrics).addMetric(AUDIT_WRITE_FAILED_METRIC, 'Count', 1);
  }
}
