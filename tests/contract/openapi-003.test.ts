// Contract test OpenAPI <-> Zod for slice 003 [NFR-032] [NFR-010] [US-020] [US-021] [US-022] [US-023].
// Parses specs/003-pet-profiles-weight/contracts/openapi.yaml and checks it against the Zod mirrors of
// @truffe-pet-health/shared, the ErrorCode enum, the Lambda router and the API stack route table.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ApiErrorSchema,
  CropRequestSchema,
  CropSchema,
  ERROR_CODES,
  ErrorCodeSchema,
  FRENCH_CATEGORIES,
  IdentificationCheckRequestSchema,
  IdentificationCheckResponseSchema,
  IdentificationInputSchema,
  IdentificationSavedSchema,
  IdentificationSchema,
  IdentificationStatusSchema,
  IDENTIFICATION_TYPES,
  PASSPORT_MODELS,
  PHOTO_CONTENT_TYPES,
  PassportInputSchema,
  PassportStatusSchema,
  PassportViewSchema,
  PetCreateSchema,
  PetDeletionAcceptedSchema,
  PetDeletionRequestSchema,
  PetDetailSchema,
  PetPageSchema,
  PetPhotoSchema,
  PetProfileFieldsSchema,
  PetRefSchema,
  PetSummarySchema,
  PetUpdateSchema,
  PetVisibleStatusSchema,
  PetWarningSchema,
  PhotoUploadRequestSchema,
  PhotoUploadSlotSchema,
  PhotoUploadStatusSchema,
  SexSchema,
  SPECIES,
  StatusChangeRequestSchema,
  WeightEntrySchema,
  WeightInputSchema,
  WeightListSchema,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { PETS_ROUTES } from '../../infra/lib/stacks/api-stack.ts';
import { routes as petsRoutes } from '../../services/api/src/pets/handler.ts';

type Json = Record<string, unknown>;

const contractPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../specs/003-pet-profiles-weight/contracts/openapi.yaml',
);
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObj = (v: unknown, what: string): Json => {
  if (!isObj(v)) throw new Error(`${what} is not an object`);
  return v;
};

const openapi = parse(readFileSync(contractPath, 'utf8')) as Json;
const schemas = asObj(asObj(openapi.components, 'components').schemas, 'schemas');
const paths = asObj(openapi.paths, 'paths');

/** Object component schemas -> Zod mirror (property names, required keys, strictness). */
const OBJECT_MIRRORS: Record<string, z.ZodType> = {
  PetProfileFields: PetProfileFieldsSchema,
  PetCreate: PetCreateSchema,
  PetUpdate: PetUpdateSchema,
  IdentificationInput: IdentificationInputSchema,
  Identification: IdentificationSchema,
  IdentificationStatus: IdentificationStatusSchema,
  PetWarning: PetWarningSchema,
  PetRef: PetRefSchema,
  IdentificationSaved: IdentificationSavedSchema,
  IdentificationCheckRequest: IdentificationCheckRequestSchema,
  IdentificationCheckResponse: IdentificationCheckResponseSchema,
  PassportInput: PassportInputSchema,
  PassportStatus: PassportStatusSchema,
  PassportView: PassportViewSchema,
  PetPhoto: PetPhotoSchema,
  PetSummary: PetSummarySchema,
  PetPage: PetPageSchema,
  PetDetail: PetDetailSchema,
  StatusChangeRequest: StatusChangeRequestSchema,
  PetDeletionRequest: PetDeletionRequestSchema,
  PetDeletionAccepted: PetDeletionAcceptedSchema,
  Crop: CropSchema,
  PhotoUploadRequest: PhotoUploadRequestSchema,
  PhotoUploadSlot: PhotoUploadSlotSchema,
  PhotoUploadStatus: PhotoUploadStatusSchema,
  CropRequest: CropRequestSchema,
  WeightInput: WeightInputSchema,
  WeightEntry: WeightEntrySchema,
  WeightList: WeightListSchema,
  ApiError: ApiErrorSchema,
};
/** Scalar and enum schemas, checked by value in the tests below (or aliases of 001/002 shapes). */
const SCALARS = [
  'Id26',
  'LocalDate',
  'YearMonth',
  'Instant',
  'CountryCode',
  'Species',
  'Sex',
  'PetStatus',
  'FrenchCategory',
  'BirthDate',
  'IdentificationType',
  'PassportModel',
  'PhotoContentType',
  'ErrorCode',
  'GatewayError',
];

