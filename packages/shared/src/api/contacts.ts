// Vet contacts of 006 [FR-174] [FR-175] [FR-176].
// Mirrors components.schemas of specs/006-documents-vet-contacts/contracts/openapi.yaml.
// Every custom refine sets `params.code` (plan D19). The full phone check (default region = home country) and the
// ownership of the contact and pets (`contact_not_found`) belong to the service: the schema only rejects what can
// never be a phone number (loose syntactic check, no region).
import { z } from 'zod';
import { Id26Schema, InstantSchema } from './pets.ts';

import { CONTACT_LIMITS } from '../contacts/limits.ts';

// Bounds of the contract that no shared module owns (openapi: primaryForPetIds maxItems 20, list maxItems 100).
const CL = { ...CONTACT_LIMITS, primaryPetsMax: 20, listMax: 100 } as const;

/** Contract issue codes of the 006 contact schemas (ValidationIssue.code). */
export const CONTACT_ISSUE_CODES = [
  'too_long',
  'invalid_characters',
  'name_required',
  'invalid_phone',
  'invalid_email',
  'invalid_url',
  'too_many_pets',
  'duplicate_pet',
  'no_changes',
] as const;
export type ContactIssueCode = (typeof CONTACT_ISSUE_CODES)[number];

const addIssue = (
  ctx: z.RefinementCtx,
  c: ContactIssueCode,
  path: (string | number)[] = [],
  extra: Record<string, unknown> = {},
): void => {
  ctx.addIssue({ code: 'custom', message: c, path, params: { code: c, ...extra } });
};

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const HAS_CONTROL_EXCEPT_BREAKS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// `?`, `&`, `#` and `%` are refused as well: the address goes into a `mailto:` URL, where they would add headers
// (`?subject=`, `&body=`) or percent-escapes (security review L-2).
const EMAIL = /^[^\s@<>()[\]\\,;:"?&#%]+@[^\s@<>()[\]\\,;:"?&#%]+\.[^\s@<>()[\]\\,;:"?&#%]{2,}$/;

const trimmed = (inner: z.ZodType<string, string>) =>
  z
    .string()
    .transform((v) => v.trim())
    .pipe(inner);

const text = (max: number, allowBreaks = false) =>
  trimmed(
    z.string().superRefine((v, ctx) => {
      if (v.length > max) addIssue(ctx, 'too_long', [], { max });
      else if ((allowBreaks ? HAS_CONTROL_EXCEPT_BREAKS : HAS_CONTROL).test(v)) {
        addIssue(ctx, 'invalid_characters');
      }
    }),
  );

const LOOSE_PHONE_CHARS = /^\+?[0-9\s().\-/]+$/;
const LOOSE_PHONE = {
  test: (v: string): boolean => {
    if (!LOOSE_PHONE_CHARS.test(v)) return false;
    const digits = v.replace(/\D/g, '').length;
    return digits >= 5 && digits <= 15;
  },
};

const PhoneSchema = trimmed(
  z.string().superRefine((v, ctx) => {
    if (v.length > CL.phoneMax) {
      addIssue(ctx, 'too_long', [], { max: CL.phoneMax });
      return;
    }
    // Loose syntactic check only (R-07): the number is region-dependent, so the service re-parses it with the
    // owner's home country and decides. Here: allowed characters, 5 to 15 digits (E.164 maximum).
    if (v.length > 0 && !LOOSE_PHONE.test(v)) addIssue(ctx, 'invalid_phone');
  }),
);
const EmailSchema = trimmed(
  z.string().superRefine((v, ctx) => {
    if (v.length > CL.emailMax) addIssue(ctx, 'too_long', [], { max: CL.emailMax });
    else if (v.length > 0 && !EMAIL.test(v)) addIssue(ctx, 'invalid_email');
  }),
);
const WebsiteSchema = trimmed(
  z.string().superRefine((v, ctx) => {
    if (v.length > CL.websiteMax) {
      addIssue(ctx, 'too_long', [], { max: CL.websiteMax });
      return;
    }
    if (v.length === 0) return;
    let ok = false;
    try {
      const u = new URL(v);
      ok = (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.length > 0;
    } catch {
      ok = false;
    }
    if (!ok) addIssue(ctx, 'invalid_url');
  }),
);

const ClinicNameSchema = text(CL.clinicNameMax);
const VetNameSchema = text(CL.vetNameMax);
const AddressSchema = text(CL.addressMax, true);
const NotesSchema = text(CL.notesMax, true);

/** Empty text after trimming counts as absent (create) or as a request to clear (patch). */
const blank = (v: string | null | undefined): boolean => v === undefined || v === null || v === '';
const orUndefined = <T extends string>(v: T | undefined): T | undefined =>
  v === '' ? undefined : v;
const orNull = <T extends string>(v: T | null | undefined): T | null | undefined =>
  v === '' ? null : v;

export const ContactIdParamsSchema = z.strictObject({ contactId: Id26Schema });
export const PrimaryVetParamsSchema = z.strictObject({ petId: Id26Schema });

export const PrimaryForPetIdsSchema = z.array(Id26Schema).superRefine((a, ctx) => {
  if (a.length > CL.primaryPetsMax) {
    addIssue(ctx, 'too_many_pets', [], { max: CL.primaryPetsMax });
  } else if (new Set(a).size !== a.length) addIssue(ctx, 'duplicate_pet');
});

export const ContactCreateSchema = z
  .strictObject({
    clinicName: ClinicNameSchema.optional(),
    vetName: VetNameSchema.optional(),
    phone: PhoneSchema.optional(),
    email: EmailSchema.optional(),
    address: AddressSchema.optional(),
    website: WebsiteSchema.optional(),
    notes: NotesSchema.optional(),
    emergency: z.boolean().default(false),
    primaryForPetIds: PrimaryForPetIdsSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (blank(v.clinicName) && blank(v.vetName)) addIssue(ctx, 'name_required', ['clinicName']);
  })
  .transform((v) => ({
    ...v,
    clinicName: orUndefined(v.clinicName),
    vetName: orUndefined(v.vetName),
    phone: orUndefined(v.phone),
    email: orUndefined(v.email),
    address: orUndefined(v.address),
    website: orUndefined(v.website),
    notes: orUndefined(v.notes),
  }));
export type ContactCreate = z.output<typeof ContactCreateSchema>;
export type ContactCreateInput = z.input<typeof ContactCreateSchema>;

const clearable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

export const ContactPatchSchema = z
  .strictObject({
    clinicName: clearable(ClinicNameSchema),
    vetName: clearable(VetNameSchema),
    phone: clearable(PhoneSchema),
    email: clearable(EmailSchema),
    address: clearable(AddressSchema),
    website: clearable(WebsiteSchema),
    notes: clearable(NotesSchema),
    emergency: z.boolean().optional(),
    primaryForPetIds: PrimaryForPetIdsSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (Object.values(v).every((x) => x === undefined)) {
      addIssue(ctx, 'no_changes');
      return;
    }
    // Both names cleared in the same patch: the contact would have none. A patch that clears one name only is
    // checked by the service against the stored contact.
    const cleared = (x: string | null | undefined): boolean => x === null || x === '';
    if (cleared(v.clinicName) && cleared(v.vetName)) addIssue(ctx, 'name_required', ['clinicName']);
  })
  .transform((v) => ({
    ...v,
    clinicName: orNull(v.clinicName),
    vetName: orNull(v.vetName),
    phone: orNull(v.phone),
    email: orNull(v.email),
    address: orNull(v.address),
    website: orNull(v.website),
    notes: orNull(v.notes),
  }));
export type ContactPatch = z.output<typeof ContactPatchSchema>;

export const ContactViewSchema = z.strictObject({
  contactId: Id26Schema,
  clinicName: z.string().optional(),
  vetName: z.string().optional(),
  phone: z.string().optional(),
  phoneE164: z
    .string()
    .regex(/^\+[1-9][0-9]{4,14}$/)
    .optional(),
  email: z.string().optional(),
  address: z.string().optional(),
  website: z.string().optional(),
  notes: z.string().optional(),
  emergency: z.boolean(),
  primaryForPetIds: z.array(Id26Schema),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
  version: z.number().int().min(1),
});
export type ContactView = z.infer<typeof ContactViewSchema>;

export const ContactListSchema = z.strictObject({
  items: z.array(ContactViewSchema).max(CL.listMax),
});
export type ContactList = z.infer<typeof ContactListSchema>;

/** `contactId: null` clears the primary vet. Ownership of the contact (`contact_not_found`) is the service's. */
export const PrimaryVetRequestSchema = z.strictObject({ contactId: Id26Schema.nullable() });
export type PrimaryVetRequest = z.infer<typeof PrimaryVetRequestSchema>;

export const PrimaryVetResponseSchema = z.strictObject({
  petId: Id26Schema,
  primaryVetContactId: Id26Schema.optional(),
});
export type PrimaryVetResponse = z.infer<typeof PrimaryVetResponseSchema>;

/** Optional `RecordView.vetContact`, resolved at read time. */
export const RecordVetContactSchema = z.strictObject({
  contactId: Id26Schema,
  clinicName: z.string().optional(),
  vetName: z.string().optional(),
  phoneE164: z.string().optional(),
  email: z.string().optional(),
  emergency: z.boolean(),
});
export type RecordVetContact = z.infer<typeof RecordVetContactSchema>;
