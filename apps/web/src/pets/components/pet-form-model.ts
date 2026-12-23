// Form model of PetFormPage [US-020] [US-021] [FR-048] to [FR-058]: flat string values for the controls,
// conversion to the shared API shapes, and validation with the shared Zod schemas (same rules as the server).
import {
  PetCreateSchema,
  futureDateIssues,
  type IdentificationInput,
  type PassportInput,
  type PetCreate,
  type PetDetail,
  type PetUpdate,
} from '@truffe-pet-health/shared/api/pets';
import { type ZodError } from 'zod';

// A type alias (not an interface) so it stays assignable to the draft store's `Record<string, unknown>`.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type FormValues = {
  name: string;
  species: string;
  sex: string;
  neutered: string;
  approximate: boolean;
  birthDate: string;
  birthMonth: string;
  breed: string;
  colour: string;
  notes: string;
  frenchCategory: string;
  idType: string;
  idNumber: string;
  idDate: string;
  idLocation: string;
  idLegible: boolean;
  hasPassport: boolean;
  ppNumber: string;
  ppIssueDate: string;
  ppVet: string;
  ppCountry: string;
  ppOlder: boolean;
};

export type FieldKey = keyof FormValues;

/** Empty strings and `false` only: the draft store treats an untouched form as empty. */
export const EMPTY_VALUES: FormValues = {
  name: '',
  species: '',
  sex: '',
  neutered: '',
  approximate: false,
  birthDate: '',
  birthMonth: '',
  breed: '',
  colour: '',
  notes: '',
  frenchCategory: '',
  idType: '',
  idNumber: '',
  idDate: '',
  idLocation: '',
  idLegible: false,
  hasPassport: false,
  ppNumber: '',
  ppIssueDate: '',
  ppVet: '',
  ppCountry: '',
  ppOlder: false,
};

/** DOM ids of the controls (error summary links, `aria-describedby`). */
export const FIELD_IDS = {
  name: 'pet-name',
  species: 'pet-species',
  sex: 'pet-sex',
  neutered: 'pet-neutered',
  birthDate: 'pet-birth',
  breed: 'pet-breed',
  colour: 'pet-colour',
  notes: 'pet-notes',
  frenchCategory: 'pet-french-category',
  idType: 'pet-id-type',
  idNumber: 'pet-id-number',
  idDate: 'pet-id-date',
  idLocation: 'pet-id-location',
  ppNumber: 'pet-pp-number',
  ppIssueDate: 'pet-pp-issue-date',
  ppVet: 'pet-pp-vet',
  ppCountry: 'pet-pp-country',
} as const;

export const FIELD_ORDER: string[] = Object.keys(FIELD_IDS);

export function valuesFromDetail(detail: PetDetail): FormValues {
  const { pet, identification, passport } = detail;
  const birth = pet.birthDate;
  return {
    ...EMPTY_VALUES,
    name: pet.name,
    species: pet.species,
    sex: pet.sex ?? '',
    neutered: pet.neutered === true ? 'yes' : pet.neutered === false ? 'no' : '',
    approximate: birth !== null && birth !== undefined && 'month' in birth,
    birthDate: birth && 'date' in birth ? birth.date : '',
    birthMonth: birth && 'month' in birth ? birth.month : '',
    breed: pet.breed ?? '',
    colour: pet.colour ?? '',
    notes: pet.notes ?? '',
    frenchCategory: pet.frenchCategory ?? '',
    idType: identification?.type ?? '',
    idNumber: identification?.number ?? '',
    idDate: identification?.date ?? '',
    idLocation: identification?.location ?? '',
    idLegible: identification?.legible === true,
    hasPassport: passport !== undefined,
    ppNumber: passport?.number ?? '',
    ppIssueDate: passport?.issueDate ?? '',
    ppVet: passport?.issuingVet ?? '',
    ppCountry: passport?.country ?? '',
    ppOlder: passport?.modelOverride === 'older-unknown',
  };
}

export interface ValidationIssue {
  field: string;
  /** Catalogue key of the `pets` namespace (or `errors:`), with its parameters. */
  key: string;
  params?: Record<string, unknown>;
}

export interface BuildContext {
  mode: 'create' | 'edit';
  /** Offer and send the French category. */
  frenchCategoryApplicable: boolean;
  /** Today in the owner's time zone ('YYYY-MM-DD'). */
  today: string;
}

export interface BuiltForm {
  profile: PetCreate;
  update: PetUpdate;
  identification: IdentificationInput | null;
  passport: PassportInput | null;
}

const text = (value: string, mode: 'create' | 'edit'): string | null | undefined => {
  const trimmed = value.trim();
  if (trimmed !== '') return trimmed;
  return mode === 'edit' ? null : undefined;
};

function put<T extends object>(target: T, key: string, value: unknown): void {
  if (value !== undefined) (target as Record<string, unknown>)[key] = value;
}

export function buildIdentification(
  v: FormValues,
  mode: 'create' | 'edit',
): Record<string, unknown> | null {
  if (v.idType === '') return null;
  const out: Record<string, unknown> = { type: v.idType, number: v.idNumber };
  put(out, 'date', v.idDate === '' ? (mode === 'edit' ? null : undefined) : v.idDate);
  put(out, 'location', text(v.idLocation, mode));
  if (v.idType === 'tattoo') put(out, 'legible', v.idLegible);
  return out;
}

