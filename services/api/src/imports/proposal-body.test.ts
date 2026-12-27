// Tests of the proposal values, flags, record bodies and manual-entry validation of 007 [FR-136] [FR-138] [FR-139] [FR-140]
// [FR-142] (CL-16, CL-19, CL-20; R-07). Pure: no DocumentClient.
/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { describe, expect, it } from 'vitest';
import {
  effective,
  flaggedFields,
  mapRecordBody,
  mapSex,
  mapSpecies,
  passportValuesOf,
  pendingFlags,
  petValuesOf,
  validateProposal,
} from './proposal-body.ts';

const found = (value: string, over: Record<string, unknown> = {}) => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [],
  requiresAck: false,
  ...over,
});

const proposal = (
  recordType: string,
  fields: Record<string, unknown>,
  over: Record<string, unknown> = {},
) => ({
  PK: 'IMPORT#I',
  SK: `PROP#g1#${recordType}#P`,
  groupId: 'g1',
  recordType,
  fields,
  decision: 'undecided',
  acknowledged: [],
  edited: {},
  version: 1,
  ...over,
});

const CTX = { today: '2026-12-26', timeZone: 'Europe/Paris', species: 'dog' as const };

const rabies = (over: Record<string, unknown> = {}, edited: Record<string, unknown> = {}) =>
  proposal(
    'rabies_vaccination',
    {
      product: found('Rabisin'),
      batch: found('A123'),
      date: found('2026-03-01'),
      validUntil: found('2027-02-28'),
      ...over,
    },
    { edited },
  );

describe('effective values and flags (CL-19)', () => {
  it("[FR-138] the owner's edit wins over the extracted value, and an empty edit clears it", () => {
    const p = rabies({}, { batch: 'B999', product: '' });
    expect(effective(p, 'batch')).toBe('B999');
    expect(effective(p, 'product')).toBeUndefined();
    expect(effective(p, 'date')).toBe('2026-03-01');
  });

  it('[FR-138] a not_readable key field is flagged; ticking it or editing it acknowledges it', () => {
    const p = rabies({ batch: { status: 'not_readable', sources: [], requiresAck: true } });
    expect(flaggedFields(p)).toEqual(['batch']);
    expect(pendingFlags(p)).toEqual(['batch']);
    expect(pendingFlags({ ...p, acknowledged: ['batch'] })).toEqual([]);
    expect(pendingFlags({ ...p, edited: { batch: 'A123' } })).toEqual([]);
  });

  it('[FR-138] a missing key field that is absent from the proposal is flagged too (CL-19)', () => {
    const p = rabies();
    delete (p.fields as Record<string, unknown>).validUntil;
    expect(flaggedFields(p)).toContain('validUntil');
  });

  it('[R-07] an antiparasitic kind that no table recognises is flagged, and an edit to a known kind clears it', () => {
    const p = proposal('antiparasitic', {
      treatmentKind: found('spot-on'),
      product: found('Frontline'),
      date: found('2026-12-01'),
      vetName: found('Dr M'),
    });
    expect(flaggedFields(p)).toContain('treatmentKind');
    expect(pendingFlags(p)).toContain('treatmentKind');
    const fixed = { ...p, edited: { treatmentKind: 'external' } };
    expect(pendingFlags(fixed)).toEqual([]);
  });
});

