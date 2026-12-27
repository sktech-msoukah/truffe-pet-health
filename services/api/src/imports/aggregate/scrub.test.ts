import { describe, expect, it } from 'vitest';

import { OWNER_STRINGS } from '../../../../../tests/fixtures/imports/owner-strings.ts';
import { aggregate } from './index.ts';
import { looksPersonal, scrubField } from './scrub.ts';
import { baseContext, fixturePages, found, page } from './test-helpers.ts';

describe('scrub (CL-10)', () => {
  it('[FR-127] date and time fields are not phone numbers; free text still is', () => {
    expect(looksPersonal('validUntil', '09.05.2027', 'rabies_vaccination')).toBe(false);
    expect(looksPersonal('date', '01-02-2026', 'rabies_vaccination')).toBe(false);
    expect(looksPersonal('time', '09.30')).toBe(false);
    expect(looksPersonal('clinicName', '06 12 34 56 78', 'rabies_vaccination')).toBe(true);
    expect(looksPersonal('validUntil', 'jean@example.org', 'rabies_vaccination')).toBe(true);
  });

  it('[FR-129] an owner page yields no item and no proposal', () => {
    const r = aggregate(fixturePages('owner-page', 0), baseContext);
    expect(r.proposals).toEqual([]);
    expect(r.groups).toEqual([]);
  });

  it('[FR-129] drops even the items of a page whose section is owner', () => {
    const r = aggregate(
      [
        page(0, 1, {
          docType: 'eu_passport_legacy',
          section: 'owner',
          items: [{ kind: 'identification', fields: { name: found('Whoever') } }],
        }),
      ],
      baseContext,
    );
    expect(r.proposals).toEqual([]);
  });

  it('[NFR-021] no owner string reaches the aggregated result of any fixture', () => {
    const files = [
      'owner-page',
      'passport-legacy-identification',
      'passport-legacy-rabies',
      'prompt-injection',
      'stamped-batch',
      'prescription-2p',
    ];
    const pages = files.flatMap((f, i) => fixturePages(f, i));
    const json = JSON.stringify(aggregate(pages, baseContext));
    for (const s of OWNER_STRINGS) expect(json).not.toContain(s);
  });

  it('[FR-129] clears email addresses and phone numbers wherever they appear', () => {
    expect(looksPersonal('clinicName', 'info@clinic.example')).toBe(true);
    expect(looksPersonal('clinicName', '+33 6 12 34 56 78')).toBe(true);
    expect(looksPersonal('clinicName', '06 12 34 56 78')).toBe(true);
    expect(looksPersonal('vetName', '+00 555 010 0199')).toBe(true);
    expect(looksPersonal('clinicName', 'Clinique du Parc')).toBe(false);
    expect(scrubField('vetName', found('a@b.example'))).toEqual({ status: 'not_found' });
  });

  it('does not take a chip number or a batch for a phone number', () => {
    expect(looksPersonal('identificationNumber', '0250269800000678')).toBe(false);
    expect(looksPersonal('batch', '0612345678')).toBe(false);
    expect(looksPersonal('product', 'Vaxirab Demo')).toBe(false);
  });
});
