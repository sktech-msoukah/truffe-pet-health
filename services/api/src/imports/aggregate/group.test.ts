import { describe, expect, it } from 'vitest';

import { groupItems } from './group.ts';
import { aggregate } from './index.ts';
import { normalisePage } from './normalise.ts';
import { baseContext, fixturePages, found, NOW, page } from './test-helpers.ts';
import { validatePages } from './validate.ts';

const itemsOf = (pages: ReturnType<typeof page>[]) =>
  validatePages(pages).valid.flatMap((v) => normalisePage(v.input, v.page, NOW));

const ident = (order: number, no: number, num: string | undefined, name?: string) =>
  page(order, no, {
    docType: 'eu_passport_legacy',
    items: [
      {
        kind: 'identification',
        fields: {
          ...(num === undefined ? {} : { identificationNumber: found(num) }),
          ...(name === undefined ? {} : { name: found(name) }),
        },
      },
    ],
  });
const vacc = (order: number, no: number, product: string) =>
  page(order, no, {
    items: [
      { kind: 'vaccination', fields: { date: found('01/03/2026'), product: found(product) } },
    ],
  });

describe('group (CL-14)', () => {
  it('[FR-132] two chips give two groups, ids g1 and g2, labels data only', () => {
    const r = aggregate(
      [
        ...fixturePages('passport-legacy-identification', 0),
        ...fixturePages('passport-2-identification', 1),
      ],
      baseContext,
    );
    expect(r.groups.map((g) => [g.groupId, g.identificationNumber, g.name])).toEqual([
      ['g1', '250269800000678', 'Mimosa'],
      ['g2', '250269800000901', 'Bruno'],
    ]);
    expect(r.proposals.map((p) => p.groupId)).toEqual(['g1', 'g2']);
  });

  it('[FR-132] pages without identity follow the identity of their file', () => {
    const d = groupItems(
      itemsOf([
        ident(0, 1, '250269800000678', 'Rex'),
        vacc(0, 2, 'A'),
        ident(0, 3, '250269800000901', 'Max'),
        vacc(0, 4, 'B'),
      ]),
    );
    expect(d).toHaveLength(2);
    expect(d[0]?.items.map((i) => i.page)).toEqual([1, 2]);
    expect(d[1]?.items.map((i) => i.page)).toEqual([3, 4]);
  });

  it('[FR-132] a file without identity goes to the only group of the batch', () => {
    const d = groupItems(itemsOf([ident(0, 1, '250269800000678', 'Rex'), vacc(1, 1, 'A')]));
    expect(d).toHaveLength(1);
    expect(d[0]?.items).toHaveLength(2);
  });

  it('[FR-132] with several groups, a file without identity goes to the Unassigned group (last)', () => {
    const d = groupItems(
      itemsOf([ident(0, 1, '250269800000678'), ident(1, 1, '250269800000901'), vacc(2, 1, 'A')]),
    );
    expect(d.map((g) => g.identity)).toEqual(['number', 'number', 'unassigned']);
    expect(d[2]?.groupId).toBe('g3');
  });

  it('[FR-132] without any identity the batch is one Unassigned group', () => {
    const d = groupItems(itemsOf([vacc(0, 1, 'A')]));
    expect(d.map((g) => g.identity)).toEqual(['unassigned']);
  });

  it('[FR-132] without number the pet name groups, accent-insensitively; a name joins a numbered group', () => {
    const d = groupItems(
      itemsOf([
        ident(0, 1, undefined, 'Éclair'),
        ident(1, 1, undefined, 'eclair'),
        ident(2, 1, '250269800000678', 'Rex'),
        ident(3, 1, undefined, 'REX'),
      ]),
    );
    expect(d.map((g) => [g.identity, g.name])).toEqual([
      ['name', 'Éclair'],
      ['number', 'Rex'],
    ]);
  });

  it('[FR-132] at most 10 groups: the overflow goes to Unassigned', () => {
    const pages = Array.from({ length: 12 }, (_, i) =>
      ident(i, 1, `25026980000${String(i).padStart(4, '0')}`),
    );
    const d = groupItems(itemsOf(pages));
    expect(d).toHaveLength(10);
    expect(d[9]?.identity).toBe('unassigned');
    expect(d[9]?.items).toHaveLength(3);
  });
});
