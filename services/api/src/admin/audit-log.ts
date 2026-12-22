// Audit viewer [US-066] [US-065] [FR-194] [NFR-014] (spec CL-21): `GET /v1/admin/audit`, admin only, read only.
// `actor` reads the audit GSI1, `target` GSI2 (when both are given the actor index is read and the target is a filter),
// otherwise the day partitions `AUDIT#<day>#<shard>` newest first. `action` is a filter. Range at most 31 days (default
// the last 7). Cursors are signed (`platform/cursor.ts`): the `LastEvaluatedKey`, or a bare `{ PK }` meaning "start of
// that day partition" when a request ran out of query budget between two days. Viewing is audited (filter names only).
// There is no write or delete path to the audit table here.
import { createHash } from 'node:crypto';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  AuditQuerySchema,
  type AuditPage,
  type AuditQuery,
  type StaffRole,
} from '@truffe-pet-health/shared/api/admin';
import {
  ACCOUNT_CONSTANTS,
  ACCOUNT_LIMITS,
  ACCOUNT_RATE_SCOPES,
} from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  AUDIT_INDEX,
  AUDIT_SHARDS,
  auditIndexKeys,
  keys,
  type AuditTargetType,
} from '@truffe-pet-health/shared/model/keys';
import { writeAudit } from '../platform/audit.ts';
import { decodeCursor, encodeCursor, type CursorKey } from '../platform/cursor.ts';
import { auditTableName, getDocClient } from '../platform/ddb.ts';
import { InvalidCursorError, ValidationError } from '../platform/errors.ts';
import { ok } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';

/** Upper bound of Query calls of one request (31 days, one shard, plus slack for filtered pages). */
export const MAX_QUERIES = 40;

const DAY_MS = 86_400_000;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const invalidRange = (code: string): ValidationError =>
  new ValidationError({ details: { issues: [{ path: 'query.to', code }] } });

/** Resolves `from`/`to` (UTC days): defaults to the last 7 days, never more than 31. */
export const resolveRange = (query: AuditQuery, now: Date): { from: string; to: string } => {
  const to = query.to ?? dayOf(now.getTime());
  const from =
    query.from ?? dayOf(Date.parse(to) - (ACCOUNT_CONSTANTS.auditDefaultRangeDays - 1) * DAY_MS);
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS;
  if (days < 0) throw invalidRange('range_inverted');
  if (days > ACCOUNT_CONSTANTS.auditMaxRangeDays) throw invalidRange('range_too_long');
  return { from, to };
};

/** Days of the range, newest first. */
const daysDescending = (from: string, to: string): string[] => {
  const days: string[] = [];
  for (let t = Date.parse(to); t >= Date.parse(from); t -= DAY_MS) days.push(dayOf(t));
  return days;
};

type Row = Record<string, unknown>;

const view = (item: Row) => {
  const roles = Array.isArray(item.actorRoles) ? (item.actorRoles as StaffRole[]) : undefined;
  return {
    at: String(item.createdAt),
    action: String(item.action),
    actorId: String(item.actorId),
    ...(roles !== undefined && roles.length > 0 && { actorRoles: roles }),
    targetType: String(item.targetType),
    targetId: String(item.targetId),
    reason: typeof item.reason === 'string' ? item.reason : null,
    correlationId: typeof item.correlationId === 'string' ? item.correlationId : null,
  };
};

const splitTarget = (target: string): { type: AuditTargetType; id: string } => {
  const at = target.indexOf(':');
  return { type: target.slice(0, at) as AuditTargetType, id: target.slice(at + 1) };
};

interface Source {
  /** Partition values to read, in order. */
  partitions: string[];
  /** Query parts for one partition. */
  query: (partition: string) => {
    IndexName?: string;
    KeyConditionExpression: string;
    names: Record<string, string>;
    values: Record<string, unknown>;
  };
}

const buildSource = (query: AuditQuery, from: string, to: string): Source => {
  const lower = from;
  const upper = `${to}T23:59:59.999Z#~`;
  if (query.actor !== undefined) {
    return {
      partitions: [auditIndexKeys.byActor(query.actor, 'x', 'x').GSI1PK],
      query: (partition) => ({
        IndexName: AUDIT_INDEX.BY_ACTOR,
        KeyConditionExpression: '#p = :pk AND #s BETWEEN :lo AND :hi',
        names: { '#p': 'GSI1PK', '#s': 'GSI1SK' },
        values: { ':pk': partition, ':lo': lower, ':hi': upper },
      }),
    };
  }
  if (query.target !== undefined) {
    const { type, id } = splitTarget(query.target);
    return {
      partitions: [auditIndexKeys.byTarget(type, id, 'x', 'x').GSI2PK],
      query: (partition) => ({
        IndexName: AUDIT_INDEX.BY_TARGET,
        KeyConditionExpression: '#p = :pk AND #s BETWEEN :lo AND :hi',
        names: { '#p': 'GSI2PK', '#s': 'GSI2SK' },
        values: { ':pk': partition, ':lo': lower, ':hi': upper },
      }),
    };
  }
  const partitions: string[] = [];
  for (const day of daysDescending(from, to)) {
    for (let shard = 0; shard < AUDIT_SHARDS; shard += 1) {
      partitions.push(keys.auditEntry(day, shard, 'x', 'x').PK);
    }
  }
  return {
    partitions,
    query: (partition) => ({
      KeyConditionExpression: '#p = :pk',
      names: { '#p': 'PK' },
      values: { ':pk': partition },
    }),
  };
};

