// RULE-RAB-3, RULE-RAB-4, RULE-RAB-5 over the chain of counting vaccinations, with the owner's classification
// (spec 009 CL-05, CL-07) [FR-152] [FR-153] [FR-063] [NFR-023].
import { addDays, maxDate } from '../dates.ts';
import type { OwnerRabiesClassification, RabiesClassificationResult, RuleCheck } from '../types.ts';

export interface ChainInput {
  recordId: string;
  date: string;
  validFrom?: string | undefined;
  validUntil?: string | undefined;
  rabiesClassification?: OwnerRabiesClassification | undefined;
}

/** `dose1`: first dose of a two-dose protocol (no window until dose 2). */
export type ChainKind = 'primary' | 'dose1' | 'booster' | 'unknown';

export interface ChainWindow {
  validFrom: string;
  validUntil?: string | undefined;
}

export interface ChainEntry {
  recordId: string;
  date: string;
  kind: ChainKind;
  classification: RabiesClassificationResult;
  window: ChainWindow | null;
  computedValidFrom?: string | undefined;
  vetValidFrom?: string | undefined;
  /** Validity end of the previous counting vaccination, when it matters. */
  previousValidUntil?: string | undefined;
  rab3: RuleCheck;
  rab4: RuleCheck;
  rab5: RuleCheck;
}

export interface ChainOptions {
  waitingDays: number;
}

type Previous =
  | { cover: 'none' }
  | { cover: 'dose1' }
  | { cover: 'no_until' }
  | { cover: 'covering'; entry: ChainEntry; window: ChainWindow; validUntil: string }
  | { cover: 'ended'; validUntil: string };

function previousOf(prev: ChainEntry | undefined, date: string): Previous {
  if (prev === undefined) return { cover: 'none' };
  if (prev.kind === 'dose1') return { cover: 'dose1' };
  const until = prev.window?.validUntil;
  if (prev.window === null || until === undefined) return { cover: 'no_until' };
  return date <= until
    ? { cover: 'covering', entry: prev, window: prev.window, validUntil: until }
    : { cover: 'ended', validUntil: until };
}

function rab5Check(input: ChainInput): RuleCheck {
  return input.validUntil === undefined
    ? {
        ruleCode: 'RULE-RAB-5',
        status: 'unknown',
        explanationKey: 'check.RULE-RAB-5.unknown',
        params: {},
      }
    : {
        ruleCode: 'RULE-RAB-5',
        status: 'pass',
        explanationKey: 'check.RULE-RAB-5.pass',
        params: { validUntil: input.validUntil },
      };
}

/**
 * Classifies each counting vaccination (booster when RULE-RAB-4 continuity holds, else primary, unknown when the
 * previous one has no "valid until") and computes its validity window. The owner's value is the input: a booster
 * after the previous validity ended is evaluated as a primary (the rule wins). Sorted by date, then `recordId`.
 */
