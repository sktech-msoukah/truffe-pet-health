// Types of the travel rule kinds (spec 009 CL-01, T015) [FR-169] [NFR-028]. Consumed by feature 010.
// Facts are the shapes of the reference cases (`cases/schema.ts`); T014 owns `../types.ts`, so nothing here edits it.
import type { RuleCode, RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import type { CheckParams, RabiesAction } from '../types.ts';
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

export type TravelDeadline =
  | {
      ruleCode: RuleCode;
      kind: 'window_start' | 'window_end';
      /** Real instant, UTC, ISO 8601 `...Z` (elapsed hours, never wall-clock hours). */
      at: string;
    }
  | {
      ruleCode: RuleCode;
      /** FR-161 (engine 1.1.0): `vaccinate_by` = entry date - waiting days; `passport_before` = RULE-PSP-1 cut-off. */
      kind: 'vaccinate_by' | 'passport_before';
      /** Local date `YYYY-MM-DD`. */
      date: string;
    };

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
  /** Actions of the rabies result (`add_vaccination`, `import_passport`, ...), offered with the checklist item. */
  actions?: RabiesAction[] | undefined;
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

/** Items of the FR-160 checklist (CL-05), in display order. */
export type ChecklistPetItemId =
  | 'species'
  | 'identification'
  | 'rabies_entry'
  | 'rabies_return'
  | 'passport'
  | 'echinococcus'
  | 'young';
export type ChecklistTripItemId = 'count';

export interface ChecklistItem<I extends string = string> {
  item: I;
  ruleCode: RuleCode;
  status: TravelItemStatus;
  /** i18n key of the item sentence: `travel:item.<item>.<reason>`. */
  reasonKey: string;
  params: CheckParams;
  deadlines: TravelDeadline[];
  actions: RabiesAction[];
  /** Information key shown with the item, e.g. `rabies_expires_during_stay` (OQ-4). */
  warning?: string | undefined;
}

export interface PetChecklist {
  petId: string;
  items: ChecklistItem<ChecklistPetItemId>[];
}

export interface TravelChecklist {
  /** Worst shown item wins (`not_required` ignored); `not_covered` carries no items. */
  overall: TravelOverall;
  trip: ChecklistItem<ChecklistTripItemId>[];
  pets: PetChecklist[];
}
