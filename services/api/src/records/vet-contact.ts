// `vetContactId` of a record (006, FR-176): the contact must exist in the caller's partition (`GetItem CONTACT#`).
// A missing or foreign contact is a 400 issue `contact_not_found` on `body.vetContactId` (never a 404 on the record).
import { contactExists } from '../contacts/repository.ts';
import { validationFailed } from '../platform/middleware/validate.ts';

/** Checks the id when it is set (a patch `null` or an absent id needs no read). */
export async function assertVetContact(sub: string, contactId: unknown): Promise<void> {
  if (typeof contactId !== 'string' || contactId === '') return;
  if (!(await contactExists(sub, contactId))) {
    throw validationFailed([{ path: ['body', 'vetContactId'], code: 'contact_not_found' }]);
  }
}
