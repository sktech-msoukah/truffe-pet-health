// Vet contact service (006-O, 006-P, 006-Q; CL-14, CL-15, CL-18, CL-19) [FR-174] [FR-176] [NFR-010] [NFR-034].
// `createContact(sub, input, { idempotencyKey })` is exported for 007 (D12): the AI import calls it only after the
// owner confirms. Responses compute `primaryForPetIds` from the write, not from a GSI1 re-read (data-model 2.5).
import {
  ContactCreateSchema,
  type ContactCreateInput,
  type ContactPatch,
  type ContactView,
} from '@truffe-pet-health/shared/api/contacts';
import { CONTACT_LIMITS } from '@truffe-pet-health/shared/contacts/limits';
import { parsePhone } from '@truffe-pet-health/shared/contacts/phone';
import { ID_SCOPES } from '@truffe-pet-health/shared/model/keys';
import { isTransactionCanceled, transact } from '../pets/common.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { cancellationReasons, type CancellationReason } from '../platform/ddb-errors.ts';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
} from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { toValidationIssues, validationFailed } from '../platform/middleware/validate.ts';
import {
  applyContactUpdate,
  buildContactItem,
  clearPetPrimary,
  contactDeleteItem,
  contactLsi1,
  contactPutItem,
  contactUpdateItem,
  countersDecrementItem,
  countersIncrementItem,
  getContactItem,
  listContactItems,
  listPetPrimaries,
  petClearPrimaryItem,
  petSetPrimaryItem,
  petsNaming,
  readContactOwner,
  type ContactItem,
  type ContactUpdate,
  type TransactItem,
} from './repository.ts';
import { toContactView } from './view.ts';

export interface CreateContactOptions {
  /** `Idempotency-Key` of the request: the contact id derives from it. Never logged. */
  idempotencyKey: string;
  now?: Date;
  correlationId?: string | undefined;
  /** Called when the key is not a replay, before the write (the route's rate limit runs here, review MINOR-3). */
  admit?: (() => Promise<void>) | undefined;
}

export interface CreateContactResult {
  contact: ContactView;
  /** True when the same key had already created this contact (answer 200 + `Idempotent-Replay: true`). */
  replay: boolean;
}

const MAX_CLEAR_ROUNDS = 3;

/** Maps the failed `META` set items (reasons from `firstPet`): another owner or missing 404, not active 409. */
function mapPetSetFailures(
  reasons: readonly CancellationReason[],
  firstPet: number,
  count: number,
  sub: string,
): void {
  for (let i = firstPet; i < firstPet + count; i += 1) {
    const reason = reasons[i];
    if (reason?.code !== 'ConditionalCheckFailed') continue;
    const meta = reason.item;
    if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
    throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
  }
}

const phoneIssue = () => validationFailed([{ path: ['body', 'phone'], code: 'invalid_phone' }]);

/** `phoneE164` of a typed phone with the owner's home country as default region (CL-14, OQ-9). */
function e164Of(phone: string, homeCountry: string): string {
  const parsed = parsePhone(phone, homeCountry);
  if (!parsed.ok) throw phoneIssue();
  return parsed.e164;
}

// ---------------------------------------------------------------------------
// Create (006-P)
// ---------------------------------------------------------------------------

