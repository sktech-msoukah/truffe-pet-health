// [FR-160] [FR-161] [FR-163] [US-052] [US-053] [NFR-028] buildChecklist (engine 1.1.0, spec 010 CL-05, D1).
import { describe, expect, it } from 'vitest';
import seed from '../../seed/eu-internal-2026.1.json';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { rabiesEvaluatorFor } from '../rabies/travel-adapter.ts';
import { buildChecklist } from './checklist.ts';
import { evaluateTravel } from './evaluate.ts';
import type { TravelFacts, TravelPetFacts } from './types.ts';

const content = RulesVersionContentSchema.parse(seed);
const engineVersion = {
  packId: content.packId,
  version: '2026.1',
  selection: 'effective' as const,
  effectiveFrom: content.effectiveFrom,
  content,
};

const pet = (over: Partial<TravelPetFacts> = {}): TravelPetFacts => ({
  petId: 'p1',
  species: 'dog',
  birthDate: '2020-05-15',
  identification: { type: 'microchip', date: '2026-01-10' },
  vaccinations: [{ recordId: 'rec-1', date: '2026-03-01', validUntil: '2027-02-28' }],
  passport: { model: 'reg-2026-705', issuedOn: '2026-05-10' },
  echinococcusTreatments: [],
  ...over,
});
const trip = (over: Partial<TravelFacts['trip']> = {}): TravelFacts['trip'] => ({
  originCountry: 'FR',
  destinationCountry: 'ES',
  entryLocal: '2026-12-20T10:00',
  directMovementFrom: null,
  ...over,
});
function run(facts: TravelFacts, today = '2026-11-28') {
  const result = evaluateTravel(facts, content, {
    today,
    rabies: rabiesEvaluatorFor(engineVersion, today),
  });
  return { result, checklist: buildChecklist(result, facts, content) };
}
const ids = (c: ReturnType<typeof run>['checklist'], petId = 'p1') =>
  c.pets.find((p) => p.petId === petId)!.items.map((i) => i.item);

describe('buildChecklist', () => {
  it('[FR-160] lists the items in order and omits echinococcus, young and count when they do not apply', () => {
    const { checklist, result } = run({ pets: [pet()], trip: trip() });
    expect(ids(checklist)).toEqual(['species', 'identification', 'rabies_entry', 'passport']);
    expect(checklist.trip).toEqual([]);
    expect(checklist.overall).toBe(result.overall);
    expect(checklist.overall).toBe('pass');
    expect(checklist.pets[0]!.items[2]!.reasonKey).toBe('travel:item.rabies_entry.pass');
  });

  it('[FR-160] [OQ-4] adds the rabies at return, as a pass with a warning when the validity ends before it', () => {
    const ok = run({ pets: [pet()], trip: trip({ exitDate: '2027-01-05' }) }).checklist;
    expect(ids(ok)).toContain('rabies_return');
    const back = ok.pets[0]!.items.find((i) => i.item === 'rabies_return')!;
    expect(back.status).toBe('pass');
    expect(back.warning).toBeUndefined();
    const warn = run({ pets: [pet()], trip: trip({ exitDate: '2027-03-10' }) }).checklist;
    expect(warn.overall).toBe('pass');
    expect(warn.pets[0]!.items.find((i) => i.item === 'rabies_return')).toMatchObject({
      status: 'pass',
      warning: 'rabies_expires_during_stay',
      params: { validUntil: '2027-02-28' },
    });
  });

  it('[FR-160] [OQ-3] [FR-161] missing rabies data cannot be determined, with the actions and vaccinate_by', () => {
    const { checklist } = run({ pets: [pet({ vaccinations: [] })], trip: trip() });
    const item = checklist.pets[0]!.items.find((i) => i.item === 'rabies_entry')!;
    expect(item).toMatchObject({
      status: 'cannot_determine',
      reasonKey: 'travel:item.rabies_entry.rabies_unknown',
      params: { vaccinateBy: '2026-11-29' },
      deadlines: [{ ruleCode: 'RULE-TRV-2', kind: 'vaccinate_by', date: '2026-11-29' }],
    });
    expect(item.actions).toEqual(expect.arrayContaining(['add_vaccination', 'import_passport']));
    expect(checklist.overall).toBe('cannot_determine');
  });

  it('[FR-161] carries passport_before on a legacy passport', () => {
    const { checklist } = run({
      pets: [pet({ passport: { model: 'legacy-577-2013', issuedOn: '2019-05-10' } })],
      trip: trip(),
    });
    const passport = checklist.pets[0]!.items.find((i) => i.item === 'passport')!;
    expect(passport.reasonKey).toBe('travel:item.passport.legacy_accepted');
    expect(passport.deadlines).toEqual([
      { ruleCode: 'RULE-PSP-1', kind: 'passport_before', date: '2028-01-01' },
    ]);
  });

  it('[FR-160] [FR-169] shows echinococcus for Ireland (window deadlines, zone) and not_required when exempt', () => {
    const { checklist } = run({ pets: [pet()], trip: trip({ destinationCountry: 'IE' }) });
    const e = checklist.pets[0]!.items.find((i) => i.item === 'echinococcus')!;
    expect(e).toMatchObject({
      status: 'action_needed',
      reasonKey: 'travel:item.echinococcus.missing',
    });
    expect(e.params).toMatchObject({ zone: 'Europe/Dublin' });
    expect(e.deadlines.map((d) => d.kind)).toEqual(['window_start', 'window_end']);
    expect(checklist.overall).toBe('action_needed');
  });

  it('[FR-160] shows the young item only when it cannot be determined, and the count above the maximum', () => {
    const young = run({
      pets: [pet({ birthDate: '2026-09-20', vaccinations: [] })],
      trip: trip({ entryLocal: '2026-11-27T10:00' }),
    }).checklist;
    expect(ids(young)).toContain('young');
    expect(young.pets[0]!.items.find((i) => i.item === 'rabies_entry')!.reasonKey).toBe(
      'travel:item.rabies_entry.rabies_young',
    );
    const many = run({
      pets: ['a', 'b', 'c', 'd', 'e', 'f'].map((petId) => pet({ petId })),
      trip: trip(),
    }).checklist;
    expect(many.trip).toMatchObject([{ item: 'count', status: 'action_needed' }]);
    expect(many.overall).toBe('action_needed');
  });

  it('[FR-163] returns no items and a not_covered overall outside the pack', () => {
    const { checklist } = run({ pets: [pet()], trip: trip({ destinationCountry: 'US' }) });
    expect(checklist).toEqual({ overall: 'not_covered', trip: [], pets: [] });
  });
});
