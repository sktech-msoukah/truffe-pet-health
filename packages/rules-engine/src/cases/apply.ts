// Applies the fixture conventions of `schema.ts` to a rules content before a case is evaluated (T014): the
// `lastVerified` overrides and the catalogue selection. Node-free (the content is passed in).
import type { RuleCode, RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import { selectVersion } from '../select.ts';
import type { EngineVersion } from '../types.ts';
import type { CatalogEntry, ReferenceCase } from './schema.ts';

/** `default` = every rule not listed, `null` = no date. A case without overrides keeps the content as it is. */
export function applyLastVerified(
  content: RulesVersionContent,
  overrides: ReferenceCase['lastVerified'],
): RulesVersionContent {
  if (overrides === undefined) return content;
  const next = structuredClone(content);
  for (const code of RULE_CODES) {
    const date = code in overrides ? overrides[code] : overrides.default;
    if (date === undefined) continue;
    const rule = next.rules[code];
    if (date === null) delete rule.lastVerified;
    else rule.lastVerified = { date, source: 'reference case' };
  }
  return next;
}

/**
 * The version a case runs with: `selectVersion` over its catalogue (default: the single published `2026.1`), the
 * content under test for every entry. `null` when nothing is published.
 */
export function versionForCase(
  c: ReferenceCase,
  catalog: readonly CatalogEntry[],
  content: RulesVersionContent,
  date: string,
  today: string,
): EngineVersion | null {
  const selected = selectVersion(catalog, date, today);
  if (selected === null) return null;
  return {
    packId: content.packId,
    version: selected.entry.version,
    selection: selected.selection,
    effectiveFrom: selected.entry.effectiveFrom,
    content: applyLastVerified(content, c.lastVerified),
  };
}

export type { RuleCode };