export function buildPassport(
  v: FormValues,
  mode: 'create' | 'edit',
): Record<string, unknown> | null {
  if (!v.hasPassport) return null;
  const out: Record<string, unknown> = { number: v.ppNumber };
  put(
    out,
    'issueDate',
    v.ppIssueDate === '' ? (mode === 'edit' ? null : undefined) : v.ppIssueDate,
  );
  put(out, 'issuingVet', text(v.ppVet, mode));
  const country = v.ppCountry.trim().toUpperCase();
  put(out, 'country', country === '' ? (mode === 'edit' ? null : undefined) : country);
  put(out, 'modelOverride', v.ppOlder ? 'older-unknown' : mode === 'edit' ? null : undefined);
  return out;
}

function candidate(v: FormValues, ctx: BuildContext): Record<string, unknown> {
  const out: Record<string, unknown> = { name: v.name, species: v.species };
  const { mode } = ctx;
  put(out, 'sex', v.sex === '' ? (mode === 'edit' ? null : undefined) : v.sex);
  put(
    out,
    'neutered',
    v.neutered === 'yes' ? true : v.neutered === 'no' ? false : mode === 'edit' ? null : undefined,
  );
  const birth = v.approximate ? v.birthMonth : v.birthDate;
  if (birth !== '') {
    out.birthDate = v.approximate ? { month: birth, approximate: true } : { date: birth };
  } else if (mode === 'edit') out.birthDate = null;
  put(out, 'breed', text(v.breed, mode));
  put(out, 'colour', text(v.colour, mode));
  put(out, 'notes', text(v.notes, mode));
  if (ctx.frenchCategoryApplicable && v.frenchCategory !== '') {
    out.frenchCategory = v.frenchCategory;
  }
  const identification = buildIdentification(v, mode);
  if (identification) out.identification = identification;
  const passport = buildPassport(v, mode);
  if (passport) out.passport = passport;
  return out;
}

function fieldOf(path: readonly PropertyKey[]): string {
  const [head, tail] = path;
  if (head === 'identification') {
    return (
      { type: 'idType', number: 'idNumber', date: 'idDate', location: 'idLocation' }[
        String(tail)
      ] ?? 'idNumber'
    );
  }
  if (head === 'passport') {
    return (
      {
        number: 'ppNumber',
        issueDate: 'ppIssueDate',
        issuingVet: 'ppVet',
        country: 'ppCountry',
        modelOverride: 'ppNumber',
      }[String(tail)] ?? 'ppNumber'
    );
  }
  return String(head ?? 'name');
}

function issueKey(
  field: string,
  issue: ZodError['issues'][number],
): Pick<ValidationIssue, 'key' | 'params'> {
  if (
    issue.message === 'required' ||
    (issue.code === 'invalid_type' && issue.input === undefined)
  ) {
    if (field === 'name') return { key: 'validation.nameRequired' };
    if (field === 'species') return { key: 'validation.speciesRequired' };
    return { key: 'validation.required' };
  }
  if (issue.code === 'too_big' && 'maximum' in issue) {
    return { key: 'validation.tooLong', params: { max: Number(issue.maximum) } };
  }
  if (issue.message === 'invalid_country') return { key: 'passport.countryHint' };
  if (issue.message === 'invalid_date' || issue.code === 'invalid_union') {
    return { key: 'validation.dateInvalid' };
  }
  if (issue.code === 'invalid_format' || issue.code === 'invalid_value') {
    if (field === 'name') return { key: 'validation.nameRequired' };
    if (field === 'species') return { key: 'validation.speciesRequired' };
    return { key: 'validation.required' };
  }
  return { key: 'validation.required' };
}

/** Validates with the shared schemas (`PetCreateSchema`, `futureDateIssues`). One issue per field. */
export function validateForm(
  v: FormValues,
  ctx: BuildContext,
): { ok: true; built: BuiltForm } | { ok: false; issues: ValidationIssue[] } {
  const raw = candidate(v, ctx);
  const parsed = PetCreateSchema.safeParse(raw);
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  const add = (issue: ValidationIssue): void => {
    if (seen.has(issue.field)) return;
    seen.add(issue.field);
    issues.push(issue);
  };
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = fieldOf(issue.path);
      add({ field, ...issueKey(field, issue) });
    }
  }
  const birth = v.approximate ? v.birthMonth : v.birthDate;
  for (const issue of futureDateIssues(
    {
      birthDate: raw.birthDate as PetCreate['birthDate'],
      issueDate: v.hasPassport && v.ppIssueDate !== '' ? v.ppIssueDate : undefined,
      date: undefined,
    },
    ctx.today,
  )) {
    if (issue.path === 'birthDate' && birth !== '') {
      add({ field: 'birthDate', key: 'validation.dateInFuture' });
    }
    if (issue.path === 'issueDate') add({ field: 'ppIssueDate', key: 'validation.dateInFuture' });
  }
  if (v.idType !== '' && v.idDate !== '' && v.idDate > ctx.today) {
    add({ field: 'idDate', key: 'validation.dateInFuture' });
  }
  if (!parsed.success || issues.length > 0) {
    return { ok: false, issues: issues.sort(byFieldOrder) };
  }
  const { identification, passport, ...profile } = parsed.data;
  return {
    ok: true,
    built: {
      profile: parsed.data,
      update: profile,
      identification: identification ?? null,
      passport: passport ?? null,
    },
  };
}

function byFieldOrder(a: ValidationIssue, b: ValidationIssue): number {
  return FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field);
}
