// Proposal values, flags and target bodies of 007 (CL-16, CL-19, CL-20) [FR-136] [FR-138] [FR-139] [FR-140] [FR-142].
// Pure: the effective value of a field (the owner's edit, else the extracted value), the flagged fields that need an
// acknowledgement, the 005 / 003 create bodies mapped from a stored proposal, and the manual-entry validation of those
// bodies (the same Zod schemas and context checks as manual entry). Nothing here infers a value (CL-12): a text that
// no table recognises leaves the target field empty and the validation refuses it with an issue on `fields.<name>`.
import {
  IdentificationInputSchema,
  PetCreateSchema,
  type IdentificationInput,
} from '@truffe-pet-health/shared/api/pets';
import { RecordCreateSchema, ValenceSchema } from '@truffe-pet-health/shared/api/records';
import { EXTRACTION_FIELDS, type ItemKind } from '@truffe-pet-health/shared/imports/extraction';
import { requiresAck, unacknowledgedFields } from '@truffe-pet-health/shared/imports/flags';
import {
  CLINICAL_EXAMINATION_VISIT_TYPE,
  RABIES_VALENCES,
  mapTreatmentKind,
  mapValences,
  parseDuration,
  parseFrequency,
} from '@truffe-pet-health/shared/imports/mapping';
import { isIsoMicrochip } from '@truffe-pet-health/shared/pets/identification';
import { RECORD_LIMITS } from '@truffe-pet-health/shared/records/limits';
import { addLocalYears } from '@truffe-pet-health/shared/reminders/limits';
import type { Species } from '@truffe-pet-health/shared/pets/species';
import { daysBetween } from '@truffe-pet-health/shared/time/zone';
import { collectIssues, createAttributes, isFieldCategory } from '../records/fields.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { toValidationIssues, type ValidationIssue } from '../platform/middleware/validate.ts';
import { normaliseIdNumber } from '@truffe-pet-health/shared/model/keys';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** Fields the mapping adds to a proposal (CL-16): they can be acknowledged and edited like extracted ones. */
const SYNTHETIC_FIELDS: Readonly<Partial<Record<ItemKind, readonly string[]>>> = {
  vaccination: ['valences'],
  antiparasitic: ['administeredBy'],
  prescription: ['schedule'],
};

/** Every field name a proposal of this record type may carry, acknowledge or edit. */
export const fieldCatalogue = (kind: ItemKind): readonly string[] => [
  ...EXTRACTION_FIELDS[kind],
  ...(SYNTHETIC_FIELDS[kind] ?? []),
];

export const isImportRecordType = (v: unknown): v is ItemKind =>
  typeof v === 'string' && v in EXTRACTION_FIELDS;

/** `recordType` of a stored proposal (never throws: an unknown type reads as `clinical_examination`-less empty). */
export const kindOf = (p: PlainItem): ItemKind => String(p.recordType) as ItemKind;

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export const editedOf = (p: PlainItem): Record<string, unknown> => rec(p.edited) ?? {};
export const acknowledgedOf = (p: PlainItem): string[] =>
  Array.isArray(p.acknowledged)
    ? (p.acknowledged as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];

/** The owner's edit (an empty edit clears the value), else the extracted value when it was found. */
export function effective(p: PlainItem, name: string): string | undefined {
  const edited = editedOf(p);
  if (Object.hasOwn(edited, name)) {
    const v = edited[name];
    return typeof v === 'string' && v.trim() !== '' ? v : undefined;
  }
  const f = rec(rec(p.fields)?.[name]);
  return f?.status === 'found' ? str(f.value) : undefined;
}

// ---------------------------------------------------------------------------
// Flags (CL-19)
// ---------------------------------------------------------------------------

