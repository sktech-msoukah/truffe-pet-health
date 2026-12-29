// RULE-ID-1: identification (spec 009 CL-05) [FR-152] [FR-153].
import type { IdentificationFact, RuleCheck } from '../types.ts';

export interface IdentificationParams {
  tattooCutoffDate: string;
  transponderTransitionDate: string;
}

/**
 * No identification: unknown. Microchip: pass (a chip implanted before the transition date remains valid). Tattoo
 * before the cut-off: to verify (legibility, OQ-12); on or after the cut-off, or without a date: fail.
 */
export function checkIdentification(
  identification: IdentificationFact | null,
  params: IdentificationParams,
): RuleCheck {
  const ruleCode = 'RULE-ID-1';
  if (identification === null) {
    return { ruleCode, status: 'unknown', explanationKey: 'check.RULE-ID-1.unknown', params: {} };
  }
  const { type, date } = identification;
  if (type === 'microchip') {
    if (date === null) {
      return { ruleCode, status: 'pass', explanationKey: 'check.generic.pass', params: {} };
    }
    if (date < params.transponderTransitionDate) {
      return {
        ruleCode,
        status: 'pass',
        explanationKey: 'check.RULE-ID-1.pass_microchip_transition',
        params: { identificationDate: date, transitionDate: params.transponderTransitionDate },
      };
    }
    return {
      ruleCode,
      status: 'pass',
      explanationKey: 'check.RULE-ID-1.pass_microchip',
      params: { identificationDate: date },
    };
  }
  if (date === null) {
    return {
      ruleCode,
      status: 'fail',
      explanationKey: 'check.RULE-ID-1.fail_tattoo_no_date',
      params: { cutoffDate: params.tattooCutoffDate },
    };
  }
  if (date < params.tattooCutoffDate) {
    return {
      ruleCode,
      status: 'to_verify',
      explanationKey: 'check.RULE-ID-1.to_verify_tattoo',
      params: { identificationDate: date, cutoffDate: params.tattooCutoffDate },
    };
  }
  return {
    ruleCode,
    status: 'fail',
    explanationKey: 'check.RULE-ID-1.fail_tattoo',
    params: { identificationDate: date, cutoffDate: params.tattooCutoffDate },
  };
}