const fingerprint = (sub: string, query: AuditQuery, from: string, to: string): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        'admin-audit',
        sub,
        from,
        to,
        query.actor ?? null,
        query.target ?? null,
        query.action ?? null,
        query.limit,
      ]),
    )
    .digest('hex');

/** Finds which partition a cursor belongs to (each decode verifies signature, query and partition). */
const decodeAny = async (
  cursor: string,
  q: string,
  partitions: readonly string[],
): Promise<{ partition: string; key: CursorKey }> => {
  for (const partition of partitions) {
    try {
      return { partition, key: await decodeCursor(cursor, { q, partitionKey: partition }) };
    } catch (error) {
      if (!(error instanceof InvalidCursorError)) throw error;
    }
  }
  throw new InvalidCursorError();
};

const filterNames = (query: AuditQuery): string[] =>
  (['from', 'to', 'actor', 'target', 'action', 'limit', 'cursor'] as const).filter(
    (name) => query[name] !== undefined,
  );

export async function queryAuditLog(
  sub: string,
  query: AuditQuery,
  now: Date = new Date(),
): Promise<AuditPage> {
  const { from, to } = resolveRange(query, now);
  if (query.target !== undefined && !/^[a-z]+:.+$/.test(query.target)) {
    throw new ValidationError({ details: { issues: [{ path: 'query.target', code: 'invalid' }] } });
  }
  let source: Source;
  try {
    source = buildSource(query, from, to);
  } catch (cause) {
    // Key segments reject '#' and control characters.
    throw new ValidationError({
      details: { issues: [{ path: 'query', code: 'invalid_key' }] },
      cause,
    });
  }
  const q = fingerprint(sub, query, from, to);
  const dayMode = query.actor === undefined && query.target === undefined;

  let index = 0;
  let startKey: CursorKey | undefined;
  if (query.cursor !== undefined) {
    const decoded = await decodeAny(query.cursor, q, source.partitions);
    index = source.partitions.indexOf(decoded.partition);
    // `{ PK }` alone marks the start of a partition.
    startKey =
      decoded.key.SK === undefined &&
      decoded.key.GSI1SK === undefined &&
      decoded.key.GSI2SK === undefined
        ? undefined
        : decoded.key;
  }

  const filters: string[] = [];
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  if (query.action !== undefined) {
    filters.push('#action = :action');
    names['#action'] = 'action';
    values[':action'] = query.action;
  }
  if (query.actor !== undefined && query.target !== undefined) {
    const { type, id } = splitTarget(query.target);
    filters.push('targetType = :tt AND targetId = :ti');
    values[':tt'] = type;
    values[':ti'] = id;
  }

  const client = getDocClient();
  const items: Row[] = [];
  let nextKey: CursorKey | undefined;
  let queries = 0;
  while (index < source.partitions.length && items.length < query.limit && queries < MAX_QUERIES) {
    const partition = source.partitions[index]!;
    const part = source.query(partition);
    queries += 1;
    const page = await client.send(
      new QueryCommand({
        TableName: auditTableName(),
        ...(part.IndexName !== undefined && { IndexName: part.IndexName }),
        KeyConditionExpression: part.KeyConditionExpression,
        ...(filters.length > 0 && { FilterExpression: filters.join(' AND ') }),
        ExpressionAttributeNames: { ...part.names, ...names },
        ExpressionAttributeValues: { ...part.values, ...values },
        ScanIndexForward: false,
        Limit: query.limit - items.length,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of page.Items ?? []) items.push(item);
    startKey = undefined;
    if (page.LastEvaluatedKey !== undefined) {
      nextKey = page.LastEvaluatedKey;
      if (items.length >= query.limit) break;
      startKey = page.LastEvaluatedKey;
      continue;
    }
    nextKey = undefined;
    index += 1;
  }

  let nextCursor: string | undefined;
  if (nextKey !== undefined) {
    nextCursor = await encodeCursor({ q, k: nextKey });
  } else if (dayMode && index < source.partitions.length) {
    // More days to read (budget or limit reached exactly at a partition end).
    nextCursor = await encodeCursor({ q, k: { PK: source.partitions[index]! } });
  }
  return {
    items: items.slice(0, query.limit).map(view),
    ...(nextCursor !== undefined && { nextCursor }),
  };
}

export const getAuditLog = route<undefined, AuditQuery, undefined>(
  {
    staff: { roles: ['admin'] },
    schemas: { query: AuditQuerySchema },
    rateLimit: [{ scope: ACCOUNT_RATE_SCOPES.adminRead, key: 'sub', ...ACCOUNT_LIMITS.adminRead }],
  },
  async (req) => {
    const page = await queryAuditLog(req.auth.sub, req.query);
    await writeAudit({
      action: AuditAction.ADMIN_AUDIT_VIEWED,
      actorId: req.auth.sub,
      actorRoles: req.context.staffRoles ?? [],
      targetType: 'system',
      targetId: 'audit',
      correlationId: req.correlationId ?? 'unknown',
      details: { filters: filterNames(req.query).join(',') },
    });
    return ok(page, { correlationId: req.correlationId });
  },
);