/** Fields that require an acknowledgement (before the owner's ticks and edits are applied). */
export function flaggedFields(p: PlainItem): string[] {
  const kind = kindOf(p);
  const fields = rec(p.fields) ?? {};
  const out = new Set<string>();
  for (const name of fieldCatalogue(kind)) {
    const f = rec(fields[name]);
    if (f !== undefined) {
      if (f.requiresAck === true) out.add(name);
    } else if (requiresAck(kind, name, undefined)) {
      out.add(name);
    }
  }
  // R-07: an antiparasitic kind that no table recognises is flagged (and refused by the validation below).
  if (kind === 'antiparasitic' && mapTreatmentKind(effective(p, 'treatmentKind')) === undefined) {
    out.add('treatmentKind');
  }
  return [...out];
}

/** Flagged fields that are neither ticked "Checked" nor edited. */
export function pendingFlags(p: PlainItem): string[] {
  return unacknowledgedFields(flaggedFields(p), acknowledgedOf(p), editedOf(p));
}

// ---------------------------------------------------------------------------
// Pet values (identification proposals)
// ---------------------------------------------------------------------------

const fold = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '');

const SPECIES_TEXT: Readonly<Record<string, Species>> = {
  dog: 'dog',
  chien: 'dog',
  chienne: 'dog',
  canine: 'dog',
  canis: 'dog',
  cat: 'cat',
  chat: 'cat',
  chatte: 'cat',
  feline: 'cat',
  felin: 'cat',
  ferret: 'ferret',
  furet: 'ferret',
};

/** `species` as written (FR, EN) to a 003 species; undefined when no table recognises it. */
export function mapSpecies(text: string | undefined): Species | undefined {
  if (text === undefined) return undefined;
  const t = fold(text);
  return SPECIES_TEXT[t];
}

/** `sex` as written to the 003 values; undefined when not recognised. */
export function mapSex(text: string | undefined): 'male' | 'female' | undefined {
  if (text === undefined) return undefined;
  const t = fold(text);
  if (['m', 'male', 'mal', 'masculin', 'macho', 'maschio', 'rude'].includes(t)) return 'male';
  if (['f', 'female', 'femelle', 'feminin', 'hembra', 'femmina', 'teef'].includes(t))
    return 'female';
  return undefined;
}

export interface PetValues {
  name?: string;
  species?: Species;
  sex?: 'male' | 'female';
  breed?: string;
  colour?: string;
  /** `YYYY-MM-DD`. */
  birthDate?: string;
  identification?: IdentificationInput;
  /** Normalised number of the identification, when present. */
  normalisedNumber?: string;
}

/** The pet values of an identification proposal (the owner's edits applied). */
export function petValuesOf(p: PlainItem): PetValues {
  const out: PetValues = {};
  const name = effective(p, 'name');
  if (name !== undefined) out.name = name.trim();
  const species = mapSpecies(effective(p, 'species'));
  if (species !== undefined) out.species = species;
  const sex = mapSex(effective(p, 'sex'));
  if (sex !== undefined) out.sex = sex;
  const breed = effective(p, 'breed');
  if (breed !== undefined) out.breed = breed;
  const colour = effective(p, 'colour');
  if (colour !== undefined) out.colour = colour;
  const birth = effective(p, 'dateOfBirth');
  if (birth !== undefined) out.birthDate = birth;
  const number = effective(p, 'identificationNumber');
  if (number !== undefined) {
    const t = fold(effective(p, 'identificationType') ?? '');
    const type: 'microchip' | 'tattoo' | undefined =
      t === 'microchip' || t === 'puce' || t === 'chip' || t === 'transponder'
        ? 'microchip'
        : t === 'tattoo' || t === 'tatouage' || t === 'tattoos'
          ? 'tattoo'
          : isIsoMicrochip(number)
            ? 'microchip'
            : undefined;
    if (type !== undefined) {
      const ident: Record<string, unknown> = { type, number };
      const date = effective(p, 'implantationDate');
      if (date !== undefined) ident.date = date;
      const location = effective(p, 'implantationLocation');
      if (location !== undefined) ident.location = location;
      out.identification = ident as unknown as IdentificationInput;
    }
    try {
      out.normalisedNumber = normaliseIdNumber(number);
    } catch {
      // an unusable number is reported by the validation
    }
  }
  return out;
}

