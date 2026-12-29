// RULE-RAB-1 (identification before vaccination) and RULE-RAB-2 (minimum age) for one vaccination (spec 009 CL-05)
// [FR-152] [FR-153] [NFR-023].
import { ageInDays, firstDayOfMonth, wholeWeeks } from '../dates.ts';
import type { BirthDateFact, IdentificationFact, RuleCheck, RuleCode } from '../types.ts';

export interface VaccinationEligibility {
  rab1: RuleCheck;
  rab2: RuleCheck;
  /** The vaccination counts: neither rule failed. */
  counts: boolean;
  /** Counts so far, but a rule cannot be checked (missing identification date or birth date). */
  undetermined: boolean;
  /** Rule of the failure; RULE-RAB-1 first when both fail. */
  failedRule?: RuleCode;
}

export function checkIdentifiedBefore(
  identification: IdentificationFact | null,
  vaccinationDate: string,
): RuleCheck {
  const ruleCode = 'RULE-RAB-1';
  const identificationDate = identification?.date ?? null;
  if (identificationDate === null) {
    return {
      ruleCode,
      status: 'unknown',
      explanationKey: 'check.RULE-RAB-1.unknown',
      params: { vaccinationDate },
    };
  }
  const params = { identificationDate, vaccinationDate };
  return identificationDate <= vaccinationDate
    ? { ruleCode, status: 'pass', explanationKey: 'check.RULE-RAB-1.pass', params }
    : { ruleCode, status: 'fail', explanationKey: 'check.RULE-RAB-1.fail', params };
}

/**
 * Exact birth date: pass when the age in days is at least `minAgeDays`. Approximate month: fail when even the
 * earliest possible birth day is too late, else always "to verify" (FR-153). No birth date: unknown.
 */
export function checkMinimumAge(
  birthDate: BirthDateFact | null,
  vaccinationDate: string,
  minAgeDays: number,
): RuleCheck {
  const ruleCode = 'RULE-RAB-2';
  if (birthDate === null) {
    return { ruleCode, status: 'unknown', explanationKey: 'check.RULE-RAB-2.unknown', params: {} };
  }
  if (typeof birthDate === 'string') {
    const ageDays = ageInDays(birthDate, vaccinationDate);
    return {
      ruleCode,
      status: ageDays >= minAgeDays ? 'pass' : 'fail',
      explanationKey: ageDays >= minAgeDays ? 'check.RULE-RAB-2.pass' : 'check.RULE-RAB-2.fail',
      params: { vaccinationDate, ageDays, ageWeeks: wholeWeeks(ageDays), minAgeDays },
    };
  }
  const oldestAge = ageInDays(firstDayOfMonth(birthDate.month), vaccinationDate);
  if (oldestAge < minAgeDays) {
    return {
      ruleCode,
      status: 'fail',
      explanationKey: 'check.RULE-RAB-2.fail',
      params: {
        birthMonth: birthDate.month,
        vaccinationDate,
        ageDays: oldestAge,
        ageWeeks: wholeWeeks(oldestAge),
        minAgeDays,
      },
    };
  }
  return {
    ruleCode,
    status: 'to_verify',
    explanationKey: 'check.RULE-RAB-2.to_verify',
    params: { birthMonth: birthDate.month, vaccinationDate, minAgeDays },
  };
}

export function checkEligibility(
  identification: IdentificationFact | null,
  birthDate: BirthDateFact | null,
  vaccinationDate: string,
  minAgeDays: number,
): VaccinationEligibility {
  const rab1 = checkIdentifiedBefore(identification, vaccinationDate);
  const rab2 = checkMinimumAge(birthDate, vaccinationDate, minAgeDays);
  const failedRule: RuleCode | undefined =
    rab1.status === 'fail' ? 'RULE-RAB-1' : rab2.status === 'fail' ? 'RULE-RAB-2' : undefined;
  const result: VaccinationEligibility = {
    rab1,
    rab2,
    counts: failedRule === undefined,
    undetermined:
      failedRule === undefined && (rab1.status === 'unknown' || rab2.status === 'unknown'),
  };
  if (failedRule !== undefined) result.failedRule = failedRule;
  return result;
}
