// Rules catalogue and content loading (009 D3 to D5; CL-04, CL-08, CL-14; data-model 009 section 2.1, AP-36) [FR-152]
// [FR-169] [NFR-004].
//   readCatalog()   `GetItem RULES#<pack>/CATALOG`, eventually consistent, cached per container for <= 10 s, refreshed
//                   lazily on access (no timer). An absent item is "nothing published".
//   loadContent()   `GetItem VER#<sortKey>` (EC, projected), gunzip, SHA-256 of the canonical JSON against the catalogue
//                   entry, schema check. A mismatch is retried once with a strongly consistent read (an EC read just
//                   after a publication can still return the pre-publication image: F-12), then `RulesContentInvalid`
//                   (fail safe: callers answer `unknown` / `rules_unavailable`). Content is immutable, so it is cached
//                   by checksum for the container lifetime.
// Storage names: the display id is `versionId` (F-02); the engine's `EngineVersion.version` is mapped from it here.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import {
  ENGINE_MAJOR,
  selectVersion,
  type EngineVersion,
  type LocalDate,
  type RuleCode,
  type VersionSelection,
} from '@truffe-pet-health/rules-engine';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { RULES_CATALOG_CACHE_MS, RULES_PACK_ID } from '@truffe-pet-health/shared/rules/limits';
import {
  RulesVersionContentSchema,
  canonicalJson,
  type RulesVersionContent,
} from '@truffe-pet-health/shared/rules/version';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';

/** Largest inflated content the repository and the catalogue loader accept (the stored gzip is capped at 300 KB). */
export const MAX_INFLATED_BYTES = 8 * 1024 * 1024;

/** The stored content of a version cannot be trusted (checksum, gzip, JSON, schema or engine major). Fail safe. */
export class RulesContentInvalid extends Error {
  readonly versionId: string;
  readonly reason: string;
  constructor(versionId: string, reason: string) {
    super(`rules content invalid: ${versionId} (${reason})`);
    this.name = 'RulesContentInvalid';
    this.versionId = versionId;
    this.reason = reason;
  }
}

/** One entry of `CATALOG.published` (append-only). `publishedBy*` are back office only: never copy them to a view. */
export interface CatalogEntry {
  versionId: string;
  /** The `VER#` suffix (`2026.0001`). */
  sortKey: string;
  effectiveFrom: LocalDate;
  publishedAt: string;
  contentSha256: string;
  engineMajor: number;
  withFailures: boolean;
  runId?: string | undefined;
  publishedBy?: string | undefined;
  publishedByName?: string | undefined;
}

export interface CatalogDraft {
  versionId: string;
  sortKey: string;
  basedOn?: string | undefined;
  createdAt?: string | undefined;
  createdBy?: string | undefined;
}

export interface CatalogVerification {
  date: LocalDate;
  source?: string | undefined;
  at?: string | undefined;
  by?: string | undefined;
  byName?: string | undefined;
}

export interface Catalog {
  packId: string;
  published: CatalogEntry[];
  /** Back office only; never selected by `selectForDate`. */
  draft: CatalogDraft | null;
  usedVersions: string[];
  /** Latest re-verification per version and rule (FR-203 overlay). */
  verification: Record<string, Partial<Record<RuleCode, CatalogVerification>>>;
  catalogVersion: number;
  updatedAt?: string | undefined;
}

