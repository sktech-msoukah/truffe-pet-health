// evaluateRabies (spec 009 CL-05, CL-06, CL-08, CL-09): the rabies status of a pet on a date, as checks with dates,
// the status precedence, actions and the items to verify. Pure: facts, version and context in, result out.
import { rulesUsed } from '../staleness.ts';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import type {
  EngineVersion,
  RabiesAction,
  RabiesContext,
  RabiesEvaluation,
  RabiesFacts,
  RabiesMissing,
  RuleCheck,
  RuleCode,
  VaccinationEvaluation,
} from '../types.ts';
import { classifyRabiesChain, type ChainEntry } from './chain.ts';
import { classifyRabiesStatus } from './classify.ts';
import { checkIdentification } from './identification.ts';
import { checkEligibility, type VaccinationEligibility } from './vaccination.ts';

export const RABIES_RULE_CODES = [
  'RULE-ID-1',
  'RULE-RAB-1',
  'RULE-RAB-2',
  'RULE-RAB-3',
  'RULE-RAB-4',
  'RULE-RAB-5',
] as const satisfies readonly RuleCode[];

/**
 * Init-time marker of this module (009 T036). `sideEffects: false` lets esbuild drop an unused export, so the
 * bundle check (infra/scripts/check-bundles.mjs) asserts this string in every function that evaluates rabies
 * (`-api-records`, `-api-reminders`). The call below runs when the module loads, as the other 009 registrations do.
 */
export const EVALUATE_RABIES_MARKER = 'rules-engine.evaluate-rabies';
export const registerRabiesEvaluator = (): string => EVALUATE_RABIES_MARKER;
registerRabiesEvaluator();

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

function empty(ctx: RabiesContext, over: Partial<RabiesEvaluation>): RabiesEvaluation {
  return {
    date: ctx.date,
    status: 'unknown',
    missing: [],
    actions: [],
    toVerify: [],
    checks: [],
    vaccinations: [],
    rules: null,
    ...over,
  };
}

function tagged(check: RuleCheck, vaccinationId: string, counts: boolean): RuleCheck {
  return { ...check, vaccinationId, counts };
}

function toVerifyOf(checks: readonly RuleCheck[]): RuleCode[] {
  const codes = new Set(checks.filter((c) => c.status === 'to_verify').map((c) => c.ruleCode));
  return RULE_CODES.filter((c) => codes.has(c));
}

function baseVaccination(
  v: { recordId: string; date: string },
  e: VaccinationEligibility,
): VaccinationEvaluation {
  const out: VaccinationEvaluation = {
    recordId: v.recordId,
    date: v.date,
    counts: e.counts,
    checks: [tagged(e.rab1, v.recordId, e.counts), tagged(e.rab2, v.recordId, e.counts)],
  };
  if (e.failedRule !== undefined) out.failedRule = e.failedRule;
  return out;
}

/**
 * `version` is null when no rules version is published (status `unknown`, missing `rules_unavailable`).
 * `ctx.date` is the evaluated date, `ctx.today` the Europe/Paris today used for staleness.
 */
