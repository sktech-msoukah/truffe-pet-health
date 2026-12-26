// Documents vault of 006 [FR-114] [FR-115] [FR-116] [FR-117] [FR-118] [FR-120] [FR-121].
// Mirrors components.schemas of specs/006-documents-vet-contacts/contracts/openapi.yaml.
// Every custom refine sets `params.code` (plan D19). Checks that need "today" in the owner's zone (`date_in_future`),
// the pets, the quota or the stored document are made by the service.
import { z } from 'zod';
import { isValidLocalDate } from '../pets/dates.ts';
import { Id26Schema, InstantSchema } from './pets.ts';
import { DOC_TYPES, type DocType } from '../documents/doc-types.ts';
import {
  DOCUMENT_DECLARED_MIMES,
  DOCUMENT_LIMITS,
  DOCUMENT_STORED_MIMES,
} from '../documents/limits.ts';
import { DOCUMENT_REASONS, DOCUMENT_STATUSES } from '../documents/reasons.ts';

// Query-string bounds of GET /documents (openapi parameters), not shared with any other module.
const DL = {
  ...DOCUMENT_LIMITS,
  listDefault: 50,
  listMax: 100,
  idsMax: 10,
  typesCsvMax: 200,
  idsCsvMax: 300,
  cursorMax: 2048,
} as const;

/** Contract issue codes of the 006 document schemas (ValidationIssue.code). */
export const DOCUMENT_ISSUE_CODES = [
  'required',
  'too_long',
  'invalid_characters',
  'empty_file',
  'file_too_large',
  'too_many_files',
  'too_many_pets',
  'duplicate_pet',
  'invalid_type',
  'duplicate_type',
  'ids_exclusive',
  'out_of_range',
  'no_changes',
  'invalid_id',
  'invalid_date',
] as const;
export type DocumentIssueCode = (typeof DOCUMENT_ISSUE_CODES)[number];

const addIssue = (
  ctx: z.RefinementCtx,
  c: DocumentIssueCode,
  path: (string | number)[] = [],
  extra: Record<string, unknown> = {},
): void => {
  ctx.addIssue({ code: 'custom', message: c, path, params: { code: c, ...extra } });
};
const code = (c: DocumentIssueCode): { error: string; params: { code: string } } => ({
  error: c,
  params: { code: c },
});

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const HAS_CONTROL_EXCEPT_BREAKS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

export const DocumentIdSchema = Id26Schema;
export const DocumentIdParamsSchema = z.strictObject({ docId: Id26Schema });
export const DocumentRecordLinkParamsSchema = z.strictObject({
  petId: Id26Schema,
  recordId: Id26Schema,
  docId: Id26Schema,
});
export type DocumentRecordLinkParams = z.infer<typeof DocumentRecordLinkParamsSchema>;

export const DocumentTypeSchema = z.enum(DOC_TYPES);
export const DocumentStatusSchema = z.enum(DOCUMENT_STATUSES);
export const RejectionReasonSchema = z.enum(DOCUMENT_REASONS);
export const DeclaredMimeSchema = z.enum(DOCUMENT_DECLARED_MIMES);
export const StoredMimeSchema = z.enum(DOCUMENT_STORED_MIMES);

/** Trimmed, 1 to 120 characters, no control character. Issues `required`, `too_long`, `invalid_characters`. */
export const DocumentTitleSchema = z
  .string()
  .transform((v) => v.trim())
  .pipe(
    z.string().superRefine((v, ctx) => {
      if (v.length === 0) addIssue(ctx, 'required');
      else if (v.length > DL.titleMax) addIssue(ctx, 'too_long', [], { max: DL.titleMax });
      else if (HAS_CONTROL.test(v)) addIssue(ctx, 'invalid_characters');
    }),
  );

/** Notes (line breaks allowed). Issues `too_long`, `invalid_characters`. */
export const DocumentNotesSchema = z.string().superRefine((v, ctx) => {
  if (v.length > DL.notesMax) addIssue(ctx, 'too_long', [], { max: DL.notesMax });
  else if (HAS_CONTROL_EXCEPT_BREAKS.test(v)) addIssue(ctx, 'invalid_characters');
});

/** `YYYY-MM-DD` of the owner's zone (issue `invalid_date`). */
const DocLocalDateSchema = z
  .string()
  .refine(
    (v) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) && isValidLocalDate(v),
    code('invalid_date'),
  );

