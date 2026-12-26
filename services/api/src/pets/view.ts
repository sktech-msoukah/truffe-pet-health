// Pet views: DynamoDB items → contract resources (PetSummary, PetDetail, Identification, Passport) [US-020] [US-021]
// [US-022] [FR-048] [FR-049] [FR-050] [FR-051] [FR-053] [FR-054] [FR-057]. Pure functions; dates are the owner's "today".
import type {
  BirthDate,
  Identification,
  PetDetail,
  PetPhoto,
  PetSummary,
  PetWarning,
  PassportSchema,
  PetRefSchema,
} from '@truffe-pet-health/shared/api/pets';
import { identificationStatus } from '@truffe-pet-health/shared/pets/identification';
import { passportStatus } from '@truffe-pet-health/shared/pets/passport';
import { isFrenchCategoryApplicable, type Species } from '@truffe-pet-health/shared/pets/species';
import type { z } from 'zod';
import type { PetMetaItem } from '../platform/ownership.ts';

type Passport = z.infer<typeof PassportSchema>;
type PetRef = z.infer<typeof PetRefSchema>;
type Item = Record<string, unknown>;

/**
 * Port to the presigned GET URLs of the photo renditions. T017 (`photo-urls.ts`) provides the implementation; the
 * handler entry point registers it with `setPetPhotoUrls`. Without registration there is no photo in the views.
 */
export interface PetPhotoUrls {
  /** Full photo block of the detail view (undefined when the pet has no photo). */
  photo(sub: string, meta: PetMetaItem): Promise<PetPhoto | undefined>;
  /** Thumbnail URL of the list (undefined when the pet has no photo). */
  thumbUrl(sub: string, meta: PetMetaItem): Promise<string | undefined>;
}

const noPhotos: PetPhotoUrls = {
  photo: () => Promise.resolve(undefined),
  thumbUrl: () => Promise.resolve(undefined),
};
let photoUrls: PetPhotoUrls = noPhotos;

export const setPetPhotoUrls = (port: PetPhotoUrls | undefined): void => {
  photoUrls = port ?? noPhotos;
};
export const getPetPhotoUrls = (): PetPhotoUrls => photoUrls;

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