export function classifyRabiesChain(
  vaccinations: readonly ChainInput[],
  options: ChainOptions,
): ChainEntry[] {
  const sorted = [...vaccinations].sort(
    (a, b) =>
      (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || (a.recordId < b.recordId ? -1 : 1),
  );
  const out: ChainEntry[] = [];
  for (const v of sorted) {
    out.push(classifyOne(v, out[out.length - 1], options));
  }
  return out;
}

function classifyOne(v: ChainInput, prev: ChainEntry | undefined, o: ChainOptions): ChainEntry {
  const owner = v.rabiesClassification;
  const source = owner === undefined ? 'computed' : 'user';
  const previous = previousOf(prev, v.date);
  const rab5 = rab5Check(v);
  const vaccinationDate = v.date;
  const base = { recordId: v.recordId, date: v.date, rab5 };
  const notApplicable3: RuleCheck = {
    ruleCode: 'RULE-RAB-3',
    status: 'not_applicable',
    explanationKey: 'check.RULE-RAB-3.not_applicable',
    params: {},
  };

  // First dose of a two-dose protocol: no window until the second dose.
  if (owner === 'primary_dose_1') {
    return {
      ...base,
      kind: 'dose1',
      classification: { value: 'primary', source },
      window: null,
      rab3: {
        ruleCode: 'RULE-RAB-3',
        status: 'unknown',
        explanationKey: 'check.RULE-RAB-3.unknown',
        params: { vaccinationDate },
      },
      rab4: {
        ruleCode: 'RULE-RAB-4',
        status: 'not_applicable',
        explanationKey: 'check.RULE-RAB-4.not_applicable',
        params: {},
      },
    };
  }

  // The previous vaccination's end is unknown: continuity cannot be decided, unless the owner says primary.
  const ownerPrimary = owner === 'primary_single' || owner === 'primary_dose_2';
  if (previous.cover === 'no_until' && !ownerPrimary) {
    return {
      ...base,
      kind: 'unknown',
      classification: { value: 'unknown', source: 'computed' },
      window: null,
      rab3: {
        ruleCode: 'RULE-RAB-3',
        status: 'unknown',
        explanationKey: 'check.generic.unknown',
        params: { vaccinationDate },
      },
      rab4: {
        ruleCode: 'RULE-RAB-4',
        status: 'unknown',
        explanationKey: 'check.RULE-RAB-4.unknown',
        params: { vaccinationDate },
      },
    };
  }

  const continuous = previous.cover === 'covering' && !ownerPrimary;
  if (continuous) {
    // Booster in continuity: the previous window carries over, no new waiting period.
    return {
      ...base,
      kind: 'booster',
      classification: { value: 'booster', source },
      window: { validFrom: previous.window.validFrom, validUntil: v.validUntil },
      previousValidUntil: previous.validUntil,
      rab3: notApplicable3,
      rab4: {
        ruleCode: 'RULE-RAB-4',
        status: 'pass',
        explanationKey: 'check.RULE-RAB-4.pass',
        params: { vaccinationDate, previousValidUntil: previous.validUntil },
      },
    };
  }

  if (owner === 'booster' && previous.cover === 'none') {
    // Booster with no previous vaccination recorded: continuity to verify (OQ-4).
    return {
      ...base,
      kind: 'booster',
      classification: { value: 'booster', source },
      window: { validFrom: maxDate(v.date, v.validFrom ?? v.date), validUntil: v.validUntil },
      ...(v.validFrom === undefined ? {} : { vetValidFrom: v.validFrom }),
      rab3: notApplicable3,
      rab4: {
        ruleCode: 'RULE-RAB-4',
        status: 'to_verify',
        explanationKey: 'check.RULE-RAB-4.to_verify',
        params: { vaccinationDate },
      },
    };
  }

  // Primary (single or second dose, or a new primary after the previous validity ended): waiting period.
  const computedValidFrom = addDays(v.date, o.waitingDays);
  const validFrom =
    v.validFrom === undefined ? computedValidFrom : maxDate(computedValidFrom, v.validFrom);
  const overridden = owner === 'booster' && previous.cover === 'ended';
  const previousValidUntil = previous.cover === 'ended' ? previous.validUntil : undefined;
  const rab3Params: RuleCheck['params'] = {
    vaccinationDate,
    waitingDays: o.waitingDays,
    computedValidFrom,
    validFrom,
  };
  if (v.validFrom !== undefined) rab3Params.vetValidFrom = v.validFrom;
  return {
    ...base,
    kind: 'primary',
    classification: {
      value: 'primary',
      source,
      ...(overridden ? { overriddenByRule: true } : {}),
    },
    window: { validFrom, validUntil: v.validUntil },
    computedValidFrom,
    ...(v.validFrom === undefined ? {} : { vetValidFrom: v.validFrom }),
    ...(previousValidUntil === undefined ? {} : { previousValidUntil }),
    rab3: {
      ruleCode: 'RULE-RAB-3',
      status: 'pass',
      explanationKey:
        v.validFrom === undefined ? 'check.RULE-RAB-3.pass' : 'check.RULE-RAB-3.pass_vet',
      params: rab3Params,
    },
    rab4: {
      ruleCode: 'RULE-RAB-4',
      status: 'not_applicable',
      explanationKey: overridden
        ? 'check.RULE-RAB-4.overridden'
        : 'check.RULE-RAB-4.not_applicable',
      params: previousValidUntil === undefined ? {} : { previousValidUntil },
    },
  };
}
