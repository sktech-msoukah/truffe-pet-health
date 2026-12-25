import { describe, expect, it } from 'vitest';
import { vaccinationStatus, type VaccinationLike } from './vaccination-status';

const v = (
  recordId: string,
  date: string,
  valences: string[],
  validUntil?: string,
  otherLabel?: string,
): VaccinationLike => ({
  recordId,
  date,
  valences,
  validUntil,
  otherLabel,
});
const TODAY = '2026-11-28';

describe('vaccinationStatus', () => {
  it('[FR-066] leptospirosis expires in 12 days and rabies is expired', () => {
    const r = vaccinationStatus(
      [
        v('a', '2025-12-10', ['leptospirosis'], '2026-12-10'),
        v('b', '2025-10-01', ['rabies'], '2026-10-01'),
      ],
      'dog',
      TODAY,
    );
    expect(r.find((s) => s.valence === 'leptospirosis')).toMatchObject({
      status: 'expiring',
      daysLeft: 12,
    });
    expect(r.find((s) => s.valence === 'rabies')).toMatchObject({
      status: 'expired',
      validUntil: '2026-10-01',
    });
  });
  it('[FR-066] no end date recorded', () => {
    expect(
      vaccinationStatus([v('a', '2026-01-01', ['parvovirus'])], 'dog', TODAY)[0],
    ).toMatchObject({ status: 'no_end_date' });
  });
  it('[FR-066] latest vaccination wins per valence', () => {
    const r = vaccinationStatus(
      [
        v('a', '2025-10-01', ['rabies'], '2026-10-01'),
        v('b', '2026-10-02', ['rabies'], '2029-10-01'),
      ],
      'dog',
      TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ status: 'up_to_date', recordId: 'b', validUntil: '2029-10-01' });
  });
  it('[FR-066] boundary: 30 days is expiring, 31 is up to date, today is expiring with 0, yesterday expired', () => {
    const st = (u: string) =>
      vaccinationStatus([v('a', '2026-01-01', ['rabies'], u)], 'dog', TODAY)[0]!;
    expect(st('2026-12-28')).toMatchObject({ status: 'expiring', daysLeft: 30 });
    expect(st('2026-12-29').status).toBe('up_to_date');
    expect(st('2026-11-28')).toMatchObject({ status: 'expiring', daysLeft: 0 });
    expect(st('2026-11-27').status).toBe('expired');
  });
  it('[FR-066] ties by date then id; later id wins', () => {
    const r = vaccinationStatus(
      [
        v('a', '2026-01-01', ['rabies'], '2026-01-02'),
        v('b', '2026-01-01', ['rabies'], '2030-01-01'),
      ],
      'dog',
      TODAY,
    );
    expect(r[0]).toMatchObject({ recordId: 'b', status: 'up_to_date' });
  });
  it('[FR-066] valences never recorded are not listed; other is listed per distinct label', () => {
    const r = vaccinationStatus(
      [
        v('a', '2026-01-01', ['other'], '2030-01-01', 'Lyme'),
        v('b', '2026-02-01', ['other'], '2030-01-01', 'Kennel'),
        v('c', '2026-03-01', ['other'], '2030-01-01', 'Lyme'),
      ],
      'dog',
      TODAY,
    );
    expect(r.map((s) => s.otherLabel).sort()).toEqual(['Kennel', 'Lyme']);
    expect(r.find((s) => s.otherLabel === 'Lyme')?.recordId).toBe('c');
    expect(vaccinationStatus([], 'cat', TODAY)).toEqual([]);
  });
  it('[FR-066] an unlabelled other is listed once', () => {
    const r = vaccinationStatus(
      [v('a', '2026-01-01', ['other']), v('b', '2026-02-01', ['other'])],
      'cat',
      TODAY,
    );
    expect(r).toHaveLength(1);
  });
});