/** Passport values of a `passport` proposal. */
export function passportValuesOf(p: PlainItem): {
  number?: string;
  issueDate?: string;
  issuingVet?: string;
  country?: string;
} {
  const out: { number?: string; issueDate?: string; issuingVet?: string; country?: string } = {};
  const number = effective(p, 'passportNumber');
  if (number !== undefined) out.number = number;
  const issueDate = effective(p, 'issueDate');
  if (issueDate !== undefined) out.issueDate = issueDate;
  const vet = effective(p, 'issuingVet');
  if (vet !== undefined) out.issuingVet = vet;
  const country = effective(p, 'country');
  if (country !== undefined) out.country = country.trim().toUpperCase();
  return out;
}

// ---------------------------------------------------------------------------
// Record bodies (CL-16)
// ---------------------------------------------------------------------------

const clean = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const valenceCodes = (text: string): string[] => {
  const out: string[] = [];
  for (const token of text.split(/[\s,;]+/).filter((t) => t !== '')) {
    const direct = ValenceSchema.safeParse(token);
    for (const code of direct.success ? [direct.data] : mapValences(token).valences) {
      if (!out.includes(code)) out.push(code);
    }
  }
  return out;
};

const ADMINISTERED_TEXT: Readonly<Record<string, 'owner' | 'vet'>> = {
  vet: 'vet',
  veterinarian: 'vet',
  veterinaire: 'vet',
  owner: 'owner',
  proprietaire: 'owner',
};

const ONGOING_TEXT = new Set([
  'ongoing',
  'encours',
  'encontinu',
  'continu',
  'indefinite',
  'indefini',
]);

export interface MappedBody {
  /** The 005 `RecordCreate` input (unvalidated), or undefined for a proposal that writes no record. */
  body?: Record<string, unknown>;
  /** Issues of the mapping itself (a value no table recognises), on `fields.<name>`. */
  issues: ValidationIssue[];
}

const fieldIssue = (name: string, code: string): ValidationIssue => ({
  path: ['fields', name],
  code,
});

/** The 005 create body of a record proposal, mapped per CL-16. `vetContactId` comes from the vet contact choice. */
export function mapRecordBody(p: PlainItem, vetContactId?: string): MappedBody {
  const kind = kindOf(p);
  const v = (name: string): string | undefined => effective(p, name);
  const issues: ValidationIssue[] = [];
  const vet = v('vetName');
  const clinic = v('clinicName');
  switch (kind) {
    case 'rabies_vaccination':
      return {
        body: clean({
          category: 'vaccination',
          date: v('date'),
          valences: [...RABIES_VALENCES],
          product: v('product'),
          manufacturer: v('manufacturer'),
          batch: v('batch'),
          validFrom: v('validFrom'),
          validUntil: v('validUntil'),
          vetName: vet,
          clinic,
          vetContactId,
        }),
        issues,
      };
    case 'vaccination': {
      const edited = Object.hasOwn(editedOf(p), 'valences');
      const fromText = edited ? [] : mapValences(v('valencesText')).valences;
      const synthetic = v('valences');
      const merged = [...fromText];
      for (const c of synthetic === undefined ? [] : valenceCodes(synthetic)) {
        if (!merged.includes(c)) merged.push(c);
      }
      if (merged.length === 0) issues.push(fieldIssue('valences', 'required'));
      return {
        body: clean({
          category: 'vaccination',
          date: v('date'),
          valences: merged.length === 0 ? undefined : merged,
          product: v('product'),
          batch: v('batch'),
          validUntil: v('validUntil'),
          vetName: vet,
          clinic,
          vetContactId,
        }),
        issues,
      };
    }
    case 'antiparasitic': {
      const type = mapTreatmentKind(v('treatmentKind'));
      if (type === undefined) issues.push(fieldIssue('treatmentKind', 'unmapped_treatment_kind'));
      const given = v('administeredBy');
      const administeredBy =
        given !== undefined
          ? ADMINISTERED_TEXT[fold(given)]
          : vet !== undefined || clinic !== undefined
            ? 'vet'
            : undefined;
      if (administeredBy === undefined) issues.push(fieldIssue('administeredBy', 'required'));
      return {
        body: clean({
          category: 'antiparasitic',
          date: v('date'),
          type,
          administeredBy,
          product: v('product'),
          time: v('time'),
          vetName: vet,
          clinic,
          vetContactId,
        }),
        issues,
      };
    }
    case 'prescription': {
      const frequency = parseFrequency(v('schedule') ?? v('frequencyText'));
      if (frequency === undefined) issues.push(fieldIssue('schedule', 'required'));
      const durationText = v('durationText');
      const duration = parseDuration(durationText);
      const ongoing = durationText !== undefined && ONGOING_TEXT.has(fold(durationText));
      if (duration === undefined && !ongoing) issues.push(fieldIssue('durationText', 'required'));
      return {
        body: clean({
          category: 'medication',
          medication: v('medication'),
          dosageText: v('dosageText'),
          schedule: frequency?.schedule,
          start: v('date'),
          end:
            duration !== undefined
              ? { type: 'days', count: duration.days }
              : ongoing
                ? { type: 'ongoing' }
                : undefined,
          prescriber: v('prescriber'),
          vetContactId,
        }),
        issues,
      };
    }
    case 'clinical_examination':
      return {
        body: clean({
          category: 'visit',
          status: 'completed',
          date: v('date'),
          visitType: CLINICAL_EXAMINATION_VISIT_TYPE,
          vetName: vet,
          clinic,
          vetContactId,
        }),
        issues,
      };
    default:
      return { issues };
  }
}

