// Publication transaction (009 data-model section 3 "Publication", AP-67; CL-21, CL-24, CL-26; F-05, F-06, F-07) [FR-201]
// [FR-202] [FR-204] [FR-194]. ONE `TransactWriteItems` across the main and the audit table: Update `VER#` to `published`
// (condition: still the draft at the editor's `version`, same checksum, `latestRun.runId` = the run being published),
// Update `CATALOG` (append the entry with `list_append(if_not_exists(#pub, :empty), :entry)`, REMOVE `draft`, +1
// `catalogVersion`, prune stale overlay entries when large), Put the `rules.version_published` audit entry. The `draft`
// attribute is removed, never stored as NULL. Built once per catalogue read; a stale catalogue is re-read and rebuilt
// (<= 3 attempts, then 503). The gates themselves live in the route (`routes/publish.ts`).
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { buildAuditItem, type AuditItem } from '../platform/audit.ts';
import { auditTableName, mainTableName } from '../platform/ddb.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { ResourceReadOnlyError, ServiceUnavailableError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { readCatalog, type Catalog, type CatalogEntry } from './catalog.ts';
import { conflictWithCurrent } from './current-conflict.ts';
import { sendTransaction, type TransactItems } from './transact.ts';

/** Marshalled-size trigger of the overlay pruning and the hard refusal (data-model section 5). */
export const CATALOG_PRUNE_BYTES = 64 * 1024;
export const CATALOG_MAX_BYTES = 200 * 1024;
/** Overlay entries of a version superseded for longer than this are pruned (history stays in `VERIFY#`). */
export const PRUNE_AFTER_YEARS = 2;
export const PUBLISH_ATTEMPTS = 3;

/** Raised when the catalogue would exceed 200 KB even after pruning (503, runbook: split the overlay). */
export class RulesCatalogTooLarge extends ServiceUnavailableError {}

export interface PublishInput {
  packId: string;
  versionId: string;
  sortKey: string;
  /** `version` of the draft the editor saw (`If-Match`). */
  expectedVersion: number;
  contentSha256: string;
  effectiveFrom: string;
  engineMajor: number;
  runId: string;
  run: { total: number; passed: number; failed: number; differs: number };
  /** Required when `run.failed > 0`; ignored otherwise (a justification exists only with failures). */
  justification?: string | undefined;
  staffSub: string;
  staffName: string;
  actorRoles: readonly string[];
  correlationId: string;
  /** The transaction instant (`publishedAt`). */
  now: Date;
  /** Europe/Paris today, for the overlay pruning. */
  today: string;
}

export const withFailures = (input: Pick<PublishInput, 'run'>): boolean => input.run.failed > 0;

/** Version ids whose overlay entries are removed: superseded for more than 2 years (only when the catalogue is large). */
export function overlayIdsToPrune(
  catalog: Catalog,
  published: readonly CatalogEntry[],
  today: string,
): string[] {
  const ordered = [...published].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const out: string[] = [];
  ordered.forEach((entry, i) => {
    const next = ordered[i + 1];
    if (next === undefined || catalog.verification[entry.versionId] === undefined) return;
    const year = Number(next.effectiveFrom.slice(0, 4)) + PRUNE_AFTER_YEARS;
    const limit = `${String(year)}${next.effectiveFrom.slice(4)}`;
    if (limit < today) out.push(entry.versionId);
  });
  return out;
}

const sizeOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

function buildEntry(input: PublishInput): CatalogEntry & Record<string, unknown> {
  return {
    versionId: input.versionId,
    sortKey: input.sortKey,
    effectiveFrom: input.effectiveFrom,
    publishedAt: input.now.toISOString(),
    publishedBy: input.staffSub,
    publishedByName: input.staffName,
    contentSha256: input.contentSha256,
    engineMajor: input.engineMajor,
    withFailures: withFailures(input),
    runId: input.runId,
  };
}

export function buildPublishAudit(input: PublishInput): AuditItem {
  return buildAuditItem(
    {
      action: AuditAction.RULES_VERSION_PUBLISHED,
      actorId: input.staffSub,
      targetType: 'rules',
      targetId: `${input.packId}/${input.versionId}`,
      correlationId: input.correlationId,
      actorRoles: input.actorRoles,
      details: {
        pack: input.packId,
        version: input.versionId,
        effectiveFrom: input.effectiveFrom,
        runId: input.runId,
        passed: String(input.run.passed),
        failed: String(input.run.failed),
        differs: String(input.run.differs),
        withFailures: String(withFailures(input)),
        ...(withFailures(input) && input.justification !== undefined
          ? { justification: input.justification }
          : {}),
      },
    },
    { now: input.now },
  );
}

