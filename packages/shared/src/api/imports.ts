// AI import and review of 007 [FR-047] [FR-123] [FR-126] [FR-130] [FR-132] [FR-136] [FR-138] [FR-141] [FR-142]
// [FR-143] [FR-144] [FR-146] [FR-147]. Mirrors components.schemas of
// specs/007-ai-import-review/contracts/openapi.yaml. Every custom refine sets `params.code` (a contract
// ValidationIssue code). Values are the contract values; T003 constants (imports/limits.ts) are reconciled in Wave 2.
import { z } from 'zod';
import { IdempotencyKeyHeaderSchema } from './idempotency.ts';
import { Id26Schema, InstantSchema, LocalDateSchema } from './pets.ts';
import { ReminderLocalDateSchema } from './reminders.ts';

const code = (c: string): { error: string; params: { code: string } } => ({
  error: c,
  params: { code: c },
});

// ---------------------------------------------------------------------------
// Enums and limits (contract values)
// ---------------------------------------------------------------------------

export const IMPORT_STATUS_VALUES = [
  'draft',
  'queued',
  'processing',
  'ready_for_review',
  'partially_completed',
  'failed',
  'confirming',
  'confirmed',
] as const;
export const ImportStatusSchema = z.enum(IMPORT_STATUS_VALUES);
export type ImportStatusValue = z.infer<typeof ImportStatusSchema>;

export const IMPORT_FAIL_REASON_VALUES = [
  'all_files_failed',
  'too_many_pages',
  'upload_missing',
  'processing_timeout',
] as const;
export const ImportFailReasonSchema = z.enum(IMPORT_FAIL_REASON_VALUES);

export const FILE_STATUS_VALUES = [
  'uploading',
  'checking',
  'queued',
  'processing',
  'done',
  'failed',
] as const;
export const FileStatusSchema = z.enum(FILE_STATUS_VALUES);

export const FILE_FAIL_REASON_VALUES = [
  'malware_detected',
  'scan_failed',
  'password_protected',
  'unsupported_format',
  'corrupted',
  'empty_file',
  'image_too_large',
  'too_many_pages',
  'upload_missing',
  'all_pages_failed',
] as const;
export const FileFailReasonSchema = z.enum(FILE_FAIL_REASON_VALUES);

export const PAGE_FAIL_REASON_VALUES = [
  'ai_unavailable',
  'ai_timeout',
  'ai_invalid_output',
] as const;
export const PageFailReasonSchema = z.enum(PAGE_FAIL_REASON_VALUES);

export const DECLARED_MIME_VALUES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
] as const;
export type DeclaredMime = (typeof DECLARED_MIME_VALUES)[number];
const isDeclaredMime = (v: unknown): v is DeclaredMime =>
  typeof v === 'string' && (DECLARED_MIME_VALUES as readonly string[]).includes(v);

export const IMPORT_API_LIMITS = {
  maxSources: 10,
  maxFiles: 10,
  maxFileBytes: 10 * 1024 * 1024,
  maxPagesPerFile: 20,
  maxPagesPerImport: 30,
  maxGroups: 11,
  maxProposals: 120,
  listDefault: 20,
  listMax: 50,
  labelMax: 120,
  fieldValueMax: 500,
} as const;
const L = IMPORT_API_LIMITS;

/** Group ids `g1`..`g10` and `unassigned`. */
export const GroupIdSchema = z.string().regex(/^(g([1-9]|10)|unassigned)$/);

export const IfMatchHeaderSchema = z.string().regex(/^"v[0-9]+"$/);
export { IdempotencyKeyHeaderSchema };

// ---------------------------------------------------------------------------
// Path and query parameters
// ---------------------------------------------------------------------------

