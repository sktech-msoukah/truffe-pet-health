// Types of the travel rule kinds (spec 009 CL-01, T015) [FR-169] [NFR-028]. Consumed by feature 010.
// Facts are the shapes of the reference cases (`cases/schema.ts`); T014 owns `../types.ts`, so nothing here edits it.
import type { RuleCode, RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import type { CheckParams } from '../types.ts';
import type {
  RabiesFacts,
  RabiesStatusValue,
  TravelItemStatusValue,
  TravelOverallValue,
  TravelPetFacts,
  Trip,
} from '../cases/schema.ts';

export type { TravelItemStatusValue, TravelOverallValue, TravelPetFacts, Trip };

export type TravelItemStatus = TravelItemStatusValue;
export type TravelOverall = TravelOverallValue;

export interface TravelDeadline {
  ruleCode: RuleCode;
  kind: 'window_start' | 'window_end';
  /** Real instant, UTC, ISO 8601 `...Z` (elapsed hours, never wall-clock hours). */
  at: string;
}

/** One rule outcome. `explanationKey` is an i18n key (`rules:check.<ruleCode>.<reason>`), never a sentence. */
export interface TravelItem {
  ruleCode: RuleCode;
  status: TravelItemStatus;
  explanationKey: string;
  params: CheckParams;
  deadlines: TravelDeadline[];
}

/** What the travel kinds need from the rabies evaluator of T014 (status on the entry date and the RULE-ID-1 verdict). */
export interface TravelRabiesSummary {
  status: RabiesStatusValue;
  /** `YYYY-MM-DD`. */
  validFrom?: string | undefined;
  validUntil?: string | undefined;
  /** Verdict of RULE-ID-1 for the pet. */
  identification: 'pass' | 'fail' | 'to_verify' | 'unknown' | 'not_applicable';
}

/** Rabies status of one pet on `date` (the local entry date). Injected: wraps T014's `evaluateRabies`. */
export type RabiesEvaluator = (
  facts: Pick<RabiesFacts, 'species' | 'birthDate' | 'identification' | 'vaccinations'>,
  date: string,
) => TravelRabiesSummary;

export interface TravelContext {
  /** Today in Europe/Paris, `YYYY-MM-DD` (default of the runner: the date of `trip.entryLocal`). */
  today: string;
  rabies: RabiesEvaluator;
}

export interface TravelFacts {
  pets: TravelPetFacts[];
  trip: Trip;
}

export interface TravelPetResult {
  petId: string;
  rabies: TravelRabiesSummary;
  items: TravelItem[];
  /** Information keys, e.g. `rabies_expires_during_stay`. */
  notes: string[];
}

export interface TravelNationalNote {
  noteId: string;
  destination: string;
  text: { fr: string; en: string };
  legalBasis: { fr: string; en: string };
}

export interface TravelResult {
  overall: TravelOverall;
  /** RULE-TRV-1 and RULE-NB-1. */
  tripItems: TravelItem[];
  pets: TravelPetResult[];
  /** RULE-NAT-x: information for the destination, not evaluated. */
  nationalNotes: TravelNationalNote[];
  /** Scheduled entry as a real instant (UTC) and its local date in the destination zone. */
  entry: { at: string; localDate: string; zone: string } | null;
}

export type TravelRules = RulesVersionContent['rules'];
