// Vet contacts at confirm (007 CL-22; 006 CL-18) [FR-176]: a contact is created only when the owner ticked "Add as a new
// contact" on the proposal, through the 006 `createContact` with the deterministic key `imp-<importId>-vet-<sha8>` (the same
// names on several proposals give one contact, a resume finds it again). The 100-contact limit skips the creation: the
// record is saved with the vet texts only. A chosen existing contact is only linked. Names never reach a log.
import { createHash } from 'node:crypto';
import { LimitReachedError } from '../../platform/errors.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { createContact } from '../../contacts/service.ts';
import { vetContactIdOf } from '../review-model.ts';

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;

const normalise = (text: string | undefined): string =>
  (text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

/** `imp-<importId>-vet-<sha8(normalised names)>`. */
export const contactKeyOf = (
  importId: string,
  vetName: string | undefined,
  clinicName: string | undefined,
): string =>
  `imp-${importId}-vet-${createHash('sha256')
    .update(`${normalise(vetName)}|${normalise(clinicName)}`, 'utf8')
    .digest('hex')
    .slice(0, 8)}`;

export interface VetContactResult {
  /** The contact the record links to (a chosen existing one, or the one created now). */
  vetContactId?: string;
  /** Set only when this proposal's contact was created (or found again by its key). */
  createdContactId?: string;
  /** The 100-contact limit refused the creation. */
  skipped?: boolean;
}

export async function resolveVetContact(input: {
  sub: string;
  importId: string;
  proposal: PlainItem;
  now: Date;
  correlationId?: string | undefined;
}): Promise<VetContactResult> {
  const chosen = vetContactIdOf(input.proposal);
  if (chosen !== undefined) return { vetContactId: chosen };
  const vm = rec(input.proposal.vetMatch);
  if (vm?.createContact !== true) return {};
  const names = rec(vm.names) ?? {};
  const vetName = str(names.vetName);
  const clinicName = str(names.clinicName);
  if (vetName === undefined && clinicName === undefined) return {};
  try {
    const created = await createContact(
      input.sub,
      {
        ...(clinicName === undefined ? {} : { clinicName }),
        ...(vetName === undefined ? {} : { vetName }),
      },
      {
        idempotencyKey: contactKeyOf(input.importId, vetName, clinicName),
        now: input.now,
        correlationId: input.correlationId,
      },
    );
    return { vetContactId: created.contact.contactId, createdContactId: created.contact.contactId };
  } catch (err) {
    if (err instanceof LimitReachedError) return { skipped: true };
    throw err;
  }
}
