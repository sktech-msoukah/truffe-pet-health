// Back office views of the rules (009 CL-16) [FR-202] [FR-203] [FR-205]: the overview and the version view. Editor names
// (`publishedByName`, `updatedByName`, verification `byName`) appear here and only here: the public and owner views
// never copy them (OQ-13). `sub` identifiers (`publishedBy`, `by`, `createdBy`) are never exposed by any view.
import {
  ENGINE_MAJOR,
  ENGINE_VERSION,
  effectiveLastVerified,
  isDue,
  isStale,
  type RuleCode,
} from '@truffe-pet-health/rules-engine';
import type {
  RulesOverview,
  RulesVersionView,
  VersionSummary,
} from '@truffe-pet-health/shared/api/rules';
import { RULE_CODES, type RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import {
  selectForDate,
  verificationDates,
  type Catalog,
  type CatalogEntry,
  type CatalogVerification,
} from './catalog.ts';
import { toRunSummary, type StoredVersion } from './repository.ts';

/** Display name of an editor whose name was not recorded. */
export const FALLBACK_EDITOR_NAME = 'Rules editor';

export type PublishedState = VersionSummary['state'];

/** Derived, never stored: in force (selected for today), scheduled (effective later) or superseded. */
export function stateOf(catalog: Catalog, entry: CatalogEntry, today: string): PublishedState {
  const selected = selectForDate(catalog, today, today);
  if (selected?.entry.versionId === entry.versionId) {
    return entry.effectiveFrom <= today ? 'in_force' : 'scheduled';
  }
  return entry.effectiveFrom > today ? 'scheduled' : 'superseded';
}

const byNewest = (a: CatalogEntry, b: CatalogEntry): number =>
  b.effectiveFrom === a.effectiveFrom
    ? Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
    : b.effectiveFrom.localeCompare(a.effectiveFrom);

interface StaleItem {
  ruleCode: RuleCode;
  lastVerifiedOn: string | null;
}

/**
 * Rules of the version used today that are due (effective last-verified date + 6 months on or before today) and stale
 * (older than 12 months); a rule without a date is in both lists. Sorted by rule code.
 */
export function staleness(
  catalog: Catalog,
  versionId: string,
  content: RulesVersionContent,
  today: string,
): RulesOverview['staleness'] {
  const verifications = verificationDates(catalog, versionId);
  const sixMonths: StaleItem[] = [];
  const twelveMonths: StaleItem[] = [];
  for (const code of [...RULE_CODES].sort()) {
    const date = effectiveLastVerified({ content, verifications }, code);
    if (isDue(date, today)) sixMonths.push({ ruleCode: code, lastVerifiedOn: date });
    if (isStale(date, today)) twelveMonths.push({ ruleCode: code, lastVerifiedOn: date });
  }
  return { sixMonths, twelveMonths };
}

export interface OverviewInput {
  catalog: Catalog;
  /** The open draft's stored metadata (no content); `undefined` when absent or unreadable. */
  draft: StoredVersion | undefined;
  /** Content of the version used today; `null` when nothing is published. */
  selectedContent: RulesVersionContent | null;
  today: string;
  /** Instant used when a draft carries no timestamp at all. */
  now: string;
}

export function toOverview(input: OverviewInput): RulesOverview {
  const { catalog, draft, selectedContent, today } = input;
  const selected = selectForDate(catalog, today, today);
  const current =
    selected !== null && selected.entry.effectiveFrom <= today ? selected.entry.versionId : null;
  const versions: VersionSummary[] = [...catalog.published].sort(byNewest).map((e) => ({
    version: e.versionId,
    effectiveFrom: e.effectiveFrom,
    publishedAt: e.publishedAt,
    publishedByName: e.publishedByName ?? FALLBACK_EDITOR_NAME,
    withFailures: e.withFailures,
    state: stateOf(catalog, e, today),
  }));
  let draftView: RulesOverview['draft'] = null;
  if (catalog.draft !== null) {
    const d = catalog.draft;
    const basedOn = draft?.basedOn ?? d.basedOn ?? 'seed';
    draftView = {
      version: d.versionId,
      basedOn,
      updatedAt:
        draft?.updatedAt ?? draft?.createdAt ?? d.createdAt ?? catalog.updatedAt ?? input.now,
      updatedByName: draft?.updatedByName ?? FALLBACK_EDITOR_NAME,
      ...(draft?.latestRun === undefined ? {} : { latestRun: toRunSummary(draft.latestRun) }),
    };
  }
  return {
    packId: catalog.packId,
    engine: { version: ENGINE_VERSION, major: ENGINE_MAJOR },
    current,
    versions,
    draft: draftView,
    staleness:
      selected === null || selectedContent === null
        ? { sixMonths: [], twelveMonths: [] }
        : staleness(catalog, selected.entry.versionId, selectedContent, today),
  };
}

/**
 * Effective last-verified state per rule: the later of the content's `lastVerified.date` and the newest re-verification
 * (FR-203 overlay); on equal dates the re-verification wins (it is the more recent act). No date: `{ date: null }`.
 */
export function verificationView(
  content: RulesVersionContent,
  overlay: Partial<Record<RuleCode, CatalogVerification>> | undefined,
): RulesVersionView['verification'] {
  const out: RulesVersionView['verification'] = {};
  for (const code of RULE_CODES) {
    const c = content.rules[code].lastVerified;
    const o = overlay?.[code];
    if (o !== undefined && (c === undefined || o.date >= c.date)) {
      out[code] = {
        date: o.date,
        ...(o.byName === undefined ? {} : { byName: o.byName }),
        ...(o.source === undefined ? {} : { source: o.source }),
        origin: 'reverification',
      };
    } else if (c !== undefined) {
      out[code] = {
        date: c.date,
        ...(c.byName === undefined ? {} : { byName: c.byName }),
        origin: 'content',
        source: c.source,
      };
    } else {
      out[code] = { date: null };
    }
  }
  return out;
}

/** The content without the `sub` of the verifying staff member (`lastVerified.by`); `byName` stays (back office). */
function withoutStaffSubs(content: RulesVersionContent): RulesVersionContent {
  const rules = { ...content.rules } as Record<string, { lastVerified?: Record<string, unknown> }>;
  for (const [code, rule] of Object.entries(rules)) {
    if (rule.lastVerified === undefined) continue;
    const { by: _by, ...rest } = rule.lastVerified;
    rules[code] = { ...rule, lastVerified: rest };
  }
  return { ...content, rules: rules as unknown as RulesVersionContent['rules'] };
}

export interface VersionViewInput {
  stored: StoredVersion;
  content: RulesVersionContent;
  catalog: Catalog;
  today: string;
}

export function toVersionView(input: VersionViewInput): RulesVersionView {
  const { stored, content, catalog, today } = input;
  const isDraft = stored.status === 'draft';
  const entry = catalog.published.find((e) => e.versionId === stored.versionId);
  const withFailures = isDraft
    ? undefined
    : (entry?.withFailures ?? stored.justification !== undefined);
  const publishedAt = isDraft ? undefined : (entry?.publishedAt ?? stored.publishedAt);
  const publishedByName = isDraft
    ? undefined
    : (entry?.publishedByName ?? stored.publishedByName ?? FALLBACK_EDITOR_NAME);
  return {
    version: stored.versionId,
    status: stored.status,
    ...(isDraft ? { state: 'draft' as const } : {}),
    ...(!isDraft && entry !== undefined ? { state: stateOf(catalog, entry, today) } : {}),
    ...(stored.basedOn === undefined ? {} : { basedOn: stored.basedOn }),
    content: withoutStaffSubs(content),
    contentSha256: stored.contentSha256,
    verification: verificationView(content, catalog.verification[stored.versionId]),
    ...(isDraft && stored.latestRun !== undefined
      ? { latestRun: toRunSummary(stored.latestRun) }
      : {}),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(publishedByName === undefined ? {} : { publishedByName }),
    ...(withFailures === undefined ? {} : { withFailures }),
    ...(withFailures === true && stored.justification !== undefined
      ? { justification: stored.justification }
      : {}),
    rowVersion: stored.version,
  };
}