describe('record bodies (CL-16)', () => {
  it('[FR-128] a rabies vaccination maps to the 005 vaccination with the fixed rabies valence and no booster', () => {
    const { body, issues } = mapRecordBody(
      rabies({ clinicName: found('Clinique du Parc') }),
      'C'.repeat(26),
    );
    expect(issues).toEqual([]);
    expect(body).toEqual({
      category: 'vaccination',
      date: '2026-03-01',
      valences: ['rabies'],
      product: 'Rabisin',
      batch: 'A123',
      validUntil: '2027-02-28',
      clinic: 'Clinique du Parc',
      vetContactId: 'C'.repeat(26),
    });
    expect(body).not.toHaveProperty('booster');
  });

  it('[FR-128] a vaccination maps its valences text through the abbreviation table; an unmapped one is empty and flagged', () => {
    const ok = proposal('vaccination', {
      valencesText: found('CHPPiL'),
      date: found('2026-03-01'),
    });
    expect((mapRecordBody(ok).body as { valences: string[] }).valences).toEqual(
      expect.arrayContaining(['distemper', 'hepatitis', 'parvovirus', 'leptospirosis']),
    );
    const bad = proposal('vaccination', { valencesText: found('ZZZ'), date: found('2026-03-01') });
    const mapped = mapRecordBody(bad);
    expect(mapped.issues).toContainEqual({ path: ['fields', 'valences'], code: 'required' });
    const fixed = mapRecordBody({ ...bad, edited: { valences: 'rabies, lepto' } });
    expect(fixed.issues).toEqual([]);
    expect((fixed.body as { valences: string[] }).valences).toEqual(['rabies', 'leptospirosis']);
  });

  it('[FR-128] an antiparasitic given by a vet or a clinic is "vet"; with none it is empty (flagged); the kind comes from the table', () => {
    const base = {
      treatmentKind: found('Vermifuge'),
      product: found('Milbemax'),
      date: found('2026-12-01'),
    };
    const withVet = mapRecordBody(
      proposal('antiparasitic', { ...base, clinicName: found('Clinique') }),
    );
    expect(withVet.body).toMatchObject({
      type: 'internal',
      administeredBy: 'vet',
      clinic: 'Clinique',
    });
    const none = mapRecordBody(proposal('antiparasitic', base));
    expect(none.issues).toContainEqual({ path: ['fields', 'administeredBy'], code: 'required' });
    const owner = mapRecordBody(
      proposal('antiparasitic', base, { edited: { administeredBy: 'owner' } }),
    );
    expect(owner.issues).toEqual([]);
    expect(owner.body).toMatchObject({ administeredBy: 'owner' });
  });

  it('[FR-128] a prescription gets its schedule and end only from recognised frequency and duration patterns', () => {
    const p = proposal('prescription', {
      medication: found('Amoxicilline'),
      dosageText: found('1 comprimé\nmatin et soir'),
      frequencyText: found('2 fois par jour'),
      durationText: found('pendant 7 jours'),
      date: found('2026-12-20'),
      prescriber: found('Dr Martin'),
    });
    expect(mapRecordBody(p).body).toMatchObject({
      category: 'medication',
      medication: 'Amoxicilline',
      dosageText: '1 comprimé\nmatin et soir',
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      start: '2026-12-20',
      end: { type: 'days', count: 7 },
      prescriber: 'Dr Martin',
    });
    const odd = proposal('prescription', {
      medication: found('Amoxicilline'),
      dosageText: found('au besoin'),
      frequencyText: found('au besoin'),
      date: found('2026-12-20'),
    });
    const issues = mapRecordBody(odd).issues;
    expect(issues).toContainEqual({ path: ['fields', 'schedule'], code: 'required' });
    expect(issues).toContainEqual({ path: ['fields', 'durationText'], code: 'required' });
  });

  it('[FR-128] a clinical examination is a completed check-up visit', () => {
    const p = proposal('clinical_examination', {
      date: found('2026-12-01'),
      vetName: found('Dr M'),
    });
    expect(mapRecordBody(p).body).toEqual({
      category: 'visit',
      status: 'completed',
      date: '2026-12-01',
      visitType: 'check_up',
      vetName: 'Dr M',
    });
  });
});