export const ImportIdParamsSchema = z.strictObject({ importId: Id26Schema });
export const ImportFileParamsSchema = z.strictObject({ importId: Id26Schema, fileId: Id26Schema });
export const ImportProposalParamsSchema = z.strictObject({
  importId: Id26Schema,
  proposalId: Id26Schema,
});
export const ReminderProposalParamsSchema = z.strictObject({
  importId: Id26Schema,
  reminderProposalId: Id26Schema,
});

export const ListImportsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(L.listMax).default(L.listDefault),
  cursor: z.string().max(2048).optional(),
});
export type ListImportsQuery = z.infer<typeof ListImportsQuerySchema>;

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export const ImportTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pet'), petId: Id26Schema }),
  z.strictObject({ kind: z.literal('new_pet') }),
]);
export type ImportTarget = z.infer<typeof ImportTargetSchema>;

export const ImportCreateFileSchema = z.strictObject({
  mime: z.custom<DeclaredMime>(isDeclaredMime, code('unsupported_type')),
  sizeBytes: z
    .number()
    .int()
    .refine((v) => v >= 1, code('empty_file'))
    .refine((v) => v <= L.maxFileBytes, code('file_too_large')),
  /** Browser estimate (images 1; PDFs from the page tree). Omitted when unknown. */
  estimatedPages: z.number().int().min(1).max(L.maxPagesPerFile).optional(),
  label: z.string().max(L.labelMax).optional(),
});
export type ImportCreateFile = z.infer<typeof ImportCreateFileSchema>;

/** 1 to 10 sources in total, at most 30 estimated pages, no duplicate vault document. */
export const ImportCreateSchema = z
  .strictObject({
    target: ImportTargetSchema,
    files: z.array(ImportCreateFileSchema).optional(),
    vaultDocIds: z.array(Id26Schema).optional(),
  })
  .superRefine((v, ctx) => {
    const files = v.files ?? [];
    const docs = v.vaultDocIds ?? [];
    const total = files.length + docs.length;
    if (total === 0) {
      ctx.addIssue({ code: 'custom', message: 'no_files', params: { code: 'no_files' } });
    }
    if (total > L.maxSources) {
      ctx.addIssue({
        code: 'custom',
        message: 'too_many_files',
        params: { code: 'too_many_files', max: L.maxSources },
      });
    }
    if (new Set(docs).size !== docs.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['vaultDocIds'],
        message: 'duplicate_document',
        params: { code: 'duplicate_document' },
      });
    }
    // Vault documents have no browser estimate: the server counts them. Only known estimates are summed here.
    const pages = files.reduce((n, f) => n + (f.estimatedPages ?? 1), 0);
    if (pages > L.maxPagesPerImport) {
      ctx.addIssue({
        code: 'custom',
        message: 'too_many_pages',
        params: { code: 'too_many_pages', max: L.maxPagesPerImport },
      });
    }
  });
export type ImportCreate = z.infer<typeof ImportCreateSchema>;

export const ImportPresignedPostSchema = z.strictObject({
  url: z.url(),
  fields: z.record(z.string(), z.string()),
  expiresAt: InstantSchema,
});
export type ImportPresignedPost = z.infer<typeof ImportPresignedPostSchema>;

export const ImportUploadFormSchema = z.strictObject({
  fileId: Id26Schema,
  index: z.number().int().min(0).max(9),
  upload: ImportPresignedPostSchema,
});
export type ImportUploadForm = z.infer<typeof ImportUploadFormSchema>;

// ---------------------------------------------------------------------------
// Import views
// ---------------------------------------------------------------------------

export const ImportFileViewSchema = z.strictObject({
  fileId: Id26Schema,
  index: z.number().int().min(0).max(9),
  source: z.enum(['upload', 'vault']),
  docId: Id26Schema.optional(),
  label: z.string().max(L.labelMax).optional(),
  mime: z.string().optional(),
  pages: z.number().int().min(1).max(L.maxPagesPerFile).optional(),
  pagesDone: z.number().int().min(0).optional(),
  pagesFailed: z.number().int().min(0).optional(),
  status: FileStatusSchema,
  reason: FileFailReasonSchema.optional(),
});
export type ImportFileView = z.infer<typeof ImportFileViewSchema>;