export const petIdOf = (meta: Item): string => String(meta.PK).replace(/^PET#/, '');

/** True when the French category applies (dog and FR owner, CL-08). */
export const frenchCategoryApplicableFor = (meta: Item, homeCountry: string): boolean =>
  isFrenchCategoryApplicable(meta.species as Species, homeCountry);

export const birthDateOf = (meta: Item): BirthDate | undefined => {
  const value = str(meta.birthDate);
  if (value === undefined) return undefined;
  return meta.birthDateApproximate === true || value.length === 7
    ? { month: value.slice(0, 7), approximate: true }
    : { date: value };
};

/** Profile fields of `PetDetail.pet`. `frenchCategory` is shown only when it applies (CL-08). */
export const toPetResource = (
  meta: Item,
  frenchCategoryApplicable: boolean,
  options: { primaryVetDangling?: boolean } = {},
): PetDetail['pet'] => {
  const birthDate = birthDateOf(meta);
  const statusChangedAt = str(meta.statusChangedAt);
  const category = str(meta.frenchCategory);
  const primaryVet =
    options.primaryVetDangling === true ? undefined : str(meta.primaryVetContactId);
  return {
    petId: petIdOf(meta),
    name: String(meta.name),
    species: meta.species as Species,
    status: meta.status as PetDetail['pet']['status'],
    ...(typeof meta.sex === 'string' ? { sex: meta.sex as 'male' | 'female' | 'unknown' } : {}),
    ...(typeof meta.neutered === 'boolean' ? { neutered: meta.neutered } : {}),
    ...(birthDate === undefined ? {} : { birthDate }),
    ...(str(meta.breed) === undefined ? {} : { breed: String(meta.breed) }),
    ...(str(meta.colour) === undefined ? {} : { colour: String(meta.colour) }),
    ...(str(meta.notes) === undefined ? {} : { notes: String(meta.notes) }),
    ...(frenchCategoryApplicable && category !== undefined
      ? { frenchCategory: category as 'none' | 'cat1' | 'cat2' }
      : {}),
    ...(statusChangedAt === undefined ? {} : { statusChangedAt }),
    ...(primaryVet === undefined ? {} : { primaryVetContactId: primaryVet }),
    createdAt: String(meta.createdAt),
    updatedAt: String(meta.updatedAt),
    version: Number(meta.version),
  };
};

export const toSummary = (meta: Item, thumbUrl: string | undefined): PetSummary => {
  const statusChangedAt = str(meta.statusChangedAt);
  return {
    petId: petIdOf(meta),
    name: String(meta.name),
    species: meta.species as Species,
    status: meta.status as PetSummary['status'],
    ...(statusChangedAt === undefined ? {} : { statusChangedAt }),
    ...(thumbUrl === undefined ? {} : { thumbUrl }),
    updatedAt: String(meta.updatedAt),
  };
};

export const toIdentification = (item: Item): Identification => ({
  type: item.type as Identification['type'],
  number: String(item.number),
  ...(str(item.date) === undefined ? {} : { date: String(item.date) }),
  ...(str(item.location) === undefined ? {} : { location: String(item.location) }),
  ...(typeof item.legible === 'boolean' ? { legible: item.legible } : {}),
  normalisedNumber: String(item.normalisedNumber),
  version: Number(item.version),
  updatedAt: String(item.updatedAt),
});

export const toPassport = (item: Item): Passport => ({
  passportId: String(item.SK).replace(/^PASSPORT#/, ''),
  number: String(item.number),
  ...(str(item.issueDate) === undefined ? {} : { issueDate: String(item.issueDate) }),
  ...(str(item.issuingVet) === undefined ? {} : { issuingVet: String(item.issuingVet) }),
  ...(str(item.country) === undefined
    ? {}
    : { country: String(item.country) as Passport['country'] }),
  ...(item.modelOverride === 'older-unknown' ? { modelOverride: 'older-unknown' as const } : {}),
  version: Number(item.version),
  updatedAt: String(item.updatedAt),
});

/** Non-blocking warnings of an identification (CL-05, CL-06). */
export const identificationWarnings = (
  identification: Identification,
  duplicates: readonly PetRef[],
): PetWarning[] => {
  const status = identificationStatus(identification);
  const warnings: PetWarning[] = [];
  if (identification.type === 'microchip' && !status.isoCompliant) {
    warnings.push({ code: 'identification_not_iso' });
  }
  if (status.tattooEu === 'not_accepted') warnings.push({ code: 'tattoo_not_eu_accepted' });
  if (duplicates.length > 0) {
    warnings.push({ code: 'identification_duplicate', pets: duplicates.slice(0, 20) });
  }
  return warnings;
};

export interface DetailParts {
  meta: Item;
  identification?: Item | undefined;
  passport?: Item | undefined;
  photo?: PetPhoto | undefined;
  homeCountry: string;
  today: string;
  duplicates?: readonly PetRef[];
  /** True when `meta.primaryVetContactId` points to a contact that is gone: shown as none (006). */
  primaryVetDangling?: boolean | undefined;
}

/** Full `PetDetail` of a pet from its items. */
export const toDetail = (parts: DetailParts): PetDetail => {
  const applicable = frenchCategoryApplicableFor(parts.meta, parts.homeCountry);
  const identification =
    parts.identification === undefined ? undefined : toIdentification(parts.identification);
  const passport = parts.passport === undefined ? undefined : toPassport(parts.passport);
  return {
    pet: toPetResource(parts.meta, applicable, {
      primaryVetDangling: parts.primaryVetDangling === true,
    }),
    ...(identification === undefined ? {} : { identification }),
    ...(passport === undefined ? {} : { passport }),
    ...(parts.photo === undefined ? {} : { photo: parts.photo }),
    derived: {
      frenchCategoryApplicable: applicable,
      readOnly: parts.meta.status !== 'active',
      ...(identification === undefined
        ? {}
        : { identification: identificationStatus(identification) }),
      ...(passport === undefined ? {} : { passport: passportStatus(passport, parts.today) }),
    },
    warnings:
      identification === undefined
        ? []
        : identificationWarnings(identification, parts.duplicates ?? []),
  };
};

/** Name order of the lists: NFC lower-case name, then petId. */
export const comparePets = (a: Item, b: Item): number => {
  const na = String(a.name).normalize('NFC').toLowerCase();
  const nb = String(b.name).normalize('NFC').toLowerCase();
  if (na !== nb) return na < nb ? -1 : 1;
  return petIdOf(a) < petIdOf(b) ? -1 : petIdOf(a) > petIdOf(b) ? 1 : 0;
};
