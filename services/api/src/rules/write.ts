// Write transactions of the rules administration (009 data-model section 3, AP-63 to AP-65) [FR-200] [FR-202] [FR-194]:
// draft create, draft update and draft discard. Each is one `TransactWriteItems` over the main table and the audit table
// (008 pattern): the audit item is built once, every resend of a request carries the same `ClientRequestToken` (a digest of
// the built request, <= 36 characters), a rebuilt request after a stale catalogue gets a new one. Every item that holds a
// draft is conditioned on `status = draft`; `ReturnValuesOnConditionCheckFailure: ALL_OLD` feeds the error mapping, read
// only through `platform/ddb-errors.ts`. Never stores `draft = NULL` (REMOVE). T022 and T023 add their own builders in
// their own files.
import { createHash } from 'node:crypto';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { RulesAuditAction } from '@truffe-pet-health/shared/governance/audit-actions';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { RULES_PACK_ID } from '@truffe-pet-health/shared/rules/limits';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { isTransactionCanceled, retryBackoff } from '../pets/common.ts';
import { AuditWriteError, buildAuditItem, type AuditItem } from '../platform/audit.ts';
import { auditTableName, getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  cancellationReasons,
  hasRetryableCancellation,
  toPlainItem,
  type CancellationReason,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { ResourceReadOnlyError, ServiceUnavailableError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { FALLBACK_EDITOR_NAME } from './admin-view.ts';
import { readCatalog, type Catalog } from './catalog.ts';
import {
  assignVersionId,
  sortKeyOf,
  type ContentDiff,
  type PackedContent,
} from './draft-content.ts';
import { toStoredVersion, type StoredVersion } from './repository.ts';

/** Re-reads of a stale catalogue before the answer is 503 (data-model section 3). */
export const MAX_STALE_RETRIES = 3;
/** Sends of one request (conflict / throttle reasons are retried with the same token). */
const SEND_ATTEMPTS = 3;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The editor's display name (`PROFILE.displayName`), "Rules editor" when absent or unreadable. */
export async function readEditorName(sub: string): Promise<string> {
  try {
    const out = await getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.userProfile(sub),
        ProjectionExpression: '#dn',
        ExpressionAttributeNames: { '#dn': 'displayName' },
      }),
    );
    const name: unknown = out.Item?.displayName;
    return typeof name === 'string' && name.trim() !== ''
      ? name.trim().slice(0, 200)
      : FALLBACK_EDITOR_NAME;
  } catch {
    return FALLBACK_EDITOR_NAME;
  }
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Digest of the built request, 36 hex characters (the API limit). `parts` hold everything that varies per build. */
export const requestToken = (...parts: unknown[]): string =>
  sha256(JSON.stringify(parts)).slice(0, 36);

type Reasons = CancellationReason[];
type SendOutcome = { ok: true } | { ok: false; reasons: Reasons };

/** Sends one built request; conflict and throttle reasons are retried (bounded, same token), then 503. */
async function sendTransaction(
  items: NonNullable<TransactWriteCommandInput['TransactItems']>,
  token: string,
): Promise<SendOutcome> {
  const command = new TransactWriteCommand({ ClientRequestToken: token, TransactItems: items });
  for (let attempt = 1; ; attempt += 1) {
    try {
      await getDocClient().send(command);
      return { ok: true };
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'IdempotentParameterMismatchException') {
        throw new ServiceUnavailableError({ details: { retryAfter: 2 }, cause: err });
      }
      if (!isTransactionCanceled(err)) throw err;
      if (hasRetryableCancellation(err)) {
        if (attempt >= SEND_ATTEMPTS) {
          throw new ServiceUnavailableError({ details: { retryAfter: 2 }, cause: err });
        }
        await retryBackoff(attempt);
        continue;
      }
      return { ok: false, reasons: cancellationReasons(err) };
    }
  }
}

const failed = (reason: CancellationReason | undefined): boolean =>
  reason?.code === 'ConditionalCheckFailed';

const unavailable = (cause?: unknown): ServiceUnavailableError =>
  new ServiceUnavailableError({ details: { retryAfter: 2 }, cause });