const EMPTY = (packId: string): Catalog => ({
  packId,
  published: [],
  draft: null,
  usedVersions: [],
  verification: {},
  catalogVersion: 0,
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

function toEntry(raw: unknown): CatalogEntry | null {
  if (!isRecord(raw)) return null;
  const versionId = str(raw.versionId);
  const sortKey = str(raw.sortKey);
  const effectiveFrom = str(raw.effectiveFrom);
  const publishedAt = str(raw.publishedAt);
  const contentSha256 = str(raw.contentSha256);
  if (
    versionId === undefined ||
    sortKey === undefined ||
    effectiveFrom === undefined ||
    publishedAt === undefined ||
    contentSha256 === undefined
  ) {
    return null;
  }
  return {
    versionId,
    sortKey,
    effectiveFrom,
    publishedAt,
    contentSha256,
    engineMajor: typeof raw.engineMajor === 'number' ? raw.engineMajor : ENGINE_MAJOR,
    withFailures: raw.withFailures === true,
    runId: str(raw.runId),
    publishedBy: str(raw.publishedBy),
    publishedByName: str(raw.publishedByName),
  };
}

/** Maps the stored item to a `Catalog` (unknown attributes ignored; `draft` absent and `NULL` alike). */
export function parseCatalogItem(
  item: Record<string, unknown> | undefined,
  packId: string,
): Catalog {
  if (item === undefined) return EMPTY(packId);
  const published = Array.isArray(item.published)
    ? item.published.map(toEntry).filter((e): e is CatalogEntry => e !== null)
    : [];
  let draft: CatalogDraft | null = null;
  if (isRecord(item.draft)) {
    const versionId = str(item.draft.versionId);
    const sortKey = str(item.draft.sortKey);
    if (versionId !== undefined && sortKey !== undefined) {
      draft = {
        versionId,
        sortKey,
        basedOn: str(item.draft.basedOn),
        createdAt: str(item.draft.createdAt),
        createdBy: str(item.draft.createdBy),
      };
    }
  }
  const verification: Catalog['verification'] = {};
  if (isRecord(item.verification)) {
    for (const [versionId, rules] of Object.entries(item.verification)) {
      if (!isRecord(rules)) continue;
      const perRule: Partial<Record<RuleCode, CatalogVerification>> = {};
      for (const [code, v] of Object.entries(rules)) {
        if (isRecord(v) && typeof v.date === 'string') {
          perRule[code as RuleCode] = {
            date: v.date,
            source: str(v.source),
            at: str(v.at),
            by: str(v.by),
            byName: str(v.byName),
          };
        }
      }
      verification[versionId] = perRule;
    }
  }
  return {
    packId,
    published,
    draft,
    usedVersions: Array.isArray(item.usedVersions)
      ? item.usedVersions.filter((v): v is string => typeof v === 'string')
      : [],
    verification,
    catalogVersion: typeof item.catalogVersion === 'number' ? item.catalogVersion : 0,
    updatedAt: str(item.updatedAt),
  };
}

// ---------------------------------------------------------------------------
// Catalogue cache (<= 10 s, lazy, injected clock)
// ---------------------------------------------------------------------------

let nowMs: () => number = () => Date.now();
let cache: { at: number; catalog: Catalog } | undefined;
const contentCache = new Map<string, RulesVersionContent>();

/** Test helper: injects the clock used by the 10 s catalogue cache. */
export const setCatalogClock = (clock: () => number): void => {
  nowMs = clock;
};

/** Test helper: empties both caches and restores the real clock. */
export const resetRulesCaches = (): void => {
  cache = undefined;
  contentCache.clear();
  nowMs = () => Date.now();
};

export interface ReadCatalogOptions {
  /** Strongly consistent read that bypasses the cache (back office: it must see its own write). */
  consistent?: boolean;
  packId?: string;
}

/**
 * The catalogue of the pack: from the container cache when it is younger than `RULES_CATALOG_CACHE_MS` (10 s),
 * otherwise `GetItem` (EC). A failed read is never cached. `consistent: true` reads SC, refreshes the cache and returns.
 */
export async function readCatalog(options: ReadCatalogOptions = {}): Promise<Catalog> {
  const packId = options.packId ?? RULES_PACK_ID;
  const now = nowMs();
  if (
    options.consistent !== true &&
    cache?.catalog.packId === packId &&
    now - cache.at < RULES_CATALOG_CACHE_MS
  ) {
    return cache.catalog;
  }
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.rulesCatalog(packId),
      ConsistentRead: options.consistent === true,
    }),
  );
  const catalog = parseCatalogItem(out.Item, packId);
  cache = { at: now, catalog };
  return catalog;
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

/** What the checks of one attempt found: the content, or the reason it cannot be used. */
type Attempt = { ok: true; content: RulesVersionContent } | { ok: false; reason: string };

