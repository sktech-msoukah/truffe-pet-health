// Contact view (FR-174, FR-175): `primaryForPetIds` is derived from the pets (D10), `phoneE164` is stored.
import { ContactViewSchema, type ContactView } from '@truffe-pet-health/shared/api/contacts';
import type { ContactItem } from './repository.ts';

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined;

/** Builds the wire view. Optional texts that are absent stay absent. `primaryForPetIds` is sorted (stable). */
export function toContactView(item: ContactItem, primaryForPetIds: readonly string[]): ContactView {
  const view = {
    contactId: String(item.contactId),
    clinicName: text(item.clinicName),
    vetName: text(item.vetName),
    phone: text(item.phone),
    phoneE164: text(item.phoneE164),
    email: text(item.email),
    address: text(item.address),
    website: text(item.website),
    notes: text(item.notes),
    emergency: item.emergency === true,
    primaryForPetIds: [...primaryForPetIds].sort(),
    createdAt: String(item.createdAt),
    updatedAt: String(item.updatedAt),
    version: Number(item.version),
  };
  return ContactViewSchema.parse(
    Object.fromEntries(Object.entries(view).filter(([, v]) => v !== undefined)),
  );
}
