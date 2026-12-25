import { describe, expect, it } from 'vitest';
import { echinococcusCountsForTravel } from './echinococcus';

const ok = {
  type: 'echinococcus',
  administeredBy: 'vet',
  time: '10:30',
  vetName: 'Dr Martin',
  clinic: 'Clinique du Parc',
};

describe('echinococcusCountsForTravel', () => {
  it('[FR-069] counts when given by a vet with time, vet name and clinic', () =>
    expect(echinococcusCountsForTravel(ok)).toBe(true));
  it('[FR-069] owner-administered does not count', () =>
    expect(echinococcusCountsForTravel({ ...ok, administeredBy: 'owner' })).toBe(false));
  it('[FR-069] other types do not count', () =>
    expect(echinococcusCountsForTravel({ ...ok, type: 'internal' })).toBe(false));
  it.each(['time', 'vetName', 'clinic'] as const)(
    '[FR-069] missing or blank %s does not count',
    (k) => {
      expect(echinococcusCountsForTravel({ ...ok, [k]: undefined })).toBe(false);
      expect(echinococcusCountsForTravel({ ...ok, [k]: '  ' })).toBe(false);
    },
  );
});
