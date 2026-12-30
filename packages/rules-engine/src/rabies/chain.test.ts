import { describe, expect, it } from 'vitest';
import { classifyRabiesChain } from './chain.ts';

const opts = { waitingDays: 21 };

describe('classifyRabiesChain', () => {
  it('[FR-153] a first vaccination is a primary with a 21-day wait', () => {
    const [a] = classifyRabiesChain(
      [{ recordId: 'a', date: '2026-03-01', validUntil: '2027-02-28' }],
      opts,
    );
    expect(a?.kind).toBe('primary');
    expect(a?.window).toEqual({ validFrom: '2026-03-22', validUntil: '2027-02-28' });
    expect(a?.rab4.status).toBe('not_applicable');
  });

  it('[FR-153] sorts by date then recordId and chains a booster in continuity', () => {
    const chain = classifyRabiesChain(
      [
        { recordId: 'b', date: '2026-03-01', validUntil: '2027-03-01' },
        { recordId: 'a', date: '2026-03-01', validUntil: '2027-02-28' },
      ],
      opts,
    );
    expect(chain.map((e) => e.recordId)).toEqual(['a', 'b']);
    expect(chain[1]).toMatchObject({ kind: 'booster', window: { validFrom: '2026-03-22' } });
  });

  it('[FR-063] the owner value primary_single makes a primary even inside the previous validity', () => {
    const chain = classifyRabiesChain(
      [
        { recordId: 'a', date: '2026-03-01', validUntil: '2027-02-28' },
        {
          recordId: 'b',
          date: '2026-06-01',
          validUntil: '2027-05-31',
          rabiesClassification: 'primary_single',
        },
      ],
      opts,
    );
    expect(chain[1]).toMatchObject({
      kind: 'primary',
      classification: { value: 'primary', source: 'user' },
    });
  });

  it('[FR-153] a booster after the previous validity ended is a primary, overridden by the rule', () => {
    const chain = classifyRabiesChain(
      [
        { recordId: 'a', date: '2026-03-01', validUntil: '2027-02-28' },
        {
          recordId: 'b',
          date: '2027-04-01',
          validUntil: '2028-03-31',
          rabiesClassification: 'booster',
        },
      ],
      opts,
    );
    expect(chain[1]?.classification).toEqual({
      value: 'primary',
      source: 'user',
      overriddenByRule: true,
    });
    expect(chain[1]?.rab4.explanationKey).toBe('check.RULE-RAB-4.overridden');
  });

  it('[FR-153] a booster with no previous vaccination is to verify and starts the day it was given', () => {
    const [a] = classifyRabiesChain(
      [
        {
          recordId: 'a',
          date: '2026-03-01',
          validUntil: '2027-02-28',
          rabiesClassification: 'booster',
        },
      ],
      opts,
    );
    expect(a?.rab4.status).toBe('to_verify');
    expect(a?.window?.validFrom).toBe('2026-03-01');
  });

  it('[FR-153] a previous vaccination without "valid until" makes the next one unknown unless the owner says primary', () => {
    const base = [
      { recordId: 'a', date: '2026-03-01' },
      { recordId: 'b', date: '2027-02-20', validUntil: '2028-02-20' },
    ];
    expect(classifyRabiesChain(base, opts)[1]?.kind).toBe('unknown');
    const owner = [base[0]!, { ...base[1]!, rabiesClassification: 'primary_single' as const }];
    expect(classifyRabiesChain(owner, opts)[1]?.kind).toBe('primary');
  });

  it('[FR-153] dose 1 has no window and dose 2 starts the wait from its own date', () => {
    const chain = classifyRabiesChain(
      [
        { recordId: 'a', date: '2026-02-01', rabiesClassification: 'primary_dose_1' },
        { recordId: 'b', date: '2026-02-22', validUntil: '2027-02-21' },
      ],
      opts,
    );
    expect(chain[0]).toMatchObject({ kind: 'dose1', window: null });
    expect(chain[1]).toMatchObject({ kind: 'primary', window: { validFrom: '2026-03-15' } });
  });

  it('[FR-153] a vet-written valid-from later than the computed one wins, an earlier one is ignored', () => {
    const later = classifyRabiesChain(
      [{ recordId: 'a', date: '2026-03-01', validFrom: '2026-03-25' }],
      opts,
    );
    expect(later[0]?.window?.validFrom).toBe('2026-03-25');
    expect(later[0]?.rab3.explanationKey).toBe('check.RULE-RAB-3.pass_vet');
    const earlier = classifyRabiesChain(
      [{ recordId: 'a', date: '2026-03-01', validFrom: '2026-03-10' }],
      opts,
    );
    expect(earlier[0]?.window?.validFrom).toBe('2026-03-22');
  });
});
