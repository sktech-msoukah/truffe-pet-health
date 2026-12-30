// Pure rabies rules engine [FR-152] [NFR-028]. Versioned independently of the API: a major bump
// means the rule outputs changed for the same inputs.
export { ENGINE_MAJOR, ENGINE_VERSION } from './version.ts';

export * from './types.ts';
export * from './dates.ts';
export { selectVersion, type SelectableVersion, type VersionSelectionResult } from './select.ts';
export {
  DUE_MONTHS,
  STALE_MONTHS,
  effectiveLastVerified,
  isDue,
  isStale,
  oldestLastVerified,
  rulesUsed,
} from './staleness.ts';
export { evaluateRabies, RABIES_RULE_CODES } from './rabies/evaluate.ts';
export {
  classifyRabiesChain,
  type ChainEntry,
  type ChainInput,
  type ChainKind,
  type ChainOptions,
  type ChainWindow,
} from './rabies/chain.ts';
export { classifyRabiesStatus, type StatusOutcome } from './rabies/classify.ts';
export { classifyRabies } from './records-classification.ts';
export type {
  ComputedRabiesClassification,
  RabiesClassificationContext,
  RabiesVaccinationLike,
} from './records-classification.ts';
export { supportsContent, type SupportsContentInput } from './supports.ts';
export { rabiesEvaluatorFor } from './rabies/travel-adapter.ts';
export {
  runReferenceCases,
  type CaseResult,
  type RunOptions,
  type RunSummary,
} from './cases/runner.ts';
export { applyLastVerified, versionForCase } from './cases/apply.ts';
export { BUNDLED_CATALOGS } from './cases/catalogs.ts';
export {
  ReferenceCaseSchema,
  type CatalogEntry,
  type CatalogName,
  type ReferenceCase,
  type RabiesCase,
  type TravelCase,
} from './cases/schema.ts';
export * from './travel/index.ts';
