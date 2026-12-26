import { describe, expect, it } from 'vitest';
import { parseInterval } from './interval.ts';

describe('[FR-146] interval parser (CL-28)', () => {
  it.each([
    ['tous les 3 mois', { every: 3, unit: 'months' }],
    ['Toutes les 2 semaines', { every: 2, unit: 'weeks' }],
    ['tous les 15 jours', { every: 15, unit: 'days' }],
    ['every 3 months', { every: 3, unit: 'months' }],
    ['every 4 weeks', { every: 4, unit: 'weeks' }],
    ['every 30 days', { every: 30, unit: 'days' }],
    ['tous les mois', { every: 1, unit: 'months' }],
    ['every month', { every: 1, unit: 'months' }],
    ['chaque semaine', { every: 1, unit: 'weeks' }],
    ['monthly', { every: 1, unit: 'months' }],
    ['mensuel', { every: 1, unit: 'months' }],
    ['weekly', { every: 1, unit: 'weeks' }],
    ['hebdomadaire', { every: 1, unit: 'weeks' }],
    ['daily', { every: 1, unit: 'days' }],
    ['every year', { every: 12, unit: 'months' }],
    ['tous les 2 ans', { every: 24, unit: 'months' }],
    ['annuel', { every: 12, unit: 'months' }],
  ])('[FR-146] "%s" is recognised', (text, expected) => {
    expect(parseInterval(text)).toEqual(expected);
  });
  it('[FR-146] nothing is inferred from other text', () => {
    expect(parseInterval(undefined)).toBeUndefined();
    expect(parseInterval('')).toBeUndefined();
    expect(parseInterval('selon avis du vétérinaire')).toBeUndefined();
    expect(parseInterval('every 3 parsecs')).toBeUndefined();
    expect(parseInterval('every month of the year')).toEqual({ every: 1, unit: 'months' });
  });
  it('[FR-146] values above the 005 recurrence limits are refused', () => {
    expect(parseInterval('every 0 days')).toBeUndefined();
    expect(parseInterval('every 400 days')).toBeUndefined();
    expect(parseInterval('every 53 weeks')).toBeUndefined();
    expect(parseInterval('every 25 months')).toBeUndefined();
    expect(parseInterval('every 3 years')).toBeUndefined();
  });
});
