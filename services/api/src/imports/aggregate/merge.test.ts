import { describe, expect, it } from 'vitest';

import { aggregate } from './index.ts';
import { MAX_SOURCES, mergeItems } from './merge.ts';
import { baseContext, fixturePages, found, NOW, page } from './test-helpers.ts';
import { normalisePage } from './normalise.ts';
import { validatePages } from './validate.ts';

const itemsOf = (pages: ReturnType<typeof page>[]) =>
  validatePages(pages).valid.flatMap((v) => normalisePage(v.input, v.page, NOW));

describe('merge (CL-16)', () => {
  it('[FR-128] the same record on two pages is one proposal with two sources', () => {
    const pages = [
      ...fixturePages('passport-legacy-rabies', 0),
      ...fixturePages('passport-legacy-rabies', 1),
    ];
    const r = aggregate(pages, baseContext);
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]?.fields.product?.sources.map((s) => s.fileId)).toEqual([
      'file0',
      'file1',
    ]);
  });

  it('[FR-128] two prescriptions of one document stay two proposals', () => {
    const r = aggregate(fixturePages('prescription-2p', 0), baseContext);
    expect(r.proposals.filter((p) => p.recordType === 'prescription')).toHaveLength(2);
  });

  it('[FR-130] the best value wins: found beats not_readable, higher confidence wins', () => {
    const a = page(0, 1, {
      items: [
        {
          kind: 'vaccination',
          fields: {
            date: found('01/03/2026'),
            product: found('Vac A'),
            batch: { status: 'not_readable' },
          },
        },
      ],
    });
    const b = page(0, 2, {
      items: [
        {
          kind: 'vaccination',
          fields: {
            date: found('01/03/2026'),
            product: found('Vac A', 'medium'),
            batch: found('B1', 'low'),
          },
        },
      ],
    });
    const [m] = mergeItems(itemsOf([a, b]));
    expect(m?.fields.batch).toMatchObject({ status: 'found', value: 'B1', confidence: 'low' });
    expect(m?.fields.product?.confidence).toBe('high');
    expect(m?.fields.product?.sources).toHaveLength(2);
  });

  it('[FR-130] keeps at most 5 sources per field', () => {
    const pages = Array.from({ length: 8 }, (_, i) =>
      page(0, i + 1, {
        items: [
          { kind: 'vaccination', fields: { date: found('01/03/2026'), product: found('Vac A') } },
        ],
      }),
    );
    const [m] = mergeItems(itemsOf(pages));
    expect(m?.fields.product?.sources).toHaveLength(MAX_SOURCES);
  });

  it('drops items that carry nothing and never merges records without date and product', () => {
    const empty = page(0, 1, {
      items: [{ kind: 'vaccination', fields: { date: { status: 'not_found' } } }],
    });
    expect(mergeItems(itemsOf([empty]))).toEqual([]);
    const a = page(0, 1, { items: [{ kind: 'vaccination', fields: { batch: found('X1') } }] });
    const b = page(0, 2, { items: [{ kind: 'vaccination', fields: { batch: found('X2') } }] });
    expect(mergeItems(itemsOf([a, b]))).toHaveLength(2);
  });
});
