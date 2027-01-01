import { describe, expect, it } from 'vitest';
import {
  GOAL_DEFINITIONS,
  GOAL_IDS,
  countGoalStatus,
  goalStatus,
  importSecondsBucket,
  isValidMetricDimension,
  percentileFromHistogram,
  ratio,
} from './catalogue.ts';

describe('[FR-206] metric catalogue', () => {
  it('[FR-206] dimensions are closed', () => {
    expect(isValidMetricDimension('signups', '_')).toBe(true);
    expect(isValidMetricDimension('signups', 'dog')).toBe(false);
    expect(isValidMetricDimension('petsCreated', 'ferret')).toBe(true);
    expect(isValidMetricDimension('petsCreated', 'horse')).toBe(false);
    expect(isValidMetricDimension('importSeconds', 'le90')).toBe(true);
    expect(isValidMetricDimension('g1Activated', '2027-02')).toBe(true);
    expect(isValidMetricDimension('g1Activated', 'user@example.com')).toBe(false);
    expect(isValidMetricDimension('unknown', '_')).toBe(false);
    expect(isValidMetricDimension('toString', '_')).toBe(false);
  });
  it('[FR-206] buckets', () => {
    expect(importSecondsBucket(0)).toBe('le15');
    expect(importSecondsBucket(15)).toBe('le15');
    expect(importSecondsBucket(16)).toBe('le30');
    expect(importSecondsBucket(600)).toBe('le600');
    expect(importSecondsBucket(601)).toBe('gt600');
  });
  it('[FR-206] ratio', () => {
    expect(ratio(55, 58)).toEqual({ numerator: 55, denominator: 58, value: 0.948 });
    expect(ratio(1, 0).value).toBeNull();
    expect(ratio(null, 5).value).toBeNull();
  });
  it('[FR-206] percentile from the histogram', () => {
    expect(percentileFromHistogram({}, 0.5)).toEqual({ upperBoundSeconds: null, overMax: false });
    const h = { le30: 5, le45: 5, le120: 9, gt600: 1 };
    expect(percentileFromHistogram(h, 0.5)).toEqual({ upperBoundSeconds: 45, overMax: false });
    expect(percentileFromHistogram(h, 0.95)).toEqual({ upperBoundSeconds: 120, overMax: false });
    expect(percentileFromHistogram(h, 1)).toEqual({ upperBoundSeconds: null, overMax: true });
  });
  it('[FR-206] goal targets and status', () => {
    expect(GOAL_IDS).toHaveLength(8);
    expect(GOAL_DEFINITIONS.G3.target).toEqual({ comparator: 'gte', value: 0.85 });
    const base = { goal: 'G1' as const, windowComplete: true };
    expect(goalStatus({ ...base, value: 0.64, denominator: 14 })).toBe('met');
    expect(goalStatus({ ...base, value: 0.5, denominator: 14 })).toBe('not_met');
    expect(goalStatus({ ...base, value: 0.9, denominator: 9 })).toBe('not_enough_data');
    expect(goalStatus({ ...base, windowComplete: false, value: 0.9, denominator: 50 })).toBe(
      'not_enough_data',
    );
    expect(goalStatus({ ...base, value: null, denominator: null })).toBe('not_enough_data');
    expect(countGoalStatus('G7', 0)).toBe('met');
    expect(countGoalStatus('G7', 2)).toBe('not_met');
  });
});