describe('manual-entry validation (CL-20)', () => {
  it('[FR-140] a valid rabies proposal has no issue', () => {
    expect(validateProposal(rabies(), CTX)).toEqual([]);
  });

  it('[FR-140] a valid-until not after the date is refused on fields.validUntil', () => {
    const issues = validateProposal(rabies({ validUntil: found('2026-02-01') }), CTX);
    expect(issues).toContainEqual({
      path: ['fields', 'validUntil'],
      code: 'valid_until_not_after_date',
    });
  });

  it('[FR-140] a missing date is required, a future vaccination date is refused with the 005 code', () => {
    const noDate = rabies();
    delete (noDate.fields as Record<string, unknown>).date;
    expect(validateProposal(noDate, CTX)).toContainEqual({
      path: ['fields', 'date'],
      code: 'required',
    });
    const future = rabies({ date: found('2027-05-01'), validUntil: found('2028-05-01') });
    expect(validateProposal(future, CTX)).toContainEqual({
      path: ['fields', 'date'],
      code: 'date_in_future',
    });
  });

  it('[R-07] an unmapped antiparasitic kind fails the validation until the owner edits it', () => {
    const p = proposal('antiparasitic', {
      treatmentKind: found('spot-on'),
      date: found('2026-12-01'),
      vetName: found('Dr M'),
    });
    expect(validateProposal(p, CTX)).toContainEqual({
      path: ['fields', 'treatmentKind'],
      code: 'unmapped_treatment_kind',
    });
    expect(validateProposal({ ...p, edited: { treatmentKind: 'external' } }, CTX)).toEqual([]);
  });

  it('[FR-140] a new pet needs a name and a species; a species that no table knows is refused', () => {
    const none = proposal('identification', { identificationNumber: found('250269800000678') });
    const issues = validateProposal(none, { ...CTX, newPet: true });
    expect(issues).toContainEqual({ path: ['fields', 'name'], code: 'required' });
    expect(issues).toContainEqual({ path: ['fields', 'species'], code: 'required' });
    const ok = proposal('identification', {
      name: found('Luna'),
      species: found('Chat'),
      identificationNumber: found('250269800000678'),
    });
    expect(validateProposal(ok, { ...CTX, newPet: true })).toEqual([]);
    const odd = proposal('identification', { name: found('Luna'), species: found('Dragon') });
    expect(validateProposal(odd, { ...CTX, newPet: true })).toContainEqual({
      path: ['fields', 'species'],
      code: 'invalid_species',
    });
  });

  it('[FR-142] an identification for an existing pet needs no name; a chip with letters is refused', () => {
    const p = proposal('identification', { identificationNumber: found('250269800000678') });
    expect(validateProposal(p, CTX)).toEqual([]);
    const bad = proposal('identification', { identificationNumber: found('ABC') });
    expect(validateProposal(bad, CTX)).toContainEqual({
      path: ['fields', 'identificationNumber'],
      code: 'invalid_format',
    });
  });

  it('[FR-140] a passport proposal needs a number', () => {
    expect(
      validateProposal(proposal('passport', { issueDate: found('2026-01-01') }), CTX),
    ).toContainEqual({
      path: ['fields', 'passportNumber'],
      code: 'required',
    });
    expect(validateProposal(proposal('passport', { passportNumber: found('FR123') }), CTX)).toEqual(
      [],
    );
  });
});

describe('pet values', () => {
  it('[FR-142] species and sex are read from FR and EN texts, the microchip type from a 15-digit number', () => {
    expect(mapSpecies('Chienne')).toBe('dog');
    expect(mapSpecies('Furet')).toBe('ferret');
    expect(mapSpecies('Dragon')).toBeUndefined();
    expect(mapSex('Femelle')).toBe('female');
    expect(mapSex('M')).toBe('male');
    const values = petValuesOf(
      proposal('identification', {
        name: found('Rex'),
        species: found('chien'),
        identificationNumber: found('250269800000678'),
        implantationDate: found('2024-05-01'),
        dateOfBirth: found('2023-01-02'),
      }),
    );
    expect(values).toMatchObject({
      name: 'Rex',
      species: 'dog',
      birthDate: '2023-01-02',
      normalisedNumber: '250269800000678',
      identification: { type: 'microchip', number: '250269800000678', date: '2024-05-01' },
    });
  });

  it('[FR-142] passport values keep the country in upper case', () => {
    expect(
      passportValuesOf(
        proposal('passport', { passportNumber: found('FR1'), country: found('fr') }),
      ),
    ).toEqual({ number: 'FR1', country: 'FR' });
  });
});
