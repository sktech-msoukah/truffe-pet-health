// Vet contact matching (CL-22, 006 CL-18) [FR-176].
import { matchVetContact, type VetMatchContact } from '@truffe-pet-health/shared/contacts/match';

import type { Proposal, VetMatchInfo } from './types.ts';

const text = (p: Pick<Proposal, 'fields'>, ...names: string[]): string | undefined => {
  for (const n of names) {
    const f = p.fields[n];
    if (f?.status === 'found' && f.value !== undefined) return f.value;
  }
  return undefined;
};

/** Vet and clinic names of a proposal (`vetName`, `prescriber` or `issuingVet`; `clinicName`). */
export function vetNamesOf(p: Pick<Proposal, 'fields'>): VetMatchInfo['names'] {
  const names: VetMatchInfo['names'] = {};
  const vet = text(p, 'vetName', 'prescriber', 'issuingVet');
  const clinic = text(p, 'clinicName');
  if (vet !== undefined) names.vetName = vet;
  if (clinic !== undefined) names.clinicName = clinic;
  return names;
}

/** Matches the proposal's vet and clinic with the caller's contacts. No name found: undefined (nothing to show). */
export function matchVet(
  p: Pick<Proposal, 'fields'>,
  contacts: readonly VetMatchContact[],
): VetMatchInfo | undefined {
  const names = vetNamesOf(p);
  if (names.vetName === undefined && names.clinicName === undefined) return undefined;
  const r = matchVetContact(names, [...contacts]);
  if (r.kind === 'match') {
    return {
      kind: 'match',
      contactIds: [r.contactId],
      chosenContactId: r.contactId,
      createContact: false,
      names,
    };
  }
  if (r.kind === 'candidates') {
    return { kind: 'candidates', contactIds: r.contactIds, createContact: false, names };
  }
  return { kind: 'none', contactIds: [], createContact: false, names };
}