/** The audit item of a rules write; an invalid audit input is a 503 before anything is written. */
function auditOf(
  action: (typeof RulesAuditAction)[keyof typeof RulesAuditAction],
  actor: Actor,
  versionId: string,
  now: Date,
  details: Record<string, string>,
  reason?: string,
): AuditItem {
  try {
    return buildAuditItem(
      {
        action,
        actorId: actor.sub,
        actorRoles: actor.roles,
        targetType: 'rules',
        targetId: `${RULES_PACK_ID}/${versionId}`,
        correlationId: actor.correlationId,
        details,
        ...(reason !== undefined && reason !== '' && { reason }),
      },
      { now },
    );
  } catch (err) {
    if (err instanceof AuditWriteError) throw unavailable(err);
    throw err;
  }
}

export interface Actor {
  sub: string;
  roles: readonly string[];
  name: string;
  correlationId: string;
}

const auditPut = (
  audit: AuditItem,
): NonNullable<TransactWriteCommandInput['TransactItems']>[number] => ({
  Put: {
    TableName: auditTableName(),
    Item: audit,
    ConditionExpression: 'attribute_not_exists(PK)',
  },
});

// ---------------------------------------------------------------------------
// Draft create (AP-63)
// ---------------------------------------------------------------------------

export interface DraftBase {
  /** `seed` or a published version id: stored as `basedOn`. */
  basedOn: string;
  content: RulesVersionContent;
  /** Id to take when still unused (the seed's own id). */
  preferredId?: string;
}

export interface CreateDraftInput {
  actor: Actor;
  now: Date;
  /** Year of creation in Europe/Paris (`yyyy`). */
  year: string;
  /** Chooses the base from the catalogue read of this attempt (may throw 404). */
  resolveBase: (catalog: Catalog) => Promise<DraftBase>;
  /** Packs (and size-checks) the base content. */
  pack: (content: RulesVersionContent) => PackedContent;
}

export interface CreatedDraft {
  stored: StoredVersion;
  content: RulesVersionContent;
  catalog: Catalog;
}

/**
 * Creates the open draft. 409 `RESOURCE_READ_ONLY { reason: 'draft_exists', version }` when one is open; a stale
 * catalogue is re-read and rebuilt (new id, new token) up to 3 times, then 503.
 */