export const ImportGroupViewSchema = z.strictObject({
  groupId: GroupIdSchema,
  label: z.string(),
  labelParams: z
    .strictObject({
      index: z.number().int().min(1).optional(),
      chipSuffix: z.string().max(3).optional(),
      name: z.string().max(60).optional(),
    })
    .optional(),
  proposalCount: z.number().int().min(0),
  assignment: ImportTargetSchema.optional(),
  matchedPetId: Id26Schema.optional(),
  mismatch: z
    .strictObject({
      targetNumberSuffix: z.string().max(3),
      documentNumberSuffix: z.string().max(3),
      otherPetId: Id26Schema.optional(),
      resolution: z.enum(['assign_other', 'new_pet', 'confirm_correction']).optional(),
    })
    .optional(),
  sharedTargetWarning: z.boolean().optional(),
});
export type ImportGroupView = z.infer<typeof ImportGroupViewSchema>;

export const IMPORT_ACTION_VALUES = [
  'review',
  'retry',
  'discard',
  'enter_manually',
  'reminders',
] as const;

export const ImportViewSchema = z.strictObject({
  importId: Id26Schema,
  status: ImportStatusSchema,
  reason: ImportFailReasonSchema.optional(),
  target: ImportTargetSchema,
  files: z.array(ImportFileViewSchema).max(L.maxFiles),
  fileCount: z.number().int().min(1).max(L.maxFiles),
  pageCount: z.number().int().min(0).max(L.maxPagesPerImport).optional(),
  groups: z.array(ImportGroupViewSchema).max(L.maxGroups).optional(),
  keepOriginals: z.boolean(),
  processor: z.string().optional(),
  createdAt: InstantSchema,
  submittedAt: InstantSchema.optional(),
  readyAt: InstantSchema.optional(),
  confirmedAt: InstantSchema.optional(),
  /** Local date of deletion of the unconfirmed import (FR-134). Absent once confirmed. */
  deletesOn: ReminderLocalDateSchema.optional(),
  actions: z.array(z.enum(IMPORT_ACTION_VALUES)).optional(),
  version: z.number().int().min(1),
});
export type ImportView = z.infer<typeof ImportViewSchema>;

export const ImportCreateResponseSchema = z.strictObject({
  import: ImportViewSchema,
  uploads: z.array(ImportUploadFormSchema),
});
export type ImportCreateResponse = z.infer<typeof ImportCreateResponseSchema>;

export const ImportListItemSchema = z.strictObject({
  importId: Id26Schema,
  status: ImportStatusSchema,
  reason: ImportFailReasonSchema.optional(),
  fileCount: z.number().int().min(1).max(L.maxFiles),
  pageCount: z.number().int().min(0).max(L.maxPagesPerImport).optional(),
  petId: Id26Schema.optional(),
  petName: z.string().max(60).optional(),
  createdAt: InstantSchema,
  deletesOn: ReminderLocalDateSchema.optional(),
  /** True until confirmed ("Not saved, to review", FR-137). */
  notSaved: z.boolean().optional(),
});
export type ImportListItem = z.infer<typeof ImportListItemSchema>;

export const ImportPageSchema = z.strictObject({
  items: z.array(ImportListItemSchema),
  nextCursor: z.string().max(2048).optional(),
});
export type ImportPage = z.infer<typeof ImportPageSchema>;