export async function createContact(
  sub: string,
  input: ContactCreateInput,
  options: CreateContactOptions,
): Promise<CreateContactResult> {
  const parsed = ContactCreateSchema.safeParse(input);
  if (!parsed.success) throw validationFailed(toValidationIssues('body', parsed.error.issues));
  const body = parsed.data;
  const now = (options.now ?? new Date()).toISOString();
  const contactId = idFromKey(sub, ID_SCOPES.contact, options.idempotencyKey);
  // Replay first (003 F-10): the contact of this key already exists, answered before any rate-limit decision.
  const stored = await getContactItem(sub, contactId);
  if (stored !== undefined) {
    const primaries = petsNaming(await listPetPrimaries(sub), contactId);
    return { contact: toContactView(stored, primaries), replay: true };
  }
  await options.admit?.();
  const owner = await readContactOwner(sub);
  const phoneE164 = body.phone === undefined ? undefined : e164Of(body.phone, owner.homeCountry);
  const petIds = body.primaryForPetIds ?? [];

  const item = buildContactItem({
    sub,
    contactId,
    fields: {
      clinicName: body.clinicName,
      vetName: body.vetName,
      phone: body.phone,
      phoneE164,
      email: body.email,
      address: body.address,
      website: body.website,
      notes: body.notes,
      emergency: body.emergency,
    },
    now,
  });

  try {
    await transact([
      contactPutItem(item),
      countersIncrementItem(sub, CONTACT_LIMITS.maxContactsPerAccount),
      ...petIds.map((petId) => petSetPrimaryItem(sub, petId, contactId, now)),
    ]);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    // Replay first (003 F-10): the contact of this key already exists.
    const put = reasons[0];
    if (put?.code === 'ConditionalCheckFailed' && put.item !== undefined) {
      if (put.item.ownerId !== sub) throw new NotFoundError();
      const primaries = petsNaming(await listPetPrimaries(sub), contactId);
      return { contact: toContactView(put.item, primaries), replay: true };
    }
    mapPetSetFailures(reasons, 2, petIds.length, sub);
    if (reasons[1]?.code === 'ConditionalCheckFailed') {
      throw new LimitReachedError({
        details: { limit: 'contacts', max: CONTACT_LIMITS.maxContactsPerAccount },
      });
    }
    throw err;
  }

  logger.info('contact created', {
    event: 'ContactWritten',
    correlationId: options.correlationId,
    contactId,
    op: 'create',
    primaryPets: petIds.length,
  });
  return { contact: toContactView(item, petIds), replay: false };
}

// ---------------------------------------------------------------------------
// Reads (006-O)
// ---------------------------------------------------------------------------

export async function getContact(sub: string, contactId: string): Promise<ContactView> {
  const item = await getContactItem(sub, contactId);
  if (item === undefined) throw new NotFoundError();
  return toContactView(item, petsNaming(await listPetPrimaries(sub), contactId));
}

/** Emergency first, then accent-insensitive by `clinicName ?? vetName` (CL-15). */
export async function listContacts(sub: string): Promise<ContactView[]> {
  const [owner, items, pets] = await Promise.all([
    readContactOwner(sub, false),
    listContactItems(sub),
    listPetPrimaries(sub),
  ]);
  const collator = new Intl.Collator(owner.language, { sensitivity: 'base' });
  const nameOf = (i: ContactItem): string =>
    typeof i.clinicName === 'string' && i.clinicName !== ''
      ? i.clinicName
      : typeof i.vetName === 'string'
        ? i.vetName
        : '';
  const sorted = [...items].sort((a, b) => {
    const ea = a.emergency === true ? 0 : 1;
    const eb = b.emergency === true ? 0 : 1;
    if (ea !== eb) return ea - eb;
    return (
      collator.compare(nameOf(a), nameOf(b)) ||
      String(a.contactId).localeCompare(String(b.contactId))
    );
  });
  return sorted.map((i) => toContactView(i, petsNaming(pets, String(i.contactId))));
}

// ---------------------------------------------------------------------------
// Patch (006-Q)
// ---------------------------------------------------------------------------

export interface PatchContactOptions {
  expectedVersion: number;
  now?: Date;
  correlationId?: string | undefined;
}

const conflictOf = async (sub: string, current: ContactItem): Promise<ConflictError> =>
  new ConflictError({
    details: {
      current: toContactView(
        current,
        petsNaming(await listPetPrimaries(sub), String(current.contactId)),
      ),
    },
  });

const TEXT_FIELDS = ['email', 'address', 'website', 'notes'] as const;

