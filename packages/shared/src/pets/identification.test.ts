import { describe, expect, it } from 'vitest';
import {
  identificationStatus,
  isIsoMicrochip,
  normaliseIdNumber,
  tattooEuStatus,
} from './identification.ts';

describe('[FR-049] [FR-052] identification rules (CL-05)', () => {
  it('[FR-049] normalises numbers (reuse of keys.ts)', () => {
    expect(normaliseIdNumber('250 269.812-345 678')).toBe('250269812345678');
    expect(normaliseIdNumber('ab 12')).toBe('AB12');
  });
  it('[FR-049] ISO microchip is exactly 15 digits once normalised', () => {
    expect(isIsoMicrochip('250 269 812 345 678')).toBe(true);
    expect(isIsoMicrochip('98100012345')).toBe(false);
    expect(isIsoMicrochip('2502698123456789')).toBe(false);
    expect(isIsoMicrochip('25026981234567A')).toBe(false);
  });
  it('[FR-049] tattoo EU status around the cut-off 2011-07-03', () => {
    expect(tattooEuStatus('2012-02-10', true)).toBe('not_accepted');
    expect(tattooEuStatus('2011-07-03', true)).toBe('not_accepted');
    expect(tattooEuStatus('2011-07-02', true)).toBe('accepted');
    expect(tattooEuStatus('2011-07-02', false)).toBe('accepted_if_legible');
    expect(tattooEuStatus('2011-07-02', null)).toBe('accepted_if_legible');
    expect(tattooEuStatus(null, true)).toBe('date_needed');
    expect(tattooEuStatus(undefined, undefined)).toBe('date_needed');
  });
  it('[FR-049] derived status of a microchip and of a tattoo (provisional)', () => {
    expect(identificationStatus({ type: 'microchip', number: '250269812345678' })).toEqual({
      isoCompliant: true,
    });
    expect(identificationStatus({ type: 'microchip', number: '98100012345' })).toEqual({
      isoCompliant: false,
    });
    expect(
      identificationStatus({ type: 'tattoo', number: 'ABC123', date: '2011-07-02', legible: true }),
    ).toEqual({ isoCompliant: false, tattooEu: 'accepted', provisional: true });
  });
});
