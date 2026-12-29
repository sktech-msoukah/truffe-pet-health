// Reads of the rules administration (009 data-model sections 2.2, 2.4; AP-69, AP-70) [FR-202] [FR-203]. The catalogue
// (`readCatalog`) and the published content (`loadContent`) live in `catalog.ts`; this module reads one `VER#` item
// strongly consistent (the back office must see its own writes) and decodes its content. The write transactions of
// T021 to T023 add their functions to their own files (`write.ts`, ...), never here.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { RunSummary } from '@truffe-pet-health/shared/api/rules';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { RULES_PACK_ID } from '@truffe-pet-health/shared/rules/limits';
import {
  RulesVersionContentSchema,
  canonicalJson,
  type RulesVersionContent,
} from '@truffe-pet-health/shared/rules/version';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { RulesContentInvalid } from './catalog.ts';

export { readCatalog } from './catalog.ts';

/** Upper bound of the inflated content (the stored gzip is <= 300 KB; a bomb must not exhaust the container). */
const MAX_INFLATED_BYTES = 8 * 1024 * 1024;

export interface StoredRun {
  runId: string;
  runAt: string;
  contentSha256: string;
  engineVersion?: string | undefined;
  total?: number | undefined;
  passed: number;
  failed: number;
  differs: number;
}

/** The attributes of a `VER#` item the read routes use. */
export interface StoredVersion {
  versionId: string;
  status: 'draft' | 'published';
  basedOn?: string | undefined;
  contentSha256: string;
  contentGz?: Uint8Array | undefined;
  version: number;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  updatedByName?: string | undefined;
  latestRun?: StoredRun | undefined;
  publishedAt?: string | undefined;
  publishedByName?: string | undefined;
  justification?: string | undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const count = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;

/** `latestRun` of a draft (or a `RUN#` item) as a stored run; `undefined` when incomplete. */
export function toStoredRun(raw: unknown): StoredRun | undefined {
  if (!isRecord(raw)) return undefined;
  const runId = str(raw.runId);
  const runAt = str(raw.runAt);
  const contentSha256 = str(raw.contentSha256);
  const passed = count(raw.passed);
  const failed = count(raw.failed);
  const differs = count(raw.differs);
  if (
    runId === undefined ||
    runAt === undefined ||
    contentSha256 === undefined ||
    passed === undefined ||
    failed === undefined ||
    differs === undefined
  ) {
    return undefined;
  }
  return {
    runId,
    runAt,
    contentSha256,
    engineVersion: str(raw.engineVersion),
    total: count(raw.total),
    passed,
    failed,
    differs,
  };
}

/** The wire summary of a run (`RunSummary`). */
export const toRunSummary = (run: StoredRun): RunSummary => ({
  runId: run.runId,
  runAt: run.runAt,
  contentSha256: run.contentSha256,
  passed: run.passed,
  failed: run.failed,
  differs: run.differs,
});

export function toStoredVersion(item: Record<string, unknown>): StoredVersion | undefined {
  const versionId = str(item.versionId);
  const status = item.status === 'draft' || item.status === 'published' ? item.status : undefined;
  const sha = str(item.contentSha256);
  if (versionId === undefined || status === undefined || sha === undefined) return undefined;
  return {
    versionId,
    status,
    basedOn: str(item.basedOn),
    contentSha256: sha,
    contentGz: item.contentGz instanceof Uint8Array ? item.contentGz : undefined,
    version: typeof item.version === 'number' && item.version >= 1 ? item.version : 1,
    createdAt: str(item.createdAt),
    updatedAt: str(item.updatedAt),
    updatedByName: str(item.updatedByName),
    latestRun: toStoredRun(item.latestRun),
    publishedAt: str(item.publishedAt),
    publishedByName: str(item.publishedByName),
    justification: str(item.justification),
  };
}

export interface GetVersionOptions {
  /** Read `contentGz` too (version view); the overview reads metadata only. */
  withContent: boolean;
  packId?: string;
}

/**
 * `GetItem VER#<sortKey>`, strongly consistent. `undefined` when absent or when the stored `versionId` is not `versionId`
 * (F-20: a non-canonical path such as `2027.02` shares the sort key of `2027.2` but never resolves).
 */
export async function getVersion(
  versionId: string,
  options: GetVersionOptions,
): Promise<StoredVersion | undefined> {
  const names: Record<string, string> = {
    '#vid': 'versionId',
    '#status': 'status',
    '#ba': 'basedOn',
    '#sha': 'contentSha256',
    '#version': 'version',
    '#ca': 'createdAt',
    '#ua': 'updatedAt',
    '#ubn': 'updatedByName',
    '#run': 'latestRun',
    '#pa': 'publishedAt',
    '#pbn': 'publishedByName',
    '#just': 'justification',
  };
  if (options.withContent) names['#gz'] = 'contentGz';
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.rulesVersion(options.packId ?? RULES_PACK_ID, versionId),
      ProjectionExpression: Object.keys(names).join(', '),
      ExpressionAttributeNames: names,
      ConsistentRead: true,
    }),
  );
  if (out.Item === undefined) return undefined;
  const stored = toStoredVersion(out.Item);
  return stored?.versionId === versionId ? stored : undefined;
}

/** Inflates, checks the checksum against the item and validates the content. `RulesContentInvalid` otherwise. */
export function decodeContent(stored: StoredVersion): RulesVersionContent {
  if (stored.contentGz === undefined)
    throw new RulesContentInvalid(stored.versionId, 'missing_content');
  let raw: unknown;
  try {
    raw = JSON.parse(
      gunzipSync(stored.contentGz, { maxOutputLength: MAX_INFLATED_BYTES }).toString('utf8'),
    );
  } catch {
    throw new RulesContentInvalid(stored.versionId, 'unreadable_content');
  }
  const sha = createHash('sha256').update(canonicalJson(raw)).digest('hex');
  if (sha !== stored.contentSha256)
    throw new RulesContentInvalid(stored.versionId, 'checksum_mismatch');
  const parsed = RulesVersionContentSchema.safeParse(raw);
  if (!parsed.success) throw new RulesContentInvalid(stored.versionId, 'schema');
  return parsed.data;
}
