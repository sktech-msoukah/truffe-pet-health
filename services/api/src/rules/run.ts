// Reference case run transaction (009 data-model section 3 "Run", AP-66; CL-20, CL-26; F-05) [FR-201] [FR-194]
// [NFR-014]. ONE `TransactWriteItems` of 3 items: Put `RUN#<sortKey>#<runAt>` (the stored results), Update `VER#`
// `SET latestRun` (condition: still a draft with the same checksum; no `version` bump, so the editor's `If-Match` stays
// valid), Put the `rules.cases_run` audit entry. Built once per attempt; a same-millisecond `RUN#` key is rebuilt once.
import { gzipSync } from 'node:zlib';
import { ENGINE_VERSION, type RunSummary } from '@truffe-pet-health/rules-engine';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { buildAuditItem } from '../platform/audit.ts';
import { auditTableName, mainTableName } from '../platform/ddb.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { ResourceReadOnlyError, ServiceUnavailableError } from '../platform/errors.ts';
import { conflictWithCurrent } from './current-conflict.ts';
import { sendTransaction, type TransactItems } from './transact.ts';

/** Guard of data-model section 5: the stored results stay below 20 KB gzipped. */
export const MAX_RESULTS_GZ_BYTES = 20 * 1024;

export interface RunWriteInput {
  packId: string;
  versionId: string;
  contentSha256: string;
  /** The version the results were compared with (`null`: nothing to compare with). */
  comparedWith: string | null;
  summary: RunSummary;
  runId: string;
  staffSub: string;
  actorRoles: readonly string[];
  correlationId: string;
  /** The instant of the run (`runAt`); the same-millisecond retry adds 1 ms. */
  at: Date;
}

/** `latestRun` of the draft item, also the stored summary of the run. */
export interface LatestRun {
  runId: string;
  runAt: string;
  contentSha256: string;
  engineVersion: string;
  total: number;
  passed: number;
  failed: number;
  differs: number;
}

/** Results as stored: passed cases without a difference keep their id only; the others keep expected and actual. */
function resultsGz(summary: RunSummary): Uint8Array {
  const slim = summary.results.map((r) =>
    r.status === 'passed' && !r.differs
      ? { caseId: r.caseId, status: r.status, differs: r.differs }
      : {
          caseId: r.caseId,
          status: r.status,
          differs: r.differs,
          expected: r.expected,
          actual: r.actual,
        },
  );
  const full = gzipSync(Buffer.from(JSON.stringify(slim)), { level: 9 });
  if (full.byteLength <= MAX_RESULTS_GZ_BYTES) return full;
  const ids = summary.results.map((r) => ({
    caseId: r.caseId,
    status: r.status,
    differs: r.differs,
  }));
  return gzipSync(Buffer.from(JSON.stringify(ids)), { level: 9 });
}

export function buildRunItems(
  input: RunWriteInput,
  at: Date,
): { items: TransactItems; run: LatestRun } {
  const runAt = at.toISOString();
  const { summary } = input;
  const run: LatestRun = {
    runId: input.runId,
    runAt,
    contentSha256: input.contentSha256,
    engineVersion: ENGINE_VERSION,
    total: summary.total,
    passed: summary.passed,
    failed: summary.failed,
    differs: summary.differs,
  };
  const audit = buildAuditItem(
    {
      action: AuditAction.RULES_CASES_RUN,
      actorId: input.staffSub,
      targetType: 'rules',
      targetId: `${input.packId}/${input.versionId}`,
      correlationId: input.correlationId,
      actorRoles: input.actorRoles,
      details: {
        runId: input.runId,
        total: String(summary.total),
        passed: String(summary.passed),
        failed: String(summary.failed),
        differs: String(summary.differs),
      },
    },
    { now: at },
  );
  const main = mainTableName();
  const items: TransactItems = [
    {
      Put: {
        TableName: main,
        Item: {
          ...keys.referenceCaseRun(input.packId, input.versionId, runAt),
          entityType: 'ReferenceCaseRun',
          packId: input.packId,
          runId: input.runId,
          draftVersion: input.versionId,
          contentSha256: input.contentSha256,
          engineVersion: ENGINE_VERSION,
          comparedWith: input.comparedWith,
          total: summary.total,
          passed: summary.passed,
          failed: summary.failed,
          differs: summary.differs,
          resultsGz: resultsGz(summary),
          by: input.staffSub,
          runAt,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    },
    {
      Update: {
        TableName: main,
        Key: keys.rulesVersion(input.packId, input.versionId),
        UpdateExpression: 'SET #run = :run',
        ConditionExpression: '#status = :draft AND #sha = :sha',
        ExpressionAttributeNames: {
          '#run': 'latestRun',
          '#status': 'status',
          '#sha': 'contentSha256',
        },
        ExpressionAttributeValues: { ':run': run, ':draft': 'draft', ':sha': input.contentSha256 },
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
  return { items, run };
}

/**
 * Stores the run. Throws `ResourceReadOnlyError` (`draft_not_found`, `version_published`), a `ConflictError` with the
 * current view when the content changed meanwhile (nothing stored), or `ServiceUnavailableError`.
 */
export async function writeRun(input: RunWriteInput): Promise<LatestRun> {
  let at = input.at;
  for (let attempt = 0; ; attempt += 1) {
    const { items, run } = buildRunItems(input, at);
    try {
      await sendTransaction(items);
      return run;
    } catch (err) {
      const reasons = cancellationReasons(err);
      if (reasons[1]?.code === 'ConditionalCheckFailed') {
        const old = reasons[1].item;
        if (old === undefined) {
          throw new ResourceReadOnlyError({ details: { reason: 'draft_not_found' } });
        }
        if (old.status === 'published') {
          throw new ResourceReadOnlyError({ details: { reason: 'version_published' } });
        }
        throw await conflictWithCurrent(input.versionId);
      }
      if (reasons[0]?.code === 'ConditionalCheckFailed' && attempt === 0) {
        at = new Date(at.getTime() + 1);
        continue;
      }
      if (err instanceof ServiceUnavailableError) throw err;
      if (reasons.length > 0) throw new ServiceUnavailableError({ cause: err });
      throw err;
    }
  }
}