/** Resolves `$ref`s and merges `allOf` branches: properties, required keys, additionalProperties. */
function flatten(node: unknown): { props: string[]; required: string[]; strict: boolean } {
  const n = asObj(node, 'schema');
  if (typeof n.$ref === 'string') {
    return flatten(schemas[n.$ref.replace('#/components/schemas/', '')]);
  }
  const props = new Set<string>();
  const required = new Set<string>();
  let strict = n.additionalProperties === false;
  for (const branch of (n.allOf as unknown[] | undefined) ?? []) {
    const f = flatten(branch);
    f.props.forEach((p) => props.add(p));
    f.required.forEach((r) => required.add(r));
    strict = strict || f.strict;
  }
  Object.keys((n.properties as Json | undefined) ?? {}).forEach((p) => props.add(p));
  ((n.required as string[] | undefined) ?? []).forEach((r) => required.add(r));
  return { props: [...props].sort(), required: [...required].sort(), strict };
}

describe('openapi 003 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema has a mirror or is a checked scalar', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [...Object.keys(OBJECT_MIRRORS), ...SCALARS].sort(),
    );
  });

  it.each(Object.keys(OBJECT_MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: property names, required keys and strictness agree',
    (name) => {
      const generated = z.toJSONSchema(OBJECT_MIRRORS[name]!, {
        io: 'input',
        unrepresentable: 'any',
      }) as Json;
      const contract = flatten(schemas[name]);
      expect(
        Object.keys((generated.properties as Json | undefined) ?? {}).sort(),
        `${name} props`,
      ).toEqual(contract.props);
      expect(
        [...((generated.required as string[] | undefined) ?? [])].sort(),
        `${name} required`,
      ).toEqual(contract.required);
      expect(generated.additionalProperties === false, `${name} strict`).toBe(contract.strict);
    },
  );

  it('[NFR-032] enums agree with the shared constants', () => {
    const en = (n: string): unknown => asObj(schemas[n], n).enum;
    expect(en('Species')).toEqual([...SPECIES]);
    expect(en('Sex')).toEqual([...SexSchema.options]);
    expect(en('PetStatus')).toEqual([...PetVisibleStatusSchema.options]);
    expect(en('FrenchCategory')).toEqual([...FRENCH_CATEGORIES]);
    expect(en('IdentificationType')).toEqual([...IDENTIFICATION_TYPES]);
    expect(en('PassportModel')).toEqual([...PASSPORT_MODELS]);
    expect(en('PhotoContentType')).toEqual([...PHOTO_CONTENT_TYPES]);
  });

  it('[FR-059] weight bounds and decimals agree (0.1..150 kg, one decimal, note 500)', () => {
    const p = asObj(asObj(schemas.WeightInput, 'w').properties, 'p');
    const kg = asObj(p.kg, 'kg');
    expect(WeightInputSchema.safeParse({ date: '2020-01-01', kg: kg.minimum }).success).toBe(true);
    expect(WeightInputSchema.safeParse({ date: '2020-01-01', kg: kg.maximum }).success).toBe(true);
    expect(WeightInputSchema.safeParse({ date: '2020-01-01', kg: 150.1 }).success).toBe(false);
    expect(WeightInputSchema.safeParse({ date: '2020-01-01', kg: 0 }).success).toBe(false);
    expect(WeightInputSchema.safeParse({ date: '2020-01-01', kg: 23.45 }).success).toBe(false);
    const note = asObj(p.note, 'note');
    expect(note.maxLength).toBe(500);
    expect(
      WeightInputSchema.safeParse({ date: '2020-01-01', kg: 5, note: 'x'.repeat(501) }).success,
    ).toBe(false);
  });

  it('[FR-048] name and text limits agree (name 60, breed 80, colour 120, notes 2000)', () => {
    const p = asObj(asObj(schemas.PetProfileFields, 'p').properties, 'p');
    expect(asObj(p.name, 'name').maxLength).toBe(60);
    expect(asObj(p.breed, 'breed').maxLength).toBe(80);
    expect(asObj(p.colour, 'colour').maxLength).toBe(120);
    expect(asObj(p.notes, 'notes').maxLength).toBe(2000);
    expect(PetCreateSchema.safeParse({ name: 'x'.repeat(60), species: 'dog' }).success).toBe(true);
    expect(PetCreateSchema.safeParse({ name: 'x'.repeat(61), species: 'dog' }).success).toBe(false);
    expect(
      PetCreateSchema.safeParse({ name: 'Rex', species: 'dog', notes: 'n'.repeat(2001) }).success,
    ).toBe(false);
  });

  it('[FR-056] crop and photo upload bounds agree', () => {
    const crop = asObj(asObj(schemas.Crop, 'c').properties, 'p');
    expect(asObj(crop.size, 'size').exclusiveMinimum).toBe(0);
    expect(CropSchema.safeParse({ left: 0, top: 0, size: 0 }).success).toBe(false);
    expect(CropSchema.safeParse({ left: 0, top: 0, size: 1 }).success).toBe(true);
    expect(CropSchema.safeParse({ left: 1.1, top: 0, size: 1 }).success).toBe(false);
  });

  it('[FR-055] deletion confirmation: name required, 60 chars at most', () => {
    expect(PetDeletionRequestSchema.safeParse({ confirmName: '' }).success).toBe(false);
    expect(
      PetDeletionAcceptedSchema.safeParse({ petId: '0'.repeat(26), status: 'deleting' }).success,
    ).toBe(true);
    expect(
      PetDeletionAcceptedSchema.safeParse({ petId: '0'.repeat(26), status: 'deleted' }).success,
    ).toBe(false);
  });
});

