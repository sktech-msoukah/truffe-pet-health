import { describe, expect, it } from 'vitest';

import { findDuplicate } from './duplicates.ts';
import { aggregate } from './index.ts';
import { baseContext, page, found } from './test-helpers.ts';
import type { DuplicateCandidate, Proposal } from './types.ts';

const proposal = (
  fields: Proposal['fields'],
  recordType: Proposal['recordType'] = 'vaccination',
) => ({
  recordType,
  fields,
});
const f = (value: string) => ({ status: 'found' as const, value, sources: [], requiresAck: false });

const rex: DuplicateCandidate[] = [
  { recordId: 'r2', category: 'vaccination', date: '2026-03-01', product: 'Other', batch: 'a-123' },
  { recordId: 'r1', category: 'vaccination', date: '2026-03-01', product: 'Felivax', batch: 'Z9' },
];

describe('duplicates (CL-21)', () => {
  it('[FR-141] same date and same normalised batch is a duplicate', () => {
    expect(findDuplicate(proposal({ date: f('2026-03-01'), batch: f('A123') }), rex)).toEqual({
      recordId: 'r2',
      category: 'vaccination',
      date: '2026-03-01',
    });
  });

  it('[FR-141] same product matches too, the first by record id wins', () => {
    const both = proposal({ date: f('2026-03-01'), product: f('felivax'), batch: f('A123') });
    expect(findDuplicate(both, rex)?.recordId).toBe('r1');
  });

  it('[FR-141] another date, another category or nothing in common is no duplicate', () => {
    expect(
      findDuplicate(proposal({ date: f('2026-03-02'), batch: f('A123') }), rex),
    ).toBeUndefined();
    expect(
      findDuplicate(proposal({ date: f('2026-03-01'), product: f('Nope') }), rex),
    ).toBeUndefined();
    expect(
      findDuplicate(
        proposal({ date: f('2026-03-01'), product: f('Felivax') }, 'antiparasitic'),
        rex,
      ),
    ).toBeUndefined();
  });

  it('visits and identification are never duplicates', () => {
    expect(
      findDuplicate(proposal({ date: f('2026-03-01') }, 'clinical_examination'), rex),
    ).toBeUndefined();
    expect(findDuplicate(proposal({ name: f('Rex') }, 'identification'), rex)).toBeUndefined();
  });

  it('[FR-141] aggregate: Rex 2026-03-01 "A123" gets duplicateOf and default action skip', () => {
    const r = aggregate(
      [
        page(0, 1, {
          items: [
            {
              kind: 'vaccination',
              fields: {
                date: found('01/03/2026'),
                product: found('Felivax Demo'),
                batch: found('A123'),
              },
            },
          ],
        }),
      ],
      {
        ...baseContext,
        targetPet: { petId: 'pet-rex', name: 'Rex' },
        recordsByPet: new Map([
          [
            'pet-rex',
            [{ recordId: 'rec-9', category: 'vaccination', date: '2026-03-01', batch: 'A-123' }],
          ],
        ]),
      },
    );
    expect(r.proposals[0]).toMatchObject({
      duplicateOf: { recordId: 'rec-9', category: 'vaccination', date: '2026-03-01' },
      duplicateAction: 'skip',
    });
  });

  it('no candidate pet, no duplicate check', () => {
    const r = aggregate(
      [
        page(0, 1, {
          items: [
            { kind: 'vaccination', fields: { date: found('01/03/2026'), batch: found('A123') } },
          ],
        }),
      ],
      baseContext,
    );
    expect(r.proposals[0]?.duplicateOf).toBeUndefined();
  });
});