/** From 1980-01-01 (issues `invalid_date`, `out_of_range`). "Not after today" is the service's (`date_in_future`). */
export const DocumentDateSchema = DocLocalDateSchema.pipe(
  z.string().refine((v) => v >= DL.docDateMin, code('out_of_range')),
);

/** Pets of the caller (issues `too_many_pets`, `duplicate_pet`). Each pet must be active: checked by the service. */
export const DocumentPetIdsSchema = z.array(Id26Schema).superRefine((a, ctx) => {
  if (a.length > DL.maxPetsPerDocument) {
    addIssue(ctx, 'too_many_pets', [], { max: DL.maxPetsPerDocument });
  } else if (new Set(a).size !== a.length) addIssue(ctx, 'duplicate_pet');
});

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

/** Exact size: issues `empty_file` (0), `file_too_large` (params.max). */
const UploadSizeSchema = z
  .number()
  .int()
  .superRefine((n, ctx) => {
    if (n === 0) addIssue(ctx, 'empty_file');
    else if (n > DL.maxFileBytes) addIssue(ctx, 'file_too_large', [], { max: DL.maxFileBytes });
    else if (n < 0) addIssue(ctx, 'out_of_range');
  });

export const UploadFileSchema = z.strictObject({
  mime: DeclaredMimeSchema,
  sizeBytes: UploadSizeSchema,
  title: DocumentTitleSchema,
  docType: DocumentTypeSchema,
  docDate: DocumentDateSchema.optional(),
  petIds: DocumentPetIdsSchema,
  notes: DocumentNotesSchema.optional(),
});
export type UploadFile = z.infer<typeof UploadFileSchema>;

export const UploadRequestSchema = z.strictObject({
  files: z
    .array(UploadFileSchema)
    .min(1)
    .superRefine((a, ctx) => {
      if (a.length > DL.maxFilesPerUpload) {
        addIssue(ctx, 'too_many_files', [], { max: DL.maxFilesPerUpload });
      }
    }),
});
export type UploadRequest = z.infer<typeof UploadRequestSchema>;

export const StorageUsageSchema = z.strictObject({
  usedBytes: z.number().int().min(0),
  quotaBytes: z.number().int().min(1),
});
export type StorageUsage = z.infer<typeof StorageUsageSchema>;

export const PresignedPostSchema = z.strictObject({
  url: z.url(),
  fields: z.record(z.string(), z.string()),
  expiresAt: InstantSchema,
});
export type PresignedPost = z.infer<typeof PresignedPostSchema>;

export const UploadedDocumentSchema = z.strictObject({
  docId: Id26Schema,
  status: DocumentStatusSchema,
  upload: PresignedPostSchema.optional(),
});
export type UploadedDocument = z.infer<typeof UploadedDocumentSchema>;

export const UploadResponseSchema = z.strictObject({
  documents: z.array(UploadedDocumentSchema),
  usage: StorageUsageSchema,
});
export type UploadResponse = z.infer<typeof UploadResponseSchema>;

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

const csv = (s: string): string[] => (s === '' ? [] : s.split(','));

export const ListDocumentsQuerySchema = z
  .strictObject({
    petId: Id26Schema.optional(),
    types: z.string().max(DL.typesCsvMax).optional(),
    ids: z.string().max(DL.idsCsvMax).optional(),
    limit: z.coerce.number().int().min(1).max(DL.listMax).optional(),
    cursor: z.string().min(1).max(DL.cursorMax).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.types !== undefined) {
      const t = csv(v.types);
      if (t.some((x) => !(DOC_TYPES as readonly string[]).includes(x))) {
        addIssue(ctx, 'invalid_type', ['types']);
      } else if (new Set(t).size !== t.length) addIssue(ctx, 'duplicate_type', ['types']);
    }
    if (v.ids !== undefined) {
      const ids = csv(v.ids);
      if (
        ids.length < 1 ||
        ids.length > DL.idsMax ||
        ids.some((i) => !Id26Schema.safeParse(i).success)
      ) {
        addIssue(ctx, 'invalid_id', ['ids']);
      }
      if (v.petId !== undefined || v.types !== undefined || v.cursor !== undefined) {
        addIssue(ctx, 'ids_exclusive', ['ids']);
      }
    }
  })
  .transform((v) => ({
    petId: v.petId,
    types: v.types === undefined ? undefined : (csv(v.types) as DocType[]),
    ids: v.ids === undefined ? undefined : csv(v.ids),
    limit: v.limit ?? DL.listDefault,
    cursor: v.cursor,
  }));
export type ListDocumentsQuery = z.output<typeof ListDocumentsQuerySchema>;

