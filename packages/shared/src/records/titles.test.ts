import { describe, expect, it } from 'vitest';
import { recordSubtitle, recordTitle } from './titles.ts';

describe('[FR-080] timeline titles (CL-12)', () => {
  it('[FR-062] vaccination title is the product, else the valences', () => {
    expect(
      recordTitle({ category: 'vaccination', product: 'Nobivac', valences: ['rabies'] }),
    ).toEqual({
      key: 'records.title.vaccination.product',
      params: { product: 'Nobivac' },
    });
    expect(recordTitle({ category: 'vaccination', valences: ['rabies', 'distemper'] })).toEqual({
      key: 'records.title.vaccination.valences',
      params: { valences: 'rabies,distemper' },
    });
  });
  it('[FR-067] antiparasitic title carries type and product', () => {
    expect(
      recordTitle({
        category: 'antiparasitic',
        product: 'Frontline',
        antiparasiticType: 'external',
      }),
    ).toEqual({
      key: 'records.title.antiparasitic.product',
      params: { product: 'Frontline', type: 'external' },
    });
    expect(recordTitle({ category: 'antiparasitic', antiparasiticType: 'internal' }).key).toBe(
      'records.title.antiparasitic.type',
    );
  });
  it('[FR-070] medication title is the medication', () => {
    expect(recordTitle({ category: 'medication', medication: 'Amoxicilline' })).toEqual({
      key: 'records.title.medication',
      params: { medication: 'Amoxicilline' },
    });
  });
  it('[FR-075] visit title is type and reason', () => {
    expect(recordTitle({ category: 'visit', visitType: 'check_up', reason: 'Bilan' })).toEqual({
      key: 'records.title.visit.reason',
      params: { visitType: 'check_up', reason: 'Bilan' },
    });
    expect(recordTitle({ category: 'visit', visitType: 'dental' }).key).toBe(
      'records.title.visit.type',
    );
  });
  it('[FR-078] condition title is the name', () => {
    expect(
      recordTitle({ category: 'condition', name: 'Poulet', conditionType: 'allergy' }).params,
    ).toEqual({
      name: 'Poulet',
      conditionType: 'allergy',
    });
  });
  it('[FR-080] subtitles', () => {
    expect(
      recordSubtitle({ category: 'vaccination', product: 'N', valences: ['rabies'] })?.key,
    ).toBe('records.subtitle.valences');
    expect(recordSubtitle({ category: 'visit', vetName: 'Dr M', clinic: 'C' })?.key).toBe(
      'records.subtitle.vetClinic',
    );
    expect(recordSubtitle({ category: 'visit', vetName: 'Dr M' })?.key).toBe(
      'records.subtitle.vet',
    );
    expect(recordSubtitle({ category: 'visit', clinic: 'C' })?.key).toBe('records.subtitle.clinic');
    expect(recordSubtitle({ category: 'visit' })).toBeUndefined();
    expect(recordSubtitle({ category: 'medication', medication: 'A' })).toBeUndefined();
    expect(
      recordSubtitle({ category: 'condition', name: 'x', conditionType: 'chronic' })?.key,
    ).toBe('records.subtitle.conditionType');
  });
});
