import { describe, expect, it } from 'vitest';
import seed from '../../seed/eu-internal-2026.1.json';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { evaluateTravel, generalConditionsItem, worstStatus } from './evaluate.ts';
import { echinococcusItem } from './echinococcus.ts';
import { entryDateTime } from './time.ts';
import { rabiesEvaluatorFor } from '../rabies/travel-adapter.ts';
import type { TravelFacts, TravelPetFacts } from './types.ts';

const version = RulesVersionContentSchema.parse(seed);
const ech = version.rules['RULE-ECH-1'].params;
const engineVersion = {
  packId: version.packId,
  version: '2026.1',
  selection: 'effective' as const,
  effectiveFrom: version.effectiveFrom,
  content: version,
};

const pet = (over: Partial<TravelPetFacts> = {}): TravelPetFacts => ({
  petId: 'p1',
  species: 'dog',
  birthDate: '2025-10-01',
  identification: { type: 'microchip', date: '2026-01-10' },
  vaccinations: [{ recordId: 'rec-1', date: '2026-03-01', validUntil: '2027-02-28' }],
  passport: { model: 'reg-2026-705', issuedOn: '2026-05-10' },
  echinococcusTreatments: [],
  ...over,
});
const trip = (over: Partial<TravelFacts['trip']> = {}): TravelFacts['trip'] => ({
  originCountry: 'FR',
  destinationCountry: 'IE',
  entryLocal: '2026-12-20T10:00',
  directMovementFrom: null,
  ...over,
});
const run = (pets: TravelPetFacts[], t = trip(), today = t.entryLocal.slice(0, 10)) =>
  evaluateTravel({ pets, trip: t }, version, {
    today,
    rabies: rabiesEvaluatorFor(engineVersion, today),
  });

