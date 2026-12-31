// Adapter from `evaluateRabies` (T014) to the `RabiesEvaluator` the travel kinds inject (T015, spec 009 CL-01, D7).
// The travel kinds ask for the rabies status of one pet on the local entry date: status, validity dates and the
// verdict of RULE-ID-1. Everything else of the rabies result stays in `evaluateRabies`.
import type { RabiesEvaluator, TravelRabiesSummary } from '../travel/types.ts';
import type { EngineVersion, LocalDate } from '../types.ts';
import { evaluateRabies } from './evaluate.ts';

/**
 * `version` is the rules version the whole evaluation runs with (null: none published, the status is `unknown`).
 * `today` is the Europe/Paris today used for staleness (never read from the clock here).
 */
export function rabiesEvaluatorFor(
  version: EngineVersion | null,
  today: LocalDate,
): RabiesEvaluator {
  return (facts, date): TravelRabiesSummary => {
    const r = evaluateRabies(facts, version, { date, today });
    const identification =
      r.checks.find((c) => c.ruleCode === 'RULE-ID-1' && c.vaccinationId === undefined)?.status ??
      'unknown';
    return {
      status: r.status,
      ...(r.validFrom !== undefined ? { validFrom: r.validFrom } : {}),
      ...(r.validUntil !== undefined ? { validUntil: r.validUntil } : {}),
      identification,
      actions: r.actions,
    };
  };
}