export const ImportPatchSchema = z
  .strictObject({
    groups: z
      .array(
        z.strictObject({
          groupId: GroupIdSchema,
          assignment: ImportTargetSchema.optional(),
          resolution: z.enum(['assign_other', 'new_pet', 'confirm_correction']).optional(),
        }),
      )
      .max(L.maxGroups)
      .optional(),
    keepOriginals: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length >= 1, code('no_changes'));
export type ImportPatch = z.infer<typeof ImportPatchSchema>;

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

export const IMPORT_RECORD_TYPE_VALUES = [
  'identification',
  'passport',
  'rabies_vaccination',
  'vaccination',
  'antiparasitic',
  'prescription',
  'clinical_examination',
] as const;
export const ImportRecordTypeSchema = z.enum(IMPORT_RECORD_TYPE_VALUES);
export type ImportRecordType = z.infer<typeof ImportRecordTypeSchema>;

export const PAGE_DOC_TYPE_VALUES = [
  'eu_passport_legacy',
  'eu_passport_2026',
  'passport_other',
  'vaccination_record',
  'prescription',
  'other_or_unreadable',
] as const;
export const PageDocTypeSchema = z.enum(PAGE_DOC_TYPE_VALUES);

export const PAGE_SECTION_VALUES = [
  'identification',
  'rabies_vaccination',
  'other_vaccinations',
  'antiparasitic',
  'clinical_examination',
  'issuing_vet',
  'owner',
  'other',
] as const;
export const PageSectionSchema = z.enum(PAGE_SECTION_VALUES);

export const ConfidenceSchema = z.enum(['high', 'medium', 'low']);
export const FieldStatusSchema = z.enum(['found', 'not_found', 'not_readable']);

export const SourceRefSchema = z.strictObject({
  fileId: Id26Schema,
  page: z.number().int().min(1).max(L.maxPagesPerFile),
  /** Normalised [x0, y0, x1, y1] in [0, 1] (FR-130, "when available"). */
  box: z
    .tuple([
      z.number().min(0).max(1),
      z.number().min(0).max(1),
      z.number().min(0).max(1),
      z.number().min(0).max(1),
    ])
    .optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const ProposalFieldSchema = z.strictObject({
  value: z.string().max(L.fieldValueMax).optional(),
  status: FieldStatusSchema,
  confidence: ConfidenceSchema.optional(),
  sources: z.array(SourceRefSchema).max(10),
  requiresAck: z.boolean(),
  acknowledged: z.boolean(),
  /** Marked "edited by user" (FR-143). */
  edited: z.boolean(),
});
export type ProposalField = z.infer<typeof ProposalFieldSchema>;

/** Same shape as the contract `ValidationIssue`. */
export const ImportValidationIssueSchema = z.strictObject({
  path: z.array(z.union([z.string(), z.number().int()])),
  code: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const DuplicateActionSchema = z.enum(['skip', 'add', 'merge']);
export const ProposalDecisionSchema = z.enum(['undecided', 'accepted', 'rejected']);
export type ProposalDecision = z.infer<typeof ProposalDecisionSchema>;

export const ProposalViewSchema = z.strictObject({
  proposalId: Id26Schema,
  groupId: z.string(),
  recordType: ImportRecordTypeSchema,
  fields: z.record(z.string(), ProposalFieldSchema),
  validationIssues: z.array(ImportValidationIssueSchema).optional(),
  duplicateOf: z
    .strictObject({
      recordId: Id26Schema,
      date: ReminderLocalDateSchema,
      title: z.string().max(L.labelMax).optional(),
    })
    .optional(),
  duplicateAction: DuplicateActionSchema.optional(),
  vetMatch: z
    .strictObject({
      kind: z.enum(['match', 'candidates', 'none']),
      contactIds: z.array(Id26Schema).max(5).optional(),
      chosenContactId: Id26Schema.nullable().optional(),
      createContact: z.boolean().optional(),
    })
    .optional(),
  decision: ProposalDecisionSchema,
  canAccept: z.boolean().optional(),
  result: z
    .strictObject({
      createdRecordId: Id26Schema.optional(),
      mergedInto: Id26Schema.optional(),
      createdPetId: Id26Schema.optional(),
      createdContactId: Id26Schema.optional(),
      skippedReason: z.enum(['duplicate_skipped', 'contacts_limit']).optional(),
    })
    .optional(),
  version: z.number().int().min(1),
});
export type ProposalView = z.infer<typeof ProposalViewSchema>;

export const ReviewPageSchema = z.strictObject({
  fileId: Id26Schema,
  page: z.number().int().min(1).max(L.maxPagesPerFile),
  docType: PageDocTypeSchema,
  section: PageSectionSchema.optional(),
  width: z.number().int().min(1).optional(),
  height: z.number().int().min(1).optional(),
  outcome: z.enum(['done', 'failed']).optional(),
  failReason: PageFailReasonSchema.optional(),
  ownerSectionIgnored: z.boolean().optional(),
});
export type ReviewPage = z.infer<typeof ReviewPageSchema>;

export const ImportReviewSchema = z.strictObject({
  import: ImportViewSchema,
  pages: z.array(ReviewPageSchema).max(L.maxPagesPerImport),
  proposals: z.array(ProposalViewSchema).max(L.maxProposals),
  summary: z.strictObject({
    undecided: z.number().int().min(0),
    unacknowledgedFlags: z.number().int().min(0),
    canAcceptAllRemaining: z.boolean(),
    /** All decided, groups assigned, mismatches resolved (DISC-3 is checked at confirm). */
    canConfirm: z.boolean(),
  }),
});
export type ImportReview = z.infer<typeof ImportReviewSchema>;

export const PageUrlsSchema = z.strictObject({
  fileId: Id26Schema,
  pages: z
    .array(
      z.strictObject({
        page: z.number().int().min(1).max(L.maxPagesPerFile),
        url: z.url(),
        width: z.number().int().optional(),
        height: z.number().int().optional(),
        expiresAt: InstantSchema,
      }),
    )
    .max(L.maxPagesPerFile),
});
export type PageUrls = z.infer<typeof PageUrlsSchema>;

export const ProposalPatchSchema = z
  .strictObject({
    acknowledge: z.array(z.string().max(40)).max(20).optional(),
    unacknowledge: z.array(z.string().max(40)).max(20).optional(),
    /** Field name to new value (string as typed, validated by the manual-entry schema), or null to clear. */
    edits: z
      .record(z.string(), z.string().max(L.fieldValueMax).nullable())
      .refine((o) => Object.keys(o).length <= 20, code('out_of_range'))
      .optional(),
    /** Identification fields where the document value replaces a stored pet value (CL-15). */
    useDocumentValue: z.array(z.string().max(40)).max(12).optional(),
    decision: ProposalDecisionSchema.optional(),
    duplicateAction: DuplicateActionSchema.optional(),
    vetContact: z
      .strictObject({
        chosenContactId: Id26Schema.nullable().optional(),
        createContact: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((v) => Object.keys(v).length >= 1, code('no_changes'));
export type ProposalPatch = z.infer<typeof ProposalPatchSchema>;

// ---------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------

export const ConfirmRequestSchema = z.strictObject({
  disc3: z.custom<true>((v) => v === true, code('disc3_required')),
  /** Overrides the stored value when present (FR-134). */
  keepOriginals: z.boolean().optional(),
});
export type ConfirmRequest = z.infer<typeof ConfirmRequestSchema>;

export const ConfirmResultSchema = z.strictObject({
  status: z.enum(['confirming', 'confirmed']),
  progress: z
    .strictObject({
      done: z.number().int().min(0).optional(),
      total: z.number().int().min(0).optional(),
    })
    .optional(),
  createdRecords: z.number().int().min(0).optional(),
  mergedRecords: z.number().int().min(0).optional(),
  skippedDuplicates: z.number().int().min(0).optional(),
  createdPetIds: z.array(Id26Schema).optional(),
  createdContacts: z.number().int().min(0).optional(),
  skippedContacts: z.number().int().min(0).optional(),
  reminderProposals: z.number().int().min(0).optional(),
  originals: z.enum(['kept', 'deleted', 'none']).optional(),
});
export type ConfirmResult = z.infer<typeof ConfirmResultSchema>;

// ---------------------------------------------------------------------------
// Reminder proposals
// ---------------------------------------------------------------------------

const LeadDaysSchema = z.array(z.number().int().min(0).max(365)).max(5);

export const ReminderProposalViewSchema = z.strictObject({
  reminderProposalId: Id26Schema,
  kind: z.enum(['booster', 'doses', 'recurrence']),
  action: z.enum(['create', 'update']),
  petId: Id26Schema,
  recordId: Id26Schema,
  title: z.string().max(L.labelMax),
  dueDate: ReminderLocalDateSchema,
  leadDays: LeadDaysSchema,
  interval: z
    .strictObject({
      unit: z.enum(['days', 'weeks', 'months']).optional(),
      every: z.number().int().min(1).max(36).optional(),
    })
    .optional(),
  existing: z
    .strictObject({
      seriesId: Id26Schema,
      title: z.string().max(L.labelMax),
      dueDate: ReminderLocalDateSchema,
    })
    .optional(),
  decision: z.enum(['undecided', 'accepted', 'declined']),
  createdSeriesId: Id26Schema.optional(),
});
export type ReminderProposalView = z.infer<typeof ReminderProposalViewSchema>;

export const ReminderProposalListSchema = z.strictObject({
  items: z.array(ReminderProposalViewSchema).max(L.maxProposals),
});
export type ReminderProposalList = z.infer<typeof ReminderProposalListSchema>;

export const ReminderProposalDecisionSchema = z.strictObject({
  decision: z.enum(['accepted', 'declined']),
  edits: z
    .strictObject({
      title: z.string().min(1).max(L.labelMax).optional(),
      dueDate: ReminderLocalDateSchema.optional(),
      leadDays: LeadDaysSchema.optional(),
    })
    .optional(),
});
export type ReminderProposalDecision = z.infer<typeof ReminderProposalDecisionSchema>;

// ---------------------------------------------------------------------------
// Changes to earlier schemas (re-exported by dashboard.ts / notifications.ts)
// ---------------------------------------------------------------------------

export const DashboardPendingImportSchema = z.strictObject({
  importId: Id26Schema,
  status: z.enum(['ready_for_review', 'partially_completed', 'confirming']),
  fileCount: z.number().int().min(1).max(L.maxFiles),
  petId: Id26Schema.optional(),
  petName: z.string().max(60).optional(),
  deletesOn: ReminderLocalDateSchema,
});
export type DashboardPendingImport = z.infer<typeof DashboardPendingImportSchema>;

/** Params of the notification types `import_ready`, `import_partially_completed`, `import_failed`. */
export const ImportNotificationParamsSchema = z.strictObject({
  importId: Id26Schema,
  fileCount: z.number().int().min(1).max(L.maxFiles),
  reason: ImportFailReasonSchema.optional(),
});
export type ImportNotificationParams = z.infer<typeof ImportNotificationParamsSchema>;

// ---------------------------------------------------------------------------
// 008 additions
// ---------------------------------------------------------------------------

/** `GET /v1/me/import-allowance` (008 CL-01) [FR-148] [FR-149]. */
export const ImportAllowanceSchema = z.strictObject({
  monthlyQuota: z.number().int().min(1).max(1000),
  used: z.number().int().min(0),
  remaining: z.number().int().min(0),
  resetsOn: LocalDateSchema,
  aiPaused: z.boolean(),
  pause: z
    .strictObject({ reason: z.enum(['spend_cap']), resumesOn: LocalDateSchema.optional() })
    .nullable(),
  limits: z.strictObject({
    maxFiles: z.number().int().min(1).max(10),
    maxPages: z.number().int().min(1).max(30),
  }),
});
export type ImportAllowance = z.infer<typeof ImportAllowanceSchema>;
