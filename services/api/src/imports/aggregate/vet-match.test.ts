import { describe, expect, it } from 'vitest';

import { aggregate } from './index.ts';
import { baseContext, fixturePages, found, page } from './test-helpers.ts';
import { matchVet, vetNamesOf } from './vet-match.ts';

const f = (value: string) => ({ status: 'found' as const, value, sources: [], requiresAck: false });
const contacts = [
  { contactId: 'c1', clinicName: 'Clinique du Parc' },
  { contactId: 'c2', clinicName: 'Clinique Centrale', vetName: 'Dr Martin' },
  { contactId: 'c3', clinicName: 'Cabinet Martin', vetName: 'Dr Martin' },
];

describe('vet match (CL-22)', () => {
  it('[FR-176] "Clinique du Parc" matches the contact', () => {
    expect(matchVet({ fields: { clinicName: f('Clinique du Parc') } }, contacts)).toMatchObject({
      kind: 'match',
      contactIds: ['c1'],
      chosenContactId: 'c1',
      createContact: false,
    });
  });

  it('[FR-176] several loose matches are candidates, nothing chosen', () => {
    const r = matchVet({ fields: { vetName: f('Dr Martin') } }, contacts);
    expect(r?.kind).toBe('candidates');
    expect(r?.contactIds).toEqual(['c2', 'c3']);
    expect(r?.chosenContactId).toBeUndefined();
  });

  it('[FR-176] unknown clinic: none, creation off by default', () => {
    expect(matchVet({ fields: { clinicName: f('Demo Vet Clinic') } }, contacts)).toMatchObject({
      kind: 'none',
      createContact: false,
      names: { clinicName: 'Demo Vet Clinic' },
    });
  });

  it('no vet and no clinic found: no vet match at all; prescriber and issuingVet count as vet', () => {
    expect(matchVet({ fields: {} }, contacts)).toBeUndefined();
    expect(vetNamesOf({ fields: { prescriber: f('Dr X') } })).toEqual({ vetName: 'Dr X' });
    expect(vetNamesOf({ fields: { issuingVet: f('Dr Y') } })).toEqual({ vetName: 'Dr Y' });
  });

  it('[FR-176] aggregate sets vetMatch on the rabies proposal of the fixture', () => {
    const r = aggregate(fixturePages('passport-legacy-rabies', 0), {
      ...baseContext,
      contacts: [{ contactId: 'c9', clinicName: 'Demo Vet Clinic' }],
    });
    expect(r.proposals[0]?.vetMatch).toMatchObject({ kind: 'match', chosenContactId: 'c9' });
    const none = aggregate(
      [page(0, 1, { items: [{ kind: 'vaccination', fields: { date: found('01/03/2026') } }] })],
      baseContext,
    );
    expect(none.proposals[0]?.vetMatch).toBeUndefined();
  });
});