export async function patchContact(
  sub: string,
  contactId: string,
  patch: ContactPatch,
  options: PatchContactOptions,
): Promise<ContactView> {
  const now = (options.now ?? new Date()).toISOString();
  const stored = await getContactItem(sub, contactId);
  if (stored === undefined) throw new NotFoundError();
  if (stored.version !== options.expectedVersion) throw await conflictOf(sub, stored);

  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  const apply = (attr: string, value: string | null | undefined): void => {
    if (value === undefined) return;
    if (value === null) remove.push(attr);
    else set[attr] = value;
  };
  apply('clinicName', patch.clinicName);
  apply('vetName', patch.vetName);
  for (const f of TEXT_FIELDS) apply(f, patch[f]);
  if (patch.emergency !== undefined) set.emergency = patch.emergency;
  if (patch.phone !== undefined) {
    if (patch.phone === null) remove.push('phone', 'phoneE164');
    else {
      const owner = await readContactOwner(sub);
      set.phone = patch.phone;
      set.phoneE164 = e164Of(patch.phone, owner.homeCountry);
    }
  }

  // Names after the patch: at least one must remain (a patch that clears one name is checked against the stored one).
  const merged = { ...stored, ...set };
  for (const attr of remove) delete merged[attr];
  const hasName = (v: unknown): boolean => typeof v === 'string' && v !== '';
  if (!hasName(merged.clinicName) && !hasName(merged.vetName)) {
    throw validationFailed([{ path: ['body', 'clinicName'], code: 'name_required' }]);
  }
  if (patch.clinicName !== undefined || patch.vetName !== undefined) {
    set.LSI1SK = contactLsi1(merged, contactId);
  }
  const update: ContactUpdate = { set, remove };

  const currentPets = petsNaming(await listPetPrimaries(sub), contactId);
  const wanted = patch.primaryForPetIds;
  const toSet = wanted ?? [];
  let toClear = wanted === undefined ? [] : currentPets.filter((p) => !wanted.includes(p));

  for (let round = 0; ; round += 1) {
    const items: TransactItem[] = [
      contactUpdateItem({ sub, contactId, expectedVersion: options.expectedVersion, update, now }),
      ...toSet.map((p) => petSetPrimaryItem(sub, p, contactId, now)),
      ...toClear.map((p) => petClearPrimaryItem(sub, p, contactId, now)),
    ];
    try {
      await transact(items);
      break;
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const reasons = cancellationReasons(err);
      if (reasons[0]?.code === 'ConditionalCheckFailed') {
        const current = reasons[0].item;
        if (current?.ownerId !== sub) throw new NotFoundError();
        throw await conflictOf(sub, current);
      }
      mapPetSetFailures(reasons, 1, toSet.length, sub);
      // A clear whose condition failed: already cleared or replaced, ignored (data-model section 8).
      const clearStart = 1 + toSet.length;
      const failed = toClear.filter(
        (_, i) => reasons[clearStart + i]?.code === 'ConditionalCheckFailed',
      );
      if (failed.length === 0 || round + 1 >= MAX_CLEAR_ROUNDS) throw err;
      toClear = toClear.filter((p) => !failed.includes(p));
    }
  }

  logger.info('contact updated', {
    event: 'ContactWritten',
    correlationId: options.correlationId,
    contactId,
    op: 'patch',
  });
  return toContactView(applyContactUpdate(stored, update, now), wanted ?? currentPets);
}

// ---------------------------------------------------------------------------
// Delete (006-Q)
// ---------------------------------------------------------------------------

/**
 * Clears the primary vet of the pets naming the contact, then deletes it with its counter. Records keep their
 * `vetName`/`clinic` texts (CL-19). A pet set less than a second before the delete may keep a dangling id: readers
 * treat it as none.
 */
export async function deleteContact(
  sub: string,
  contactId: string,
  options: PatchContactOptions,
): Promise<void> {
  const now = (options.now ?? new Date()).toISOString();
  const stored = await getContactItem(sub, contactId);
  if (stored === undefined) throw new NotFoundError();
  if (stored.version !== options.expectedVersion) throw await conflictOf(sub, stored);

  // The conditional delete (version) comes first: a 409 leaves the pets untouched. The primary vets are cleared best
  // effort afterwards; a dangling `primaryVetContactId` already reads as none (D10).
  try {
    await transact([
      contactDeleteItem({ sub, contactId, expectedVersion: options.expectedVersion }),
      countersDecrementItem(sub),
    ]);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reason = cancellationReasons(err)[0];
    if (reason?.code === 'ConditionalCheckFailed') {
      if (reason.item?.ownerId !== sub) throw new NotFoundError();
      throw await conflictOf(sub, reason.item);
    }
    throw err;
  }
  let pets: string[] = [];
  try {
    pets = petsNaming(await listPetPrimaries(sub), contactId);
  } catch {
    // Best effort: the contact is already deleted; dangling ids read as none.
  }
  let cleared = 0;
  for (const petId of pets) {
    try {
      await clearPetPrimary(sub, petId, contactId, now);
      cleared += 1;
    } catch {
      logger.warn('primary vet left dangling after contact delete', {
        event: 'ContactPrimaryVetDangling',
        correlationId: options.correlationId,
        contactId,
      });
    }
  }
  logger.info('contact deleted', {
    event: 'ContactWritten',
    correlationId: options.correlationId,
    contactId,
    op: 'delete',
    clearedPets: cleared,
  });
}