const pagesSchema = z.number().int().min(1).max(DL.maxPdfPages);

export const DocumentListItemSchema = z.strictObject({
  docId: Id26Schema,
  title: DocumentTitleSchema,
  docType: DocumentTypeSchema,
  docDate: DocLocalDateSchema.optional(),
  petIds: z.array(Id26Schema),
  status: DocumentStatusSchema,
  reason: RejectionReasonSchema.optional(),
  mime: StoredMimeSchema.optional(),
  sizeBytes: z.number().int().min(0).optional(),
  pages: pagesSchema.optional(),
  thumbUrl: z.url().optional(),
  linkCount: z.number().int().min(0).max(DL.maxLinksPerDocument).optional(),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
  version: z.number().int().min(1),
});
export type DocumentListItem = z.infer<typeof DocumentListItemSchema>;

export const DocumentPageSchema = z.strictObject({
  items: z.array(DocumentListItemSchema),
  nextCursor: z.string().optional(),
});
export type DocumentPage = z.infer<typeof DocumentPageSchema>;

// ---------------------------------------------------------------------------
// View, patch
// ---------------------------------------------------------------------------

export const LinkedRecordSchema = z.strictObject({
  petId: Id26Schema,
  recordId: Id26Schema,
  category: z.enum(['vaccination', 'antiparasitic', 'medication', 'visit', 'condition']),
  date: DocLocalDateSchema,
  title: z.string(),
});
export type LinkedRecord = z.infer<typeof LinkedRecordSchema>;

export const DocumentViewSchema = DocumentListItemSchema.extend({
  notes: z.string().max(DL.notesMax).optional(),
  pageSizes: z
    .array(z.tuple([z.number().int().min(1), z.number().int().min(1)]))
    .max(DL.maxPdfPages)
    .optional(),
  linkedRecords: z.array(LinkedRecordSchema).max(DL.maxLinksPerRecord),
});
export type DocumentView = z.infer<typeof DocumentViewSchema>;

export const DocumentPatchSchema = z
  .strictObject({
    title: DocumentTitleSchema.optional(),
    docType: DocumentTypeSchema.optional(),
    docDate: DocumentDateSchema.nullable().optional(),
    petIds: DocumentPetIdsSchema.optional(),
    notes: DocumentNotesSchema.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (Object.values(v).every((x) => x === undefined)) addIssue(ctx, 'no_changes');
  });
export type DocumentPatch = z.infer<typeof DocumentPatchSchema>;

// ---------------------------------------------------------------------------
// Viewer, download, link
// ---------------------------------------------------------------------------

export const ViewerPageSchema = z.strictObject({
  n: pagesSchema,
  url: z.url(),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
});
export const ViewerUrlsSchema = z.strictObject({
  docId: Id26Schema,
  kind: z.enum(['image', 'pdf']),
  pages: z.array(ViewerPageSchema).min(1).max(DL.maxPdfPages),
  expiresAt: InstantSchema,
});
export type ViewerUrls = z.infer<typeof ViewerUrlsSchema>;

export const DownloadUrlSchema = z.strictObject({
  url: z.url(),
  expiresAt: InstantSchema,
  fileName: z.string().max(110),
  mime: StoredMimeSchema,
  sizeBytes: z.number().int().min(1),
});
export type DownloadUrl = z.infer<typeof DownloadUrlSchema>;

export const RecordDocumentLinkSchema = z.strictObject({
  petId: Id26Schema,
  recordId: Id26Schema,
  docId: Id26Schema,
  linkedAt: InstantSchema,
});
export type RecordDocumentLink = z.infer<typeof RecordDocumentLinkSchema>;

/** Item of `RecordView.documents`. Only `docId` is required, so 005 payloads stay valid. */
export const RecordDocumentSummarySchema = z.strictObject({
  docId: Id26Schema,
  title: DocumentTitleSchema.optional(),
  docType: DocumentTypeSchema.optional(),
  docDate: DocLocalDateSchema.optional(),
  status: DocumentStatusSchema.optional(),
  pages: pagesSchema.optional(),
});
export type RecordDocumentSummary = z.infer<typeof RecordDocumentSummarySchema>;

/** `Notification.params` when `type = document_rejected` (titleKey `notifications.document.rejected`). */
export const DocumentRejectedNotificationParamsSchema = z.strictObject({
  docId: Id26Schema,
  title: DocumentTitleSchema,
  reason: RejectionReasonSchema,
});
export type DocumentRejectedNotificationParams = z.infer<
  typeof DocumentRejectedNotificationParamsSchema
>;