/** The body key of a 005 field back to the proposal field name the owner sees. */
const BODY_FIELD_TO_PROPOSAL_FIELD: Readonly<Record<string, string>> = {
  clinic: 'clinicName',
  type: 'treatmentKind',
  start: 'date',
  end: 'durationText',
  visitType: 'date',
  status: 'date',
  medication: 'medication',
};

export interface ValidationContext {
  /** The owner's local date. */
  today: string;
  timeZone: string;
  /** Species of the pet the record goes to (an existing pet, or the new pet's identification), when known. */
  species?: Species | undefined;
  /** The group is a new pet: its identification proposal needs a name and a species (FR-140, CL-15). */
  newPet?: boolean | undefined;
}

/**
 * Manual-entry validation of a record proposal (FR-140, CL-20): the 005 `RecordCreateSchema`, the field checks of
 * `records/fields.ts` and the course window of 005. Issues are on `fields.<name>` of the proposal.
 */
export function validateRecordProposal(
  p: PlainItem,
  ctx: ValidationContext,
  vetContactId?: string,
): ValidationIssue[] {
  const mapped = mapRecordBody(p, vetContactId);
  const issues = [...mapped.issues];
  if (mapped.body === undefined) return issues;
  const parsed = RecordCreateSchema.safeParse(mapped.body);
  if (!parsed.success) {
    for (const issue of toValidationIssues('body', parsed.error.issues)) {
      const key = String(issue.path[1] ?? '');
      const name = BODY_FIELD_TO_PROPOSAL_FIELD[key] ?? key;
      const already = issues.some((i) => i.path[1] === name);
      if (!already)
        issues.push({ path: ['fields', name, ...issue.path.slice(2)], code: issue.code });
    }
    return issues;
  }
  const body = parsed.data;
  if (body.category === 'medication') {
    if (
      body.start < addLocalYears(ctx.today, -RECORD_LIMITS.courseStartYearsBack) ||
      body.start > addLocalYears(ctx.today, RECORD_LIMITS.courseStartYearsAhead)
    ) {
      issues.push(fieldIssue('date', 'out_of_range'));
    }
    if (
      body.end.type === 'until' &&
      daysBetween(body.start, body.end.date) >= RECORD_LIMITS.courseDaysMax
    ) {
      issues.push(fieldIssue('durationText', 'out_of_range'));
    }
    return issues;
  }
  if (ctx.species !== undefined && isFieldCategory(body.category) && 'date' in body) {
    const field = { species: ctx.species, today: ctx.today, timeZone: ctx.timeZone };
    const attributes = createAttributes(body.category, body, field);
    for (const issue of collectIssues(
      { category: body.category, date: body.date, ...attributes },
      field,
    )) {
      const key = String(issue.path[issue.path[0] === 'body' ? 1 : 0] ?? '');
      const name = BODY_FIELD_TO_PROPOSAL_FIELD[key] ?? key;
      if (!issues.some((i) => i.path[1] === name))
        issues.push({ path: ['fields', name], code: issue.code });
    }
  }
  return issues;
}

