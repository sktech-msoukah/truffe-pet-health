// Public "Rules and sources" view (009 CL-15) [FR-168] [FR-170] [US-055]. Built from the catalogue entry and the content in
// the requested language. It NEVER carries `publishedBy*`, `lastVerified.by` / `byName`, a draft or a `sub`: dates and
// sources only (OQ-13, NFR-021).
import { effectiveLastVerified, isStale, type RuleCode } from '@truffe-pet-health/rules-engine';
import type { PublicRule, PublicRulesVersion } from '@truffe-pet-health/shared/api/rules';
import { RULE_CODES, type RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import type { CatalogEntry } from './catalog.ts';
import type { RulesLang } from './view.ts';

type ParamValue = PublicRule['params'][number]['value'];

const paramValue = (value: unknown): ParamValue | undefined => {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((v): v is string => typeof v === 'string')) return value;
  return undefined;
};

export function toPublicVersion(
  entry: CatalogEntry,
  content: RulesVersionContent,
  verifications: Partial<Record<RuleCode, string>>,
  lang: RulesLang,
  today: string,
): PublicRulesVersion {
  const rules: PublicRule[] = RULE_CODES.map((code) => {
    const rule = content.rules[code];
    const lastVerifiedOn = effectiveLastVerified({ content, verifications }, code);
    return {
      ruleCode: code,
      title: rule.title[lang],
      text: rule.text[lang],
      params: Object.entries(rule.params).flatMap(([key, raw]) => {
        const value = paramValue(raw);
        return value === undefined ? [] : [{ key, value }];
      }),
      legalBasis: rule.legalBasis.map((b) => b.citation[lang]),
      links: rule.links.map((l) => ({ label: l.label[lang], url: l.url })),
      lastVerifiedOn,
      ...(isStale(lastVerifiedOn, today) ? { stale: true } : {}),
    };
  });
  return {
    version: entry.versionId,
    effectiveFrom: entry.effectiveFrom,
    publishedAt: entry.publishedAt,
    coverage: { destinations: [...content.coverage.destinations] },
    rules,
    nationalNotes: content.nationalNotes.map((n) => ({
      destination: n.destination,
      text: n.text[lang],
      legalBasis: n.legalBasis[lang],
      ...(n.link === undefined ? {} : { link: { label: n.link.label[lang], url: n.link.url } }),
    })),
  };
}
