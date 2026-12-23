// Passport model and acceptance (CL-07) [FR-050]. Pure functions on the provisional A-05 parameters (D13).
import { PETS_RULE_PARAMS } from './rule-params.ts';

export type PassportModel = 'legacy-577-2013' | 'reg-2026-705' | 'older-unknown' | 'unknown';
export type PassportAcceptance =
  'accepted' | 'accepted_transitional' | 'transition_ended' | 'undetermined';

export interface PassportLike {
  issueDate?: string | null | undefined;
  modelOverride?: 'older-unknown' | null | undefined;
}

export interface PassportStatusValue {
  model: PassportModel;
  modelDerived: boolean;
  acceptance: PassportAcceptance;
  until?: string;
  provisional: boolean;
}

/** Model derived from the issue date alone (no override). */
export function deriveModel(issueDate: string | null | undefined): PassportModel {
  if (issueDate === null || issueDate === undefined || issueDate === '') return 'unknown';
  return issueDate < PETS_RULE_PARAMS.passportTransitionDate ? 'legacy-577-2013' : 'reg-2026-705';
}

/** Model and acceptance computed at read time, never stored. `today` is a local date 'YYYY-MM-DD'. */
export function passportStatus(passport: PassportLike, today: string): PassportStatusValue {
  const overridden = passport.modelOverride === 'older-unknown';
  const model: PassportModel = overridden ? 'older-unknown' : deriveModel(passport.issueDate);
  const base = { model, modelDerived: !overridden, provisional: PETS_RULE_PARAMS.provisional };
  switch (model) {
    case 'reg-2026-705':
      return { ...base, acceptance: 'accepted' };
    case 'legacy-577-2013': {
      const until = PETS_RULE_PARAMS.legacyPassportAcceptedUntil;
      return today < until
        ? { ...base, acceptance: 'accepted_transitional', until }
        : { ...base, acceptance: 'transition_ended', until };
    }
    default:
      return { ...base, acceptance: 'undetermined' };
  }
}