describe('travel kinds [FR-169] [NFR-028]', () => {
  it('[FR-169] ranks fail > cannot_determine > action_needed > pass and ignores not_required', () => {
    expect(worstStatus(['pass', 'not_required', 'not_applicable'])).toBe('pass');
    expect(worstStatus(['pass', 'action_needed', 'cannot_determine'])).toBe('cannot_determine');
    expect(worstStatus(['action_needed', 'fail', 'cannot_determine'])).toBe('fail');
    expect(worstStatus([])).toBe('pass');
  });

  it('[FR-169] RULE-ECH-1 windows use real elapsed hours across the Dublin spring change', () => {
    // 2027-03-28 01:00Z is the DST change: 09:00 on 03-29 is 08:00Z, and 120 real hours before is 03-24 08:00Z.
    const entry = entryDateTime('2027-03-29T09:00', 'Europe/Dublin');
    const mk = (at: string) =>
      echinococcusItem(
        pet({ echinococcusTreatments: [{ administeredAt: at, byVet: true }] }),
        { destinationCountry: 'IE', directMovementFrom: null },
        entry,
        '2027-03-29',
        ech,
      );
    expect(mk('2027-03-24T07:59:00Z').status).toBe('fail');
    expect(mk('2027-03-24T08:00:00Z').status).toBe('pass');
    expect(mk('2027-03-28T08:00:00Z').status).toBe('pass');
    expect(mk('2027-03-28T08:01:00Z').status).toBe('fail');
    expect(mk('2027-03-24T08:00:00Z').deadlines.map((d) => ('at' in d ? d.at : d.date))).toEqual([
      '2027-03-24T08:00:00Z',
      '2027-03-28T08:00:00Z',
    ]);
  });

  it('[FR-169] RULE-ECH-1 handles the autumn change (25 real hours in the day)', () => {
    // Dublin 2026-10-25: clocks go back at 01:00Z. Entry 12:00 GMT = 12:00Z, 24 real hours before = 10-24 12:00Z.
    const entry = entryDateTime('2026-10-25T12:00', 'Europe/Dublin');
    const r = echinococcusItem(
      pet({ echinococcusTreatments: [{ administeredAt: '2026-10-24T12:00:00Z', byVet: true }] }),
      { destinationCountry: 'IE', directMovementFrom: null },
      entry,
      '2026-10-25',
      ech,
    );
    expect(r.status).toBe('pass');
    expect(r.params.hoursBefore).toBe(24);
  });

  it('[FR-169] RULE-ECH-1 a missed window is a failure, a future one an action; a vet treatment wins over an owner one', () => {
    const old = [{ administeredAt: '2026-06-01T10:00:00Z', byVet: true }];
    expect(run([pet({ echinococcusTreatments: old })]).pets[0]?.items[2]?.status).toBe('fail');
    expect(
      run([pet({ echinococcusTreatments: old })], trip(), '2026-12-10').pets[0]?.items[2]?.status,
    ).toBe('action_needed');
    const both = [
      { administeredAt: '2026-12-18T10:00:00Z', byVet: false },
      { administeredAt: '2026-12-17T10:00:00Z', byVet: true },
    ];
    expect(run([pet({ echinococcusTreatments: both })]).pets[0]?.items[2]?.status).toBe('pass');
  });

  it('[FR-169] RULE-ECH-1 ignores a treatment after the entry and does not apply to other territories', () => {
    const later = [{ administeredAt: '2026-12-21T10:00:00Z', byVet: true }];
    expect(run([pet({ echinococcusTreatments: later })]).pets[0]?.items[2]?.explanationKey).toBe(
      'rules:check.RULE-ECH-1.missing',
    );
    expect(run([pet()], trip({ destinationCountry: 'ES' })).pets[0]?.items[2]?.status).toBe(
      'not_applicable',
    );
  });

  it('[FR-169] RULE-PSP-1 covers a missing passport, a legacy passport without date and the 2028-01-01 limit', () => {
    const psp = (p: TravelPetFacts['passport'], entry: string) =>
      run([pet({ passport: p })], trip({ destinationCountry: 'ES', entryLocal: entry })).pets[0]
        ?.items[1];
    expect(psp(null, '2026-11-28T10:00')?.status).toBe('action_needed');
    expect(psp({ model: 'legacy-577-2013' }, '2026-11-28T10:00')?.status).toBe('cannot_determine');
    expect(
      psp({ model: 'legacy-577-2013', issuedOn: '2026-05-01' }, '2026-11-28T10:00')?.status,
    ).toBe('cannot_determine');
    expect(
      psp({ model: 'legacy-577-2013', issuedOn: '2025-06-01' }, '2027-12-31T23:59')?.status,
    ).toBe('pass');
    expect(
      psp({ model: 'legacy-577-2013', issuedOn: '2025-06-01' }, '2028-01-01T00:00')?.status,
    ).toBe('fail');
    expect(psp({ model: 'older-unknown' }, '2026-11-28T10:00')?.status).toBe('cannot_determine');
  });

  it('[FR-169] RULE-TRV-2 combines identification, rabies and passport', () => {
    const base = { identification: 'pass', status: 'valid' } as const;
    const pp = { model: 'reg-2026-705' } as const;
    expect(generalConditionsItem(base, pp, false).status).toBe('pass');
    expect(generalConditionsItem({ ...base, status: 'expired' }, pp, false).status).toBe('fail');
    expect(generalConditionsItem({ ...base, status: 'not_yet_valid' }, pp, true).status).toBe(
      'cannot_determine',
    );
    // [OQ-3] engine 1.1.0: missing rabies data is "cannot determine" (was action needed in 1.0.0).
    expect(generalConditionsItem({ ...base, status: 'unknown' }, pp, false).status).toBe(
      'cannot_determine',
    );
    expect(generalConditionsItem({ ...base, identification: 'fail' }, pp, false).status).toBe(
      'fail',
    );
    expect(generalConditionsItem({ ...base, identification: 'to_verify' }, pp, false).status).toBe(
      'cannot_determine',
    );
    expect(generalConditionsItem({ ...base, identification: 'unknown' }, pp, false).status).toBe(
      'cannot_determine', // CL-05: missing identification
    );
    expect(generalConditionsItem(base, null, false).explanationKey).toBe(
      'rules:check.RULE-TRV-2.passport_missing',
    );
  });

  it('[FR-169] RULE-TRV-1 sends an unknown origin or a species outside the pack to not_covered', () => {
    expect(run([pet()], trip({ originCountry: 'US' })).overall).toBe('not_covered');
    expect(run([pet({ species: 'rabbit' as never })]).overall).toBe('not_covered');
  });

  it('[FR-169] RULE-YNG-1 reads an approximate birth month cautiously and a pet within the wait', () => {
    const young = run(
      [pet({ birthDate: { month: '2026-09', approximate: true }, vaccinations: [] })],
      trip({ destinationCountry: 'ES', entryLocal: '2026-11-27T10:00' }),
    );
    expect(young.pets[0]?.items[3]?.status).toBe('cannot_determine');
    const wait = run(
      [pet({ vaccinations: [{ recordId: 'r', date: '2026-11-20', validUntil: '2027-11-19' }] })],
      trip({ destinationCountry: 'ES', entryLocal: '2026-11-27T10:00' }),
    );
    expect(wait.pets[0]?.items[3]?.explanationKey).toBe('rules:check.RULE-YNG-1.within_wait');
    const noBirth = run(
      [pet({ birthDate: null, vaccinations: [] })],
      trip({ destinationCountry: 'ES' }),
    );
    expect(noBirth.pets[0]?.items[3]?.status).toBe('not_applicable');
  });
});
