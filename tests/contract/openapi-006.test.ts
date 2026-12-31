// Contract test OpenAPI <-> Zod <-> router for slice 006 [NFR-010] [NFR-032] [US-042] [US-043] [US-058] [FR-114]
// [FR-115] [FR-116] [FR-117] [FR-118] [FR-120] [FR-121] [FR-174] [FR-175] [FR-176].
// Parses specs/006-documents-vet-contacts/contracts/openapi.yaml and checks it against:
//   - the Zod mirrors of @truffe-pet-health/shared (documents, contacts), compared GENERICALLY (property names,
//     required keys, strictness, nullability, enums, bounds, union branches), never against a hard-coded list;
//   - the additions to the 003, 004 and 005 schemas: `vetContactId` on the record create and patch branches,
//     `RecordDocumentSummary` and `RecordVetContact` in `RecordView`, `PetView.primaryVetContactId`, and the
//     notification type `document_rejected`. The 005 test keeps an allow-list (DIFFS_ADDED_BY_006) that points here:
//     each entry is checked below against the 006 contract, so the allow-list can neither grow silently nor go stale;
//   - the Lambda routers (`api-documents` 10 routes, `api-contacts` 6 routes), the API stack route lists and
//     PUBLIC_ROUTES, and the rate-limit scopes;
//   - the validation issue codes (every refine code is in the contract, every contract code is emitted) and the
//     RESOURCE_READ_ONLY reasons and LIMIT_REACHED limits;
//   - the cross-account registry (16 routes, the 005 record branches with `vetContactId`, the list isolation).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ContactCreateSchema,
  ContactListSchema,
  ContactPatchSchema,
  ContactViewSchema,
  CONTACT_ISSUE_CODES,
  DeclaredMimeSchema,
  DocumentListItemSchema,
  DocumentPageSchema,
  DocumentPatchSchema,
  DocumentRejectedNotificationParamsSchema,
  DocumentStatusSchema,
  DocumentTypeSchema,
  DocumentViewSchema,
  DOCUMENT_ISSUE_CODES,
  DownloadUrlSchema,
  ERROR_CODES,
  LinkedRecordSchema,
  ListDocumentsQuerySchema,
  NOTIFICATION_TYPES,
  NotificationSchema,
  PetDetailSchema,
  PresignedPostSchema,
  PrimaryVetRequestSchema,
  PrimaryVetResponseSchema,
  RecordCreateSchema,
  RecordDocumentLinkSchema,
  RecordDocumentSummarySchema,
  RecordPatchSchema,
  RecordVetContactSchema,
  RecordViewSchema,
  RejectionReasonSchema,
  StorageUsageSchema,
  StoredMimeSchema,
  UploadFileSchema,
  UploadRequestSchema,
  UploadResponseSchema,
  UploadedDocumentSchema,
  ViewerPageSchema,
  ViewerUrlsSchema,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { CONTACTS_ROUTES, DOCUMENTS_ROUTES } from '../../infra/lib/stacks/api-stack.ts';
import { routes as contactRoutes } from '../../services/api/src/contacts/handler.ts';
import { routes as documentRoutes } from '../../services/api/src/documents/handler.ts';
import {
  assertForeignReferencesValid,
  assertRegistryValid,
  crossAccountRegistry,
  foreignReferenceRegistry,
  listIsolationRegistry,
  selfOnlyRoutes,
  type OwnerIds,
} from '../acceptance/cross-account/registry.ts';
import {
  asObj,
  compare,
  makeContractResolver,
  norm,
  zodJson,
  type Json,
  type Norm,
} from './support/openapi-compare.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const load = (slice: string): Json =>
  parse(readFileSync(resolve(repoRoot, `specs/${slice}/contracts/openapi.yaml`), 'utf8')) as Json;

const openapi = load('006-documents-vet-contacts');
const openapi005 = load('005-health-records-dashboard');
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'schemas');
const schemas005 = asObj(asObj(openapi005.components, 'components005').schemas, 'schemas005');
const paths = asObj(openapi.paths, 'paths');
const contractResolver = makeContractResolver(schemas);
const resolver005 = makeContractResolver(schemas005);

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

/** Comparison of a contract schema with a Zod schema; `inputOnly` for schemas that end with a `.transform`. */
function diffsOf(
  contractName: string,
  zod: z.ZodType,
  opts: {
    inputOnly?: boolean;
    strict?: boolean;
    contract?: Json;
    resolver?: typeof contractResolver;
  } = {},
): string[] {
  const z1 = zodJson(zod, opts.inputOnly ?? false);
  const diffs: string[] = [];
  const source = opts.contract ?? schemas;
  compare(
    contractName,
    norm(source[contractName], opts.resolver ?? contractResolver),
    norm(z1.node, z1.res),
    diffs,
    opts.strict ?? true,
  );
  return diffs;
}

const zodIssues = (schema: z.ZodType, input: unknown): { path: string; code: string }[] => {
  const r = schema.safeParse(input);
  if (r.success) return [];
  return r.error.issues.map((i) => ({
    path: i.path.join('.'),
    code: (i as unknown as { params?: { code?: string } }).params?.code ?? i.code,
  }));
};

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'node_modules' ? [] : sourceFiles(p);
    return f.endsWith('.ts') && !f.includes('.test') && !f.includes('test-helpers') ? [p] : [];
  });
const productionSource = [
  ...sourceFiles(join(repoRoot, 'services/api/src')),
  ...sourceFiles(join(repoRoot, 'packages/shared/src')),
]
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');

const ID = '0'.repeat(26);
const ID2 = '1'.repeat(26);
const ID3 = '2'.repeat(26);
const NOW = '2026-01-01T00:00:00.000Z';

// ---------------------------------------------------------------------------------------------------------------
// Inventory of the component schemas
// ---------------------------------------------------------------------------------------------------------------

/** Object and union component schemas -> Zod mirror (compared generically, nested levels included). */
const MIRRORS: Record<string, { zod: z.ZodType; inputOnly?: boolean }> = {
  UploadFile: { zod: UploadFileSchema },
  UploadRequest: { zod: UploadRequestSchema },
  PresignedPost: { zod: PresignedPostSchema },
  UploadedDocument: { zod: UploadedDocumentSchema },
  UploadResponse: { zod: UploadResponseSchema },
  StorageUsage: { zod: StorageUsageSchema },
  DocumentListItem: { zod: DocumentListItemSchema },
  DocumentPage: { zod: DocumentPageSchema },
  LinkedRecord: { zod: LinkedRecordSchema },
  DocumentView: { zod: DocumentViewSchema },
  DocumentPatch: { zod: DocumentPatchSchema },
  ViewerPage: { zod: ViewerPageSchema },
  ViewerUrls: { zod: ViewerUrlsSchema },
  DownloadUrl: { zod: DownloadUrlSchema },
  RecordDocumentLink: { zod: RecordDocumentLinkSchema },
  // ContactCreate and ContactPatch end with a `.transform`: the request shape is the input side.
  ContactCreate: { zod: ContactCreateSchema, inputOnly: true },
  ContactPatch: { zod: ContactPatchSchema, inputOnly: true },
  ContactView: { zod: ContactViewSchema },
  ContactList: { zod: ContactListSchema },
  PrimaryVetRequest: { zod: PrimaryVetRequestSchema },
  PrimaryVetResponse: { zod: PrimaryVetResponseSchema },
  RecordDocumentSummary: { zod: RecordDocumentSummarySchema },
  RecordVetContact: { zod: RecordVetContactSchema },
  DocumentRejectedNotificationParams: { zod: DocumentRejectedNotificationParamsSchema },
};

/** Scalars and enums: checked generically below (enum values) and by samples (patterns, limits). */
const SCALAR_ENUMS: Record<string, z.ZodType> = {
  DocumentType: DocumentTypeSchema,
  DocumentStatus: DocumentStatusSchema,
  RejectionReason: RejectionReasonSchema,
  DeclaredMime: DeclaredMimeSchema,
  StoredMime: StoredMimeSchema,
};
const SCALARS = [
  'Id26',
  'LocalDate',
  'Instant',
  'Notes',
  'DocumentTitle',
  'PetIdList',
  'PhoneText',
];
/**
 * Field groups checked through the schemas that use them: `ContactFields` through ContactCreate (allOf),
 * `RecordVetContactField` and `RecordVetContactPatchField` through the record create and patch branches,
 * `RecordViewVetContactField` through RecordView, `PetViewPrimaryVet` through PetDetail.
 */