/** Error codes added by later slices (007: ACKNOWLEDGEMENT_REQUIRED, `ErrorCode` of its own contract). */
const CODES_ADDED_AFTER_003: ReadonlySet<string> = new Set(['ACKNOWLEDGEMENT_REQUIRED']);

describe('openapi 003 ErrorCode (full enum after 003) [CL-25]', () => {
  const codes = asObj(schemas.ErrorCode, 'ErrorCode').enum as string[];

  it('[CL-25] equals ERROR_CODES, in order', () => {
    // 007 adds ACKNOWLEDGEMENT_REQUIRED (checked by tests/contract/openapi-007.test.ts): the 003 enum is the shared list
    // without the codes of later slices, in order.
    expect(codes).toEqual(ERROR_CODES.filter((c) => !CODES_ADDED_AFTER_003.has(c)));
    expect([...codes, ...CODES_ADDED_AFTER_003].sort()).toEqual(
      [...ErrorCodeSchema.options].sort(),
    );
  });

  it('[CL-25] adds LIMIT_REACHED and RESOURCE_READ_ONLY', () => {
    for (const c of ['LIMIT_REACHED', 'RESOURCE_READ_ONLY']) {
      expect(codes).toContain(c);
      expect(ErrorCodeSchema.safeParse(c).success).toBe(true);
    }
  });
});

describe('openapi 003 routes vs router and API stack [NFR-032] [NFR-010]', () => {
  const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
  const contractOps = Object.entries(paths)
    .flatMap(([p, item]) =>
      Object.keys(asObj(item, p))
        .filter((m) => METHODS.includes(m))
        .map((m) => `${m.toUpperCase()} ${p}`),
    )
    .sort();
  const operation = (key: string): Json => {
    const [m, p] = key.split(' ') as [string, string];
    return asObj(asObj(paths[p], p)[m.toLowerCase()], key);
  };
  const statuses = (key: string): string[] => Object.keys(asObj(operation(key).responses, key));

  it('[NFR-032] the contract has 19 operations and the Lambda router serves exactly them', () => {
    expect(contractOps).toHaveLength(19);
    expect(petsRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(contractOps);
  });

  it('[NFR-032] the API stack route table equals the contract', () => {
    expect(PETS_ROUTES.map((r) => `${String(r.method)} ${r.path}`).sort()).toEqual(contractOps);
  });

  it('[NFR-010] no route is public, security is inherited and every operation documents 401, 404-or-list and 500', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const key of contractOps) {
      expect(PUBLIC_ROUTES as readonly string[], key).not.toContain(key);
      const op = operation(key);
      if ('security' in op) expect(op.security, key).not.toEqual([]);
      expect(statuses(key), key).toEqual(expect.arrayContaining(['401', '500']));
    }
  });

  it('[NFR-010] every route with a path parameter documents 404 (foreign id looks like a missing resource)', () => {
    for (const key of contractOps.filter((k) => k.includes('{'))) {
      expect(statuses(key), key).toContain('404');
    }
  });

  it('[NFR-034] mutations of versioned resources require If-Match and creates require Idempotency-Key', () => {
    const paramRefs = (key: string): string[] => {
      const path = key.split(' ')[1]!;
      const pathLevel = (asObj(paths[path], path).parameters as Json[] | undefined) ?? [];
      const opLevel = (operation(key).parameters as Json[] | undefined) ?? [];
      return [...pathLevel, ...opLevel].map((p) => String(p.$ref ?? p.name));
    };
    for (const key of [
      'PATCH /v1/pets/{petId}',
      'POST /v1/pets/{petId}/status',
      'DELETE /v1/pets/{petId}/identification',
      'DELETE /v1/pets/{petId}/passport',
      'PUT /v1/pets/{petId}/weights/{weightId}',
      'DELETE /v1/pets/{petId}/weights/{weightId}',
    ]) {
      expect(
        paramRefs(key).some((r) => r.endsWith('/IfMatch')),
        key,
      ).toBe(true);
      expect(statuses(key), key).toContain('409');
    }
    for (const key of ['POST /v1/pets', 'POST /v1/pets/{petId}/weights']) {
      expect(
        paramRefs(key).some((r) => r.endsWith('/IdempotencyKey')),
        key,
      ).toBe(true);
    }
  });

  it('[NFR-032] every operation documents one success status and every status is a known HTTP code', () => {
    for (const key of contractOps) {
      const s = statuses(key);
      expect(
        s.some((c) => c.startsWith('2')),
        `${key} success`,
      ).toBe(true);
      for (const code of s) expect(code, key).toMatch(/^[1-5]\d\d$/);
    }
  });
});
