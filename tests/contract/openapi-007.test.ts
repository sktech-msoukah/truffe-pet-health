// Contract test OpenAPI <-> Zod <-> router for slice 007 [NFR-010] [NFR-032] [US-044] [US-045] [US-046] [US-047]
// [US-048] [US-049] [FR-047] [FR-123] [FR-124] [FR-126] [FR-132] [FR-136] [FR-138] [FR-141] [FR-142] [FR-143]
// [FR-144] [FR-146] [FR-147] [FR-214].
// Parses specs/007-ai-import-review/contracts/openapi.yaml and checks it against:
//   - the Zod mirrors of @truffe-pet-health/shared (api/imports.ts), compared GENERICALLY (property names, required
//     keys, strictness, nullability, enums, bounds, union branches), never against a hard-coded list;
//   - the additive changes to earlier schemas: `Origin` / `RecordView.origin` (confirmedBy, editedFields,
//     sourcePage), `DashboardResponse` (pendingImports, pendingImportsTotal), the DISC-2 acceptance, the notification
//     types `import_*` and the error code ACKNOWLEDGEMENT_REQUIRED. The 005 test keeps an allow-list
//     (DIFFS_ADDED_BY_007) that points here: each entry is checked below against the 007 contract, so the allow-list
//     can neither grow silently nor go stale. The 003, 005 and 006 ErrorCode tests exclude the one 007 code, checked here;
//   - the Lambda router (`api-imports`, 14 routes), the CDK route table and PUBLIC_ROUTES, the rate-limit scopes;
//   - the validation issue codes, the RESOURCE_READ_ONLY reasons and the LIMIT_REACHED limits;
//   - the cross-account registry (14 routes, the dashboard `pendingImports` field, the DISC-2 gate).
// Disagreements between the contract and the code are NOT allow-listed. The 7 found by T034 were resolved by
// amending the contract (orchestrator ruling R-24, docs/quality/007-ai-import-review/orchestrator-notes.md); the
// "contract amendments of R-24" block below keeps each resolution asserted.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AcceptancesRequestSchema,
  ConfirmRequestSchema,
  ConfirmResultSchema,
  DashboardPendingImportSchema,
  DashboardResponseSchema,
  DECLARED_MIME_VALUES,
  ERROR_CODES,
  ErrorCodeSchema,
  FILE_FAIL_REASON_VALUES,
  FILE_STATUS_VALUES,
  IMPORT_FAIL_REASON_VALUES,
  IMPORT_RECORD_TYPE_VALUES,
  IMPORT_STATUS_VALUES,
  ImportCreateFileSchema,
  ImportCreateResponseSchema,
  ImportCreateSchema,
  ImportFileViewSchema,
  ImportGroupViewSchema,
  ImportListItemSchema,
  ImportNotificationParamsSchema,
  ImportPageSchema,
  ImportPatchSchema,
  ImportPresignedPostSchema,
  ImportReviewSchema,
  ImportTargetSchema,
  ImportUploadFormSchema,
  ImportValidationIssueSchema,
  ImportViewSchema,
  ListImportsQuerySchema,
  NOTIFICATION_TYPES,
  NotificationSchema,
  OriginSchema,
  PAGE_DOC_TYPE_VALUES,
  PAGE_FAIL_REASON_VALUES,
  PAGE_SECTION_VALUES,
  PageUrlsSchema,
  ProposalFieldSchema,
  ProposalPatchSchema,
  ProposalViewSchema,
  RecordViewSchema,
  ReminderProposalDecisionSchema,
  ReminderProposalListSchema,
  ReminderProposalViewSchema,
  ReviewPageSchema,
  SourceRefSchema,
  currentVersion,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { IMPORTS_ROUTES } from '../../infra/lib/constructs/imports.ts';
import { routes as importRoutes } from '../../services/api/src/imports/handler.ts';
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

const openapi = load('007-ai-import-review');
const openapi005 = load('005-health-records-dashboard');
const openapi006 = load('006-documents-vet-contacts');
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'schemas');
const schemas005 = asObj(asObj(openapi005.components, 'components005').schemas, 'schemas005');
const schemas006 = asObj(asObj(openapi006.components, 'components006').schemas, 'schemas006');
const paths = asObj(openapi.paths, 'paths');
const contractResolver = makeContractResolver(schemas);
const resolver005 = makeContractResolver(schemas005);

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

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
  compare(
    contractName,
    norm((opts.contract ?? schemas)[contractName], opts.resolver ?? contractResolver),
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
  ImportTarget: { zod: ImportTargetSchema },
  ImportCreateFile: { zod: ImportCreateFileSchema },
  ImportCreate: { zod: ImportCreateSchema },
  PresignedPost: { zod: ImportPresignedPostSchema },
  ImportUploadForm: { zod: ImportUploadFormSchema },
  ImportCreateResponse: { zod: ImportCreateResponseSchema },
  ImportFileView: { zod: ImportFileViewSchema },
  ImportGroupView: { zod: ImportGroupViewSchema },
  ImportView: { zod: ImportViewSchema },
  ImportListItem: { zod: ImportListItemSchema },
  ImportPage: { zod: ImportPageSchema },
  ImportPatch: { zod: ImportPatchSchema },
  SourceRef: { zod: SourceRefSchema },
  ProposalField: { zod: ProposalFieldSchema },
  ProposalView: { zod: ProposalViewSchema },
  ReviewPage: { zod: ReviewPageSchema },
  ImportReview: { zod: ImportReviewSchema },
  PageUrls: { zod: PageUrlsSchema },
  ProposalPatch: { zod: ProposalPatchSchema },
  ConfirmRequest: { zod: ConfirmRequestSchema },
  ConfirmResult: { zod: ConfirmResultSchema },
  ReminderProposalView: { zod: ReminderProposalViewSchema },
  ReminderProposalList: { zod: ReminderProposalListSchema },
  ReminderProposalDecision: { zod: ReminderProposalDecisionSchema },
  DashboardPendingImport: { zod: DashboardPendingImportSchema },
  AcceptancesRequest: { zod: AcceptancesRequestSchema },
  ImportNotificationParams: { zod: ImportNotificationParamsSchema },
};

/** Scalars and enums: checked generically below (enum values) and by samples (patterns, limits). */
const SCALAR_ENUMS: Record<string, readonly string[]> = {
  ImportStatus: IMPORT_STATUS_VALUES,
  ImportFailReason: IMPORT_FAIL_REASON_VALUES,
  FileStatus: FILE_STATUS_VALUES,
  FileFailReason: FILE_FAIL_REASON_VALUES,
  PageFailReason: PAGE_FAIL_REASON_VALUES,
  DeclaredMime: DECLARED_MIME_VALUES,
  RecordType: IMPORT_RECORD_TYPE_VALUES,
  PageDocType: PAGE_DOC_TYPE_VALUES,
  PageSection: PAGE_SECTION_VALUES,
  Confidence: ['high', 'medium', 'low'],
  FieldStatus: ['found', 'not_found', 'not_readable'],
};
const SCALARS = ['Id26', 'LocalDate', 'Instant'];
/** Changes to earlier schemas, checked in their own section against the 005 contract. */
const ADDITIONS = ['DashboardImportsFields', 'RecordOriginAdditions'];
/** Error model, checked in its own section. */
const MODEL = ['ErrorCode', 'ValidationIssue', 'ApiError', 'GatewayError'];