const GROUPS = [
  'ContactFields',
  'RecordVetContactField',
  'RecordVetContactPatchField',
  'RecordViewVetContactField',
  'PetViewPrimaryVet',
];
/** Error model, checked in its own section. */
const MODEL = ['ErrorCode', 'ValidationIssue', 'ApiError', 'GatewayError'];

describe('openapi 006 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema is mirrored, a checked scalar, a field group or the error model', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [
        ...Object.keys(MIRRORS),
        ...Object.keys(SCALAR_ENUMS),
        ...SCALARS,
        ...GROUPS,
        ...MODEL,
      ].sort(),
    );
  });

  it('[NFR-032] the comparator detects drift (property, nullability, enum, required, strictness, type)', () => {
    expect(diffsOf('StorageUsage', StorageUsageSchema)).toEqual([]);
    const original = schemas.StorageUsage;
    const check = (mutate: (c: Json) => void, expected: RegExp): void => {
      const c = JSON.parse(JSON.stringify(original)) as Json;
      mutate(c);
      schemas.StorageUsage = c;
      try {
        expect(diffsOf('StorageUsage', StorageUsageSchema).join(' ; ')).toMatch(expected);
      } finally {
        schemas.StorageUsage = original;
      }
    };
    check((c) => {
      asObj(c.properties, 'p').extra = { type: 'string' };
    }, /only in contract=\[extra\]/);
    check((c) => {
      c.required = ['usedBytes'];
    }, /required contract/);
    check((c) => {
      c.additionalProperties = true;
    }, /strictness/);
    check((c) => {
      asObj(c.properties, 'p').usedBytes = { oneOf: [{ type: 'integer' }, { type: 'null' }] };
    }, /nullable contract=true zod=false/);
    check((c) => {
      asObj(c.properties, 'p').usedBytes = { type: 'integer', enum: [1] };
    }, /enum contract/);
    check((c) => {
      asObj(c.properties, 'p').usedBytes = { type: 'string' };
    }, /type contract=string zod=integer/);
  });

  it.each(Object.keys(MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: properties, required keys, strictness, nullability, enums, bounds and branches agree with Zod',
    (name) => {
      const m = MIRRORS[name]!;
      expect(diffsOf(name, m.zod, { inputOnly: m.inputOnly ?? false })).toEqual([]);
    },
  );

  it('[NFR-032] ContactCreate is closed (unevaluatedProperties false) and so is its Zod mirror', () => {
    const create = asObj(schemas.ContactCreate, 'cc');
    expect(create.unevaluatedProperties).toBe(false);
    const fields = asObj(asObj(schemas.ContactFields, 'cf').properties, 'p');
    const extra = asObj(asObj((create.allOf as Json[])[1], 'part').properties, 'part.properties');
    expect(Object.keys(extra)).toEqual(['primaryForPetIds']);
    // The generic comparison cannot see `unevaluatedProperties`: the closed Zod object is checked here.
    expect(ContactCreateSchema.safeParse({ clinicName: 'x', unknownKey: 1 }).success).toBe(false);
    expect(
      zodIssues(ContactCreateSchema, { clinicName: 'x', unknownKey: 1 }).some(
        (i) => i.code === 'unrecognized_keys',
      ),
    ).toBe(true);
    expect(Object.keys(fields).sort()).toEqual(
      [
        'address',
        'clinicName',
        'email',
        'emergency',
        'notes',
        'phone',
        'vetName',
        'website',
      ].sort(),
    );
  });

  it('[NFR-032] scalar enums agree with the Zod enums', () => {
    for (const [name, schema] of Object.entries(SCALAR_ENUMS)) {
      const expected = [...(asObj(schemas[name], name).enum as string[])].sort();
      const generated = z.toJSONSchema(schema, { io: 'output' }) as Json;
      expect([...(generated.enum as string[])].sort(), name).toEqual(expected);
    }
  });

  it('[NFR-032] scalar patterns and limits of the contract hold in Zod', () => {
    const idPattern = new RegExp(String(asObj(schemas.Id26, 'id').pattern));
    expect(idPattern.test(ID)).toBe(true);
    expect(idPattern.test('U'.repeat(26))).toBe(false);
    expect(PrimaryVetResponseSchema.safeParse({ petId: ID }).success).toBe(true);
    expect(PrimaryVetResponseSchema.safeParse({ petId: 'U'.repeat(26) }).success).toBe(false);
    const datePattern = new RegExp(String(asObj(schemas.LocalDate, 'ld').pattern));
    expect(datePattern.test('2026-02-30')).toBe(true); // shape only; the calendar check is Zod's
    const file = {
      mime: 'image/jpeg',
      sizeBytes: 1000,
      title: 'Passport',
      docType: 'eu_passport',
      petIds: [],
    };
    // DocumentTitle: 1 to 120, trimmed, no control character
    const title = asObj(schemas.DocumentTitle, 'dt');
    const withTitle = (t: string): boolean =>
      UploadFileSchema.safeParse({ ...file, title: t }).success;
    expect(withTitle('x'.repeat(Number(title.maxLength)))).toBe(true);
    expect(withTitle('x'.repeat(Number(title.maxLength) + 1))).toBe(false);
    expect(withTitle('')).toBe(Number(title.minLength) === 0);
    expect(withTitle('   ')).toBe(false);
    expect(withTitle('a\u0001b')).toBe(false);
    expect(UploadFileSchema.parse({ ...file, title: '  Passport  ' }).title).toBe('Passport');
    // Notes: at most 2000
    const notes = Number(asObj(schemas.Notes, 'n').maxLength);
    expect(UploadFileSchema.safeParse({ ...file, notes: 'n'.repeat(notes) }).success).toBe(true);
    expect(UploadFileSchema.safeParse({ ...file, notes: 'n'.repeat(notes + 1) }).success).toBe(
      false,
    );
    // PetIdList: at most 10, unique
    const pets = asObj(schemas.PetIdList, 'pl');
    const ids = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => String(i).padStart(26, '0'));
    expect(
      UploadFileSchema.safeParse({ ...file, petIds: ids(Number(pets.maxItems)) }).success,
    ).toBe(true);
    expect(
      UploadFileSchema.safeParse({ ...file, petIds: ids(Number(pets.maxItems) + 1) }).success,
    ).toBe(false);
    expect(pets.uniqueItems).toBe(true);
    expect(UploadFileSchema.safeParse({ ...file, petIds: [ID, ID] }).success).toBe(false);
    // UploadFile.sizeBytes: 1 to 10 MiB, exact
    const size = norm(
      asObj(asObj(schemas.UploadFile, 'uf').properties, 'p').sizeBytes,
      contractResolver,
    ).limits;
    const withSize = (n: number): boolean =>
      UploadFileSchema.safeParse({ ...file, sizeBytes: n }).success;
    expect(withSize(size.minimum!)).toBe(true);
    expect(withSize(size.maximum!)).toBe(true);
    expect(withSize(size.minimum! - 1)).toBe(false);
    expect(withSize(size.maximum! + 1)).toBe(false);
    // UploadRequest.files: 1 to 10
    const files = norm(
      asObj(asObj(schemas.UploadRequest, 'ur').properties, 'p').files,
      contractResolver,
    ).limits;
    expect(UploadRequestSchema.safeParse({ files: [] }).success).toBe(files.minItems === 0);
    expect(
      UploadRequestSchema.safeParse({ files: Array.from({ length: files.maxItems! }, () => file) })
        .success,
    ).toBe(true);
    expect(
      UploadRequestSchema.safeParse({
        files: Array.from({ length: files.maxItems! + 1 }, () => file),
      }).success,
    ).toBe(false);
    // docDate: from 1980-01-01 (description of UploadFile.docDate)
    const docDate = asObj(asObj(asObj(schemas.UploadFile, 'uf').properties, 'p').docDate, 'dd');
    expect(String(docDate.description)).toContain('1980-01-01');
    expect(UploadFileSchema.safeParse({ ...file, docDate: '1980-01-01' }).success).toBe(true);
    expect(UploadFileSchema.safeParse({ ...file, docDate: '1979-12-31' }).success).toBe(false);
    // ContactFields lengths
    const fields = asObj(asObj(schemas.ContactFields, 'cf').properties, 'p');
    for (const key of ['clinicName', 'vetName', 'email', 'address', 'website', 'notes'] as const) {
      const max = norm(fields[key], contractResolver).limits.maxLength!;
      expect(max, key).toBeGreaterThan(0);
      const sample: Record<string, string> = {
        clinicName: 'c',
        vetName: 'v',
        email: 'a@b.fr',
        address: 'a',
        website: 'https://a.fr',
        notes: 'n',
      };
      const fit =
        key === 'email'
          ? `${'x'.repeat(max - 5)}@b.fr`
          : key === 'website'
            ? `https://${'x'.repeat(max - 11)}.fr`
            : 'x'.repeat(max);
      expect(
        ContactCreateSchema.safeParse({ ...sample, clinicName: 'c', [key]: fit }).success,
        `${key} ${max}`,
      ).toBe(true);
      expect(
        ContactCreateSchema.safeParse({ ...sample, clinicName: 'c', [key]: `${fit}x` }).success,
        `${key} ${max + 1}`,
      ).toBe(false);
    }
    expect(norm(schemas.PhoneText, contractResolver).limits.maxLength).toBe(30);
    expect(
      ContactCreateSchema.safeParse({ clinicName: 'c', phone: '+33 1 23 45 67 89' }).success,
    ).toBe(true);
    expect(ContactCreateSchema.safeParse({ clinicName: 'c', phone: '1'.repeat(31) }).success).toBe(
      false,
    );
    // primaryForPetIds: at most 20, unique (create and patch)
    const createExtra = asObj(
      asObj(((schemas.ContactCreate as Json).allOf as Json[])[1], 'part').properties,
      'pp',
    );
    const idList = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => String(i).padStart(26, '0'));
    for (const [name, schema, prop, base] of [
      ['ContactCreate', ContactCreateSchema, createExtra.primaryForPetIds, { clinicName: 'c' }],
      [
        'ContactPatch',
        ContactPatchSchema,
        asObj(asObj(schemas.ContactPatch, 'cp').properties, 'p').primaryForPetIds,
        {},
      ],
    ] as const) {
      const limits = norm(prop, contractResolver).limits;
      expect(
        schema.safeParse({ ...base, primaryForPetIds: idList(limits.maxItems!) }).success,
        name,
      ).toBe(true);
      expect(
        schema.safeParse({ ...base, primaryForPetIds: idList(limits.maxItems! + 1) }).success,
        name,
      ).toBe(false);
      expect(schema.safeParse({ ...base, primaryForPetIds: [ID, ID] }).success, name).toBe(false);
    }
    // ContactList: at most 100; DocumentView requires `linkedRecords`
    const listItems = asObj(asObj(schemas.ContactList, 'cl').properties, 'p').items;
    const maxContacts = norm(listItems, contractResolver).limits.maxItems!;
    expect(maxContacts).toBe(100);
    expect(
      ContactListSchema.safeParse({ items: Array.from({ length: maxContacts }, () => contactView) })
        .success,
    ).toBe(true);
    expect(
      ContactListSchema.safeParse({
        items: Array.from({ length: maxContacts + 1 }, () => contactView),
      }).success,
    ).toBe(false);
    expect(norm(schemas.DocumentView, contractResolver).required).toContain('linkedRecords');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Samples
// ---------------------------------------------------------------------------------------------------------------

const documentItem = {
  docId: ID,
  title: 'Passport',
  docType: 'eu_passport',
  petIds: [ID2],
  status: 'available',
  createdAt: NOW,
  updatedAt: NOW,
  version: 1,
};
const contactView = {
  contactId: ID,
  clinicName: 'Clinique du Parc',
  phone: '01 23 45 67 89',
  phoneE164: '+33123456789',
  emergency: true,
  primaryForPetIds: [ID2],
  createdAt: NOW,
  updatedAt: NOW,
  version: 1,
};

describe('openapi 006 samples valid for the contract parse with Zod [NFR-032]', () => {
  it('[FR-114] upload request and response samples parse', () => {
    expect(
      UploadRequestSchema.safeParse({
        files: [
          {
            mime: 'application/pdf',
            sizeBytes: 2048,
            title: 'Invoice',
            docType: 'invoice',
            docDate: '2026-01-01',
            petIds: [ID2],
            notes: 'x',
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      UploadResponseSchema.safeParse({
        documents: [
          {
            docId: ID,
            status: 'pending_upload',
            upload: { url: 'https://bucket.example/', fields: { key: 'k' }, expiresAt: NOW },
          },
        ],
        usage: { usedBytes: 0, quotaBytes: 524288000 },
      }).success,
    ).toBe(true);
  });

  it('[FR-115] document list, view and patch samples parse; patch accepts null to clear date and notes', () => {
    expect(DocumentPageSchema.safeParse({ items: [documentItem], nextCursor: 'c' }).success).toBe(
      true,
    );
    expect(
      DocumentViewSchema.safeParse({
        ...documentItem,
        pageSizes: [[100, 200]],
        linkedRecords: [
          {
            petId: ID2,
            recordId: ID3,
            category: 'vaccination',
            date: '2026-01-01',
            title: 'Rabies',
          },
        ],
      }).success,
    ).toBe(true);
    expect(DocumentPatchSchema.safeParse({ docDate: null, notes: null }).success).toBe(true);
    expect(zodIssues(DocumentPatchSchema, {})).toEqual([{ path: '', code: 'no_changes' }]);
  });

  it('[FR-116] viewer, download and link samples parse', () => {
    expect(
      ViewerUrlsSchema.safeParse({
        docId: ID,
        kind: 'pdf',
        pages: [{ n: 1, url: 'https://s3.example/p', width: 10, height: 10 }],
        expiresAt: NOW,
      }).success,
    ).toBe(true);
    expect(
      DownloadUrlSchema.safeParse({
        url: 'https://s3.example/d',
        expiresAt: NOW,
        fileName: 'a.pdf',
        mime: 'application/pdf',
        sizeBytes: 1,
      }).success,
    ).toBe(true);
    expect(
      RecordDocumentLinkSchema.safeParse({ petId: ID, recordId: ID2, docId: ID3, linkedAt: NOW })
        .success,
    ).toBe(true);
  });

  it('[FR-174] contact samples parse; phoneE164 follows the contract pattern', () => {
    expect(ContactViewSchema.safeParse(contactView).success).toBe(true);
    expect(ContactViewSchema.safeParse({ ...contactView, phoneE164: '0123456789' }).success).toBe(
      false,
    );
    const pattern = new RegExp(
      String(
        asObj(asObj(schemas.ContactView, 'cv').properties, 'p').phoneE164 &&
          asObj(asObj(asObj(schemas.ContactView, 'cv').properties, 'p').phoneE164, 'e').pattern,
      ),
    );
    expect(pattern.test('+33123456789')).toBe(true);
    expect(pattern.test('+0123456789')).toBe(false);
    expect(ContactListSchema.safeParse({ items: [contactView] }).success).toBe(true);
    expect(
      ContactCreateSchema.safeParse({
        vetName: 'Dr Martin',
        emergency: true,
        primaryForPetIds: [ID2],
      }).success,
    ).toBe(true);
    expect(ContactPatchSchema.safeParse({ phone: null, email: null }).success).toBe(true);
    expect(PrimaryVetRequestSchema.safeParse({ contactId: null }).success).toBe(true);
    expect(PrimaryVetRequestSchema.safeParse({ contactId: ID }).success).toBe(true);
    expect(PrimaryVetRequestSchema.safeParse({}).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Query parameters
// ---------------------------------------------------------------------------------------------------------------

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const contractOps = Object.entries(paths)
  .flatMap(([p, item]) =>
    Object.keys(asObj(item, p))
      .filter((m) => METHODS.includes(m))
      .map((m) => `${m.toUpperCase()} /v1${p}`),
  )
  .sort();
const operation = (key: string): Json => {
  const [m, p] = key.split(' ') as [string, string];
  return asObj(asObj(paths[p.replace(/^\/v1/, '')], p)[m.toLowerCase()], key);
};
const statuses = (key: string): string[] => Object.keys(asObj(operation(key).responses, key));
const paramRefs = (key: string): string[] => {
  const path = key.split(' ')[1]!.replace(/^\/v1/, '');
  const pathLevel = (asObj(paths[path], path).parameters as Json[] | undefined) ?? [];
  const opLevel = (operation(key).parameters as Json[] | undefined) ?? [];
  return [...pathLevel, ...opLevel].map((p) => String(p.$ref ?? p.name));
};
const queryParams = (
  key: string,
): Record<string, { required: boolean; schema: Norm; raw: Json }> => {
  const out: Record<string, { required: boolean; schema: Norm; raw: Json }> = {};
  for (const p of (operation(key).parameters as Json[] | undefined) ?? []) {
    if (p.in === 'query') {
      out[String(p.name)] = {
        required: p.required === true,
        schema: norm(p.schema, contractResolver),
        raw: asObj(p.schema, String(p.name)),
      };
    }
  }
  return out;
};

describe('openapi 006 query parameters vs Zod [NFR-032]', () => {
  const LIST = 'GET /v1/documents';

  it('[NFR-032] GET /documents: query names, required keys and strictness agree', () => {
    const g = z.toJSONSchema(ListDocumentsQuerySchema, {
      io: 'input',
      unrepresentable: 'any',
    }) as Json;
    const q = queryParams(LIST);
    expect(Object.keys(q).sort()).toEqual(Object.keys(asObj(g.properties, 'p')).sort());
    expect(
      Object.entries(q)
        .filter(([, v]) => v.required)
        .map(([k]) => k)
        .sort(),
    ).toEqual([...((g.required as string[] | undefined) ?? [])].sort());
    expect(
      zodIssues(ListDocumentsQuerySchema, { __unknown: '1' }).some(
        (i) => i.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });

  it('[NFR-032] GET /documents: limit, types, ids, cursor and petId bounds of the contract hold', () => {
    const q = queryParams(LIST);
    const limit = q.limit!.schema.limits;
    for (const [v, ok] of [
      [limit.minimum!, true],
      [limit.maximum!, true],
      [limit.minimum! - 1, false],
      [limit.maximum! + 1, false],
    ] as const) {
      expect(ListDocumentsQuerySchema.safeParse({ limit: String(v) }).success, `limit ${v}`).toBe(
        ok,
      );
    }
    expect(ListDocumentsQuerySchema.parse({}).limit).toBe(q.limit!.raw.default);
    const cur = q.cursor!.schema.limits.maxLength!;
    expect(ListDocumentsQuerySchema.safeParse({ cursor: 'c'.repeat(cur) }).success).toBe(true);
    expect(ListDocumentsQuerySchema.safeParse({ cursor: 'c'.repeat(cur + 1) }).success).toBe(false);
    const types = q.types!.schema.limits.maxLength!;
    expect(ListDocumentsQuerySchema.safeParse({ types: 'x'.repeat(types + 1) }).success).toBe(
      false,
    );
    const idsMax = q.ids!.schema.limits.maxLength!;
    expect(ListDocumentsQuerySchema.safeParse({ ids: 'x'.repeat(idsMax + 1) }).success).toBe(false);
    expect(q.petId!.schema.types).toEqual(['string']);
    expect(ListDocumentsQuerySchema.safeParse({ petId: 'nope' }).success).toBe(false);
    const allTypes = asObj(schemas.DocumentType, 'dt').enum as string[];
    expect(ListDocumentsQuerySchema.parse({ types: allTypes.join(',') }).types).toEqual(allTypes);
  });

  it('[NFR-032] GET /documents: `ids` takes 1 to 10 ids and is exclusive with the other filters', () => {
    const rawDescription = q('ids').raw.description;
    const description =
      (typeof rawDescription === 'string' ? rawDescription : '') + String(paramDescription('ids'));
    expect(description).toMatch(/1-10/);
    const ten = Array.from({ length: 10 }, (_, i) => String(i).padStart(26, '0'));
    expect(ListDocumentsQuerySchema.safeParse({ ids: ten.join(',') }).success).toBe(true);
    expect(zodIssues(ListDocumentsQuerySchema, { ids: [...ten, ID].join(',') })).toContainEqual({
      path: 'ids',
      code: 'invalid_id',
    });
    expect(zodIssues(ListDocumentsQuerySchema, { ids: ID, types: 'invoice' })).toContainEqual({
      path: 'ids',
      code: 'ids_exclusive',
    });
    expect(zodIssues(ListDocumentsQuerySchema, { ids: ID, cursor: 'c' })).toContainEqual({
      path: 'ids',
      code: 'ids_exclusive',
    });
    expect(zodIssues(ListDocumentsQuerySchema, { ids: ID, petId: ID2 })).toContainEqual({
      path: 'ids',
      code: 'ids_exclusive',
    });
    expect(zodIssues(ListDocumentsQuerySchema, { types: 'invoice,nope' })).toEqual([
      { path: 'types', code: 'invalid_type' },
    ]);
    expect(zodIssues(ListDocumentsQuerySchema, { types: 'invoice,invoice' })).toEqual([
      { path: 'types', code: 'duplicate_type' },
    ]);

    function q(name: string): { raw: Json } {
      return queryParams(LIST)[name]!;
    }
    function paramDescription(name: string): unknown {
      return (operation(LIST).parameters as Json[]).find((p) => p.name === name)?.description;
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Validation issue codes
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 006 ValidationIssue codes [FR-090]', () => {
  const issueDescription = String(
    asObj(asObj(asObj(schemas.ValidationIssue, 'vi').properties, 'p').code, 'code').description,
  );
  const sharedCodes = new Set<string>([...DOCUMENT_ISSUE_CODES, ...CONTACT_ISSUE_CODES]);
  // snake_case words, plus the single-word shared codes (`required`)
  const listed = [
    ...new Set(
      issueDescription
        .split(/[\s,().:;`]+/)
        .filter((w) => (/^[a-z]+(_[a-z]+)+$/.test(w) && w !== 'refine_code') || sharedCodes.has(w)),
    ),
  ].sort();

  it('[FR-090] the contract lists the 006 refine codes', () => {
    expect(listed.length).toBeGreaterThanOrEqual(15);
    for (const c of [
      'empty_file',
      'file_too_large',
      'too_many_files',
      'ids_exclusive',
      'name_required',
      'invalid_phone',
      'contact_not_found',
      'no_changes',
    ]) {
      expect(listed, c).toContain(c);
    }
  });

  it('[FR-090] every shared refine code is in the contract', () => {
    const missing = [...sharedCodes].filter((c) => !listed.includes(c)).sort();
    expect(missing).toEqual([]);
  });

  it('[FR-090] every contract code is a shared code, a service literal or a Zod issue code', () => {
    const serviceOnly = listed.filter((c) => !sharedCodes.has(c));
    for (const c of serviceOnly) expect(productionSource, c).toMatch(new RegExp(`['"]${c}['"]`));
    expect(serviceOnly.sort()).toEqual(['contact_not_found', 'date_in_future']);
  });

  // One input per shared code, with the expected path.
  const file = {
    mime: 'image/jpeg',
    sizeBytes: 1000,
    title: 'Passport',
    docType: 'eu_passport',
    petIds: [],
  };
  const SCHEMA_CASES: [string, z.ZodType, unknown, string][] = [
    ['required', UploadFileSchema, { ...file, title: '   ' }, 'title'],
    ['too_long', UploadFileSchema, { ...file, title: 'x'.repeat(121) }, 'title'],
    ['invalid_characters', UploadFileSchema, { ...file, title: 'a\u0001b' }, 'title'],
    ['empty_file', UploadFileSchema, { ...file, sizeBytes: 0 }, 'sizeBytes'],
    ['file_too_large', UploadFileSchema, { ...file, sizeBytes: 10_485_761 }, 'sizeBytes'],
    [
      'too_many_files',
      UploadRequestSchema,
      { files: Array.from({ length: 11 }, () => file) },
      'files',
    ],
    [
      'too_many_pets',
      UploadFileSchema,
      { ...file, petIds: Array.from({ length: 11 }, (_, i) => String(i).padStart(26, '0')) },
      'petIds',
    ],
    ['duplicate_pet', UploadFileSchema, { ...file, petIds: [ID, ID] }, 'petIds'],
    ['invalid_type', ListDocumentsQuerySchema, { types: 'nope' }, 'types'],
    ['duplicate_type', ListDocumentsQuerySchema, { types: 'invoice,invoice' }, 'types'],
    ['ids_exclusive', ListDocumentsQuerySchema, { ids: ID, types: 'invoice' }, 'ids'],
    ['out_of_range', UploadFileSchema, { ...file, docDate: '1979-12-31' }, 'docDate'],
    ['invalid_date', UploadFileSchema, { ...file, docDate: '2026-02-30' }, 'docDate'],
    ['invalid_id', ListDocumentsQuerySchema, { ids: 'nope' }, 'ids'],
    ['no_changes', DocumentPatchSchema, {}, ''],
    ['name_required', ContactCreateSchema, { phone: '0123456789' }, 'clinicName'],
    ['invalid_phone', ContactCreateSchema, { clinicName: 'c', phone: 'abc' }, 'phone'],
    ['invalid_email', ContactCreateSchema, { clinicName: 'c', email: 'nope' }, 'email'],
    [
      'invalid_url',
      ContactCreateSchema,
      { clinicName: 'c', website: 'javascript:alert(1)' },
      'website',
    ],
    ['too_long', ContactCreateSchema, { clinicName: 'x'.repeat(121) }, 'clinicName'],
    ['invalid_characters', ContactCreateSchema, { clinicName: 'a\u0001b' }, 'clinicName'],
    [
      'too_many_pets',
      ContactCreateSchema,
      {
        clinicName: 'c',
        primaryForPetIds: Array.from({ length: 21 }, (_, i) => String(i).padStart(26, '0')),
      },
      'primaryForPetIds',
    ],
    ['duplicate_pet', ContactPatchSchema, { primaryForPetIds: [ID, ID] }, 'primaryForPetIds'],
    ['no_changes', ContactPatchSchema, {}, ''],
    ['name_required', ContactPatchSchema, { clinicName: null, vetName: null }, 'clinicName'],
  ];
  it.each(SCHEMA_CASES.map((c, i) => [c[0], c[3], i] as const))(
    '[FR-090] schema issue %s on "%s" is raised with the contract code',
    (code, _path, index) => {
      const [, schema, input, path] = SCHEMA_CASES[index]!;
      expect(zodIssues(schema, input), code).toContainEqual({ path, code });
    },
  );

  // Codes raised by the services (they depend on today in the owner's zone or on stored data).
  const SERVICE_CODES = ['date_in_future', 'contact_not_found'];
  it.each(SERVICE_CODES.map((c) => [c] as const))(
    '[FR-090] service issue %s is listed and emitted',
    (code) => {
      expect(listed).toContain(code);
      expect(productionSource).toMatch(new RegExp(`code: '${code}'`));
    },
  );

  it('[FR-090] every listed code is covered by a schema case or a service literal', () => {
    const covered = new Set<string>([...SCHEMA_CASES.map((c) => c[0]), ...SERVICE_CODES]);
    expect(listed.filter((c) => !covered.has(c))).toEqual([]);
    expect([...sharedCodes].filter((c) => !covered.has(c))).toEqual([]);
  });

  it('[NFR-032] ErrorCode enum equals the shared ERROR_CODES', () => {
    const contract = asObj(schemas.ErrorCode, 'ec').enum as string[];
    expect(contract.filter((c) => !(ERROR_CODES as readonly string[]).includes(c))).toEqual([]);
    // 007 adds ACKNOWLEDGEMENT_REQUIRED (tests/contract/openapi-007.test.ts)
    expect([...contract].sort()).toEqual(
      ERROR_CODES.filter((c) => c !== 'ACKNOWLEDGEMENT_REQUIRED').sort(),
    );
    // every code that a 006 response documents is listed
    for (const c of [
      'VALIDATION_FAILED',
      'UNAUTHORIZED',
      'FORBIDDEN',
      'NOT_FOUND',
      'VERSION_CONFLICT',
      'TERMS_ACCEPTANCE_REQUIRED',
      'RATE_LIMITED',
      'INVALID_CURSOR',
      'SERVICE_UNAVAILABLE',
      'INTERNAL_ERROR',
      'LIMIT_REACHED',
      'RESOURCE_READ_ONLY',
    ]) {
      expect(contract, c).toContain(c);
    }
  });

  const details = asObj(asObj(asObj(schemas.ApiError, 'ae').properties, 'p').details, 'd');
  const detailProps = asObj(details.properties, 'dp');

  it('[NFR-032] RESOURCE_READ_ONLY reasons: each contract reason is emitted by the services', () => {
    const reasons = asObj(detailProps.reason, 'r').enum as string[];
    expect([...reasons].sort()).toEqual([
      'contact_not_found',
      'document_deleting',
      'document_not_available',
      'pet_not_active',
    ]);
    for (const r of reasons) expect(productionSource, r).toMatch(new RegExp(`['"]${r}['"]`));
  });

  it('[NFR-032] LIMIT_REACHED limits: each contract limit is emitted by the services', () => {
    const limits = asObj(detailProps.limit, 'l').enum as string[];
    expect([...limits].sort()).toEqual(
      ['contacts', 'links_per_document', 'links_per_record', 'storage_quota'].sort(),
    );
    for (const l of limits) {
      expect(productionSource, l).toMatch(new RegExp(`limit: '${l}'`));
    }
    for (const k of ['usedBytes', 'quotaBytes', 'requestedBytes', 'max']) {
      expect(detailProps, k).toHaveProperty(k);
    }
  });

  it('[NFR-032] the rate-limit scopes written in the contract exist in the services', () => {
    const description = String(
      asObj(asObj(components.responses, 'r').RateLimited, 'rl').description,
    );
    const scopes = [...description.matchAll(/`([a-z]+-[a-z-]+)`/g)].map((m) => m[1]!);
    expect(scopes.sort()).toEqual(
      [
        'contacts-write-sub',
        'documents-upload-ip',
        'documents-upload-sub',
        'documents-write-sub',
      ].sort(),
    );
    for (const s of scopes) expect(productionSource, s).toContain(`'${s}'`);
  });

  it('[NFR-032] the RejectionReason enum equals the reasons of the document pipeline', () => {
    expect([...(asObj(schemas.RejectionReason, 'rr').enum as string[])]).toEqual([
      ...RejectionReasonSchema.options,
    ]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Additions to the 003, 004 and 005 schemas
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 006 additions to the 003, 004 and 005 schemas [NFR-032] [FR-176]', () => {
  const VET_CATEGORIES = ['antiparasitic', 'medication', 'vaccination', 'visit'];
  const branchesOf = (schema: z.ZodType): Record<string, Norm> => {
    const { node, res } = zodJson(schema);
    const branches = ((node as Json).oneOf ?? (node as Json).anyOf) as Json[];
    return Object.fromEntries(
      branches.map((b) => [
        String(asObj(asObj(b.properties, 'p').category, 'c').const),
        norm(b, res),
      ]),
    );
  };
  const field = norm(
    asObj(asObj(schemas.RecordVetContactField, 'f').properties, 'p').vetContactId,
    contractResolver,
  );
  const patchField = norm(
    asObj(asObj(schemas.RecordVetContactPatchField, 'f').properties, 'p').vetContactId,
    contractResolver,
  );

  it('[FR-176] the contract names the four categories of `RecordVetContactField` and the issue', () => {
    const description = String(asObj(schemas.RecordVetContactField, 'f').description);
    for (const c of VET_CATEGORIES) expect(description, c).toContain(c);
    expect(description).not.toContain('condition');
    expect(description).toContain('contact_not_found');
    expect(field.nullable).toBe(false); // the create refuses null
    expect(patchField.nullable).toBe(true); // "nullable to clear" is the patch only
    expect(String(asObj(schemas.RecordVetContactPatchField, 'f').description)).toContain(
      'contact_not_found',
    );
  });

  it.each(['RecordCreate', 'RecordPatch'] as const)(
    '[FR-176] %s: vetContactId is an optional Id26 on the four categories and absent on condition',
    (name) => {
      const branches = branchesOf(name === 'RecordCreate' ? RecordCreateSchema : RecordPatchSchema);
      for (const [category, b] of Object.entries(branches)) {
        const has = Object.keys(b.props ?? {}).includes('vetContactId');
        expect(has, `${name} ${category}`).toBe(VET_CATEGORIES.includes(category));
        if (!has) continue;
        expect(b.required, `${name} ${category} required`).not.toContain('vetContactId');
        const prop = norm(b.props!.vetContactId, b.res);
        expect(prop.types, `${name} ${category} type`).toEqual(['string']);
        // patch: nullable to clear; create: null is refused. Each matches its contract definition.
        expect(prop.nullable, `${name} ${category} nullable`).toBe(name === 'RecordPatch');
        expect(prop.nullable).toBe(name === 'RecordPatch' ? patchField.nullable : field.nullable);
      }
    },
  );

  it('[FR-176] vetContactId behaves as written: Id26 only, null clears on patch only, condition refuses it', () => {
    const base = {
      category: 'visit',
      status: 'completed',
      date: '2020-01-01',
      visitType: 'check_up',
    };
    expect(RecordCreateSchema.safeParse({ ...base, vetContactId: ID }).success).toBe(true);
    expect(RecordCreateSchema.safeParse({ ...base, vetContactId: 'nope' }).success).toBe(false);
    expect(RecordCreateSchema.safeParse({ ...base, vetContactId: null }).success).toBe(false);
    expect(RecordPatchSchema.safeParse({ category: 'visit', vetContactId: null }).success).toBe(
      true,
    );
    expect(RecordPatchSchema.safeParse({ category: 'visit', vetContactId: ID }).success).toBe(true);
    expect(
      zodIssues(RecordCreateSchema, {
        category: 'condition',
        name: 'Allergy',
        conditionType: 'allergy',
        vetContactId: ID,
      }),
    ).toContainEqual({ path: '', code: 'unrecognized_keys' });
  });

  /**
   * The 005 comparison reports exactly these differences when the 006 Zod mirrors are compared with the 005
   * contract. They are the 005 allow-list DIFFS_ADDED_BY_006 (tests/contract/openapi-005.test.ts), each justified
   * by the 006 contract below.
   */
  const EXPECTED_005_DIFFS = [
    ...VET_CATEGORIES.flatMap((cat) => {
      // 010 adds `timeZone` to the antiparasitic create and patch (allow-list DIFFS_ADDED_BY_010 of the 005 test)
      const fields = cat === 'antiparasitic' ? 'timeZone,vetContactId' : 'vetContactId';
      return [
        `RecordCreate<${cat}>: properties differ; only in contract=[] only in zod=[${fields}]`,
        `RecordPatch<${cat}>: properties differ; only in contract=[] only in zod=[${fields}]`,
      ];
    }),
    'DocumentLink: properties differ; only in contract=[] only in zod=[docDate,docType,pages,status,title]',
    'DocumentLink: strictness contract=false zod=true',
    'RecordView: properties differ; only in contract=[] only in zod=[vetContact,vetContactId]',
    'RecordView.documents[]: properties differ; only in contract=[] only in zod=[docDate,docType,pages,status,title]',
    'RecordView.documents[]: strictness contract=false zod=true',
  ].sort();

  it('[NFR-032] the 005 allow-list is exactly the set of differences with the 005 contract (none stale, none missing)', () => {
    const observed = [
      ...diffsOf('RecordCreate', RecordCreateSchema, {
        contract: schemas005,
        resolver: resolver005,
        strict: false,
      }),
      ...diffsOf('RecordPatch', RecordPatchSchema, {
        contract: schemas005,
        resolver: resolver005,
        strict: false,
      }),
      ...diffsOf('DocumentLink', RecordDocumentSummarySchema, {
        contract: schemas005,
        resolver: resolver005,
      }),
      ...diffsOf('RecordView', RecordViewSchema, { contract: schemas005, resolver: resolver005 }),
    ]
      // 007 adds the `RecordView.origin` fields (allow-list DIFFS_ADDED_BY_007 of the 005 test, checked by openapi-007)
      .filter((d) => !d.startsWith('RecordView.origin:'))
      .sort();
    expect(observed).toEqual(EXPECTED_005_DIFFS);
    // the 005 test file carries the same strings (the two lists cannot drift apart)
    const source005 = readFileSync(join(here, 'openapi-005.test.ts'), 'utf8');
    const literal = (s: string): string =>
      s.endsWith('[vetContactId]')
        ? s.replace(/<(?:vaccination|visit|medication|antiparasitic)>/, '<${cat}>')
        : s;
    for (const d of EXPECTED_005_DIFFS) {
      expect(source005, d).toContain(d.startsWith('Record') && d.includes('<') ? literal(d) : d);
    }
  });

  it('[NFR-032] DocumentLink -> RecordDocumentSummary: only `docId` required, 005 keys kept, the five new keys are the contract ones', () => {
    const c005 = norm(schemas005.DocumentLink, resolver005);
    const c006 = norm(schemas.RecordDocumentSummary, contractResolver);
    expect(c006.required).toEqual(['docId']);
    expect(c005.required).toEqual(['docId']);
    const keys005 = Object.keys(c005.props ?? {});
    const keys006 = Object.keys(c006.props ?? {});
    for (const k of keys005) expect(keys006, k).toContain(k);
    expect(keys006.filter((k) => !keys005.includes(k)).sort()).toEqual([
      'docDate',
      'docType',
      'pages',
      'status',
      'title',
    ]);
    expect(c006.closed).toBe(true);
    // a 005 payload (docId only) stays valid
    expect(RecordDocumentSummarySchema.safeParse({ docId: ID }).success).toBe(true);
    // RecordView.documents items are RecordDocumentSummary, newest link first
    expect(String(asObj(schemas.RecordDocumentSummary, 'rds').description)).toContain(
      'RecordView.documents',
    );
    const view = norm(zodJson(RecordViewSchema).node, zodJson(RecordViewSchema).res);
    const documents = norm(view.props!.documents, view.res);
    const itemDiffs: string[] = [];
    compare(
      'RecordView.documents[]',
      norm(schemas.RecordDocumentSummary, contractResolver),
      norm(documents.items, documents.res),
      itemDiffs,
      true,
    );
    expect(itemDiffs).toEqual([]);
  });

  it('[NFR-032] RecordView.vetContact is the optional RecordVetContact; RecordView.vetContactId is the optional Id26 stored link', () => {
    const view = norm(zodJson(RecordViewSchema).node, zodJson(RecordViewSchema).res);
    expect(view.required).not.toContain('vetContact');
    const diffs: string[] = [];
    compare(
      'RecordView.vetContact',
      norm(schemas.RecordVetContact, contractResolver),
      norm(view.props!.vetContact, view.res),
      diffs,
      true,
    );
    expect(diffs).toEqual([]);
    // `vetContactId` (stored link, read by the web form) is a declared optional Id26 next to `vetContact`.
    expect(Object.keys(view.props ?? {})).toContain('vetContactId');
    expect(view.required).not.toContain('vetContactId');
    const idDiffs: string[] = [];
    compare(
      'RecordView.vetContactId',
      norm(
        asObj(asObj(schemas.RecordViewVetContactField, 'f').properties, 'p').vetContactId,
        contractResolver,
      ),
      norm(view.props!.vetContactId, view.res),
      idDiffs,
      true,
    );
    expect(idDiffs).toEqual([]);
    expect(norm(schemas.RecordViewVetContactField, contractResolver).required).toEqual([]);
    expect(Object.keys(schemas)).not.toContain('RecordView');
    const parsed = RecordViewSchema.safeParse({
      recordId: ID,
      petId: ID2,
      category: 'visit',
      date: '2026-01-10',
      origin: { type: 'manual' },
      documents: [{ docId: ID3, title: 'Report', status: 'available' }],
      vetContact: { contactId: ID, emergency: false },
      vetContactId: ID,
      linkedReminders: [],
      warnings: [],
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect((parsed.data as Json).vetContactId).toBe(ID);
  });

  it('[FR-174] PetView.primaryVetContactId is an optional Id26 of the pet resource (003 addition)', () => {
    const detail = norm(zodJson(PetDetailSchema).node, zodJson(PetDetailSchema).res);
    const pet = norm(detail.props!.pet, detail.res);
    const diffs: string[] = [];
    compare(
      'PetView.primaryVetContactId',
      norm(
        asObj(schemas.PetViewPrimaryVet, 'p').properties &&
          asObj(asObj(schemas.PetViewPrimaryVet, 'p').properties, 'pp').primaryVetContactId,
        contractResolver,
      ),
      norm(pet.props!.primaryVetContactId, pet.res),
      diffs,
      true,
    );
    expect(diffs).toEqual([]);
    expect(pet.required).not.toContain('primaryVetContactId');
    expect(norm(schemas.PetViewPrimaryVet, contractResolver).required).toEqual([]);
  });

  it('[FR-114] notification type document_rejected: open enum, params match, parses as a Notification', () => {
    expect(NOTIFICATION_TYPES).toContain('document_rejected');
    expect(String(openapi.info && asObj(openapi.info, 'info').description)).toContain(
      'document_rejected',
    );
    const params = {
      docId: ID,
      title: 'Passport',
      reason: 'infected',
    };
    expect(DocumentRejectedNotificationParamsSchema.safeParse(params).success).toBe(true);
    expect(
      DocumentRejectedNotificationParamsSchema.safeParse({ ...params, reason: 'nope' }).success,
    ).toBe(false);
    // `Notification.params` accepts the three values (strings of at most 200 characters)
    expect(
      NotificationSchema.safeParse({
        notificationId: ID,
        type: 'document_rejected',
        titleKey: 'notifications.document.rejected',
        params,
        read: false,
        createdAt: NOW,
      }).success,
    ).toBe(true);
    const description = String(asObj(schemas.DocumentRejectedNotificationParams, 'n').description);
    expect(description).toContain('notifications.document.rejected');
    // the max title (120) and the longest title fit in the 200-character params limit
    expect(asObj(asObj(schemas.DocumentTitle, 'dt'), 'dt').maxLength).toBeLessThanOrEqual(200);
    // every reason of the contract is a rejection reason
    const reasons = asObj(
      asObj(schemas.DocumentRejectedNotificationParams, 'n').properties,
      'p',
    ).reason;
    expect(norm(reasons, contractResolver).enumVals).toEqual([...RejectionReasonSchema.options]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes: contract, routers, API stack, PUBLIC_ROUTES
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 006 routes vs routers, API stack and PUBLIC_ROUTES [NFR-032] [NFR-010]', () => {
  const key = (r: { method: unknown; path: string }): string => `${String(r.method)} ${r.path}`;
  const documentOps = contractOps.filter(
    (k) => k.includes(' /v1/documents') || k.includes('/documents/{docId}'),
  );
  const contactOps = contractOps.filter((k) => !documentOps.includes(k));
  const mutating = [
    'PATCH /v1/documents/{docId}',
    'DELETE /v1/documents/{docId}',
    'PATCH /v1/contacts/{contactId}',
    'DELETE /v1/contacts/{contactId}',
  ];

  it('[NFR-032] the contract has 16 operations: 10 api-documents routes and 6 api-contacts routes', () => {
    expect(contractOps).toHaveLength(16);
    expect(documentOps).toHaveLength(10);
    expect(contactOps).toHaveLength(6);
    expect(contactOps).toContain('PUT /v1/pets/{petId}/primary-vet');
  });

  it('[NFR-032] the api-documents router serves exactly the 10 document routes of the contract', () => {
    expect(documentRoutes.map(key).sort()).toEqual(documentOps);
  });

  it('[NFR-032] the api-contacts router serves exactly the 6 contact routes of the contract', () => {
    expect(contactRoutes.map(key).sort()).toEqual(contactOps);
  });

  it('[NFR-032] no route is served by both routers and none by a 003, 004 or 005 router', async () => {
    const both = documentRoutes.map(key).filter((k) => contactRoutes.map(key).includes(k));
    expect(both).toEqual([]);
    const { routes: records } = await import('../../services/api/src/records/handler.ts');
    const { routes: pets } = await import('../../services/api/src/pets/handler.ts');
    const { routes: reminders } = await import('../../services/api/src/reminders/handler.ts');
    const served = new Set([...records, ...pets, ...reminders].map(key));
    for (const k of contractOps) expect(served.has(k), k).toBe(false);
  });

  it('[NFR-032] the API stack route tables equal the contract', () => {
    expect(DOCUMENTS_ROUTES.map(key).sort()).toEqual(documentOps);
    expect(CONTACTS_ROUTES.map(key).sort()).toEqual(contactOps);
  });

  it('[NFR-010] every 006 route is authenticated: no public route, no security override, 401 documented', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const k of contractOps) {
      expect(PUBLIC_ROUTES as readonly string[], k).not.toContain(k);
      const op = operation(k);
      if ('security' in op) expect(op.security, k).not.toEqual([]);
      expect(statuses(k), k).toEqual(expect.arrayContaining(['401', '403', '429', '500']));
    }
  });

  it('[NFR-010] every route that takes a resource id or a pet documents 404 (another owner looks missing)', () => {
    for (const k of contractOps.filter(
      (x) => x.includes('{') || x === 'POST /v1/documents/uploads',
    )) {
      expect(statuses(k), k).toContain('404');
    }
  });

  it('[NFR-034] mutations require If-Match and document 409; creates require Idempotency-Key', () => {
    for (const k of mutating.filter((m) => m !== 'DELETE /v1/documents/{docId}')) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch')),
        k,
      ).toBe(true);
      expect(statuses(k), k).toContain('409');
    }
    // the document delete is resumable: If-Match is optional there (a retry resumes a `deleting` document)
    const del = (operation('DELETE /v1/documents/{docId}').parameters as Json[]).find(
      (p) => p.name === 'If-Match',
    );
    expect(del?.required).toBe(false);
    for (const k of ['POST /v1/documents/uploads', 'POST /v1/contacts']) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IdempotencyKey')),
        k,
      ).toBe(true);
      expect(statuses(k), k).toEqual(expect.arrayContaining(['200', '201']));
    }
    for (const k of contractOps.filter((x) => x.startsWith('GET '))) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch') || r.endsWith('/IdempotencyKey')),
        k,
      ).toBe(false);
    }
  });

  it('[NFR-032] the Idempotency-Key and If-Match header contracts match the platform patterns', () => {
    const header = (name: string): Json =>
      asObj(asObj(components.parameters, 'params')[name], name).schema as Json;
    const idem = header('IdempotencyKey');
    expect(new RegExp(String(idem.pattern)).test('cross-account-key-0009')).toBe(true);
    expect(idem.minLength).toBe(16);
    expect(idem.maxLength).toBe(64);
    const ifMatch = new RegExp(String(header('IfMatch').pattern));
    expect(ifMatch.test('"v3"')).toBe(true);
    expect(ifMatch.test('v3')).toBe(false);
  });

  it('[NFR-032] success statuses: deletes 204, links 200/204, PUT primary vet 200, view and download 200', () => {
    for (const k of [
      'DELETE /v1/documents/{docId}',
      'DELETE /v1/contacts/{contactId}',
      'DELETE /v1/pets/{petId}/records/{recordId}/documents/{docId}',
    ]) {
      expect(statuses(k), k).toContain('204');
    }
    expect(
      JSON.stringify(
        asObj(
          operation('PUT /v1/pets/{petId}/records/{recordId}/documents/{docId}').responses,
          'r',
        )['200'],
      ),
    ).toContain('RecordDocumentLink');
    expect(
      JSON.stringify(asObj(operation('PUT /v1/pets/{petId}/primary-vet').responses, 'r')['200']),
    ).toContain('PrimaryVetResponse');
    for (const k of ['GET /v1/documents/{docId}/view', 'GET /v1/documents/{docId}/download']) {
      const ok = asObj(operation(k).responses, k)['200'] as Json;
      expect(JSON.stringify(ok.headers), k).toContain('no-store');
    }
  });

  it('[NFR-032] every operation documents one success status and every status is a known HTTP code', () => {
    for (const k of contractOps) {
      const s = statuses(k);
      expect(
        s.some((c) => c.startsWith('2')),
        `${k} success`,
      ).toBe(true);
      for (const code of s) expect(code, k).toMatch(/^[1-5]\d\d$/);
    }
  });

  it('[NFR-032] path parameters of the contract are Id26 path parameters', () => {
    for (const name of ['PetId', 'RecordId', 'DocId', 'ContactId']) {
      const p = asObj(asObj(components.parameters, 'params')[name], name);
      expect(JSON.stringify(p.schema)).toContain('#/components/schemas/Id26');
      expect(p.in).toBe('path');
      expect(p.required).toBe(true);
    }
    // each `{param}` of a path is declared at path level
    for (const [path, item] of Object.entries(paths)) {
      const declared = ((asObj(item, path).parameters as Json[] | undefined) ?? []).map((p) =>
        String(p.$ref).replace(/^.*\//, ''),
      );
      for (const m of path.matchAll(/\{(\w+)\}/g)) {
        expect(declared, `${path} {${m[1]}}`).toContain(
          `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)}`,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Cross-account registry
// ---------------------------------------------------------------------------------------------------------------

describe('cross-account registry of slice 006 [NFR-010] [NFR-032] [US-042] [US-043] [US-058]', () => {
  const owner: OwnerIds = {
    ownerId: 'a',
    resourceIds: {
      petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
      recordId: '01HYYYYYYYYYYYYYYYYYYYYYYY',
      docId: '01HXXXXXXXXXXXXXXXXXXXXXXX',
      contactId: '01HWWWWWWWWWWWWWWWWWWWWWWW',
    },
  };
  const own: OwnerIds = {
    ownerId: 'b',
    resourceIds: { petId: '01HVVVVVVVVVVVVVVVVVVVVVVV', recordId: '01HTTTTTTTTTTTTTTTTTTTTTTT' },
  };
  const strip = (k: string): string => k.replace(/\?.*$/, '');
  const sixteen = contractOps;
  const isOwn006 = (k: string): boolean =>
    /^\w+ \/v1\/(documents|contacts)/.test(k) ||
    k.endsWith('/documents/{docId}') ||
    k.endsWith('/primary-vet');
  const entries = crossAccountRegistry.filter((e) => isOwn006(e.routeKey));
  const selfOnly = selfOnlyRoutes.filter((k) => /^\w+ \/v1\/(documents|contacts)/.test(k));

  it('[NFR-010] the shipped registry and the 006 reference entries are valid', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
    expect(() =>
      assertForeignReferencesValid(foreignReferenceRegistry, listIsolationRegistry),
    ).not.toThrow();
  });

  it('[NFR-010] the 16 routes are covered once: 13 foreign-id routes and 3 self-only routes', () => {
    expect(selfOnly.sort()).toEqual([
      'GET /v1/contacts',
      'GET /v1/documents',
      'GET /v1/documents/usage',
    ]);
    // `GET /v1/documents?petId={petId}` is a foreign-id entry on the route `GET /v1/documents`, also self-only
    const covered = new Set([...entries.map((e) => strip(e.routeKey)), ...selfOnly]);
    expect(covered).toEqual(new Set(sixteen));
    expect(entries.map((e) => e.routeKey)).toHaveLength(14);
    expect(new Set(entries.map((e) => strip(e.routeKey))).size).toBe(14);
  });

  it('[NFR-010] entries answer 404 and send valid input (the 404 must come from the ownership check)', () => {
    const needsIfMatch = (k: string): boolean =>
      /^(PATCH|DELETE) \/v1\/(documents|contacts)\/\{(docId|contactId)\}$/.test(strip(k));
    for (const e of entries) {
      expect(e.expectedStatus, e.routeKey).toBe(404);
      const req = e.buildRequest(owner);
      expect(req.path, e.routeKey).not.toContain('undefined');
      const keyPath = req.path
        .replace(/\?.*$/, '')
        .replace(owner.resourceIds.docId!, '{docId}')
        .replace(owner.resourceIds.contactId!, '{contactId}')
        .replace(owner.resourceIds.recordId!, '{recordId}')
        .replace(owner.resourceIds.petId!, '{petId}');
      expect(`${req.method} ${keyPath}`, e.routeKey).toBe(strip(e.routeKey));
      if (needsIfMatch(e.routeKey)) expect(req.headers?.['if-match'], e.routeKey).toBe('"v1"');
      if (e.routeKey === 'POST /v1/documents/uploads' || e.routeKey === 'POST /v1/contacts') {
        expect(req.headers?.['idempotency-key'], e.routeKey).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      }
    }
  });

  it('[NFR-010] user A ids sit in every foreign-id entry (documents, /view, /download, links, contacts, primary vet)', () => {
    const find = (k: string) =>
      crossAccountRegistry.find((e) => e.routeKey === k)!.buildRequest(owner);
    expect(find('GET /v1/documents/{docId}/view').path).toContain(owner.resourceIds.docId);
    expect(find('GET /v1/documents/{docId}/download').path).toContain(owner.resourceIds.docId);
    expect(find('PUT /v1/pets/{petId}/records/{recordId}/documents/{docId}').path).toBe(
      `/v1/pets/${owner.resourceIds.petId}/records/${owner.resourceIds.recordId}/documents/${owner.resourceIds.docId}`,
    );
    expect(find('GET /v1/contacts/{contactId}').path).toContain(owner.resourceIds.contactId);
    expect(find('PUT /v1/pets/{petId}/primary-vet').body).toEqual({
      contactId: owner.resourceIds.contactId,
    });
    expect(find('POST /v1/documents/uploads').body).toMatchObject({
      files: [{ petIds: [owner.resourceIds.petId] }],
    });
    expect(find('POST /v1/contacts').body).toMatchObject({
      primaryForPetIds: [owner.resourceIds.petId],
    });
  });

  it('[NFR-010] request bodies and queries are valid for the schemas, so validation never answers before ownership', () => {
    const find = (k: string) =>
      crossAccountRegistry.find((e) => e.routeKey === k)!.buildRequest(owner);
    expect(UploadRequestSchema.safeParse(find('POST /v1/documents/uploads').body).success).toBe(
      true,
    );
    expect(DocumentPatchSchema.safeParse(find('PATCH /v1/documents/{docId}').body).success).toBe(
      true,
    );
    expect(ContactCreateSchema.safeParse(find('POST /v1/contacts').body).success).toBe(true);
    expect(ContactPatchSchema.safeParse(find('PATCH /v1/contacts/{contactId}').body).success).toBe(
      true,
    );
    expect(
      PrimaryVetRequestSchema.safeParse(find('PUT /v1/pets/{petId}/primary-vet').body).success,
    ).toBe(true);
    const list = find('GET /v1/documents?petId={petId}');
    const q = Object.fromEntries(new URLSearchParams(list.path.split('?')[1] ?? ''));
    expect(ListDocumentsQuerySchema.safeParse(q).success).toBe(true);
  });

  it('[NFR-010] the 005 record branches: vetContactId of user A on user B own pet and record answers 400 contact_not_found', () => {
    const create = foreignReferenceRegistry.find((e) =>
      e.routeKey.startsWith('POST /v1/pets/{petId}/records'),
    )!;
    const patch = foreignReferenceRegistry.find((e) =>
      e.routeKey.startsWith('PATCH /v1/pets/{petId}/records'),
    )!;
    for (const e of [create, patch]) {
      expect(e.expectedStatus, e.routeKey).toBe(400);
      expect(e.expectedIssue, e.routeKey).toEqual({
        path: ['body', 'vetContactId'],
        code: 'contact_not_found',
      });
      const req = e.buildRequest(owner, own);
      // B's own pet and record, never A's: the ownership check passes and the reference check answers
      expect(req.path, e.routeKey).toContain(own.resourceIds.petId);
      expect(req.path, e.routeKey).not.toContain(owner.resourceIds.petId);
      expect((req.body as Json).vetContactId, e.routeKey).toBe(owner.resourceIds.contactId);
    }
    // valid for the 005 schemas, so the 400 can only be the contact check
    expect(RecordCreateSchema.safeParse(create.buildRequest(owner, own).body).success).toBe(true);
    expect(RecordPatchSchema.safeParse(patch.buildRequest(owner, own).body).success).toBe(true);
    expect(create.buildRequest(owner, own).headers?.['idempotency-key']).toMatch(
      /^[A-Za-z0-9_-]{16,64}$/,
    );
    expect(patch.buildRequest(owner, own).headers?.['if-match']).toBe('"v1"');
    expect(patch.buildRequest(owner, own).path).toBe(
      `/v1/pets/${own.resourceIds.petId}/records/${own.resourceIds.recordId}`,
    );
    // the code is a documented contract issue code
    const description = String(
      asObj(asObj(asObj(schemas.ValidationIssue, 'vi').properties, 'p').code, 'code').description,
    );
    expect(description).toContain('contact_not_found');
  });

  it('[NFR-010] user A contact and document used by user B on B own pet and record: primary vet and link answer 404', () => {
    const primary = foreignReferenceRegistry.find((e) =>
      e.routeKey.startsWith('PUT /v1/pets/{petId}/primary-vet'),
    )!;
    const link = foreignReferenceRegistry.find((e) => e.routeKey.includes('/documents/{docId}'))!;
    for (const e of [primary, link]) {
      expect(e.expectedStatus, e.routeKey).toBe(404);
      expect(e.expectedIssue, e.routeKey).toBeUndefined();
      expect(e.buildRequest(owner, own).path, e.routeKey).toContain(own.resourceIds.petId);
    }
    expect(primary.buildRequest(owner, own).body).toEqual({
      contactId: owner.resourceIds.contactId,
    });
    expect(link.buildRequest(owner, own).path).toBe(
      `/v1/pets/${own.resourceIds.petId}/records/${own.resourceIds.recordId}/documents/${owner.resourceIds.docId}`,
    );
  });

  it('[NFR-010] user B lists never show user A items: the 3 list routes are checked for isolation', () => {
    // 007 adds its own list entries (`importId`), checked by openapi-007.test.ts
    const lists006 = listIsolationRegistry.filter((e) => e.idKey !== 'importId');
    expect(lists006.map((e) => e.routeKey).sort()).toEqual([
      'GET /v1/contacts',
      'GET /v1/documents',
      'GET /v1/documents?ids={docId}',
    ]);
    for (const e of lists006) {
      expect(e.expectedStatus).toBe(200);
      const req = e.buildRequest(owner);
      expect(req.method).toBe('GET');
      expect(e.foreignIds(owner), e.routeKey).toEqual([
        e.idKey === 'docId' ? owner.resourceIds.docId : owner.resourceIds.contactId,
      ]);
      expect(contractOps).toContain(`GET ${strip(req.path)}`);
    }
    const ids = lists006[1]!.buildRequest(owner);
    const q = Object.fromEntries(new URLSearchParams(ids.path.split('?')[1] ?? ''));
    expect(ListDocumentsQuerySchema.safeParse(q).success).toBe(true);
    // the list items carry the id key the isolation check reads
    expect(Object.keys(DocumentListItemSchema.shape)).toContain('docId');
    expect(Object.keys(ContactViewSchema.shape)).toContain('contactId');
  });
});
