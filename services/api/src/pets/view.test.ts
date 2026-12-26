// Tests of the pet views [US-021] [US-022] [FR-049] [FR-050] [FR-051] [FR-054].
import { describe, expect, it } from 'vitest';
import { petMeta, PET_ID } from './test-helpers.ts';
import {
  comparePets,
  identificationWarnings,
  toDetail,
  toIdentification,
  toSummary,
} from './view.ts';

const ident = (over: Record<string, unknown> = {}) => ({
  type: 'microchip',
  number: '250 269 812 345 678',
  normalisedNumber: '250269812345678',
  version: 1,
  updatedAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('view', () => {
  it('[FR-051] shows the French category only for a dog of a French owner', () => {
    const fr = toDetail({ meta: petMeta(), homeCountry: 'FR', today: '2026-12-23' });
    const be = toDetail({ meta: petMeta(), homeCountry: 'BE', today: '2026-12-23' });
    expect(fr.pet.frenchCategory).toBe('cat2');
    expect(fr.derived.frenchCategoryApplicable).toBe(true);
    expect(be.pet.frenchCategory).toBeUndefined();
    expect(be.derived.frenchCategoryApplicable).toBe(false);
  });

  it('[FR-054] flags a non-active pet as read-only', () => {
    const d = toDetail({
      meta: petMeta({ status: 'rehomed' }),
      homeCountry: 'FR',
      today: '2026-12-23',
    });
    expect(d.derived.readOnly).toBe(true);
    expect(toSummary(petMeta({ status: 'rehomed' }), undefined).status).toBe('rehomed');
  });

  it('[FR-048] maps an approximate birth month', () => {
    const d = toDetail({
      meta: petMeta({ birthDate: '2022-05', birthDateApproximate: true }),
      homeCountry: 'FR',
      today: '2026-12-23',
    });
    expect(d.pet.birthDate).toEqual({ month: '2022-05', approximate: true });
  });

  it('[FR-050] derives the passport model with today in the owner zone', () => {
    const passport = {
      SK: 'PASSPORT#01JFA0M2C4E6G8J0K2M4N6P8Q0',
      number: 'FR-1',
      issueDate: '2019-05-10',
      version: 1,
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    const before = toDetail({ meta: petMeta(), passport, homeCountry: 'FR', today: '2027-12-31' });
    const after = toDetail({ meta: petMeta(), passport, homeCountry: 'FR', today: '2028-01-01' });
    expect(before.derived.passport).toMatchObject({
      model: 'legacy-577-2013',
      acceptance: 'accepted_transitional',
    });
    expect(after.derived.passport).toMatchObject({ acceptance: 'transition_ended' });
  });

  it('[FR-049] warns for a non-ISO microchip, a recent tattoo and duplicates', () => {
    expect(identificationWarnings(toIdentification(ident({ number: '98100012345' })), [])).toEqual([
      { code: 'identification_not_iso' },
    ]);
    expect(
      identificationWarnings(toIdentification(ident({ number: '250269812345678' })), []),
    ).toEqual([]);
    expect(
      identificationWarnings(toIdentification(ident({ type: 'tattoo', date: '2012-02-10' })), []),
    ).toEqual([{ code: 'tattoo_not_eu_accepted' }]);
    expect(
      identificationWarnings(toIdentification(ident()), [{ petId: PET_ID, name: 'Rex' }]),
    ).toEqual([{ code: 'identification_duplicate', pets: [{ petId: PET_ID, name: 'Rex' }] }]);
  });

  it('[US-020] sorts by NFC lower-case name then id', () => {
    const list = [petMeta({ name: 'Zoé' }), petMeta({ name: 'anouk' }), petMeta({ name: 'Bob' })];
    expect(list.sort(comparePets).map((m) => m.name)).toEqual(['anouk', 'Bob', 'Zoé']);
  });
});

describe('primary vet (006, FR-176)', () => {
  it('[FR-176] exposes primaryVetContactId, and treats a dangling one as none', () => {
    const meta = petMeta({ primaryVetContactId: '01JDX5K8Q2N3V4W5X6Y7Z8A9CC' });
    const shown = toDetail({ meta, homeCountry: 'FR', today: '2026-12-23' });
    expect(shown.pet.primaryVetContactId).toBe('01JDX5K8Q2N3V4W5X6Y7Z8A9CC');
    const dangling = toDetail({
      meta,
      homeCountry: 'FR',
      today: '2026-12-23',
      primaryVetDangling: true,
    });
    expect(dangling.pet).not.toHaveProperty('primaryVetContactId');
    expect(
      toDetail({ meta: petMeta(), homeCountry: 'FR', today: '2026-12-23' }).pet,
    ).not.toHaveProperty('primaryVetContactId');
  });
});
