// buildChecklist: the FR-160 checklist, the overall status and the FR-161 deadlines of a travel result (spec 010
// CL-05, D1; engine 1.1.0) [FR-160] [FR-161] [FR-163] [NFR-028]. Pure: the API maps it, the web never re-derives it.
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import {
  identificationPart,
  needsVaccinateBy,
  rabiesEntryPart,
  vaccinateByDate,
  worstStatus,
} from './evaluate.ts';
import type {
  ChecklistItem,
  ChecklistPetItemId,
  ChecklistTripItemId,
  TravelChecklist,
  TravelFacts,
  TravelItem,
  TravelItemStatus,
  TravelOverall,
  TravelPetResult,
  TravelResult,
} from './types.ts';

/** `travel:item.<item>.<reason>` (i18n namespace `travel`). */
export const checklistReasonKey = (item: string, reason: string): string =>
  `travel:item.${item}.${reason}`;

const reasonOf = (i: TravelItem): string =>
  i.explanationKey.slice(i.explanationKey.lastIndexOf('.') + 1);

function make<I extends string>(
  item: I,
  ruleCode: TravelItem['ruleCode'],
  status: TravelItemStatus,
  reason: string,
  extra: Partial<Pick<ChecklistItem, 'params' | 'deadlines' | 'actions' | 'warning'>> = {},
): ChecklistItem<I> {
  return {
    item,
    ruleCode,
    status,
    reasonKey: checklistReasonKey(item, reason),
    params: extra.params ?? {},
    deadlines: extra.deadlines ?? [],
    actions: extra.actions ?? [],
    ...(extra.warning !== undefined ? { warning: extra.warning } : {}),
  };
}

/** CR-10: a record without valid-until offers `enter_valid_until` first. */
function orderActions(actions: ChecklistItem['actions'], reason: string): ChecklistItem['actions'] {
  return reason === 'rabies_valid_until_missing'
    ? [...actions].sort(
        (a, b) => Number(b === 'enter_valid_until') - Number(a === 'enter_valid_until'),
      )
    : actions;
}

function petItems(
  pet: TravelPetResult,
  facts: TravelFacts,
  entry: NonNullable<TravelResult['entry']>,
  waitingDays: number,
): ChecklistItem<ChecklistPetItemId>[] {
  const rule = (code: TravelItem['ruleCode']) => pet.items.find((i) => i.ruleCode === code)!;
  const trv2 = rule('RULE-TRV-2');
  const psp = rule('RULE-PSP-1');
  const ech = rule('RULE-ECH-1');
  const yng = rule('RULE-YNG-1');
  const rabies = pet.rabies;
  const youngApplies = yng.status === 'cannot_determine';
  const items: ChecklistItem<ChecklistPetItemId>[] = [];

  items.push(make('species', 'RULE-TRV-1', 'pass', 'pass'));

  const ident = identificationPart(rabies.identification);
  items.push(make('identification', 'RULE-TRV-2', ident.status, ident.reason));

  const entryPart = rabiesEntryPart(rabies, youngApplies);
  const withDeadline = needsVaccinateBy(rabies.status, youngApplies);
  items.push(
    make('rabies_entry', 'RULE-TRV-2', entryPart.status, entryPart.reason, {
      params: {
        ...(rabies.validFrom ? { validFrom: rabies.validFrom } : {}),
        ...(rabies.validUntil ? { validUntil: rabies.validUntil } : {}),
        ...(withDeadline ? { vaccinateBy: vaccinateByDate(entry.localDate, waitingDays) } : {}),
      },
      deadlines: trv2.deadlines,
      actions:
        rabies.status === 'unknown' ? orderActions(rabies.actions ?? [], entryPart.reason) : [],
    }),
  );

  // Rabies at the return: only with a return date and a rabies status valid on the entry date (OQ-4).
  const exitDate = facts.trip.exitDate;
  if (exitDate && rabies.status === 'valid') {
    const expires = pet.notes.includes('rabies_expires_during_stay');
    items.push(
      make('rabies_return', 'RULE-TRV-2', 'pass', 'pass', {
        ...(expires
          ? {
              warning: 'rabies_expires_during_stay',
              params: { validUntil: rabies.validUntil ?? '' },
            }
          : {}),
      }),
    );
  }

  // Passport: presence (RULE-TRV-2) and model (RULE-PSP-1) are both carried by the RULE-PSP-1 item.
  items.push(
    make('passport', 'RULE-PSP-1', psp.status, reasonOf(psp), {
      params: psp.params,
      deadlines: psp.deadlines,
    }),
  );

  if (ech.status !== 'not_applicable') {
    items.push(
      make('echinococcus', 'RULE-ECH-1', ech.status, reasonOf(ech), {
        params: { ...ech.params, zone: entry.zone },
        deadlines: ech.deadlines,
      }),
    );
  }

  if (youngApplies) {
    items.push(make('young', 'RULE-YNG-1', yng.status, reasonOf(yng), { params: yng.params }));
  }
  return items;
}

export function buildChecklist(
  result: TravelResult,
  facts: TravelFacts,
  version: RulesVersionContent,
): TravelChecklist {
  if (result.overall === 'not_covered' || result.entry === null) {
    return { overall: 'not_covered', trip: [], pets: [] };
  }
  const { entry } = result;
  const waitingDays = version.rules['RULE-RAB-3'].params.waitingDays;
  const count = result.tripItems.find((i) => i.ruleCode === 'RULE-NB-1');
  const trip: ChecklistItem<ChecklistTripItemId>[] =
    count?.status === 'action_needed'
      ? [make('count', 'RULE-NB-1', 'action_needed', reasonOf(count), { params: count.params })]
      : [];
  const pets = result.pets.map((p) => ({
    petId: p.petId,
    items: petItems(p, facts, entry, waitingDays),
  }));
  const overall = worstStatus([
    ...trip.map((i) => i.status),
    ...pets.flatMap((p) => p.items.map((i) => i.status)),
  ]) as TravelOverall;
  return { overall, trip, pets };
}
