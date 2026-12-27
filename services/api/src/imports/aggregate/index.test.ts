import { describe, expect, it } from 'vitest';

import { aggregate, MAX_PROPOSALS } from './index.ts';
import { baseContext, fixturePages, found, page } from './test-helpers.ts';
import type { PageInput } from './types.ts';

describe('aggregate (D10)', () => {
  it('[FR-132] [US-045] two chips: two groups, each with its own proposals', () => {
    const r = aggregate(
      [
        ...fixturePages('passport-legacy-identification', 0),
        ...fixturePages('passport-legacy-rabies', 0).map((p) => ({ ...p, page: 2 })),
        ...fixturePages('passport-2-identification', 1),
      ],
      baseContext,
    );
    expect(r.groups).toHaveLength(2);
    expect(r.proposals.filter((p) => p.groupId === 'g1').map((p) => p.recordType)).toEqual([
      'identification',
      'rabies_vaccination',
    ]);
    expect(r.proposals.filter((p) => p.groupId === 'g2').map((p) => p.recordType)).toEqual([
      'identification',
    ]);
  });

  it('[FR-129] [US-045] an owner page gives nothing', () => {
    const r = aggregate(fixturePages('owner-page', 0), baseContext);
    expect(r).toMatchObject({ groups: [], proposals: [], invalidPages: [], overflowPages: [] });
  });

  it('[FR-131] [FR-138] [US-045] a stamped, unreadable batch is not_readable and requires acknowledgement', () => {
    const pages = fixturePages('stamped-batch', 0);
    const ext = pages[0]?.extraction as { items: { fields: Record<string, unknown> }[] };
    ext.items[0]!.fields.batch = { status: 'not_readable' };
    const r = aggregate(pages, baseContext);
    const p = r.proposals[0];
    expect(p?.fields.batch).toMatchObject({ status: 'not_readable', requiresAck: true });
    expect(p?.fields.batch?.value).toBeUndefined();
  });

  it('[FR-138] [US-045] no validUntil: not_found, requires acknowledgement, never inferred', () => {
    const r = aggregate(fixturePages('rabies-no-valid-until', 0), baseContext);
    expect(r.proposals[0]?.fields.validUntil).toMatchObject({
      status: 'not_found',
      requiresAck: true,
    });
  });

  it('[FR-135] [US-045] "03/04/25" is read as 2025-04-03 with low confidence that requires acknowledgement', () => {
    const r = aggregate(fixturePages('handwritten-date', 0), baseContext);
    expect(r.proposals[0]?.fields.date).toMatchObject({
      value: '2025-04-03',
      confidence: 'low',
      requiresAck: true,
    });
  });

  it('[FR-128] vaccination valences map, an unmapped valence adds a flagged valences field', () => {
    const ok = aggregate(fixturePages('stamped-batch', 0), baseContext);
    expect(ok.proposals[0]?.fields.valences).toBeUndefined();
    const pages = fixturePages('stamped-batch', 0);
    (
      pages[0]?.extraction as { items: { fields: Record<string, unknown> }[] }
    ).items[0]!.fields.valencesText = found('XYZ-7');
    const flagged = aggregate(pages, baseContext).proposals[0]?.fields.valences;
    expect(flagged).toMatchObject({ requiresAck: true, status: 'not_found' });
  });

  it('[FR-128] prescriptions always flag the schedule; antiparasitic without vet flags administeredBy', () => {
    const rx = aggregate(fixturePages('prescription-2p', 0), baseContext);
    expect(rx.proposals.every((p) => p.fields.schedule?.requiresAck === true)).toBe(true);
    expect(rx.proposals[0]?.fields.schedule).toMatchObject({
      status: 'found',
      value: '2 times a day',
    });
    const ap = aggregate(
      [
        page(0, 1, {
          items: [
            {
              kind: 'antiparasitic',
              fields: { date: found('01/03/2026'), product: found('Nexgard') },
            },
          ],
        }),
      ],
      baseContext,
    );
    expect(ap.proposals[0]?.fields.administeredBy).toMatchObject({ requiresAck: true });
  });

  it('[FR-127] invalid pages are reported, valid ones still aggregate', () => {
    const bad: PageInput = {
      fileId: 'bad',
      fileOrder: 5,
      page: 2,
      extraction: { docType: 'nope', items: [] },
    };
    const r = aggregate([...fixturePages('passport-legacy-rabies', 0), bad], baseContext);
    expect(r.invalidPages).toEqual([{ fileId: 'bad', page: 2 }]);
    expect(r.proposals).toHaveLength(1);
  });

  it('[FR-214] same input twice gives identical ids and results, whatever the page order', () => {
    const pages = [
      ...fixturePages('passport-legacy-identification', 0),
      ...fixturePages('passport-legacy-rabies', 1),
      ...fixturePages('prescription-2p', 2),
    ];
    const a = aggregate(pages, baseContext);
    const b = aggregate([...pages].reverse(), baseContext);
    expect(b).toEqual(a);
    expect(new Set(a.proposals.map((p) => p.proposalId)).size).toBe(a.proposals.length);
    expect(a.proposals[0]?.proposalId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const other = aggregate(pages, { ...baseContext, importId: 'other-import' });
    expect(other.proposals[0]?.proposalId).not.toBe(a.proposals[0]?.proposalId);
  });

  it('[FR-130] proposals stay under the 6 KB cap with at most 5 sources', () => {
    const pages = Array.from({ length: 12 }, (_, i) =>
      page(0, i + 1, {
        items: [
          { kind: 'vaccination', fields: { date: found('01/03/2026'), product: found('Vac A') } },
        ],
      }),
    );
    const r = aggregate(pages, baseContext);
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]?.fields.product?.sources).toHaveLength(5);
    expect(Buffer.byteLength(JSON.stringify(r.proposals[0]))).toBeLessThan(6 * 1024);
  });

  it('[FR-132] caps at 200 proposals and reports the overflow pages', () => {
    const pages = Array.from({ length: MAX_PROPOSALS + 3 }, (_, i) =>
      page(Math.floor(i / 20), (i % 20) + 1, {
        items: [
          {
            kind: 'vaccination',
            fields: {
              date: found('01/03/2026'),
              product: found(`Vac ${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}`),
            },
          },
        ],
      }),
    );
    const r = aggregate(pages, baseContext);
    expect(r.proposals).toHaveLength(MAX_PROPOSALS);
    expect(r.overflowPages).toHaveLength(3);
  });

  it('[FR-129] the prompt-injection page holds only schema fields', () => {
    const r = aggregate(fixturePages('prompt-injection', 0), baseContext);
    for (const p of r.proposals) {
      for (const name of Object.keys(p.fields)) {
        expect([
          'valencesText',
          'product',
          'batch',
          'date',
          'validUntil',
          'vetName',
          'clinicName',
          'valences',
        ]).toContain(name);
      }
    }
  });
});