export async function writeDraftCreate(input: CreateDraftInput): Promise<CreatedDraft> {
  const { actor, now } = input;
  const ts = now.toISOString();
  for (let retry = 0; retry <= MAX_STALE_RETRIES; retry += 1) {
    const catalog = await readCatalog({ consistent: true });
    if (catalog.draft !== null) throw draftExists(catalog.draft.versionId);
    const base = await input.resolveBase(catalog);
    const packed = input.pack(base.content);
    const versionId = assignVersionId(catalog.usedVersions, input.year, base.preferredId);
    const sortKey = sortKeyOf(versionId);
    const first = catalog.catalogVersion === 0;
    const content = packed.content;

    const audit = auditOf(RulesAuditAction.RULES_DRAFT_CREATED, actor, versionId, now, {
      basedOn: base.basedOn,
      version: versionId,
    });
    const verItem = {
      ...keys.rulesVersion(RULES_PACK_ID, versionId),
      entityType: 'RulesVersion',
      packId: RULES_PACK_ID,
      versionId,
      status: 'draft',
      basedOn: base.basedOn,
      effectiveFrom: content.effectiveFrom,
      engineMajor: content.engineMajor,
      contentGz: packed.gz,
      contentSha256: packed.sha,
      contentBytes: packed.bytes,
      createdAt: ts,
      createdBy: actor.sub,
      updatedAt: ts,
      updatedBy: actor.sub,
      updatedByName: actor.name,
      version: 1,
    };
    const pointer = {
      versionId,
      sortKey,
      basedOn: base.basedOn,
      createdAt: ts,
      createdBy: actor.sub,
    };
    const main = mainTableName();
    const catalogKey = keys.rulesCatalog(RULES_PACK_ID);
    const catalogItem = first
      ? {
          Put: {
            TableName: main,
            Item: {
              ...catalogKey,
              entityType: 'RulesCatalog',
              packId: RULES_PACK_ID,
              published: [],
              draft: pointer,
              usedVersions: [versionId],
              verification: {},
              catalogVersion: 1,
              updatedAt: ts,
            },
            ConditionExpression: 'attribute_not_exists(PK)',
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
          },
        }
      : {
          Update: {
            TableName: main,
            Key: catalogKey,
            UpdateExpression:
              'SET #draft = :draft, #used = list_append(#used, :ids), #cv = #cv + :one, #ua = :now',
            ConditionExpression:
              '#cv = :cv AND (attribute_not_exists(#draft) OR attribute_type(#draft, :nullType))',
            ExpressionAttributeNames: {
              '#draft': 'draft',
              '#used': 'usedVersions',
              '#cv': 'catalogVersion',
              '#ua': 'updatedAt',
            },
            ExpressionAttributeValues: {
              ':draft': pointer,
              ':ids': [versionId],
              ':one': 1,
              ':now': ts,
              ':cv': catalog.catalogVersion,
              ':nullType': 'NULL',
            },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
          },
        };
    const token = requestToken(
      'draft-create',
      versionId,
      packed.sha,
      catalog.catalogVersion,
      audit.auditId,
    );
    const outcome = await sendTransaction(
      [
        {
          Put: {
            TableName: main,
            Item: verItem,
            ConditionExpression: 'attribute_not_exists(PK)',
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        catalogItem,
        auditPut(audit),
      ],
      token,
    );
    if (outcome.ok) {
      const stored = toStoredVersion(verItem);
      if (stored === undefined) throw new Error('draft item is not readable');
      return { stored, content, catalog };
    }
    const [versionReason, catalogReason] = outcome.reasons;
    if (failed(versionReason)) {
      // An id outside `usedVersions` already exists: the catalogue and the items disagree.
      logger.error('RulesInvariantBroken', {
        event: 'RulesInvariantBroken',
        correlationId: actor.correlationId,
        versionId,
        operation: 'draft_create',
      });
      throw unavailable();
    }
    if (failed(catalogReason)) {
      const open = catalogReason?.item?.draft;
      if (isRecord(open) && typeof open.versionId === 'string') throw draftExists(open.versionId);
      continue; // stale `catalogVersion`, or the catalogue appeared since the read: re-read and rebuild
    }
    throw unavailable();
  }
  throw unavailable();
}

const draftExists = (version: string): ResourceReadOnlyError =>
  new ResourceReadOnlyError({ details: { reason: 'draft_exists', version } });

// ---------------------------------------------------------------------------
// Draft update (AP-64)
// ---------------------------------------------------------------------------

export interface UpdateDraftInput {
  actor: Actor;
  now: Date;
  stored: StoredVersion;
  /** The `If-Match` version (equals `stored.version`). */
  expectedVersion: number;
  packed: PackedContent;
  diff: ContentDiff;
  /** The editor's note (<= 500), audit only. */
  reason?: string | undefined;
}

export type UpdateDraftResult =
  | { outcome: 'updated'; stored: StoredVersion }
  | { outcome: 'absent' }
  | { outcome: 'published' }
  | { outcome: 'conflict'; item: PlainItem };

/** Replaces the draft content (`status = draft AND version = :v`); clears `latestRun`; `version` + 1. */
export async function writeDraftUpdate(input: UpdateDraftInput): Promise<UpdateDraftResult> {
  const { actor, now, stored, packed } = input;
  const ts = now.toISOString();
  const toVersion = input.expectedVersion + 1;
  const audit = auditOf(
    RulesAuditAction.RULES_DRAFT_UPDATED,
    actor,
    stored.versionId,
    now,
    {
      sections: input.diff.sections.join(','),
      rules: input.diff.rules.join(','),
      fromVersion: String(input.expectedVersion),
      toVersion: String(toVersion),
    },
    input.reason,
  );
  const token = requestToken(
    'draft-update',
    stored.versionId,
    input.expectedVersion,
    packed.sha,
    audit.auditId,
  );
  const outcome = await sendTransaction(
    [
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.rulesVersion(RULES_PACK_ID, stored.versionId),
          UpdateExpression:
            'SET #gz = :gz, #sha = :sha, #bytes = :bytes, #ef = :ef, #em = :em, #ua = :now, #ub = :sub, #ubn = :name REMOVE #latestRun ADD #version :one',
          ConditionExpression: '#status = :draft AND #version = :v',
          ExpressionAttributeNames: {
            '#gz': 'contentGz',
            '#sha': 'contentSha256',
            '#bytes': 'contentBytes',
            '#ef': 'effectiveFrom',
            '#em': 'engineMajor',
            '#ua': 'updatedAt',
            '#ub': 'updatedBy',
            '#ubn': 'updatedByName',
            '#latestRun': 'latestRun',
            '#version': 'version',
            '#status': 'status',
          },
          ExpressionAttributeValues: {
            ':gz': packed.gz,
            ':sha': packed.sha,
            ':bytes': packed.bytes,
            ':ef': packed.content.effectiveFrom,
            ':em': packed.content.engineMajor,
            ':now': ts,
            ':sub': actor.sub,
            ':name': actor.name,
            ':one': 1,
            ':draft': 'draft',
            ':v': input.expectedVersion,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      auditPut(audit),
    ],
    token,
  );
  if (outcome.ok) {
    const { latestRun: _cleared, ...rest } = stored;
    return {
      outcome: 'updated',
      stored: {
        ...rest,
        contentGz: packed.gz,
        contentSha256: packed.sha,
        version: toVersion,
        updatedAt: ts,
        updatedByName: actor.name,
      },
    };
  }
  return mapVersionFailure(outcome.reasons[0]);
}

function mapVersionFailure(
  reason: CancellationReason | undefined,
): { outcome: 'absent' } | { outcome: 'published' } | { outcome: 'conflict'; item: PlainItem } {
  if (!failed(reason)) throw unavailable();
  const item = toPlainItem(reason?.item);
  if (item === undefined) return { outcome: 'absent' };
  if (item.status === 'published') return { outcome: 'published' };
  return { outcome: 'conflict', item };
}

// ---------------------------------------------------------------------------
// Draft discard (AP-65)
// ---------------------------------------------------------------------------

export interface DiscardDraftInput {
  actor: Actor;
  now: Date;
  versionId: string;
  expectedVersion: number;
}

export type DiscardDraftResult =
  | { outcome: 'discarded' }
  | { outcome: 'absent' }
  | { outcome: 'published' }
  | { outcome: 'conflict'; item: PlainItem };

/** Deletes the draft item and clears the catalogue pointer; the id stays in `usedVersions`. */
export async function writeDraftDiscard(input: DiscardDraftInput): Promise<DiscardDraftResult> {
  const { actor, now, versionId } = input;
  const ts = now.toISOString();
  for (let retry = 0; retry <= MAX_STALE_RETRIES; retry += 1) {
    const catalog = await readCatalog({ consistent: true });
    const audit = auditOf(RulesAuditAction.RULES_DRAFT_DISCARDED, actor, versionId, now, {
      version: versionId,
      fromVersion: String(input.expectedVersion),
    });
    const main = mainTableName();
    const token = requestToken(
      'draft-discard',
      versionId,
      input.expectedVersion,
      catalog.catalogVersion,
      audit.auditId,
    );
    const outcome = await sendTransaction(
      [
        {
          Delete: {
            TableName: main,
            Key: keys.rulesVersion(RULES_PACK_ID, versionId),
            ConditionExpression: '#status = :draft AND #version = :v',
            ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
            ExpressionAttributeValues: { ':draft': 'draft', ':v': input.expectedVersion },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        {
          Update: {
            TableName: main,
            Key: keys.rulesCatalog(RULES_PACK_ID),
            UpdateExpression: 'REMOVE #draft SET #cv = #cv + :one, #ua = :now',
            ConditionExpression: '#cv = :cv AND #draft.#vid = :id',
            ExpressionAttributeNames: {
              '#draft': 'draft',
              '#cv': 'catalogVersion',
              '#ua': 'updatedAt',
              '#vid': 'versionId',
            },
            ExpressionAttributeValues: {
              ':one': 1,
              ':now': ts,
              ':cv': catalog.catalogVersion,
              ':id': versionId,
            },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        auditPut(audit),
      ],
      token,
    );
    if (outcome.ok) return { outcome: 'discarded' };
    const [versionReason, catalogReason] = outcome.reasons;
    if (failed(versionReason)) return mapVersionFailure(versionReason);
    if (failed(catalogReason)) continue; // stale catalogue: re-read and rebuild
    throw unavailable();
  }
  throw unavailable();
}