/** Validation of an identification proposal: a new pet needs a name and a species; every present value must be usable. */
export function validateIdentificationProposal(
  p: PlainItem,
  ctx: ValidationContext,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const values = petValuesOf(p);
  const speciesText = effective(p, 'species');
  const sexText = effective(p, 'sex');
  if (speciesText !== undefined && values.species === undefined)
    issues.push(fieldIssue('species', 'invalid_species'));
  if (sexText !== undefined && values.sex === undefined)
    issues.push(fieldIssue('sex', 'invalid_value'));
  const number = effective(p, 'identificationNumber');
  if (number !== undefined) {
    if (values.identification === undefined)
      issues.push(fieldIssue('identificationNumber', 'invalid_format'));
    else {
      const parsed = IdentificationInputSchema.safeParse(values.identification);
      if (!parsed.success) {
        for (const i of toValidationIssues('body', parsed.error.issues)) {
          issues.push(
            fieldIssue(
              i.path[1] === 'number' ? 'identificationNumber' : 'implantationDate',
              i.code,
            ),
          );
        }
      } else if (values.normalisedNumber === undefined) {
        issues.push(fieldIssue('identificationNumber', 'invalid_format'));
      }
    }
  }
  if (ctx.newPet === true) {
    if (values.name === undefined) issues.push(fieldIssue('name', 'required'));
    if (values.species === undefined && !issues.some((i) => i.path[1] === 'species')) {
      issues.push(fieldIssue('species', 'required'));
    }
    if (values.name !== undefined && values.species !== undefined) {
      const parsed = PetCreateSchema.safeParse(
        clean({
          name: values.name,
          species: values.species,
          sex: values.sex,
          breed: values.breed,
          colour: values.colour,
          birthDate: values.birthDate === undefined ? undefined : { date: values.birthDate },
        }),
      );
      if (!parsed.success) {
        for (const i of toValidationIssues('body', parsed.error.issues)) {
          const key = String(i.path[1] ?? '');
          issues.push(fieldIssue(key === 'birthDate' ? 'dateOfBirth' : key, i.code));
        }
      }
    }
  }
  return issues;
}

/** Validation of a passport proposal: the passport number is required, the date and country must be usable. */
export function validatePassportProposal(p: PlainItem): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const v = passportValuesOf(p);
  if (v.number === undefined) issues.push(fieldIssue('passportNumber', 'required'));
  if (v.issueDate !== undefined && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v.issueDate)) {
    issues.push(fieldIssue('issueDate', 'invalid_date'));
  }
  if (v.country !== undefined && !/^[A-Z]{2}$/.test(v.country)) {
    issues.push(fieldIssue('country', 'invalid_country'));
  }
  return issues;
}

/** Every validation issue of a proposal (FR-140). */
export function validateProposal(
  p: PlainItem,
  ctx: ValidationContext,
  vetContactId?: string,
): ValidationIssue[] {
  const kind = kindOf(p);
  if (kind === 'identification') return validateIdentificationProposal(p, ctx);
  if (kind === 'passport') return validatePassportProposal(p);
  return validateRecordProposal(p, ctx, vetContactId);
}

/** The 005 record proposals of a kind (everything but identification and passport). */
export const isRecordProposal = (p: PlainItem): boolean =>
  kindOf(p) !== 'identification' && kindOf(p) !== 'passport';