export function evaluateRabies(
  facts: RabiesFacts,
  version: EngineVersion | null,
  ctx: RabiesContext,
): RabiesEvaluation {
  if (version === null) {
    return empty(ctx, { missing: ['rules_unavailable'] });
  }
  const rules = rulesUsed(version, RABIES_RULE_CODES, ctx.today);
  const { content } = version;
  const idCheck = checkIdentification(facts.identification, content.rules['RULE-ID-1'].params);
  const minAgeDays = content.rules['RULE-RAB-2'].params.minAgeDays;
  const waitingDays = content.rules['RULE-RAB-3'].params.waitingDays;
  const done = (over: Partial<RabiesEvaluation>): RabiesEvaluation =>
    empty(ctx, { rules, ...over });

  // RULE-ID-1
  if (idCheck.status === 'unknown') {
    return done({
      missing: ['identification'],
      actions: ['add_identification'],
      checks: [idCheck],
    });
  }
  if (idCheck.status === 'fail') {
    return done({
      status: 'invalid',
      failedRule: 'RULE-ID-1',
      actions: ['discuss_with_vet'],
      checks: [idCheck],
    });
  }

  // Vaccinations dated on or before D (CL-05), by date then recordId.
  const dated = facts.vaccinations
    .filter((v) => v.date <= ctx.date)
    .sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : a.recordId < b.recordId ? -1 : 1,
    );
  if (dated.length === 0) {
    return done({
      missing: ['rabies_vaccination'],
      actions: ['add_vaccination', 'import_passport'],
      checks: [idCheck],
      toVerify: toVerifyOf([idCheck]),
    });
  }

  const eligibilities = dated.map((v) =>
    checkEligibility(facts.identification, facts.birthDate, v.date, minAgeDays),
  );
  const evaluations = dated.map((v, i) => baseVaccination(v, eligibilities[i]!));
  const allChecks = (): RuleCheck[] => [idCheck, ...evaluations.flatMap((e) => e.checks)];
  const counting = dated.filter((_, i) => eligibilities[i]!.counts);

  // Every vaccination fails RULE-RAB-1 or RULE-RAB-2: invalid, with the rule of the latest failing one.
  if (counting.length === 0) {
    const lastIndex = dated.length - 1;
    const last = evaluations[lastIndex]!;
    return done({
      status: 'invalid',
      failedRule: last.failedRule,
      actions: ['discuss_with_vet'],
      decisiveVaccinationId: last.recordId,
      checks: allChecks(),
      vaccinations: evaluations,
      toVerify: toVerifyOf([idCheck]),
    });
  }

  // A rule that cannot be checked: the status is unknown with the missing data.
  const undetermined = dated.some((_, i) => eligibilities[i]!.undetermined);
  const lastCounting = counting[counting.length - 1];
  if (undetermined && lastCounting !== undefined) {
    const missing: RabiesMissing[] = [];
    const actions: RabiesAction[] = [];
    const unk = (code: RuleCode): boolean =>
      evaluations.some(
        (e) => e.counts && e.checks.some((c) => c.ruleCode === code && c.status === 'unknown'),
      );
    if (unk('RULE-RAB-1')) {
      missing.push('identification_date');
      actions.push('add_identification');
    }
    if (unk('RULE-RAB-2')) {
      missing.push('birth_date');
      actions.push('add_birth_date');
    }
    return done({
      missing,
      actions,
      decisiveVaccinationId: lastCounting.recordId,
      checks: allChecks(),
      vaccinations: evaluations,
      toVerify: toVerifyOf([idCheck]),
    });
  }

  // The chain of counting vaccinations: classification, windows, RULE-RAB-3 to RULE-RAB-5.
  const chain = classifyRabiesChain(counting, { waitingDays });
  const byId = new Map<string, ChainEntry>(chain.map((e) => [e.recordId, e]));
  for (const e of evaluations) {
    const entry = byId.get(e.recordId);
    if (!entry || !e.counts) continue;
    e.classification = entry.classification;
    if (entry.window) {
      e.validFrom = entry.window.validFrom;
      if (entry.window.validUntil !== undefined) e.validUntil = entry.window.validUntil;
    }
    e.checks.push(
      tagged(entry.rab3, e.recordId, true),
      tagged(entry.rab4, e.recordId, true),
      tagged(entry.rab5, e.recordId, true),
    );
  }

  const outcome = classifyRabiesStatus(chain, ctx.date);
  const decisive = evaluations.find((e) => e.recordId === outcome.entry.recordId);
  const latest = chain[chain.length - 1]!;
  const result = done({
    status: outcome.status,
    missing: outcome.missing,
    actions: unique(outcome.actions),
    vaccinationId: outcome.entry.recordId,
    decisiveVaccinationId: latest.recordId,
    classification: outcome.entry.classification,
    checks: allChecks(),
    vaccinations: evaluations,
    toVerify: toVerifyOf([idCheck, ...(decisive?.checks ?? [])]),
  });
  if (outcome.validFrom !== undefined) result.validFrom = outcome.validFrom;
  if (outcome.validUntil !== undefined) result.validUntil = outcome.validUntil;
  if (outcome.daysLeft !== undefined) result.daysLeft = outcome.daysLeft;
  if (outcome.endedOn !== undefined) result.endedOn = outcome.endedOn;
  if (outcome.entry.computedValidFrom !== undefined)
    result.computedValidFrom = outcome.entry.computedValidFrom;
  if (outcome.entry.vetValidFrom !== undefined) result.vetValidFrom = outcome.entry.vetValidFrom;
  return result;
}
