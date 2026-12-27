import { describe, expect, it } from 'vitest';
import { KEY_FIELDS, isAcknowledged, requiresAck, unacknowledgedFields } from './flags.ts';

describe('[FR-138] acknowledgement rules (CL-19)', () => {
  it('[FR-138] a found high-confidence field needs nothing', () => {
    expect(
      requiresAck('rabies_vaccination', 'product', { status: 'found', confidence: 'high' }),
    ).toBe(false);
    expect(
      requiresAck('rabies_vaccination', 'product', { status: 'found', confidence: 'medium' }),
    ).toBe(false);
  });
  it('[FR-138] low confidence and not_readable always require acknowledgement', () => {
    expect(requiresAck('rabies_vaccination', 'date', { status: 'found', confidence: 'low' })).toBe(
      true,
    );
    expect(requiresAck('rabies_vaccination', 'manufacturer', { status: 'not_readable' })).toBe(
      true,
    );
  });
  it('[FR-138] not_found requires acknowledgement only on key fields', () => {
    expect(requiresAck('rabies_vaccination', 'batch', { status: 'not_found' })).toBe(true);
    expect(requiresAck('rabies_vaccination', 'validUntil', undefined)).toBe(true);
    expect(requiresAck('rabies_vaccination', 'manufacturer', { status: 'not_found' })).toBe(false);
    expect(requiresAck('passport', 'country', undefined)).toBe(false);
  });
  it('[FR-138] key fields per type match CL-19', () => {
    expect(KEY_FIELDS.identification).toEqual(['identificationNumber', 'name', 'species']);
    expect(KEY_FIELDS.antiparasitic).toEqual(['product', 'date']);
    expect(KEY_FIELDS.prescription).toEqual(['medication', 'dosageText', 'date']);
    expect(KEY_FIELDS.clinical_examination).toEqual(['date']);
  });
  it('[FR-138] a mapping flag requires acknowledgement', () => {
    expect(requiresAck('vaccination', 'valences', undefined, { mappingFlag: true })).toBe(true);
  });
  it('[FR-139] ticked or edited fields are acknowledged', () => {
    expect(isAcknowledged('batch', ['batch'], {})).toBe(true);
    expect(isAcknowledged('batch', [], { batch: 'A1' })).toBe(true);
    expect(isAcknowledged('batch', ['date'], {})).toBe(false);
    expect(unacknowledgedFields(['batch', 'date', 'product'], ['date'], { product: 'x' })).toEqual([
      'batch',
    ]);
  });
});
