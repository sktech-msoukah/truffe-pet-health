// Tests of the 003 pet schemas [US-020] [US-021] [US-022] [US-023] [FR-048] to [FR-061].
import { describe, expect, it } from 'vitest';
import {
  CropRequestSchema,
  IdempotencyKeySchema,
  IdentificationCheckRequestSchema,
  IdentificationInputSchema,
  ListPetsQuerySchema,
  ListWeightsQuerySchema,
  PassportInputSchema,
  PetCreateSchema,
  PetDeletionRequestSchema,
  PetDetailSchema,
  PetIdParamsSchema,
  PetPageSchema,
  PetUpdateSchema,
  PhotoUploadRequestSchema,
  PhotoUploadStatusSchema,
  StatusChangeRequestSchema,
  WeightInputSchema,
  WeightParamsSchema,
  WeightListSchema,
  confirmNameMatches,
  etagOf,
  futureDateIssues,
  hasAtMostOneDecimal,
  isPhotoSizeAllowed,
} from './pets.ts';
import { IfMatchSchema } from './account.ts';

const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const NOW = '2026-12-23T10:00:00Z';

function issues(result: {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}) {
  return (result.error?.issues ?? []).map((i) => ({ path: i.path.join('.'), code: i.message }));
}

describe('[FR-048] [US-020] create and update a pet', () => {
  it('[FR-048] accepts a minimal pet and a complete one', () => {
    expect(PetCreateSchema.safeParse({ name: 'Rex', species: 'dog' }).success).toBe(true);
    const full = PetCreateSchema.safeParse({
      name: '  Rex ',
      species: 'dog',
      sex: 'male',
      neutered: false,
      birthDate: { date: '2022-05-14' },
      breed: 'Rottweiler',
      colour: 'noir et feu',
      notes: null,
      frenchCategory: 'cat2',
      identification: { type: 'microchip', number: '250 269 812 345 678', date: '2022-07-01' },
      passport: { number: 'FR-250-1234567', issueDate: '2019-05-10', country: 'FR' },
    });
    expect(full.success).toBe(true);
    if (full.success) expect(full.data.name).toBe('Rex');
  });
  it('[FR-048] flags a missing name and species with the code required', () => {
    const r = PetCreateSchema.safeParse({});
    expect(issues(r)).toEqual(
      expect.arrayContaining([
        { path: 'name', code: 'required' },
        { path: 'species', code: 'required' },
      ]),
    );
    expect(issues(PetCreateSchema.safeParse({ name: '   ', species: 'dog' }))).toEqual([
      { path: 'name', code: 'required' },
    ]);
  });
  it('[FR-048] bounds the fields', () => {
    const base = { name: 'Rex', species: 'dog' };
    expect(PetCreateSchema.safeParse({ ...base, name: 'x'.repeat(61) }).success).toBe(false);
    expect(PetCreateSchema.safeParse({ ...base, name: 'a\u0007b' }).success).toBe(false);
    expect(PetCreateSchema.safeParse({ ...base, species: 'horse' }).success).toBe(false);
    expect(PetCreateSchema.safeParse({ ...base, breed: 'x'.repeat(81) }).success).toBe(false);
    expect(PetCreateSchema.safeParse({ ...base, colour: 'x'.repeat(121) }).success).toBe(false);
    expect(PetCreateSchema.safeParse({ ...base, notes: 'x'.repeat(2001) }).success).toBe(false);
    expect(PetCreateSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
  it('[FR-048] birth date exact or approximate month, real calendar dates only', () => {
    const ok = (birthDate: unknown) =>
      PetCreateSchema.safeParse({ name: 'Rex', species: 'dog', birthDate }).success;
    expect(ok({ date: '2024-02-29' })).toBe(true);
    expect(ok({ month: '2022-05', approximate: true })).toBe(true);
    expect(ok({ date: '2023-02-29' })).toBe(false);
    expect(ok({ month: '2022-05', approximate: false })).toBe(false);
    expect(ok({ month: '2022-13', approximate: true })).toBe(false);
    expect(ok(null)).toBe(true);
  });
  it('[FR-048] future birth dates are caught against today in the owner zone', () => {
    expect(futureDateIssues({ birthDate: { date: '2026-12-24' } }, '2026-12-23')).toEqual([
      { path: 'birthDate', code: 'date_in_future' },
    ]);
    expect(
      futureDateIssues({ birthDate: { month: '2027-01', approximate: true } }, '2026-12-23'),
    ).toHaveLength(1);
    expect(
      futureDateIssues({ birthDate: { month: '2026-12', approximate: true } }, '2026-12-23'),
    ).toEqual([]);
    expect(futureDateIssues({ date: '2026-12-24', issueDate: '2027-01-01' }, '2026-12-23')).toEqual(
      [
        { path: 'date', code: 'date_in_future' },
        { path: 'issueDate', code: 'date_in_future' },
      ],
    );
  });
  it('[FR-053] an update needs at least one field and allows null to clear', () => {
    expect(PetUpdateSchema.safeParse({}).success).toBe(false);
    expect(PetUpdateSchema.safeParse({ breed: null, sex: null }).success).toBe(true);
    expect(PetUpdateSchema.safeParse({ name: 'Max' }).success).toBe(true);
  });
  it('[FR-051] [FR-058] the French category enum', () => {
    const c = (frenchCategory: unknown) => PetUpdateSchema.safeParse({ frenchCategory }).success;
    expect(c('none') && c('cat1') && c('cat2') && c(null)).toBe(true);
    expect(c('cat3')).toBe(false);
  });
});

describe('[FR-049] [FR-052] [US-020] identification', () => {
  it('[FR-049] accepts microchip and tattoo with optional fields', () => {
    expect(
      IdentificationInputSchema.safeParse({ type: 'microchip', number: '250269812345678' }).success,
    ).toBe(true);
    expect(
      IdentificationInputSchema.safeParse({
        type: 'tattoo',
        number: 'ABC123',
        date: '2011-07-02',
        location: 'ear',
        legible: true,
      }).success,
    ).toBe(true);
  });
  it('[FR-049] flags missing and oversized values', () => {
    expect(issues(IdentificationInputSchema.safeParse({}))).toEqual(
      expect.arrayContaining([
        { path: 'type', code: 'required' },
        { path: 'number', code: 'required' },
      ]),
    );
    expect(
      IdentificationInputSchema.safeParse({ type: 'microchip', number: 'x'.repeat(33) }).success,
    ).toBe(false);
    expect(IdentificationInputSchema.safeParse({ type: 'chip', number: '1' }).success).toBe(false);
  });
  it('[FR-052] the check request carries the number in the body', () => {
    expect(
      IdentificationCheckRequestSchema.safeParse({
        type: 'microchip',
        number: '98100012345',
        excludePetId: PET,
      }).success,
    ).toBe(true);
    expect(
      IdentificationCheckRequestSchema.safeParse({
        type: 'microchip',
        number: '1',
        excludePetId: 'x',
      }).success,
    ).toBe(false);
  });
});

describe('[FR-050] [US-021] passport', () => {
  it('[FR-050] accepts a passport and the override', () => {
    expect(
      PassportInputSchema.safeParse({
        number: 'FR-250-1234567',
        issueDate: '2019-05-10',
        issuingVet: 'Dr Martin',
        country: 'FR',
      }).success,
    ).toBe(true);
    expect(
      PassportInputSchema.safeParse({ number: 'X1', modelOverride: 'older-unknown' }).success,
    ).toBe(true);
    expect(PassportInputSchema.safeParse({ number: 'X1', modelOverride: null }).success).toBe(true);
  });
  it('[FR-050] refuses a bad override, country, number', () => {
    expect(PassportInputSchema.safeParse({ number: 'X1', modelOverride: 'legacy' }).success).toBe(
      false,
    );
    expect(PassportInputSchema.safeParse({ number: 'X1', country: 'ZZ' }).success).toBe(false);
    expect(PassportInputSchema.safeParse({ number: 'X1', country: 'fr' }).success).toBe(false);
    expect(issues(PassportInputSchema.safeParse({}))).toEqual([
      { path: 'number', code: 'required' },
    ]);
    expect(PassportInputSchema.safeParse({ number: 'x'.repeat(41) }).success).toBe(false);
  });
});

describe('[FR-054] [FR-055] [US-022] status and deletion', () => {
  it('[FR-054] status accepts active, deceased, rehomed only', () => {
    for (const status of ['active', 'deceased', 'rehomed']) {
      expect(StatusChangeRequestSchema.safeParse({ status }).success).toBe(true);
    }
    expect(StatusChangeRequestSchema.safeParse({ status: 'deleting' }).success).toBe(false);
  });
  it('[FR-055] deletion needs a confirmation name; the match is trimmed, NFC and case-sensitive (CL-12)', () => {
    expect(PetDeletionRequestSchema.safeParse({ confirmName: 'Rex' }).success).toBe(true);
    expect(issues(PetDeletionRequestSchema.safeParse({}))).toEqual([
      { path: 'confirmName', code: 'required' },
    ]);
    expect(confirmNameMatches(' Rex ', 'Rex')).toBe(true);
    expect(confirmNameMatches('rex', 'Rex')).toBe(false);
    expect(confirmNameMatches('Zoe\u0301', 'Zo\u00e9')).toBe(true);
  });
});

describe('[FR-056] [US-020] photo requests', () => {
  it('[FR-056] upload request: types and sizes', () => {
    expect(
      PhotoUploadRequestSchema.safeParse({ contentType: 'image/heic', sizeBytes: 4_194_304 })
        .success,
    ).toBe(true);
    expect(
      PhotoUploadRequestSchema.safeParse({ contentType: 'image/gif', sizeBytes: 10 }).success,
    ).toBe(false);
    expect(
      PhotoUploadRequestSchema.safeParse({ contentType: 'image/png', sizeBytes: 0 }).success,
    ).toBe(false);
    expect(
      PhotoUploadRequestSchema.safeParse({
        contentType: 'image/png',
        sizeBytes: 5,
        crop: { left: 0, top: 0, size: 1 },
      }).success,
    ).toBe(true);
  });
  it('[FR-056] [NFR-012] the size limit is applied by the handler (413), not by the schema', () => {
    expect(
      PhotoUploadRequestSchema.safeParse({ contentType: 'image/png', sizeBytes: 10_485_761 })
        .success,
    ).toBe(true);
    expect(isPhotoSizeAllowed(10_485_760)).toBe(true);
    expect(isPhotoSizeAllowed(10_485_761)).toBe(false);
    expect(isPhotoSizeAllowed(0)).toBe(false);
  });
  it('[FR-056] crop request and upload status', () => {
    expect(
      CropRequestSchema.safeParse({ photoId: PET, crop: { left: 0.1, top: 0.1, size: 0.5 } })
        .success,
    ).toBe(true);
    expect(CropRequestSchema.safeParse({ crop: { left: 0.1, top: 0.1, size: 0.5 } }).success).toBe(
      false,
    );
    expect(
      PhotoUploadStatusSchema.safeParse({ photoId: PET, status: 'rejected', reason: 'infected' })
        .success,
    ).toBe(true);
    expect(
      PhotoUploadStatusSchema.safeParse({ photoId: PET, status: 'rejected', reason: 'other' })
        .success,
    ).toBe(false);
  });
});

describe('[FR-059] [FR-060] [US-023] weights', () => {
  const w = (kg: unknown, date = '2026-11-20') => WeightInputSchema.safeParse({ date, kg });
  it('[FR-059] accepts one decimal in 0.1 to 150', () => {
    expect(w(23.4).success).toBe(true);
    expect(w(23).success).toBe(true);
    expect(w(0.1).success).toBe(true);
    expect(w(150).success).toBe(true);
    expect(w(0.3).success).toBe(true);
  });
  it('[FR-059] rejects 0, 200 and too many decimals (one_decimal_max)', () => {
    expect(w(0).success).toBe(false);
    expect(w(200).success).toBe(false);
    expect(issues(w(23.45))).toEqual([{ path: 'kg', code: 'one_decimal_max' }]);
    expect(hasAtMostOneDecimal(23.45)).toBe(false);
    expect(hasAtMostOneDecimal(23.4)).toBe(true);
  });
  it('[FR-059] date must be a real date; note up to 500', () => {
    expect(w(10, '2026-02-30').success).toBe(false);
    expect(
      WeightInputSchema.safeParse({ date: '2026-01-01', kg: 5, note: 'x'.repeat(501) }).success,
    ).toBe(false);
    expect(WeightInputSchema.safeParse({ date: '2026-01-01', kg: 5, note: null }).success).toBe(
      true,
    );
    expect(issues(WeightInputSchema.safeParse({}))).toEqual(
      expect.arrayContaining([{ path: 'kg', code: 'required' }]),
    );
  });
  it('[FR-059] a future date is reported against today in the owner zone', () => {
    expect(futureDateIssues({ date: '2026-12-24' }, '2026-12-23')).toEqual([
      { path: 'date', code: 'date_in_future' },
    ]);
    expect(futureDateIssues({ date: '2026-12-23' }, '2026-12-23')).toEqual([]);
  });
  it('[FR-060] range query', () => {
    expect(ListWeightsQuerySchema.safeParse({ from: '2026-01-01', to: '2026-12-31' }).success).toBe(
      true,
    );
    expect(ListWeightsQuerySchema.safeParse({}).success).toBe(true);
    expect(ListWeightsQuerySchema.safeParse({ from: '2026-12-31', to: '2026-01-01' }).success).toBe(
      false,
    );
  });
  it('[FR-060] list response', () => {
    expect(
      WeightListSchema.safeParse({
        items: [
          {
            weightId: PET,
            date: '2026-11-20',
            kg: 23.4,
            version: 1,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        count: 1,
        max: 1000,
        readOnly: false,
      }).success,
    ).toBe(true);
  });
});

describe('[NFR-034] headers and query', () => {
  it('[NFR-034] Idempotency-Key 8-64 characters', () => {
    expect(IdempotencyKeySchema.safeParse('abcd1234').success).toBe(true);
    expect(IdempotencyKeySchema.safeParse('short').success).toBe(false);
    expect(IdempotencyKeySchema.safeParse('a'.repeat(65)).success).toBe(false);
    expect(IdempotencyKeySchema.safeParse('bad key!!').success).toBe(false);
  });
  it('[NFR-034] path ids accept deterministic ids starting with Z and refuse I, L, O, U', () => {
    expect(PetIdParamsSchema.safeParse({ petId: 'ZQ7Z2M9C1K8T3N6V0B5X2R7W1H' }).success).toBe(true);
    expect(PetIdParamsSchema.safeParse({ petId: 'IQ7Z2M9C1K8T3N6V0B5X2R7W1H' }).success).toBe(
      false,
    );
    expect(
      WeightParamsSchema.safeParse({
        petId: 'ZQ7Z2M9C1K8T3N6V0B5X2R7W1H',
        weightId: '8Q7Z2M9C1K8T3N6V0B5X2R7W1H',
      }).success,
    ).toBe(true);
  });
  it('[NFR-034] If-Match is parsed to a version and the ETag is quoted', () => {
    expect(IfMatchSchema.parse('"v3"')).toBe(3);
    expect(etagOf(3)).toBe('"v3"');
  });
  it('[FR-057] list query defaults to the active view and bounds the page size', () => {
    expect(ListPetsQuerySchema.parse({})).toEqual({ view: 'active' });
    expect(ListPetsQuerySchema.parse({ view: 'archived', limit: '25' })).toEqual({
      view: 'archived',
      limit: 25,
    });
    expect(ListPetsQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(ListPetsQuerySchema.safeParse({ view: 'all' }).success).toBe(false);
  });
});

describe('[FR-053] [FR-054] [FR-057] responses', () => {
  it('[FR-057] list page with limits', () => {
    expect(
      PetPageSchema.safeParse({
        items: [{ petId: PET, name: 'Rex', species: 'dog', status: 'active', updatedAt: NOW }],
        limits: { activePets: 1, maxActivePets: 20 },
      }).success,
    ).toBe(true);
  });
  it('[FR-053] pet detail with derived statuses', () => {
    const r = PetDetailSchema.safeParse({
      pet: {
        petId: PET,
        name: 'Rex',
        species: 'dog',
        status: 'active',
        createdAt: NOW,
        updatedAt: NOW,
        version: 3,
        birthDate: { date: '2022-05-14' },
      },
      passport: { number: 'X1', passportId: PET, version: 1, updatedAt: NOW },
      derived: {
        frenchCategoryApplicable: true,
        readOnly: false,
        passport: {
          model: 'legacy-577-2013',
          modelDerived: true,
          acceptance: 'accepted_transitional',
          until: '2028-01-01',
          provisional: true,
        },
      },
      warnings: [{ code: 'identification_duplicate', pets: [{ petId: PET, name: 'Max' }] }],
    });
    expect(r.success).toBe(true);
    expect(PetDetailSchema.safeParse({ pet: {}, derived: {}, warnings: [] }).success).toBe(false);
  });
});

describe('[FR-174] primaryVetContactId on the pet view (006)', () => {
  const pet = {
    petId: PET,
    name: 'Rex',
    species: 'dog',
    status: 'active',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  const detail = (p: object) => ({
    pet: p,
    derived: { frenchCategoryApplicable: false, readOnly: false },
    warnings: [],
  });
  it('[FR-174] is optional and must be an id', () => {
    expect(PetDetailSchema.safeParse(detail(pet)).success).toBe(true);
    expect(PetDetailSchema.safeParse(detail({ ...pet, primaryVetContactId: PET })).success).toBe(
      true,
    );
    expect(PetDetailSchema.safeParse(detail({ ...pet, primaryVetContactId: 'x' })).success).toBe(
      false,
    );
  });
  it('[FR-174] is not writable through the pet update (set through PUT /primary-vet)', () => {
    expect(PetUpdateSchema.safeParse({ name: 'Rex', primaryVetContactId: PET }).success).toBe(
      false,
    );
  });
});
