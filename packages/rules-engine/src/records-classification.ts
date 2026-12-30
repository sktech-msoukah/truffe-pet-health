// Rabies classification of one record (FR-063, spec 009 CL-07, D7): a thin adapter over the engine chain
// (`classifyRabiesChain`, RULE-RAB-1/2 eligibility, the owner's value of earlier records), with the signature of the
// 005 provisional module. The record view and the rabies panel therefore always agree. The computed value is never stored.
import { classifyRabiesChain, type ChainInput } from './rabies/chain.ts';
import { checkEligibility } from './rabies/vaccination.ts';
import type { BirthDateFact, IdentificationFact, OwnerRabiesClassification } from './types.ts';

export interface RabiesVaccinationLike {
  recordId: string;
  /** YYYY-MM-DD */
  date: string;
  /** YYYY-MM-DD */
  validFrom?: string | undefined;
  /** YYYY-MM-DD */
  validUntil?: string | undefined;
  /** The owner's value of an earlier record (a `primary_dose_1` predecessor, a `booster`, ...). */
  rabiesClassification?: OwnerRabiesClassification | undefined;
}

export type ComputedRabiesClassification = 'booster' | 'primary' | 'unknown';

/**
 * Facts of RULE-RAB-1 and RULE-RAB-2 and the waiting period. Without a context every vaccination counts (the rules
 * are not applied); the API always passes it.
 */
export interface RabiesClassificationContext {
  identification: IdentificationFact | null;
  birthDate: BirthDateFact | null;
  minAgeDays: number;
  waitingDays: number;
}

function isEarlier(a: RabiesVaccinationLike, than: RabiesVaccinationLike): boolean {
  if (a.date !== than.date) return a.date < than.date;
  return a.recordId < than.recordId;
}

const chainInput = (v: RabiesVaccinationLike): ChainInput => ({
  recordId: v.recordId,
  date: v.date,
  validFrom: v.validFrom,
  validUntil: v.validUntil,
  rabiesClassification: v.rabiesClassification,
});

/**
 * The classification of `record` in the chain of the counting vaccinations up to it (RULE-RAB-4): a booster when the
 * previous counting vaccination still covers it, a primary when none does (none before, validity ended, or a
 * first dose of two before it), `unknown` when the previous one has no "valid until" or when `record` itself does
 * not count (RULE-RAB-1 or RULE-RAB-2 fails). A previous vaccination that does not count is ignored.
 * `history` may contain `record` itself and non-earlier items: they are ignored. The owner's value of `record` is
 * not read (the view only computes records without one).
 */
export function classifyRabies(
  history: readonly RabiesVaccinationLike[],
  record: RabiesVaccinationLike,
  context?: RabiesClassificationContext,
): ComputedRabiesClassification {
  const counts = (v: RabiesVaccinationLike): boolean =>
    context === undefined ||
    checkEligibility(context.identification, context.birthDate, v.date, context.minAgeDays).counts;
  if (!counts(record)) return 'unknown';
  const earlier = history.filter(
    (h) => h.recordId !== record.recordId && isEarlier(h, record) && counts(h),
  );
  const chain = classifyRabiesChain([...earlier.map(chainInput), chainInput(record)], {
    waitingDays: context?.waitingDays ?? 21,
  });
  const entry = chain.find((e) => e.recordId === record.recordId);
  const value = entry?.classification.value;
  return value === 'booster' || value === 'primary' ? value : 'unknown';
}
