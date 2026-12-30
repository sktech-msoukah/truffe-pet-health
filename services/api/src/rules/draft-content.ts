// Pure helpers of the draft routes (009 CL-17, CL-18, CL-26) [FR-200] [FR-202]: packing of the content (canonical JSON,
// checksum, gzip, 300 KB cap), version id assignment, server-set `lastVerified.by`/`byName`, the diff recorded in the
// audit entry and the `lastVerified.date <= today` check. No I/O.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { rulesVersionSortKey } from '@truffe-pet-health/shared/model/keys';
import { RULES_LIMITS } from '@truffe-pet-health/shared/rules/limits';
import {
  RULE_CODES,
  canonicalJson,
  type RulesVersionContent,
} from '@truffe-pet-health/shared/rules/version';
import { PayloadTooLargeError } from '../platform/errors.ts';
import type { ValidationIssue } from '../platform/middleware/validate.ts';

/** Id of the bundled seed (CL-17: the draft created from the seed is `2026.1` unless that id is used). */
export const SEED_VERSION_ID = '2026.1';

export interface PackedContent {
  content: RulesVersionContent;
  /** gzip (level 9) of the canonical JSON. */
  gz: Uint8Array;
  /** SHA-256 hex of the canonical JSON. */
  sha: string;
  /** Size of the canonical JSON in bytes (uncompressed). */
  bytes: number;
}

/** Canonical JSON, checksum and gzip of a validated content. `PayloadTooLargeError` above 300 KB compressed. */
export function packContent(content: RulesVersionContent): PackedContent {
  const json = canonicalJson(content);
  const raw = Buffer.from(json, 'utf8');
  const gz = gzipSync(raw, { level: 9 });
  if (gz.length > RULES_LIMITS.contentMaxCompressedBytes) throw new PayloadTooLargeError();
  return {
    content,
    gz,
    sha: createHash('sha256').update(json).digest('hex'),
    bytes: raw.length,
  };
}

/**
 * Next version id of `year` (`<year>.<n>`, n = 1 + the highest n of that year in `usedVersions`, so published and
 * discarded ids are never reused). `preferred` (the seed id) wins when it is still unused.
 */
export function assignVersionId(
  usedVersions: readonly string[],
  year: string,
  preferred?: string,
): string {
  if (preferred !== undefined && !usedVersions.includes(preferred)) return preferred;
  let highest = 0;
  for (const id of usedVersions) {
    const [y, n] = id.split('.');
    if (y === year && n !== undefined) highest = Math.max(highest, Number(n));
  }
  return `${year}.${highest + 1}`;
}

/** The catalogue key suffix of a version id. */
export const sortKeyOf = (versionId: string): string => rulesVersionSortKey(versionId);

interface StampedRule {
  lastVerified?: Record<string, unknown>;
}

/**
 * `lastVerified.by` / `byName` are set by the server, never trusted from the client (CL-18). A rule whose
 * `lastVerified` (date and source) equals the previous draft's keeps the stored stamp; a new or changed one is stamped
 * with the editor. Whatever `by` / `byName` the client sent is discarded.
 */
export function stampLastVerified(
  next: RulesVersionContent,
  previous: RulesVersionContent | undefined,
  editor: { sub: string; name: string },
): RulesVersionContent {
  const rules = { ...next.rules } as unknown as Record<string, StampedRule>;
  for (const code of RULE_CODES) {
    const incoming = next.rules[code].lastVerified;
    if (incoming === undefined) continue;
    const before = previous?.rules[code].lastVerified;
    const unchanged = before?.date === incoming.date && before.source === incoming.source;
    const lastVerified: Record<string, unknown> = {
      date: incoming.date,
      source: incoming.source,
    };
    if (unchanged && before !== undefined) {
      if (before.by !== undefined) lastVerified.by = before.by;
      if (before.byName !== undefined) lastVerified.byName = before.byName;
    } else {
      lastVerified.by = editor.sub;
      lastVerified.byName = editor.name;
    }
    rules[code] = { ...(rules[code] as object), lastVerified };
  }
  return { ...next, rules: rules as unknown as RulesVersionContent['rules'] };
}

/** `lastVerified.date` after today: issue `out_of_range` on the date (CL-18). */
export function futureVerifiedIssues(
  content: RulesVersionContent,
  today: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const code of RULE_CODES) {
    const lv = content.rules[code].lastVerified;
    if (lv !== undefined && lv.date > today) {
      issues.push({
        path: ['body', 'content', 'rules', code, 'lastVerified', 'date'],
        code: 'out_of_range',
        params: { max: today },
      });
    }
  }
  return issues;
}

export interface ContentDiff {
  /** Top-level sections that changed (`effectiveFrom`, `rules`, ...). */
  sections: string[];
  /** Rule codes that changed. */
  rules: string[];
}

/** What changed between two contents: names only, never texts (CL-26). */
export function diffContent(
  before: RulesVersionContent | undefined,
  after: RulesVersionContent,
): ContentDiff {
  if (before === undefined) return { sections: Object.keys(after).sort(), rules: [...RULE_CODES] };
  const a = before as unknown as Record<string, unknown>;
  const b = after as unknown as Record<string, unknown>;
  const sections = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => canonicalJson(a[k]) !== canonicalJson(b[k]))
    .sort();
  const rules = RULE_CODES.filter(
    (code) => canonicalJson(before.rules[code]) !== canonicalJson(after.rules[code]),
  );
  return { sections, rules: [...rules] };
}