/** The 3 items for the catalogue as read; throws `RulesCatalogTooLarge` when it cannot fit. */
export function buildPublishItems(
  input: PublishInput,
  catalog: Catalog,
  audit: AuditItem,
): TransactItems {
  const main = mainTableName();
  const entry = buildEntry(input);
  const next = { ...catalog, published: [...catalog.published, entry] };
  let pruned: string[] = [];
  if (sizeOf(next) > CATALOG_PRUNE_BYTES) {
    pruned = overlayIdsToPrune(catalog, next.published, input.today);
    const kept = { ...next, verification: { ...next.verification } };
    for (const id of pruned) delete kept.verification[id];
    if (sizeOf(kept) > CATALOG_MAX_BYTES) {
      logger.error('RulesCatalogTooLarge', {
        event: 'RulesCatalogTooLarge',
        packId: input.packId,
        correlationId: input.correlationId,
      });
      throw new RulesCatalogTooLarge();
    }
  }
  const names: Record<string, string> = {
    '#pub': 'published',
    '#cv': 'catalogVersion',
    '#ua': 'updatedAt',
    '#draft': 'draft',
    '#vid': 'versionId',
  };
  let remove = 'REMOVE #draft';
  if (pruned.length > 0) names['#ver'] = 'verification';
  pruned.forEach((id, i) => {
    names[`#o${String(i)}`] = id;
    remove += `, #ver.#o${String(i)}`;
  });
  const now = input.now.toISOString();
  const versionNames: Record<string, string> = {
    '#status': 'status',
    '#version': 'version',
    '#sha': 'contentSha256',
    '#run': 'latestRun',
    '#rid': 'runId',
    '#pa': 'publishedAt',
    '#pb': 'publishedBy',
    '#pbn': 'publishedByName',
    '#prid': 'publishedRunId',
  };
  const justified = withFailures(input) && input.justification !== undefined;
  if (justified) versionNames['#just'] = 'justification';
  return [
    {
      Update: {
        TableName: main,
        Key: keys.rulesVersion(input.packId, input.versionId),
        UpdateExpression: `SET #status = :published, #pa = :now, #pb = :sub, #pbn = :name, #prid = :runId${
          justified ? ', #just = :just' : ''
        } ADD #version :one`,
        ConditionExpression:
          '#status = :draft AND #version = :v AND #sha = :sha AND #run.#rid = :runId',
        ExpressionAttributeNames: versionNames,
        ExpressionAttributeValues: {
          ':published': 'published',
          ':draft': 'draft',
          ':now': now,
          ':sub': input.staffSub,
          ':name': input.staffName,
          ':runId': input.runId,
          ':one': 1,
          ':v': input.expectedVersion,
          ':sha': input.contentSha256,
          ...(justified ? { ':just': input.justification } : {}),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    {
      Update: {
        TableName: main,
        Key: keys.rulesCatalog(input.packId),
        UpdateExpression: `SET #pub = list_append(if_not_exists(#pub, :empty), :entry), #cv = #cv + :one, #ua = :now ${remove}`,
        ConditionExpression: '#cv = :cv AND #draft.#vid = :id',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: {
          ':empty': [],
          ':entry': [entry],
          ':one': 1,
          ':now': now,
          ':cv': catalog.catalogVersion,
          ':id': input.versionId,
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    {
      Put: {
        TableName: auditTableName(),
        Item: audit,
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    },
  ];
}

/**
 * Publishes. Throws `ResourceReadOnlyError` (`draft_not_found`, `version_published`, `run_required`), a `ConflictError`
 * with the current view (`If-Match` stale), or `ServiceUnavailableError` (conflicts persist after 3 attempts).
 */
export async function writePublication(input: PublishInput, first: Catalog): Promise<void> {
  const audit = buildPublishAudit(input);
  let catalog = first;
  for (let attempt = 1; attempt <= PUBLISH_ATTEMPTS; attempt += 1) {
    if (catalog.draft?.versionId !== input.versionId) {
      // The catalogue does not name this draft: discarded meanwhile (a re-read) or an invariant breach (first read).
      if (attempt > 1) throw new ResourceReadOnlyError({ details: { reason: 'draft_not_found' } });
      logger.error('RulesInvariantBroken', {
        event: 'RulesInvariantBroken',
        packId: input.packId,
        versionId: input.versionId,
        correlationId: input.correlationId,
      });
      throw new ServiceUnavailableError();
    }
    try {
      await sendTransaction(buildPublishItems(input, catalog, audit));
      return;
    } catch (err) {
      const reasons = cancellationReasons(err);
      if (reasons[0]?.code === 'ConditionalCheckFailed') {
        const old = reasons[0].item;
        if (old === undefined) {
          throw new ResourceReadOnlyError({ details: { reason: 'draft_not_found' } });
        }
        if (old.status === 'published') {
          throw new ResourceReadOnlyError({ details: { reason: 'version_published' } });
        }
        if (old.version !== input.expectedVersion) {
          throw await conflictWithCurrent(input.versionId);
        }
        // Same version: the run moved (or was replaced).
        throw new ResourceReadOnlyError({ details: { reason: 'run_required' } });
      }
      if (reasons[1]?.code === 'ConditionalCheckFailed') {
        if (attempt >= PUBLISH_ATTEMPTS) throw new ServiceUnavailableError({ cause: err });
        catalog = await readCatalog({ consistent: true, packId: input.packId });
        continue;
      }
      if (err instanceof ServiceUnavailableError) throw err;
      if (reasons.length > 0) throw new ServiceUnavailableError({ cause: err });
      throw err;
    }
  }
  throw new ServiceUnavailableError();
}