async function attempt(entry: CatalogEntry, packId: string, consistent: boolean): Promise<Attempt> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.rulesVersion(packId, entry.versionId),
      // versionId is not reserved, but every name goes through a placeholder (project rule).
      ProjectionExpression: '#gz, #sha, #vid',
      ExpressionAttributeNames: {
        '#gz': 'contentGz',
        '#sha': 'contentSha256',
        '#vid': 'versionId',
      },
      ConsistentRead: consistent,
    }),
  );
  const item = out.Item;
  if (item === undefined) return { ok: false, reason: 'missing_item' };
  // The checksum of the item must be the catalogue's; `status` is deliberately not checked (F-12).
  if (item.contentSha256 !== entry.contentSha256) return { ok: false, reason: 'checksum_mismatch' };
  if (!(item.contentGz instanceof Uint8Array)) return { ok: false, reason: 'missing_content' };
  let raw: unknown;
  try {
    raw = JSON.parse(
      gunzipSync(item.contentGz, { maxOutputLength: MAX_INFLATED_BYTES }).toString('utf8'),
    );
  } catch {
    return { ok: false, reason: 'unreadable_content' };
  }
  const sha = createHash('sha256').update(canonicalJson(raw)).digest('hex');
  if (sha !== entry.contentSha256) return { ok: false, reason: 'checksum_mismatch' };
  const parsed = RulesVersionContentSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'schema' };
  return { ok: true, content: parsed.data };
}

/**
 * The content of a published version, validated, cached by checksum. EC first; one strongly consistent retry;
 * then `RulesContentInvalid` (logged once as `RulesContentInvalid` with ids and reason, never the content).
 */
export async function loadContent(
  entry: CatalogEntry,
  packId: string = RULES_PACK_ID,
): Promise<RulesVersionContent> {
  const cached = contentCache.get(entry.contentSha256);
  if (cached !== undefined) return cached;
  if (entry.engineMajor > ENGINE_MAJOR) {
    logger.error('RulesContentInvalid', { versionId: entry.versionId, reason: 'engine_major' });
    throw new RulesContentInvalid(entry.versionId, 'engine_major');
  }
  let result = await attempt(entry, packId, false);
  if (!result.ok) result = await attempt(entry, packId, true);
  if (!result.ok) {
    logger.error('RulesContentInvalid', { versionId: entry.versionId, reason: result.reason });
    throw new RulesContentInvalid(entry.versionId, result.reason);
  }
  contentCache.set(entry.contentSha256, result.content);
  return result.content;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export interface SelectedVersion {
  entry: CatalogEntry;
  selection: VersionSelection;
}

/**
 * The published version in force on `date`, else the one in force on `today`, else the earliest published (CL-08).
 * `null` when nothing is published (drafts never count).
 */
export function selectForDate(
  catalog: Catalog,
  date: LocalDate,
  today: LocalDate = date,
): SelectedVersion | null {
  return selectVersion(catalog.published, date, today);
}

/** The newest-overlay date per rule of a version, as the engine expects it. */
export function verificationDates(
  catalog: Catalog,
  versionId: string,
): Partial<Record<RuleCode, LocalDate>> {
  const out: Partial<Record<RuleCode, LocalDate>> = {};
  for (const [code, v] of Object.entries(catalog.verification[versionId] ?? {})) {
    if (v !== undefined) out[code as RuleCode] = v.date;
  }
  return out;
}

/** `selectForDate` + `loadContent`, mapped to the engine's `EngineVersion` (`versionId` -> `version`). */
export async function resolveEngineVersion(
  catalog: Catalog,
  date: LocalDate,
  today: LocalDate = date,
): Promise<EngineVersion | null> {
  const selected = selectForDate(catalog, date, today);
  if (selected === null) return null;
  const content = await loadContent(selected.entry, catalog.packId);
  return {
    packId: catalog.packId,
    version: selected.entry.versionId,
    selection: selected.selection,
    effectiveFrom: selected.entry.effectiveFrom,
    content,
    verifications: verificationDates(catalog, selected.entry.versionId),
  };
}