describe('openapi 007 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema is mirrored, a checked scalar, an addition or the error model', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [
        ...Object.keys(MIRRORS),
        ...Object.keys(SCALAR_ENUMS),
        ...SCALARS,
        ...ADDITIONS,
        ...MODEL,
      ].sort(),
    );
  });

  it('[NFR-032] the comparator detects drift (property, nullability, enum, required, strictness, type)', () => {
    expect(diffsOf('ConfirmResult', ConfirmResultSchema)).toEqual([]);
    const original = schemas.SourceRef;
    expect(diffsOf('SourceRef', SourceRefSchema)).toEqual([]);
    const check = (mutate: (c: Json) => void, expected: RegExp): void => {
      const c = JSON.parse(JSON.stringify(original)) as Json;
      mutate(c);
      schemas.SourceRef = c;
      try {
        expect(diffsOf('SourceRef', SourceRefSchema).join(' ; ')).toMatch(expected);
      } finally {
        schemas.SourceRef = original;
      }
    };
    check((c) => {
      asObj(c.properties, 'p').extra = { type: 'string' };
    }, /only in contract=\[extra\]/);
    check((c) => {
      c.required = ['fileId'];
    }, /required contract/);
    check((c) => {
      c.additionalProperties = true;
    }, /strictness/);
    check((c) => {
      asObj(c.properties, 'p').page = { oneOf: [{ type: 'integer' }, { type: 'null' }] };
    }, /nullable contract=true zod=false/);
    check((c) => {
      asObj(c.properties, 'p').page = { type: 'integer', enum: [1] };
    }, /enum contract/);
    check((c) => {
      asObj(c.properties, 'p').page = { type: 'string' };
    }, /type contract=string zod=integer/);
  });

  // `z.custom` has no JSON Schema (`unrepresentable: any`), so the generic comparison sees an empty enum for the two
  // fields below. Their behaviour is checked against the contract values by the sample tests (DeclaredMime values,
  // disc3 true only). Anything else on these paths still fails.
  const CUSTOM_BLIND = (d: string): boolean =>
    /^(ImportCreateFile\.mime|ImportCreate\.files\[\]\.mime|ConfirmRequest\.disc3): enum contract=\[.*\] zod=\[\]$/.test(
      d,
    );
  it.each(Object.keys(MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: properties, required keys, strictness, nullability, enums, bounds and branches agree with Zod',
    (name) => {
      const m = MIRRORS[name]!;
      expect(
        diffsOf(name, m.zod, { inputOnly: m.inputOnly ?? false }).filter((d) => !CUSTOM_BLIND(d)),
      ).toEqual([]);
    },
  );

  it('[NFR-032] ImportView.deletesOn: the code omits it once confirmed, as the contract description says', () => {
    const prop = asObj(asObj(asObj(schemas.ImportView, 'iv').properties, 'p').deletesOn, 'd');
    expect(String(prop.description)).toContain('Absent once confirmed');
    expect(
      ImportViewSchema.safeParse({ ...importView, status: 'confirmed', deletesOn: undefined })
        .success,
    ).toBe(true);
    const view = readFileSync(join(repoRoot, 'services/api/src/imports/routes/view.ts'), 'utf8');
    expect(view).toMatch(/if \(date !== undefined\) view\.deletesOn = date/);
  });

  it('[NFR-032] ValidationIssue: the shared issue schema has the contract shape', () => {
    expect(diffsOf('ValidationIssue', ImportValidationIssueSchema)).toEqual([]);
  });

  it('[NFR-032] scalar enums agree with the Zod enums', () => {
    for (const [name, values] of Object.entries(SCALAR_ENUMS)) {
      const expected = [...(asObj(schemas[name], name).enum as string[])];
      expect([...values], name).toEqual(expected);
    }
  });

  it('[NFR-032] scalar patterns and limits of the contract hold in Zod', () => {
    const idPattern = new RegExp(String(asObj(schemas.Id26, 'id').pattern));
    expect(idPattern.test(ID)).toBe(true);
    expect(idPattern.test('U'.repeat(26))).toBe(false);
    expect(ImportTargetSchema.safeParse({ kind: 'pet', petId: ID }).success).toBe(true);
    expect(ImportTargetSchema.safeParse({ kind: 'pet', petId: 'U'.repeat(26) }).success).toBe(
      false,
    );
    const datePattern = new RegExp(String(asObj(schemas.LocalDate, 'ld').pattern));
    expect(datePattern.test('2026-01-31')).toBe(true);
    expect(datePattern.test('31/01/2026')).toBe(false);
    expect(
      ReminderProposalViewSchema.safeParse({ ...reminderProposal, dueDate: '31/01/2026' }).success,
    ).toBe(false);
    // GroupId pattern: the contract regex and the Zod regex agree on g1..g10 and `unassigned`
    const groupPattern = new RegExp(
      String(
        asObj(asObj(asObj(schemas.ImportGroupView, 'g').properties, 'p').groupId, 'gid').pattern,
      ),
    );
    for (const [value, ok] of [
      ['g1', true],
      ['g10', true],
      ['unassigned', true],
      ['g0', false],
      ['g11', false],
      ['unassigned2', false],
    ] as const) {
      expect(groupPattern.test(value), value).toBe(ok);
      expect(
        ImportGroupViewSchema.safeParse({ groupId: value, label: 'x', proposalCount: 0 }).success,
        value,
      ).toBe(ok);
    }
    // ImportCreateFile.sizeBytes 1..10485760 and `estimatedPages` 1..20 (the Zod refines carry the contract codes)
    const file = asObj(asObj(schemas.ImportCreateFile, 'f').properties, 'p');
    const size = asObj(file.sizeBytes, 's');
    const withSize = (n: number): boolean =>
      ImportCreateFileSchema.safeParse({ mime: 'image/jpeg', sizeBytes: n }).success;
    expect(withSize(Number(size.minimum))).toBe(true);
    expect(withSize(Number(size.maximum))).toBe(true);
    expect(withSize(Number(size.minimum) - 1)).toBe(false);
    expect(withSize(Number(size.maximum) + 1)).toBe(false);
    const pages = asObj(file.estimatedPages, 'e');
    const withPages = (n: number): boolean =>
      ImportCreateFileSchema.safeParse({ mime: 'image/jpeg', sizeBytes: 1, estimatedPages: n })
        .success;
    expect(withPages(Number(pages.minimum))).toBe(true);
    expect(withPages(Number(pages.maximum))).toBe(true);
    expect(withPages(Number(pages.minimum) - 1)).toBe(false);
    expect(withPages(Number(pages.maximum) + 1)).toBe(false);
    const label = Number(asObj(file.label, 'l').maxLength);
    expect(
      ImportCreateFileSchema.safeParse({
        mime: 'image/jpeg',
        sizeBytes: 1,
        label: 'x'.repeat(label),
      }).success,
    ).toBe(true);
    expect(
      ImportCreateFileSchema.safeParse({
        mime: 'image/jpeg',
        sizeBytes: 1,
        label: 'x'.repeat(label + 1),
      }).success,
    ).toBe(false);
    // every declared MIME of the contract is accepted, others are refused
    for (const m of asObj(schemas.DeclaredMime, 'dm').enum as string[]) {
      expect(ImportCreateFileSchema.safeParse({ mime: m, sizeBytes: 1 }).success, m).toBe(true);
    }
    expect(ImportCreateFileSchema.safeParse({ mime: 'image/gif', sizeBytes: 1 }).success).toBe(
      false,
    );
  });

  it('[NFR-032] ProposalField value, sources and box bounds of the contract hold', () => {
    const fieldProps = asObj(asObj(schemas.ProposalField, 'pf').properties, 'p');
    const base = {
      status: 'found',
      sources: [],
      requiresAck: false,
      acknowledged: false,
      edited: false,
    };
    const maxValue = Number(asObj(fieldProps.value, 'v').maxLength);
    expect(ProposalFieldSchema.safeParse({ ...base, value: 'v'.repeat(maxValue) }).success).toBe(
      true,
    );
    expect(
      ProposalFieldSchema.safeParse({ ...base, value: 'v'.repeat(maxValue + 1) }).success,
    ).toBe(false);
    const maxSources = Number(asObj(fieldProps.sources, 's').maxItems);
    const source = { fileId: ID, page: 1 };
    expect(
      ProposalFieldSchema.safeParse({
        ...base,
        sources: Array.from({ length: maxSources }, () => source),
      }).success,
    ).toBe(true);
    expect(
      ProposalFieldSchema.safeParse({
        ...base,
        sources: Array.from({ length: maxSources + 1 }, () => source),
      }).success,
    ).toBe(false);
    const box = asObj(asObj(asObj(schemas.SourceRef, 'sr').properties, 'p').box, 'b');
    expect(box.minItems).toBe(4);
    expect(box.maxItems).toBe(4);
    expect(SourceRefSchema.safeParse({ ...source, box: [0, 0, 1, 1] }).success).toBe(true);
    expect(SourceRefSchema.safeParse({ ...source, box: [0, 0, 1, 1.1] }).success).toBe(false);
    expect(SourceRefSchema.safeParse({ ...source, box: [0, 0, 1] }).success).toBe(false);
    expect(SourceRefSchema.safeParse({ ...source, box: [0, 0, 1, 1, 1] }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Samples valid for the contract parse with Zod
// ---------------------------------------------------------------------------------------------------------------

const importView = {
  importId: ID,
  status: 'ready_for_review',
  target: { kind: 'pet', petId: ID2 },
  files: [
    {
      fileId: ID3,
      index: 0,
      source: 'upload',
      label: 'Passport',
      mime: 'image/jpeg',
      pages: 1,
      status: 'done',
    },
    {
      fileId: ID2,
      index: 1,
      source: 'vault',
      docId: ID3,
      status: 'failed',
      reason: 'password_protected',
    },
  ],
  fileCount: 2,
  pageCount: 3,
  groups: [
    {
      groupId: 'g1',
      label: 'Pet 1 (chip …678)',
      labelParams: { index: 1, chipSuffix: '678', name: 'Rex' },
      proposalCount: 2,
      assignment: { kind: 'new_pet' },
      matchedPetId: ID2,
      mismatch: {
        targetNumberSuffix: '123',
        documentNumberSuffix: '678',
        otherPetId: ID3,
        resolution: 'assign_other',
      },
      sharedTargetWarning: true,
    },
  ],
  keepOriginals: true,
  processor: 'amazon-bedrock',
  createdAt: NOW,
  submittedAt: NOW,
  readyAt: NOW,
  deletesOn: '2026-01-31',
  actions: ['review', 'discard'],
  version: 3,
};
const proposal = {
  proposalId: ID,
  groupId: 'g1',
  recordType: 'rabies_vaccination',
  fields: {
    vaccineName: {
      value: 'Nobivac',
      status: 'found',
      confidence: 'high',
      sources: [{ fileId: ID2, page: 1, box: [0.1, 0.2, 0.3, 0.4] }],
      requiresAck: true,
      acknowledged: false,
      edited: false,
    },
    batch: {
      status: 'not_found',
      sources: [],
      requiresAck: false,
      acknowledged: false,
      edited: false,
    },
  },
  validationIssues: [{ path: ['fields', 'vaccineName'], code: 'required', params: { max: 1 } }],
  duplicateOf: { recordId: ID3, date: '2026-01-01', title: 'Rabies' },
  duplicateAction: 'skip',
  vetMatch: {
    kind: 'candidates',
    contactIds: [ID2, ID3],
    chosenContactId: null,
    createContact: false,
  },
  decision: 'undecided',
  canAccept: false,
  result: { createdRecordId: ID2, skippedReason: 'duplicate_skipped' },
  version: 2,
};
const reminderProposal = {
  reminderProposalId: ID,
  kind: 'booster',
  action: 'update',
  petId: ID2,
  recordId: ID3,
  title: 'Rabies booster',
  dueDate: '2027-01-01',
  leadDays: [30, 7],
  interval: { unit: 'months', every: 12 },
  existing: { seriesId: ID3, title: 'Rabies', dueDate: '2026-12-01' },
  decision: 'undecided',
};

describe('openapi 007 samples valid for the contract parse with Zod [NFR-032]', () => {
  it('[FR-123] create request and response samples parse', () => {
    expect(
      ImportCreateSchema.safeParse({
        target: { kind: 'new_pet' },
        files: [{ mime: 'application/pdf', sizeBytes: 5000, estimatedPages: 4, label: 'Scan' }],
        vaultDocIds: [ID],
      }).success,
    ).toBe(true);
    expect(
      ImportCreateSchema.safeParse({ target: { kind: 'new_pet' }, vaultDocIds: [ID] }).success,
    ).toBe(true);
    expect(
      ImportCreateResponseSchema.safeParse({
        import: { ...importView, status: 'draft' },
        uploads: [
          {
            fileId: ID3,
            index: 0,
            upload: {
              url: 'https://bucket.s3.eu-west-1.amazonaws.com/',
              fields: { key: 'k', 'Content-Type': 'image/jpeg' },
              expiresAt: NOW,
            },
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('[FR-126] import view, list page and patch samples parse', () => {
    expect(ImportViewSchema.safeParse(importView).success).toBe(true);
    expect(
      ImportPageSchema.safeParse({
        items: [
          {
            importId: ID,
            status: 'confirmed',
            fileCount: 1,
            petId: ID2,
            petName: 'Rex',
            createdAt: NOW,
          },
          {
            importId: ID2,
            status: 'failed',
            reason: 'processing_timeout',
            fileCount: 3,
            createdAt: NOW,
            notSaved: true,
            deletesOn: '2026-02-01',
          },
        ],
        nextCursor: 'abc',
      }).success,
    ).toBe(true);
    expect(
      ImportPatchSchema.safeParse({
        groups: [{ groupId: 'g2', assignment: { kind: 'pet', petId: ID }, resolution: 'new_pet' }],
        keepOriginals: false,
      }).success,
    ).toBe(true);
    // the 11th group is refused (maxItems 11 for 10 groups + `unassigned`)
    const groups = Array.from({ length: 12 }, () => ({ groupId: 'g1' }));
    expect(ImportPatchSchema.safeParse({ groups }).success).toBe(false);
  });

  it('[FR-136] review, proposal, page URLs and patch samples parse', () => {
    expect(ProposalViewSchema.safeParse(proposal).success).toBe(true);
    expect(
      ImportReviewSchema.safeParse({
        import: importView,
        pages: [
          {
            fileId: ID,
            page: 1,
            docType: 'eu_passport_legacy',
            section: 'rabies_vaccination',
            width: 800,
            height: 1200,
            outcome: 'done',
          },
          {
            fileId: ID,
            page: 2,
            docType: 'other_or_unreadable',
            outcome: 'failed',
            failReason: 'ai_timeout',
            ownerSectionIgnored: true,
          },
        ],
        proposals: [proposal],
        summary: {
          undecided: 1,
          unacknowledgedFlags: 1,
          canAcceptAllRemaining: false,
          canConfirm: false,
        },
      }).success,
    ).toBe(true);
    expect(
      PageUrlsSchema.safeParse({
        fileId: ID,
        pages: [
          {
            page: 1,
            url: 'https://bucket.s3.eu-west-1.amazonaws.com/p',
            width: 800,
            expiresAt: NOW,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      ProposalPatchSchema.safeParse({
        acknowledge: ['vaccineName'],
        unacknowledge: ['batch'],
        edits: { vaccineName: 'Nobivac', batch: null },
        useDocumentValue: ['name'],
        decision: 'accepted',
        duplicateAction: 'merge',
        vetContact: { chosenContactId: null, createContact: true },
      }).success,
    ).toBe(true);
  });

  it('[FR-143] confirm request and result samples parse; disc3 must be `true`', () => {
    expect(ConfirmRequestSchema.safeParse({ disc3: true, keepOriginals: false }).success).toBe(
      true,
    );
    expect(zodIssues(ConfirmRequestSchema, { disc3: false })).toContainEqual({
      path: 'disc3',
      code: 'disc3_required',
    });
    expect(
      ConfirmResultSchema.safeParse({
        status: 'confirming',
        progress: { done: 1, total: 4 },
      }).success,
    ).toBe(true);
    expect(
      ConfirmResultSchema.safeParse({
        status: 'confirmed',
        createdRecords: 2,
        mergedRecords: 1,
        skippedDuplicates: 1,
        createdPetIds: [ID],
        createdContacts: 1,
        skippedContacts: 0,
        reminderProposals: 2,
        originals: 'kept',
      }).success,
    ).toBe(true);
  });

  it('[FR-146] reminder proposal samples parse', () => {
    expect(ReminderProposalViewSchema.safeParse(reminderProposal).success).toBe(true);
    expect(ReminderProposalListSchema.safeParse({ items: [reminderProposal] }).success).toBe(true);
    expect(
      ReminderProposalDecisionSchema.safeParse({
        decision: 'accepted',
        edits: { title: 'T', dueDate: '2027-02-01', leadDays: [1] },
      }).success,
    ).toBe(true);
    expect(ReminderProposalDecisionSchema.safeParse({ decision: 'undecided' }).success).toBe(false);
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

describe('openapi 007 query parameters vs Zod [NFR-032]', () => {
  const LIST = 'GET /v1/imports';
  const queryParams = (): Record<string, { required: boolean; schema: Norm; raw: Json }> => {
    const out: Record<string, { required: boolean; schema: Norm; raw: Json }> = {};
    for (const p of (operation(LIST).parameters as Json[] | undefined) ?? []) {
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

  it('[NFR-032] GET /imports: query names, required keys and strictness agree', () => {
    const g = z.toJSONSchema(ListImportsQuerySchema, {
      io: 'input',
      unrepresentable: 'any',
    }) as Json;
    const q = queryParams();
    expect(Object.keys(q).sort()).toEqual(Object.keys(asObj(g.properties, 'p')).sort());
    expect(
      Object.entries(q)
        .filter(([, v]) => v.required)
        .map(([k]) => k)
        .sort(),
    ).toEqual([...((g.required as string[] | undefined) ?? [])].sort());
    expect(
      zodIssues(ListImportsQuerySchema, { __unknown: '1' }).some(
        (i) => i.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });

  it('[NFR-032] GET /imports: limit and cursor bounds of the contract hold', () => {
    const q = queryParams();
    const limit = q.limit!.schema.limits;
    for (const [v, ok] of [
      [limit.minimum!, true],
      [limit.maximum!, true],
      [limit.minimum! - 1, false],
      [limit.maximum! + 1, false],
    ] as const) {
      expect(ListImportsQuerySchema.safeParse({ limit: String(v) }).success, `limit ${v}`).toBe(ok);
    }
    expect(ListImportsQuerySchema.parse({}).limit).toBe(q.limit!.raw.default);
    const cur = q.cursor!.schema.limits.maxLength!;
    expect(ListImportsQuerySchema.safeParse({ cursor: 'c'.repeat(cur) }).success).toBe(true);
    expect(ListImportsQuerySchema.safeParse({ cursor: 'c'.repeat(cur + 1) }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Validation issue codes, reasons, limits, scopes
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 007 ValidationIssue codes, reasons and limits [FR-090]', () => {
  const issueDescription = String(
    asObj(asObj(asObj(schemas.ValidationIssue, 'vi').properties, 'p').code, 'code').description,
  );
  // the 007 codes are the snake_case words of the description
  const listed = [
    ...new Set(
      issueDescription.split(/[\s,().:;`]+/).filter((w) => /^[a-z0-9]+(_[a-z0-9]+)+$/.test(w)),
    ),
  ].sort();

  const sizeFile = { mime: 'image/jpeg', sizeBytes: 1000 };
  const vaultIds = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => String(i).padStart(26, '0'));
  const SCHEMA_CASES: [string, z.ZodType, unknown, string][] = [
    ['no_files', ImportCreateSchema, { target: { kind: 'new_pet' } }, ''],
    [
      'too_many_files',
      ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: [sizeFile], vaultDocIds: vaultIds(10) },
      '',
    ],
    [
      'too_many_pages',
      ImportCreateSchema,
      {
        target: { kind: 'new_pet' },
        files: Array.from({ length: 4 }, () => ({ ...sizeFile, estimatedPages: 8 })),
      },
      '',
    ],
    [
      'duplicate_document',
      ImportCreateSchema,
      { target: { kind: 'new_pet' }, vaultDocIds: [ID, ID] },
      'vaultDocIds',
    ],
    [
      'file_too_large',
      ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: [{ ...sizeFile, sizeBytes: 10_485_761 }] },
      'files.0.sizeBytes',
    ],
    [
      'empty_file',
      ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: [{ ...sizeFile, sizeBytes: 0 }] },
      'files.0.sizeBytes',
    ],
    [
      'unsupported_type',
      ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: [{ ...sizeFile, mime: 'image/gif' }] },
      'files.0.mime',
    ],
    ['disc3_required', ConfirmRequestSchema, { disc3: false }, 'disc3'],
    ['no_changes', ImportPatchSchema, {}, ''],
    ['no_changes', ProposalPatchSchema, {}, ''],
  ];
  // Codes raised by the services (they depend on the stored import, the caller's data or the request headers).
  const SERVICE_CODES = [
    'unknown_field',
    'unknown_group',
    'no_mismatch',
    'no_other_pet',
    'unknown_contact',
    'invalid_format',
  ];

  it('[FR-090] the contract lists the 15 codes of 007 and the If-Match code invalid_format (R-24)', () => {
    expect(listed).toEqual(
      [
        'disc3_required',
        'duplicate_document',
        'empty_file',
        'file_too_large',
        'invalid_format',
        'no_changes',
        'no_files',
        'no_mismatch',
        'no_other_pet',
        'too_many_files',
        'too_many_pages',
        'unknown_contact',
        'unknown_field',
        'unknown_group',
        'unsupported_type',
      ].sort(),
    );
  });

  it.each(SCHEMA_CASES.map((c, i) => [c[0], c[3], i] as const))(
    '[FR-090] schema issue %s on "%s" is raised with the contract code (case %i)',
    (code, _path, index) => {
      const [, schema, input, path] = SCHEMA_CASES[index]!;
      expect(zodIssues(schema, input), code).toContainEqual({ path, code });
    },
  );

  it('[FR-090] [FR-123] 11 uploaded files answer `too_many_files` (no array bound `too_big`)', () => {
    const files = Array.from({ length: 11 }, () => sizeFile);
    const codes = zodIssues(ImportCreateSchema, { target: { kind: 'new_pet' }, files }).map(
      (i) => i.code,
    );
    expect(codes).toContain('too_many_files');
    expect(codes).not.toContain('too_big');
    // 10 sources in total are accepted (1 + 9, 10 + 0, 0 + 10)
    for (const [f, v] of [
      [1, 9],
      [10, 0],
      [0, 10],
    ] as const) {
      expect(
        ImportCreateSchema.safeParse({
          target: { kind: 'new_pet' },
          files: Array.from({ length: f }, () => sizeFile),
          vaultDocIds: vaultIds(v),
        }).success,
        `${f} + ${v}`,
      ).toBe(true);
    }
    // the contract bounds: files maxItems 10, vaultDocIds maxItems 10 and uniqueItems
    const props = asObj(asObj(schemas.ImportCreate, 'ic').properties, 'p');
    expect(asObj(props.files, 'f').maxItems).toBe(10);
    expect(asObj(props.vaultDocIds, 'v').maxItems).toBe(10);
    expect(asObj(props.vaultDocIds, 'v').uniqueItems).toBe(true);
  });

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
  });

  it('[NFR-032] ErrorCode enum equals the shared ERROR_CODES, in order; 007 adds only ACKNOWLEDGEMENT_REQUIRED', () => {
    const contract = asObj(schemas.ErrorCode, 'ec').enum as string[];
    expect(contract).toEqual([...ERROR_CODES]);
    expect([...contract].sort()).toEqual([...ErrorCodeSchema.options].sort());
    // the 006 enum is the 007 enum without the new code (the 003, 005 and 006 tests rely on it)
    const enum006 = asObj(schemas006.ErrorCode, 'ec006').enum as string[];
    expect(contract.filter((c) => !enum006.includes(c))).toEqual(['ACKNOWLEDGEMENT_REQUIRED']);
    expect(enum006.filter((c) => !contract.includes(c))).toEqual([]);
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
      'ACKNOWLEDGEMENT_REQUIRED',
    ]) {
      expect(contract, c).toContain(c);
    }
    // ACKNOWLEDGEMENT_REQUIRED is answered with 409 and carries the contract details
    expect(productionSource).toMatch(/ACKNOWLEDGEMENT_REQUIRED: 409/);
    expect(String(asObj(openapi.info, 'info').description)).toContain('ACKNOWLEDGEMENT_REQUIRED');
  });

  const details = asObj(asObj(asObj(schemas.ApiError, 'ae').properties, 'p').details, 'd');
  const detailProps = asObj(details.properties, 'dp');
  const reasons = asObj(detailProps.reason, 'r').enum as string[];
  const limits = asObj(detailProps.limit, 'l').enum as string[];

  it('[NFR-032] RESOURCE_READ_ONLY and VERSION_CONFLICT reasons: each contract reason is emitted by the services', () => {
    expect([...reasons].sort()).toEqual(
      [
        'already_decided',
        'document_not_available',
        'file_not_available',
        'idempotency_key_reused',
        'import_confirmed',
        'import_confirming',
        'import_not_ready',
        'import_not_retryable',
        'import_partially_confirmed',
        'pet_not_active',
        'proposal_busy',
        'proposal_written',
        'reminder_changed',
        'review_in_progress',
        'review_incomplete',
      ].sort(),
    );
    for (const r of reasons) expect(productionSource, r).toMatch(new RegExp(`['"]${r}['"]`));
  });

  it('[NFR-032] LIMIT_REACHED limits: each contract limit is emitted by the services', () => {
    expect([...limits].sort()).toEqual(
      ['active_pets', 'import_files', 'import_pages', 'monthly_imports', 'storage_quota'].sort(),
    );
    for (const l of limits) expect(productionSource, l).toMatch(new RegExp(`limit: '${l}'`));
    for (const k of [
      'usedBytes',
      'quotaBytes',
      'requestedBytes',
      'max',
      'docType',
      'seq',
      'fields',
      'proposals',
      'undecided',
      'unassignedGroups',
      'unresolvedMismatches',
      'current',
    ]) {
      expect(detailProps, k).toHaveProperty(k);
    }
    expect(asObj(detailProps.docType, 'dt').enum).toEqual(['disc2']);
  });

  it('[NFR-032] the rate-limit scopes written in the contract exist in the services', () => {
    const description = String(
      asObj(asObj(components.responses, 'r').RateLimited, 'rl').description,
    );
    const scopes = [...description.matchAll(/`([a-z]+-[a-z-]+)`/g)].map((m) => m[1]!);
    expect(scopes.sort()).toEqual(
      [
        'imports-confirm-sub',
        'imports-create-ip',
        'imports-create-sub',
        'imports-write-sub',
      ].sort(),
    );
    for (const s of scopes) expect(productionSource, s).toContain(`'${s}'`);
  });
});

describe('openapi 007 contract amendments of R-24 (T034 findings C01 to C07) [NFR-032]', () => {
  const detailProps = asObj(
    asObj(asObj(asObj(schemas.ApiError, 'ae').properties, 'p').details, 'd').properties,
    'dp',
  );
  const reasons = asObj(detailProps.reason, 'r').enum as string[];
  const limits = asObj(detailProps.limit, 'l').enum as string[];
  const issueDescription = String(
    asObj(asObj(asObj(schemas.ValidationIssue, 'vi').properties, 'p').code, 'code').description,
  );
  const rawContract = readFileSync(
    resolve(repoRoot, 'specs/007-ai-import-review/contracts/openapi.yaml'),
    'utf8',
  );

  it('C01: deletesOn is optional on ImportView (absent once confirmed), so on ImportCreateResponse and ImportReview', () => {
    expect(asObj(schemas.ImportView, 'iv').required as string[]).not.toContain('deletesOn');
    expect(ImportViewSchema.safeParse({ ...importView, deletesOn: undefined }).success).toBe(true);
  });
  for (const code of ['if_match_required', 'invalid_assignment', 'invalid_resolution']) {
    it(`C02: the never-emitted code ${code} is neither documented nor emitted`, () => {
      expect(rawContract).not.toContain(code);
      expect(productionSource).not.toMatch(new RegExp(`['"]${code}['"]`));
    });
  }
  it('C02: a missing If-Match is a 400 issue on header.If-Match (required or invalid_format), as documented', () => {
    const common = readFileSync(join(repoRoot, 'services/api/src/pets/common.ts'), 'utf8');
    expect(common).toMatch(/path: \['header', 'If-Match'\], code: 'required'/);
    expect(common).toMatch(/path: \['header', 'If-Match'\], code: 'invalid_format'/);
    expect(issueDescription).toContain('header.If-Match');
    expect(String(asObj(openapi.info, 'info').description)).toContain("['header', 'If-Match']");
  });
  for (const code of ['no_mismatch', 'no_other_pet', 'unknown_contact']) {
    it(`C03: the emitted issue code ${code} is documented in ValidationIssue`, () => {
      expect(productionSource).toMatch(new RegExp(`code: '${code}'`));
      expect(issueDescription).toContain(code);
    });
  }
  for (const reason of [
    'file_not_available',
    'proposal_busy',
    'reminder_changed',
    'idempotency_key_reused',
  ]) {
    it(`C04: the emitted reason ${reason} is in the ApiError.details.reason enum`, () => {
      expect(productionSource).toMatch(new RegExp(`reason: '${reason}'`));
      expect(reasons).toContain(reason);
    });
  }
  for (const limit of ['import_pages', 'import_files']) {
    it(`C05: the emitted limit ${limit} is in the ApiError.details.limit enum and described on createImport`, () => {
      expect(productionSource).toMatch(new RegExp(`limit: '${limit}'`));
      expect(limits).toContain(limit);
      const create = asObj(asObj(asObj(openapi.paths, 'paths')['/imports'], 'pi').post, 'post');
      expect(String(create.description)).toContain(limit);
      expect(String(create.description)).toMatch(
        /400 `VALIDATION_FAILED`[\s\S]*too_many_files[\s\S]*409 `LIMIT_REACHED/,
      );
    });
  }
  it('C06: no operation documents 428; a missing If-Match is 400 (platform rule since 003)', () => {
    for (const [path, item] of Object.entries(asObj(openapi.paths, 'paths'))) {
      for (const [method, op] of Object.entries(asObj(item, path))) {
        if (method === 'parameters') continue;
        expect(
          Object.keys(asObj(asObj(op, method).responses, 'r')),
          `${method} ${path}`,
        ).not.toContain('428');
      }
    }
    expect(asObj(components.responses, 'r')).not.toHaveProperty('PreconditionRequired');
    expect(readFileSync(join(repoRoot, 'services/api/src/platform/errors.ts'), 'utf8')).not.toMatch(
      /\b428\b/,
    );
  });
  it('C07: POST /v1/me/acceptances takes `{ items: [{ docType: "disc2", seq }] }`, never the bare item', () => {
    expect(
      AcceptancesRequestSchema.safeParse({ items: [{ docType: 'disc2', seq: 1 }] }).success,
    ).toBe(true);
    expect(AcceptancesRequestSchema.safeParse({ docType: 'disc2', seq: 1 }).success).toBe(false);
    expect(schemas).not.toHaveProperty('AcceptanceRequestDisc2');
    expect(diffsOf('AcceptancesRequest', AcceptancesRequestSchema)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Additions to the 002, 003, 004, 005 schemas
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 007 additions to the 002, 004 and 005 schemas [NFR-032] [FR-047] [FR-143]', () => {
  const ORIGIN_DIFFS = [
    'Origin: properties differ; only in contract=[] only in zod=[confirmedBy,editedFields,sourcePage]',
    'RecordView.origin: properties differ; only in contract=[] only in zod=[confirmedBy,editedFields,sourcePage]',
  ];
  const DASHBOARD_DIFF =
    'DashboardResponse: properties differ; only in contract=[] only in zod=[pendingImports,pendingImportsTotal,tripsTotal]';
  const DIFFS_ADDED_BY_009 = [
    'DashboardResponse.pets[].rabies: properties differ; only in contract=[] only in zod=[daysLeft,endedOn,failedRule,missing,rulesVersion,stale,validFrom,validUntil]',
    'DashboardResponse.pets[].rabies.status: enum contract=["unknown"] zod=["expired","invalid","not_yet_valid","unknown","valid"]',
  ];
  const opts005 = { contract: schemas005, resolver: resolver005 };

  it('[NFR-032] the 005 allow-list is exactly the set of differences with the 005 contract (none stale, none missing)', () => {
    const observed = [
      ...diffsOf('Origin', OriginSchema, opts005),
      ...diffsOf('RecordView', RecordViewSchema, opts005).filter((d) =>
        d.startsWith('RecordView.origin'),
      ),
      ...diffsOf('DashboardResponse', DashboardResponseSchema, opts005),
    ].sort();
    // The rabies slot of the dashboard pets was widened by spec 009 CL-11 / FR-154 (checked by openapi-009.test.ts).
    expect(observed).toEqual([...ORIGIN_DIFFS, DASHBOARD_DIFF, ...DIFFS_ADDED_BY_009].sort());
    // the 005 test file carries the same strings (the two lists cannot drift apart)
    const source005 = readFileSync(join(here, 'openapi-005.test.ts'), 'utf8');
    const block = /DIFFS_ADDED_BY_007[^=]*= new Set\(\[([\s\S]*?)\]\);/.exec(source005)?.[1] ?? '';
    for (const d of [...ORIGIN_DIFFS, DASHBOARD_DIFF]) expect(block, d).toContain(d);
    expect((block.match(/^\s*'/gm) ?? []).length).toBe(3);
  });

  it('[FR-143] Origin gains exactly the contract keys, each with the contract type and bounds; all optional', () => {
    const additions = asObj(asObj(schemas.RecordOriginAdditions, 'roa').properties, 'p');
    expect(Object.keys(additions).sort()).toEqual(['confirmedBy', 'editedFields', 'sourcePage']);
    const z1 = zodJson(OriginSchema);
    const zn = norm(z1.node, z1.res);
    for (const key of Object.keys(additions)) {
      const diffs: string[] = [];
      compare(
        key,
        norm(additions[key], contractResolver),
        norm(zn.props![key], zn.res),
        diffs,
        true,
      );
      expect(diffs, key).toEqual([]);
      expect(zn.required, key).not.toContain(key);
    }
    // 005 payloads stay valid; the new keys are optional
    expect(OriginSchema.safeParse({ type: 'manual' }).success).toBe(true);
    expect(
      OriginSchema.safeParse({
        type: 'ai-import',
        importId: ID,
        confirmedAt: NOW,
        sourceDocumentId: ID2,
        confirmedBy: 'sub-1',
        editedFields: ['name'],
        sourcePage: 2,
      }).success,
    ).toBe(true);
    const sourcePage = asObj(additions.sourcePage, 'sp');
    expect(
      OriginSchema.safeParse({ type: 'ai-import', sourcePage: Number(sourcePage.maximum) }).success,
    ).toBe(true);
    expect(
      OriginSchema.safeParse({ type: 'ai-import', sourcePage: Number(sourcePage.maximum) + 1 })
        .success,
    ).toBe(false);
    const edited = asObj(additions.editedFields, 'ef');
    expect(
      OriginSchema.safeParse({
        type: 'ai-import',
        editedFields: Array.from({ length: Number(edited.maxItems) }, () => 'f'),
      }).success,
    ).toBe(true);
    expect(
      OriginSchema.safeParse({
        type: 'ai-import',
        editedFields: Array.from({ length: Number(edited.maxItems) + 1 }, () => 'f'),
      }).success,
    ).toBe(false);
    // the info text of the contract names the three fields
    for (const k of Object.keys(additions))
      expect(String(asObj(openapi.info, 'i').description)).toContain(k);
  });

  it('[FR-047] DashboardResponse gains exactly pendingImports (max 5) and pendingImportsTotal, both optional', () => {
    const fields = asObj(asObj(schemas.DashboardImportsFields, 'dif').properties, 'p');
    expect(Object.keys(fields).sort()).toEqual(['pendingImports', 'pendingImportsTotal']);
    const z1 = zodJson(DashboardResponseSchema);
    const zn = norm(z1.node, z1.res);
    for (const key of Object.keys(fields)) {
      const diffs: string[] = [];
      compare(key, norm(fields[key], contractResolver), norm(zn.props![key], zn.res), diffs, true);
      expect(diffs, key).toEqual([]);
      expect(zn.required, key).not.toContain(key);
    }
    // the item is the DashboardPendingImport mirror (checked in the mirror loop) and its statuses are a subset
    const statusEnum = norm(
      asObj(asObj(schemas.DashboardPendingImport, 'd').properties, 'p').status,
      contractResolver,
    ).enumVals as string[];
    for (const s of statusEnum) expect(IMPORT_STATUS_VALUES as readonly string[], s).toContain(s);
    const base = {
      generatedAt: NOW,
      pets: [],
      needsAttention: [],
      upcoming: [],
    };
    const item = {
      importId: ID,
      status: 'ready_for_review',
      fileCount: 2,
      deletesOn: '2026-01-31',
    };
    const parsedBase = DashboardResponseSchema.safeParse({
      ...base,
      pendingImports: [item],
      pendingImportsTotal: 6,
    });
    // a minimal 005 payload (without the 007 fields) stays valid whatever the 005 required keys are
    const without = DashboardResponseSchema.safeParse(base);
    expect(without.success === parsedBase.success).toBe(true);
    expect(
      DashboardResponseSchema.safeParse({
        ...base,
        pendingImports: Array.from({ length: 6 }, () => item),
      }).success,
    ).toBe(false);
  });

  it('[FR-124] DISC-2 acceptance: `docType: disc2` is an acceptable doc type and `disc2` is not a terms gate', () => {
    const body = asObj(schemas.AcceptancesRequest, 'ar');
    const item = asObj(asObj(asObj(body.properties, 'p').items, 'i').items, 'ii');
    expect(asObj(asObj(item.properties, 'p').docType, 'dt').enum).toContain('disc2');
    // the route takes the item inside `items` (R-24 C07)
    expect(
      AcceptancesRequestSchema.safeParse({ items: [{ docType: 'disc2', seq: 1 }] }).success,
    ).toBe(true);
    expect(
      AcceptancesRequestSchema.safeParse({ items: [{ docType: 'other', seq: 1 }] }).success,
    ).toBe(false);
    // the manifest has a current disc2 version, with a seq >= 1
    expect(currentVersion('disc2', new Date())?.seq).toBeGreaterThanOrEqual(1);
  });

  it('[NFR-016] notification types import_ready, import_partially_completed, import_failed: open enum, params match', () => {
    for (const t of ['import_ready', 'import_partially_completed', 'import_failed']) {
      expect(NOTIFICATION_TYPES, t).toContain(t);
      expect(String(asObj(openapi.info, 'info').description), t).toContain(t);
    }
    const params = { importId: ID, fileCount: 2, reason: 'all_files_failed' };
    expect(ImportNotificationParamsSchema.safeParse(params).success).toBe(true);
    expect(ImportNotificationParamsSchema.safeParse({ ...params, reason: 'nope' }).success).toBe(
      false,
    );
    expect(ImportNotificationParamsSchema.safeParse({ importId: ID, fileCount: 11 }).success).toBe(
      false,
    );
    // `Notification.params` accepts the three values and the link `/app/imports/<id>` of the worker
    expect(
      NotificationSchema.safeParse({
        notificationId: ID2,
        type: 'import_failed',
        titleKey: 'notifications.import.failed',
        params,
        link: `/app/imports/${ID}`,
        read: false,
        createdAt: NOW,
      }).success,
    ).toBe(true);
    // every reason of the contract is an import failure reason
    const reason = asObj(asObj(schemas.ImportNotificationParams, 'n').properties, 'p').reason;
    expect(norm(reason, contractResolver).enumVals).toEqual([...IMPORT_FAIL_REASON_VALUES]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes: contract, router, CDK route table, PUBLIC_ROUTES
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 007 routes vs router, CDK route table and PUBLIC_ROUTES [NFR-032] [NFR-010]', () => {
  const ALLOWANCE_008 = 'GET /v1/me/import-allowance';
  const key = (r: { method: unknown; path: string }): string => `${String(r.method)} ${r.path}`;
  const mutating = [
    'PATCH /v1/imports/{importId}',
    'DELETE /v1/imports/{importId}',
    'PATCH /v1/imports/{importId}/proposals/{proposalId}',
    'POST /v1/imports/{importId}/accept-remaining',
  ];
  const creates = [
    'POST /v1/imports',
    'POST /v1/imports/{importId}/submit',
    'POST /v1/imports/{importId}/retry',
    'POST /v1/imports/{importId}/confirm',
  ];

  it('[NFR-032] the contract has 14 operations, all under /v1/imports', () => {
    expect(contractOps).toHaveLength(14);
    expect(contractOps.every((k) => k.split(' ')[1]!.startsWith('/v1/imports'))).toBe(true);
  });

  it('[NFR-032] the api-imports router serves exactly the 14 routes of the contract', () => {
    // `GET /v1/me/import-allowance` is the 008 read of the same Lambda (checked by openapi-008.test.ts).
    const own = importRoutes.map(key).filter((k) => k !== ALLOWANCE_008);
    expect(own.sort()).toEqual(contractOps);
    expect(new Set(own).size).toBe(14);
  });

  it('[NFR-032] the CDK route table of api-imports equals the contract', () => {
    expect(
      IMPORTS_ROUTES.map(key)
        .filter((k) => k !== ALLOWANCE_008)
        .sort(),
    ).toEqual(contractOps);
  });

  it('[NFR-032] no 003 to 006 router serves a route of 007', async () => {
    const { routes: records } = await import('../../services/api/src/records/handler.ts');
    const { routes: pets } = await import('../../services/api/src/pets/handler.ts');
    const { routes: reminders } = await import('../../services/api/src/reminders/handler.ts');
    const { routes: documents } = await import('../../services/api/src/documents/handler.ts');
    const { routes: contacts } = await import('../../services/api/src/contacts/handler.ts');
    const served = new Set([...records, ...pets, ...reminders, ...documents, ...contacts].map(key));
    for (const k of contractOps) expect(served.has(k), k).toBe(false);
  });

  it('[NFR-010] every 007 route is authenticated: no public route, no security override, 401 documented', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const k of contractOps) {
      expect(PUBLIC_ROUTES as readonly string[], k).not.toContain(k);
      const op = operation(k);
      if ('security' in op) expect(op.security, k).not.toEqual([]);
      expect(statuses(k), k).toEqual(expect.arrayContaining(['401', '403', '429', '500']));
    }
  });

  it('[NFR-010] every route that takes an import id documents 404 (another owner looks missing); create documents 404 too', () => {
    for (const k of contractOps.filter((x) => x.includes('{') || x === 'POST /v1/imports')) {
      expect(statuses(k), k).toContain('404');
    }
    expect(JSON.stringify(asObj(components.responses, 'r').NotFound)).toContain('another user');
  });

  it('[NFR-034] mutations require If-Match and document 409; creates require Idempotency-Key', () => {
    for (const k of mutating) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch')),
        k,
      ).toBe(true);
      expect(statuses(k), k).toContain('409');
    }
    for (const k of creates) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IdempotencyKey')),
        k,
      ).toBe(true);
    }
    expect(statuses('POST /v1/imports')).toEqual(
      expect.arrayContaining(['200', '201', '409', '503']),
    );
    expect(
      paramRefs('POST /v1/imports/{importId}/reminder-proposals/{reminderProposalId}').some(
        (r) => r.endsWith('/IfMatch') || r.endsWith('/IdempotencyKey'),
      ),
    ).toBe(false);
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
    expect(new RegExp(String(idem.pattern)).test('cross-account-key-0012')).toBe(true);
    expect(idem.minLength).toBe(16);
    expect(idem.maxLength).toBe(64);
    const ifMatch = new RegExp(String(header('IfMatch').pattern));
    expect(ifMatch.test('"v3"')).toBe(true);
    expect(ifMatch.test('v3')).toBe(false);
  });

  it('[NFR-032] success statuses: discard 204, confirm 200 or 202 with Retry-After, ETag on reads and patches', () => {
    expect(statuses('DELETE /v1/imports/{importId}')).toContain('204');
    expect(statuses('POST /v1/imports/{importId}/confirm')).toEqual(
      expect.arrayContaining(['200', '202']),
    );
    const accepted = asObj(operation('POST /v1/imports/{importId}/confirm').responses, 'r')[
      '202'
    ] as Json;
    expect(JSON.stringify(accepted.headers)).toContain('RetryAfter');
    for (const k of [
      'GET /v1/imports/{importId}',
      'PATCH /v1/imports/{importId}',
      'GET /v1/imports/{importId}/review',
      'PATCH /v1/imports/{importId}/proposals/{proposalId}',
    ]) {
      const ok = asObj(operation(k).responses, k)['200'] as Json;
      expect(JSON.stringify(ok.headers), k).toContain('ETag');
    }
    const replay = asObj(operation('POST /v1/imports').responses, 'r')['200'] as Json;
    expect(JSON.stringify(replay.headers)).toContain('Idempotent-Replay');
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

  it('[NFR-032] path parameters of the contract are Id26 path parameters, declared at path level', () => {
    for (const name of ['ImportId', 'FileId', 'ProposalId', 'ReminderProposalId']) {
      const p = asObj(asObj(components.parameters, 'params')[name], name);
      expect(JSON.stringify(p.schema)).toContain('#/components/schemas/Id26');
      expect(p.in).toBe('path');
      expect(p.required).toBe(true);
    }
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

  it('[NFR-011] the route throttle of POST /imports is rate 2 burst 5 (contract text)', () => {
    expect(String(operation('POST /v1/imports').description)).toContain('rate 2, burst 5');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Cross-account registry
// ---------------------------------------------------------------------------------------------------------------

describe('cross-account registry of slice 007 [NFR-010] [NFR-032] [US-044..US-049]', () => {
  const owner: OwnerIds = {
    ownerId: 'a',
    resourceIds: {
      petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
      docId: '01HXXXXXXXXXXXXXXXXXXXXXXX',
      importId: '01HWWWWWWWWWWWWWWWWWWWWWWW',
      fileId: '01HVVVVVVVVVVVVVVVVVVVVVVV',
      proposalId: '01HTTTTTTTTTTTTTTTTTTTTTTT',
      reminderProposalId: '01HSSSSSSSSSSSSSSSSSSSSSSS',
    },
  };
  const strip = (k: string): string => k.replace(/\?.*$/, '');
  const is007 = (k: string): boolean => /^\w+ \/v1\/imports/.test(k);
  const entries = crossAccountRegistry.filter((e) => is007(e.routeKey));
  const selfOnly = selfOnlyRoutes.filter(is007);
  const find = (k: string) =>
    crossAccountRegistry.find((e) => e.routeKey === k)!.buildRequest(owner);

  it('[NFR-010] the shipped registry and the reference entries are valid', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
    expect(() =>
      assertForeignReferencesValid(foreignReferenceRegistry, listIsolationRegistry),
    ).not.toThrow();
  });

  it('[NFR-010] the 14 routes are covered once: 13 foreign-id routes (14 entries) and 1 self-only route', () => {
    expect(selfOnly).toEqual(['GET /v1/imports']);
    const covered = new Set([...entries.map((e) => strip(e.routeKey)), ...selfOnly]);
    expect(covered).toEqual(new Set(contractOps));
    expect(entries).toHaveLength(14);
    // `POST /v1/imports` has two entries (foreign pet, foreign vault document); every other route one
    const counts = new Map<string, number>();
    for (const e of entries)
      counts.set(strip(e.routeKey), (counts.get(strip(e.routeKey)) ?? 0) + 1);
    expect(counts.get('POST /v1/imports')).toBe(2);
    expect([...counts.entries()].filter(([k, n]) => k !== 'POST /v1/imports' && n !== 1)).toEqual(
      [],
    );
  });

  it('[NFR-010] entries answer 404 and send valid input (the 404 must come from the ownership check)', () => {
    const needsIfMatch = (k: string): boolean => mutatingKeys.includes(strip(k));
    const mutatingKeys = [
      'PATCH /v1/imports/{importId}',
      'DELETE /v1/imports/{importId}',
      'PATCH /v1/imports/{importId}/proposals/{proposalId}',
      'POST /v1/imports/{importId}/accept-remaining',
    ];
    const needsKey = [
      'POST /v1/imports',
      'POST /v1/imports/{importId}/submit',
      'POST /v1/imports/{importId}/retry',
      'POST /v1/imports/{importId}/confirm',
    ];
    for (const e of entries) {
      expect(e.expectedStatus, e.routeKey).toBe(404);
      const req = e.buildRequest(owner);
      expect(req.path, e.routeKey).not.toContain('undefined');
      const keyPath = req.path
        .replace(owner.resourceIds.importId!, '{importId}')
        .replace(owner.resourceIds.fileId!, '{fileId}')
        .replace(owner.resourceIds.proposalId!, '{proposalId}')
        .replace(owner.resourceIds.reminderProposalId!, '{reminderProposalId}');
      expect(`${req.method} ${keyPath}`, e.routeKey).toBe(strip(e.routeKey));
      if (needsIfMatch(e.routeKey)) expect(req.headers?.['if-match'], e.routeKey).toBe('"v1"');
      if (needsKey.includes(strip(e.routeKey))) {
        expect(req.headers?.['idempotency-key'], e.routeKey).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      }
    }
    // idempotency keys are distinct per entry (no replay across entries)
    const keys = entries
      .map((e) => e.buildRequest(owner).headers?.['idempotency-key'])
      .filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('[NFR-010] user A ids sit in every foreign-id entry (import, file, proposal, reminder proposal, pet, vault document)', () => {
    expect(find('GET /v1/imports/{importId}').path).toBe(
      `/v1/imports/${owner.resourceIds.importId}`,
    );
    expect(find('GET /v1/imports/{importId}/files/{fileId}/pages').path).toBe(
      `/v1/imports/${owner.resourceIds.importId}/files/${owner.resourceIds.fileId}/pages`,
    );
    expect(find('PATCH /v1/imports/{importId}/proposals/{proposalId}').path).toBe(
      `/v1/imports/${owner.resourceIds.importId}/proposals/${owner.resourceIds.proposalId}`,
    );
    expect(find('POST /v1/imports/{importId}/reminder-proposals/{reminderProposalId}').path).toBe(
      `/v1/imports/${owner.resourceIds.importId}/reminder-proposals/${owner.resourceIds.reminderProposalId}`,
    );
    expect(find('POST /v1/imports?target=foreignPet').body).toMatchObject({
      target: { kind: 'pet', petId: owner.resourceIds.petId },
    });
    expect(find('POST /v1/imports?vaultDocIds=foreign').body).toMatchObject({
      vaultDocIds: [owner.resourceIds.docId],
    });
  });

  it('[NFR-010] request bodies are valid for the Zod schemas, so validation never answers before ownership', () => {
    expect(
      ImportCreateSchema.safeParse(find('POST /v1/imports?target=foreignPet').body).success,
    ).toBe(true);
    expect(
      ImportCreateSchema.safeParse(find('POST /v1/imports?vaultDocIds=foreign').body).success,
    ).toBe(true);
    expect(ImportPatchSchema.safeParse(find('PATCH /v1/imports/{importId}').body).success).toBe(
      true,
    );
    expect(
      ProposalPatchSchema.safeParse(
        find('PATCH /v1/imports/{importId}/proposals/{proposalId}').body,
      ).success,
    ).toBe(true);
    expect(
      ConfirmRequestSchema.safeParse(find('POST /v1/imports/{importId}/confirm').body).success,
    ).toBe(true);
    expect(
      ReminderProposalDecisionSchema.safeParse(
        find('POST /v1/imports/{importId}/reminder-proposals/{reminderProposalId}').body,
      ).success,
    ).toBe(true);
  });

  it('[FR-124] the create entries need DISC-2 acknowledged first: the gate precedes the ownership check', () => {
    // plan of POST /imports (contract text): DISC-2, limits, pet, vault documents
    expect(String(operation('POST /v1/imports').description)).toMatch(/Checks DISC-2/);
    const create = readFileSync(
      join(repoRoot, 'services/api/src/imports/routes/create.ts'),
      'utf8',
    );
    expect(create.indexOf('requireDisc2(')).toBeGreaterThan(-1);
    expect(create.indexOf('requireDisc2(')).toBeLessThan(create.indexOf('batchGetDocuments('));
    expect(create.indexOf('requireDisc2(')).toBeLessThan(create.indexOf('loadOwnedPet('));
    // the acceptance suite acknowledges it for user B with the body the route takes
    const suite = readFileSync(
      join(repoRoot, 'tests/acceptance/cross-account/cross-account.test.ts'),
      'utf8',
    );
    expect(suite).toContain("docType: 'disc2'");
    expect(suite).toContain('/v1/me/acceptances');
    expect(
      AcceptancesRequestSchema.safeParse({ items: [{ docType: 'disc2', seq: 1 }] }).success,
    ).toBe(true);
  });

  it('[NFR-010] user B lists never show user A imports: the import list and the dashboard `pendingImports`', () => {
    const lists = listIsolationRegistry.filter((e) => e.idKey === 'importId');
    expect(lists.map((e) => e.routeKey).sort()).toEqual(['GET /v1/dashboard', 'GET /v1/imports']);
    for (const e of lists) {
      expect(e.expectedStatus).toBe(200);
      const req = e.buildRequest(owner);
      expect(req.method).toBe('GET');
      expect(e.foreignIds(owner), e.routeKey).toEqual([owner.resourceIds.importId]);
      expect(strip(e.routeKey)).toBe(`GET ${req.path}`);
    }
    expect(lists.find((e) => e.routeKey === 'GET /v1/imports')!.itemsKey).toBe('items');
    expect(lists.find((e) => e.routeKey === 'GET /v1/dashboard')!.itemsKey).toBe('pendingImports');
    // the keys the isolation check reads exist in the response schemas
    expect(Object.keys(ImportListItemSchema.shape)).toContain('importId');
    expect(Object.keys(DashboardPendingImportSchema.shape)).toContain('importId');
    expect(Object.keys(ImportPageSchema.shape)).toContain('items');
    expect(Object.keys(DashboardResponseSchema.shape)).toContain('pendingImports');
    expect(contractOps).toContain('GET /v1/imports');
  });
});
