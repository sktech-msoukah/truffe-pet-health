// Helpers of the contact screens [FR-174] [FR-175] (CL-14, CL-15, CL-16): display name, ordering, maps platform.
import { detectMapsPlatform, type MapsPlatform } from '@truffe-pet-health/shared/contacts/maps';
import { type ContactView } from '../../api/contacts.ts';

type NameFields = Pick<ContactView, 'clinicName' | 'vetName'>;

/** "Clinic – Vet", the one that exists, or the translated fallback. */
export function contactName(contact: NameFields, unnamed: string): string {
  const parts = [contact.clinicName, contact.vetName].filter((p): p is string => Boolean(p));
  return parts.length > 0 ? parts.join(' – ') : unnamed;
}

/** Emergency clinics first, then name order (CL-15). Returns a new array. */
export function sortContacts(items: readonly ContactView[], lang: string): ContactView[] {
  const key = (c: ContactView): string => `${c.clinicName ?? ''} ${c.vetName ?? ''}`.trim();
  return [...items].sort(
    (a, b) =>
      Number(b.emergency) - Number(a.emergency) || key(a).localeCompare(key(b), lang || undefined),
  );
}

export function currentMapsPlatform(): MapsPlatform {
  if (typeof navigator === 'undefined') return 'other';
  return detectMapsPlatform(navigator.userAgent, navigator.maxTouchPoints);
}

// Same character classes as the shared `EMAIL` schema (no `?`, `&`, `#`, `%`): a header-injecting address never passes.
const EMAIL = /^[^\s@<>()[\]\,;:"?&#%]+@[^\s@<>()[\]\,;:"?&#%]+\.[^\s@<>()[\]\,;:"?&#%]{2,}$/;

/** `mailto:` link for a valid address (percent-encoded with `encodeURI`), or `undefined` so the caller shows text [L-2]. */
export function mailtoHref(email: string): string | undefined {
  const address = email.trim();
  return EMAIL.test(address) ? `mailto:${encodeURI(address)}` : undefined;
}
