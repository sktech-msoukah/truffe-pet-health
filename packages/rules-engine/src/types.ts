// Types shared by the engine kinds (spec 009 CL-01, CL-05 to CL-09). The travel kinds (T015) add theirs in
// `travel/types.ts` and reuse `RuleCheck`, `CheckParams`, `EngineVersion` and `EngineRulesUsed` from here.
import type {
  RabiesAction,
  RabiesMissing,
  RabiesStatusValue,
} from '@truffe-pet-health/shared/api/rules';
import type { RuleCode, RulesVersionContent } from '@truffe-pet-health/shared/rules/version';

export type { RabiesAction, RabiesMissing, RabiesStatusValue, RuleCode, RulesVersionContent };

/** `YYYY-MM-DD`. */
export type LocalDate = string;

export type CheckStatus = 'pass' | 'fail' | 'to_verify' | 'not_applicable' | 'unknown';
export type CheckParamValue = string | number | boolean;
export type CheckParams = Record<string, CheckParamValue>;

/**
 * One check of a rule (CL-01). The explanation is an i18n key (`check.<ruleCode>.<variant>`, namespace `rules`) plus
 * parameters (dates `YYYY-MM-DD`, instants ISO), never a sentence. Same shape as the wire `RuleCheck`.
 */
export interface RuleCheck {
  ruleCode: RuleCode;
  status: CheckStatus;
  explanationKey: string;
  params: CheckParams;
  vaccinationId?: string | undefined;
  /** False when this vaccination does not count (RULE-RAB-1 or RULE-RAB-2 failed). */
  counts?: boolean | undefined;
}

export type VersionSelection = 'effective' | 'current_fallback';

/** The rules version the engine evaluates with: content plus what the catalogue knows about it. */
export interface EngineVersion {
  packId: string;
  /** Display id (`2026.1`): `versionId` in storage (data-model F-02), `version` on the wire. */
  version: string;
  selection: VersionSelection;
  effectiveFrom: LocalDate;
  content: RulesVersionContent;
  /** Newest re-verification date per rule recorded for this version (FR-203 overlay). */
  verifications?: Partial<Record<RuleCode, LocalDate>> | undefined;
}

/** DISC-4 values of a result (CL-08, CL-09). Legal-basis citations are added by the view (T017). */
export interface EngineRulesUsed {
  packId: string;
  version: string;
  selection: VersionSelection;
  effectiveFrom: LocalDate;
  /** Oldest effective last-verified date of the rules used; null when one has none. */
  lastVerifiedOn: LocalDate | null;
  stale: boolean;
  staleRules: RuleCode[];
  /** The rules the result used, in code order. */
  ruleCodes: RuleCode[];
}

// ---------------------------------------------------------------------------
// Rabies facts and result
// ---------------------------------------------------------------------------

export type OwnerRabiesClassification =
  'primary_single' | 'primary_dose_1' | 'primary_dose_2' | 'booster';

export type BirthDateFact = LocalDate | { month: string; approximate: true };

export interface IdentificationFact {
  type: 'microchip' | 'tattoo';
  date: LocalDate | null;
}

export interface VaccinationFact {
  recordId: string;
  date: LocalDate;
  /** Written by the vet (optional). */
  validFrom?: LocalDate | undefined;
  /** Written by the vet; never computed (RULE-RAB-5). */
  validUntil?: LocalDate | undefined;
  rabiesClassification?: OwnerRabiesClassification | undefined;
}

/** What `rabies-facts.ts` loads for a pet (CL-04). */
export interface RabiesFacts {
  species: string;
  birthDate: BirthDateFact | null;
  identification: IdentificationFact | null;
  vaccinations: readonly VaccinationFact[];
}

/** `date` is the evaluated date, `today` the Europe/Paris today (staleness). */
export interface RabiesContext {
  date: LocalDate;
  today: LocalDate;
}

export interface RabiesClassificationResult {
  value: 'primary' | 'booster' | 'unknown';
  source: 'user' | 'computed';
  /** The owner said booster but RULE-RAB-4 counts it as a new primary (CL-07). */
  overriddenByRule?: boolean | undefined;
}

export interface VaccinationEvaluation {
  recordId: string;
  date: LocalDate;
  /** False when the vaccination fails RULE-RAB-1 or RULE-RAB-2. */
  counts: boolean;
  failedRule?: RuleCode | undefined;
  classification?: RabiesClassificationResult | undefined;
  validFrom?: LocalDate | undefined;
  validUntil?: LocalDate | undefined;
  checks: RuleCheck[];
}

export interface RabiesEvaluation {
  date: LocalDate;
  status: RabiesStatusValue;
  validFrom?: LocalDate | undefined;
  validUntil?: LocalDate | undefined;
  daysLeft?: number | undefined;
  endedOn?: LocalDate | undefined;
  computedValidFrom?: LocalDate | undefined;
  vetValidFrom?: LocalDate | undefined;
  failedRule?: RuleCode | undefined;
  missing: RabiesMissing[];
  actions: RabiesAction[];
  toVerify: RuleCode[];
  /** `recordId` of the latest counting vaccination (the one the status comes from). */
  vaccinationId?: string | undefined;
  /** `recordId` whose checks are the headline ones: the latest counting vaccination, else the latest failing. */
  decisiveVaccinationId?: string | undefined;
  classification?: RabiesClassificationResult | undefined;
  /** RULE-ID-1 first, then every check of every vaccination (with `vaccinationId` and `counts`). */
  checks: RuleCheck[];
  vaccinations: VaccinationEvaluation[];
  /** Null when no rules version is available (`rules_unavailable`). */
  rules: EngineRulesUsed | null;
}
