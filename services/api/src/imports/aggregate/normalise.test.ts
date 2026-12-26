import { describe, expect, it } from 'vitest';

import { foldText, normaliseNumber, normalisePage } from './normalise.ts';
import { aggregate } from './index.ts';
import { baseContext, fixturePages, found, NOW, page } from './test-helpers.ts';
import { validatePages } from './validate.ts';

function normaliseOne(p: ReturnType<typeof page>) {
  const { valid } = validatePages([p]);
  const v = valid[0];
  if (v === undefined) throw new Error('invalid test page');
  return normalisePage(v.input, v.page, NOW);
}

describe('normalise (CL-13, CL-12)', () => {
  it('[FR-135] reads passport dates DD.MM.YYYY as unambiguous YYYY-MM-DD', () => {
    const [v] = validatePages(fixturePages('passport-legacy-rabies', 0)).valid;
    const items = normalisePage(v!.input, v!.page, NOW);
    expect(items[0]?.fields.date).toMatchObject({
      status: 'found',
      value: '2024-05-10',
      confidence: 'high',
    });
    expect(items[0]?.fields.validUntil).toMatchObject({ value: '2027-05-09', confidence: 'high' });
  });

  it('[FR-135] a 2-digit year off a passport is read day-month-year and lowered to low', () => {
    const [v] = validatePages(fixturePages('handwritten-date', 0)).valid;
    const items = normalisePage(v!.input, v!.page, NOW);
    expect(items[0]?.fields.date).toMatchObject({
      status: 'found',
      value: '2025-04-03',
      confidence: 'low',
    });
  });

  it('[FR-131] an impossible date becomes not_readable without a value', () => {
    const items = normaliseOne(
      page(0, 1, { items: [{ kind: 'vaccination', fields: { date: found('31/02/2025') } }] }),
    );
    expect(items[0]?.fields.date).toEqual({ status: 'not_readable' });
  });

  it('[FR-135] antiparasitic time becomes HH:MM, an unreadable time not_readable', () => {
    const ok = normaliseOne(
      page(0, 1, { items: [{ kind: 'antiparasitic', fields: { time: found('9h30') } }] }),
    );
    expect(ok[0]?.fields.time?.value).toBe('09:30');
    const bad = normaliseOne(
      page(0, 1, { items: [{ kind: 'antiparasitic', fields: { time: found('morning') } }] }),
    );
    expect(bad[0]?.fields.time).toEqual({ status: 'not_readable' });
  });

  it('[FR-131] identification numbers are normalised, with letters they are not_readable', () => {
    expect(normaliseNumber('250 269.800-000 678')).toBe('250269800000678');
    expect(normaliseNumber('25026980000067X')).toBeUndefined();
    const items = normaliseOne(
      page(0, 1, {
        items: [{ kind: 'identification', fields: { identificationNumber: found('FR-ABC123') } }],
      }),
    );
    expect(items[0]?.fields.identificationNumber).toEqual({ status: 'not_readable' });
  });

  it('keeps the box and never infers a missing validUntil (CL-12)', () => {
    const r = aggregate(fixturePages('rabies-no-valid-until', 0), baseContext);
    const f = r.proposals[0]?.fields;
    expect(f?.validUntil).toMatchObject({ status: 'not_found', requiresAck: true });
    expect(f?.validUntil?.value).toBeUndefined();
    expect(f?.date?.sources[0]?.box).toBeDefined();
  });

  it('foldText ignores case, accents and punctuation', () => {
    expect(foldText('Clinique du Parc!')).toBe('cliniqueduparc');
    expect(foldText(undefined)).toBe('');
  });
});
