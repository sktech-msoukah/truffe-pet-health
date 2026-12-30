import { describe, expect, it } from 'vitest';
import { classifyRabiesChain } from './chain.ts';
import { classifyRabiesStatus } from './classify.ts';

const chainOf = (...v: Parameters<typeof classifyRabiesChain>[0]) =>
  classifyRabiesChain(v, { waitingDays: 21 });

describe('classifyRabiesStatus', () => {
  const one = chainOf({ recordId: 'a', date: '2026-03-01', validUntil: '2027-02-28' });

  it('[FR-152] precedence: not yet valid, valid (inclusive end), expired', () => {
    expect(classifyRabiesStatus(one, '2026-03-21').status).toBe('not_yet_valid');
    expect(classifyRabiesStatus(one, '2026-03-22').status).toBe('valid');
    expect(classifyRabiesStatus(one, '2027-02-28')).toMatchObject({ status: 'valid', daysLeft: 0 });
    expect(classifyRabiesStatus(one, '2027-03-01')).toMatchObject({
      status: 'expired',
      endedOn: '2027-02-28',
    });
  });

  it('[FR-155] no "valid until": unknown, nothing is assumed', () => {
    const c = chainOf({ recordId: 'a', date: '2026-03-01' });
    expect(classifyRabiesStatus(c, '2026-11-28')).toMatchObject({
      status: 'unknown',
      missing: ['valid_until'],
      actions: ['enter_valid_until'],
    });
  });

  it('[FR-153] dose 1 only: unknown with primary_dose_2 missing', () => {
    const c = chainOf({
      recordId: 'a',
      date: '2026-03-01',
      rabiesClassification: 'primary_dose_1',
    });
    expect(classifyRabiesStatus(c, '2026-11-28').missing).toEqual(['primary_dose_2']);
  });

  it('[FR-152] an earlier window that covers the date keeps the status valid', () => {
    const c = chainOf(
      { recordId: 'a', date: '2026-03-01', validUntil: '2027-02-28' },
      {
        recordId: 'b',
        date: '2026-06-01',
        validUntil: '2027-05-31',
        rabiesClassification: 'primary_single',
      },
    );
    const r = classifyRabiesStatus(c, '2026-06-05');
    expect(r).toMatchObject({ status: 'valid', validUntil: '2027-02-28' });
    expect(r.entry.recordId).toBe('a');
  });

  it('rejects an empty chain', () => {
    expect(() => classifyRabiesStatus([], '2026-11-28')).toThrow(RangeError);
  });
});
