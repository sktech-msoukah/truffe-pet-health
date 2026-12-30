// Engine result -> wire views (009 CL-01, CL-09, CL-11, CL-14) [FR-152] [FR-154] [FR-170].
// `RabiesStatus` (owner route) and `RabiesSlot` (dashboard, health status). Legal-basis citations and link labels come
// from the content in the caller's language. Owner and public views NEVER carry `publishedBy*` or the verification
// `by` / `byName` (data-model 009 section 2.1, OQ-13): this module only reads titles, citations, links and dates.
import type { RabiesEvaluation, RuleCheck as EngineCheck } from '@truffe-pet-health/rules-engine';
import type { RabiesSlot } from '@truffe-pet-health/shared/api/records';
import type { RabiesStatus, RuleCheck, RulesUsed } from '@truffe-pet-health/shared/api/rules';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';

export type RulesLang = 'fr' | 'en';

const MAX_CHECKS = 1000;

function toCheck(c: EngineCheck): RuleCheck {
  return {
    ruleCode: c.ruleCode,
    status: c.status,
    explanationKey: c.explanationKey,
    params: c.params,
    ...(c.vaccinationId === undefined ? {} : { vaccinationId: c.vaccinationId }),
    ...(c.counts === undefined ? {} : { counts: c.counts }),
  };
}

/** The `rules` block (DISC-4) with the legal basis of the rules used, in `lang`. `null` without a rules version. */
export function toRulesUsed(
  evaluation: RabiesEvaluation,
  content: RulesVersionContent | null,
  lang: RulesLang,
): RulesUsed | null {
  const r = evaluation.rules;
  if (r === null) return null;
  return {
    packId: r.packId,
    version: r.version,
    selection: r.selection,
    effectiveFrom: r.effectiveFrom,
    lastVerifiedOn: r.lastVerifiedOn,
    stale: r.stale,
    ...(r.staleRules.length > 0 ? { staleRules: r.staleRules } : {}),
    legalBasis:
      content === null
        ? []
        : r.ruleCodes.map((ruleCode) => {
            const rule = content.rules[ruleCode];
            return {
              ruleCode,
              citations: rule.legalBasis.map((b) => b.citation[lang]),
              links: rule.links.map((l) => ({ label: l.label[lang], url: l.url })),
            };
          }),
  };
}

/** `GET /v1/pets/{petId}/rabies-status` body. */
export function toRabiesStatus(
  petId: string,
  evaluation: RabiesEvaluation,
  content: RulesVersionContent | null,
  lang: RulesLang,
  computedAt: string,
): RabiesStatus {
  const e = evaluation;
  return {
    petId,
    date: e.date,
    status: e.status,
    ...(e.validFrom === undefined ? {} : { validFrom: e.validFrom }),
    ...(e.validUntil === undefined ? {} : { validUntil: e.validUntil }),
    ...(e.daysLeft === undefined ? {} : { daysLeft: e.daysLeft }),
    ...(e.endedOn === undefined ? {} : { endedOn: e.endedOn }),
    ...(e.computedValidFrom === undefined ? {} : { computedValidFrom: e.computedValidFrom }),
    ...(e.vetValidFrom === undefined ? {} : { vetValidFrom: e.vetValidFrom }),
    ...(e.failedRule === undefined ? {} : { failedRule: e.failedRule }),
    missing: e.missing,
    actions: e.actions,
    toVerify: e.toVerify,
    ...(e.vaccinationId === undefined ? {} : { vaccinationId: e.vaccinationId }),
    ...(e.classification === undefined
      ? {}
      : {
          classification: {
            value: e.classification.value,
            source: e.classification.source,
            ...(e.classification.overriddenByRule === undefined
              ? {}
              : { overriddenByRule: e.classification.overriddenByRule }),
          },
        }),
    checks: e.checks.slice(0, MAX_CHECKS).map(toCheck),
    rules: toRulesUsed(e, content, lang),
    computedAt,
  };
}

/** The slot of the dashboard and of the health status (CL-11): status, dates, missing, rules version, stale. */
export function toRabiesSlot(evaluation: RabiesEvaluation): RabiesSlot {
  const e = evaluation;
  return {
    status: e.status,
    ...(e.validFrom === undefined ? {} : { validFrom: e.validFrom }),
    ...(e.validUntil === undefined ? {} : { validUntil: e.validUntil }),
    ...(e.daysLeft === undefined ? {} : { daysLeft: e.daysLeft }),
    ...(e.endedOn === undefined ? {} : { endedOn: e.endedOn }),
    ...(e.failedRule === undefined ? {} : { failedRule: e.failedRule }),
    ...(e.missing.length > 0 ? { missing: e.missing } : {}),
    ...(e.rules === null ? {} : { rulesVersion: e.rules.version, stale: e.rules.stale }),
  };
}

/** Slot of a pet whose evaluation failed (isolated failure, CL-11): the 005 shape. */
export const unknownSlot = (): RabiesSlot => ({
  status: 'unknown',
  missing: ['rules_unavailable'],
});
