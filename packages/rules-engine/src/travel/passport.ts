// RULE-PSP-1 passport model [FR-169]. Legacy 577/2013 passports issued before `transitionDate` are accepted for
// entries before `legacyAcceptedUntil` (exclusive); 2026/705 passports are accepted.
import type { RuleParamsByCode } from '@truffe-pet-health/shared/rules/version';
import { item } from './scope.ts';
import type { TravelItem, TravelPetFacts } from './types.ts';

export function passportItem(
  passport: TravelPetFacts['passport'],
  entryDate: string,
  params: RuleParamsByCode['RULE-PSP-1'],
): TravelItem {
  if (passport === null) return item('RULE-PSP-1', 'action_needed', 'missing');
  const p = {
    legacyAcceptedUntil: params.legacyAcceptedUntil,
    ...(passport.issuedOn ? { issuedOn: passport.issuedOn } : {}),
  };
  if (passport.model === 'reg-2026-705') return item('RULE-PSP-1', 'pass', 'pass', p);
  if (passport.model === 'legacy-577-2013') {
    // FR-161: the date before which a new passport is needed.
    const deadlines: TravelItem['deadlines'] = [
      { ruleCode: 'RULE-PSP-1', kind: 'passport_before', date: params.legacyAcceptedUntil },
    ];
    if (passport.issuedOn === undefined || passport.issuedOn >= params.transitionDate) {
      return item('RULE-PSP-1', 'cannot_determine', 'legacy_issue_date', p, deadlines);
    }
    return entryDate < params.legacyAcceptedUntil
      ? item('RULE-PSP-1', 'pass', 'legacy_accepted', p, deadlines)
      : item('RULE-PSP-1', 'fail', 'legacy_expired', p, deadlines);
  }
  return item('RULE-PSP-1', 'cannot_determine', 'unknown_model', p);
}
