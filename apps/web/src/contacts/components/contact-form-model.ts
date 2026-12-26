// Form model of a contact [FR-174] (CL-14): values, bodies and validation with the shared Zod schemas (same refines
// and codes as the server). The full phone check (home country) stays with the service.
import {
  ContactCreateSchema,
  ContactPatchSchema,
  type ContactView,
} from '@truffe-pet-health/shared/api/contacts';
import { type ContactCreateBody, type ContactPatchBody } from '../../api/contacts.ts';

export const TEXT_FIELDS = [
  'clinicName',
  'vetName',
  'phone',
  'email',
  'website',
  'address',
  'notes',
] as const;
export type TextField = (typeof TEXT_FIELDS)[number];
export type FieldKey = TextField | 'emergency' | 'primaryForPetIds' | 'form';

export interface FormValues {
  clinicName: string;
  vetName: string;
  phone: string;
  email: string;
  website: string;
  address: string;
  notes: string;
  emergency: boolean;
  primaryForPetIds: string[];
}

export const EMPTY_VALUES: FormValues = {
  clinicName: '',
  vetName: '',
  phone: '',
  email: '',
  website: '',
  address: '',
  notes: '',
  emergency: false,
  primaryForPetIds: [],
};

export interface FieldIssue {
  field: FieldKey;
  code: string;
}

export const fieldId = (field: string): string => `contact-${field}`;

export function valuesFromContact(contact: ContactView): FormValues {
  return {
    clinicName: contact.clinicName ?? '',
    vetName: contact.vetName ?? '',
    phone: contact.phone ?? '',
    email: contact.email ?? '',
    website: contact.website ?? '',
    address: contact.address ?? '',
    notes: contact.notes ?? '',
    emergency: contact.emergency,
    primaryForPetIds: [...contact.primaryForPetIds],
  };
}

export function buildCreateBody(values: FormValues): ContactCreateBody {
  const body: ContactCreateBody = { emergency: values.emergency };
  for (const key of TEXT_FIELDS) {
    const value = values[key].trim();
    if (value !== '') body[key] = value;
  }
  if (values.primaryForPetIds.length > 0) body.primaryForPetIds = values.primaryForPetIds;
  return body;
}

/** Only the changed fields; a cleared text becomes `null`. */
export function buildPatchBody(values: FormValues, initial: FormValues): ContactPatchBody {
  const body: ContactPatchBody = {};
  for (const key of TEXT_FIELDS) {
    const now = values[key].trim();
    if (now === initial[key].trim()) continue;
    body[key] = now === '' ? null : now;
  }
  if (values.emergency !== initial.emergency) body.emergency = values.emergency;
  if ([...values.primaryForPetIds].sort().join() !== [...initial.primaryForPetIds].sort().join())
    body.primaryForPetIds = values.primaryForPetIds;
  return body;
}

const KNOWN_FIELDS = new Set<string>([...TEXT_FIELDS, 'emergency', 'primaryForPetIds']);

export function fieldOfPath(path: readonly PropertyKey[] | string): FieldKey {
  const parts = typeof path === 'string' ? path.split('.') : path.map(String);
  const hit = parts.find((p) => KNOWN_FIELDS.has(p));
  return (hit as FieldKey | undefined) ?? 'form';
}

export type Validation<B> = { ok: true; body: B } | { ok: false; issues: FieldIssue[] };

function toIssues(raw: readonly { path: readonly PropertyKey[]; message: string }[]): FieldIssue[] {
  const seen = new Set<FieldKey>();
  const out: FieldIssue[] = [];
  for (const issue of raw) {
    const field = fieldOfPath(issue.path);
    if (seen.has(field)) continue;
    seen.add(field);
    out.push({ field, code: /^[a-z_]+$/.test(issue.message) ? issue.message : 'invalid' });
  }
  return out;
}

export function validateCreate(values: FormValues): Validation<ContactCreateBody> {
  const body = buildCreateBody(values);
  const result = ContactCreateSchema.safeParse(body);
  return result.success ? { ok: true, body } : { ok: false, issues: toIssues(result.error.issues) };
}

export function validatePatch(
  values: FormValues,
  initial: FormValues,
): Validation<ContactPatchBody> {
  const body = buildPatchBody(values, initial);
  const result = ContactPatchSchema.safeParse(body);
  if (result.success) {
    // One name cleared while the other is empty too: the shared schema only sees the patch, so check the result.
    if (values.clinicName.trim() === '' && values.vetName.trim() === '')
      return { ok: false, issues: [{ field: 'clinicName', code: 'name_required' }] };
    return { ok: true, body };
  }
  return { ok: false, issues: toIssues(result.error.issues) };
}
