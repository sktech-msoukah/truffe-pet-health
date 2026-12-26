// [FR-114] [FR-115] [FR-116] [FR-117] [FR-118] [FR-120] [FR-121] document schemas of 006.
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  DocumentListItemSchema,
  DocumentPatchSchema,
  DocumentRejectedNotificationParamsSchema,
  DocumentViewSchema,
  ListDocumentsQuerySchema,
  RecordDocumentSummarySchema,
  UploadRequestSchema,
  UploadResponseSchema,
  ViewerUrlsSchema,
} from './documents.ts';

const wire = (issue: z.core.$ZodIssue): string =>
  issue.code === 'custom'
    ? ((issue.params as { code?: string } | undefined)?.code ?? 'custom')
    : issue.code;
const codes = (schema: z.ZodType, input: unknown): string[] => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map(wire);
};

const ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const ID2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
const NOW = '2026-12-26T10:00:00Z';
const file = (over: Record<string, unknown> = {}) => ({
  mime: 'application/pdf',
  sizeBytes: 1234,
  title: ' Carnet de Rex ',
  docType: 'eu_passport',
  petIds: [ID],
  ...over,
});

describe('[FR-114] [FR-115] upload request', () => {
  it('[FR-114] accepts a file and trims the title', () => {
    const r = UploadRequestSchema.safeParse({ files: [file()] });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.files[0]!.title).toBe('Carnet de Rex');
  });
  it('[FR-115] accepts an account-level document (no pets)', () => {
    expect(UploadRequestSchema.safeParse({ files: [file({ petIds: [] })] }).success).toBe(true);
  });
  it('[FR-114] empty size gives empty_file, over 10 MiB gives file_too_large with params.max', () => {
    expect(codes(UploadRequestSchema, { files: [file({ sizeBytes: 0 })] })).toContain('empty_file');
    const r = UploadRequestSchema.safeParse({ files: [file({ sizeBytes: 10_485_761 })] });
    expect(r.success).toBe(false);
    const issue = r.error!.issues[0]!;
    expect(wire(issue)).toBe('file_too_large');
    expect((issue as { params?: { max?: number } }).params?.max).toBe(10_485_760);
    expect(
      UploadRequestSchema.safeParse({ files: [file({ sizeBytes: 10_485_760 })] }).success,
    ).toBe(true);
  });
  it('[FR-114] 11 files give too_many_files, none is a plain too_small', () => {
    expect(
      codes(UploadRequestSchema, { files: Array.from({ length: 11 }, () => file()) }),
    ).toContain('too_many_files');
    expect(codes(UploadRequestSchema, { files: [] })).toEqual(['too_small']);
  });
  it('[FR-115] pets: more than 10 and duplicates', () => {
    const many = Array.from(
      { length: 11 },
      (_, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A9${String(i).padStart(2, '0')}`,
    );
    expect(codes(UploadRequestSchema, { files: [file({ petIds: many })] })).toContain(
      'too_many_pets',
    );
    expect(codes(UploadRequestSchema, { files: [file({ petIds: [ID, ID] })] })).toContain(
      'duplicate_pet',
    );
  });
  it('[FR-115] title: blank, too long, control characters', () => {
    expect(codes(UploadRequestSchema, { files: [file({ title: '  ' })] })).toContain('required');
    expect(codes(UploadRequestSchema, { files: [file({ title: 'x'.repeat(121) })] })).toContain(
      'too_long',
    );
    expect(codes(UploadRequestSchema, { files: [file({ title: 'a\u0001b' })] })).toContain(
      'invalid_characters',
    );
  });
  it('[FR-115] docDate: before 1980 is out_of_range, bad calendar date is invalid_date', () => {
    expect(codes(UploadRequestSchema, { files: [file({ docDate: '1979-12-31' })] })).toContain(
      'out_of_range',
    );
    expect(codes(UploadRequestSchema, { files: [file({ docDate: '2026-02-30' })] })).toContain(
      'invalid_date',
    );
    expect(
      UploadRequestSchema.safeParse({ files: [file({ docDate: '1980-01-01' })] }).success,
    ).toBe(true);
  });
  it('[FR-114] refuses unknown mime, unknown type and extra keys', () => {
    expect(
      UploadRequestSchema.safeParse({ files: [file({ mime: 'application/zip' })] }).success,
    ).toBe(false);
    expect(UploadRequestSchema.safeParse({ files: [file({ docType: 'x' })] }).success).toBe(false);
    expect(UploadRequestSchema.safeParse({ files: [file({ owner: ID })] }).success).toBe(false);
  });
  it('[FR-120] upload response with the usage', () => {
    const r = UploadResponseSchema.safeParse({
      documents: [
        {
          docId: ID,
          status: 'pending_upload',
          upload: {
            url: 'https://b.s3.eu-west-1.amazonaws.com/',
            fields: { key: 'k' },
            expiresAt: NOW,
          },
        },
      ],
      usage: { usedBytes: 0, quotaBytes: 524288000 },
    });
    expect(r.success).toBe(true);
  });
});

describe('[FR-115] list query', () => {
  it('[FR-115] defaults the limit to 50 and splits types', () => {
    const r = ListDocumentsQuerySchema.parse({ types: 'invoice,lab_result', petId: ID });
    expect(r.limit).toBe(50);
    expect(r.types).toEqual(['invoice', 'lab_result']);
  });
  it('[FR-115] invalid and duplicate types', () => {
    expect(codes(ListDocumentsQuerySchema, { types: 'invoice,zzz' })).toContain('invalid_type');
    expect(codes(ListDocumentsQuerySchema, { types: 'invoice,invoice' })).toContain(
      'duplicate_type',
    );
  });
  it('[FR-114] ids are exclusive with the other filters and the cursor', () => {
    expect(ListDocumentsQuerySchema.parse({ ids: `${ID},${ID2}`, limit: '5' }).ids).toEqual([
      ID,
      ID2,
    ]);
    expect(codes(ListDocumentsQuerySchema, { ids: ID, petId: ID })).toContain('ids_exclusive');
    expect(codes(ListDocumentsQuerySchema, { ids: ID, cursor: 'abc' })).toContain('ids_exclusive');
    expect(codes(ListDocumentsQuerySchema, { ids: ID, types: 'invoice' })).toContain(
      'ids_exclusive',
    );
  });
  it('[FR-114] more than 10 ids or a bad id', () => {
    const eleven = Array.from({ length: 11 }, () => ID).join(',');
    expect(codes(ListDocumentsQuerySchema, { ids: eleven })).toContain('invalid_id');
    expect(codes(ListDocumentsQuerySchema, { ids: 'nope' })).toContain('invalid_id');
  });
  it('[FR-115] limit bounds', () => {
    expect(ListDocumentsQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(ListDocumentsQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
  });
});

describe('[FR-115] [FR-116] [FR-117] responses and patch', () => {
  const item = {
    docId: ID,
    title: 'Carnet',
    docType: 'eu_passport',
    petIds: [ID],
    status: 'available',
    mime: 'application/pdf',
    sizeBytes: 10,
    pages: 3,
    linkCount: 1,
    createdAt: NOW,
    updatedAt: NOW,
    version: 2,
  };
  it('[FR-115] list item and view', () => {
    expect(DocumentListItemSchema.safeParse(item).success).toBe(true);
    expect(
      DocumentViewSchema.safeParse({
        ...item,
        pageSizes: [[100, 200]],
        linkedRecords: [
          { petId: ID, recordId: ID2, category: 'visit', date: '2026-12-01', title: 'Visite' },
        ],
      }).success,
    ).toBe(true);
    expect(DocumentViewSchema.safeParse(item).success).toBe(false);
  });
  it('[FR-115] rejected item carries a reason; processing_failed is a known reason', () => {
    expect(
      DocumentListItemSchema.safeParse({ ...item, status: 'rejected', reason: 'processing_failed' })
        .success,
    ).toBe(true);
    expect(DocumentListItemSchema.safeParse({ ...item, reason: 'weird' }).success).toBe(false);
  });
  it('[FR-115] patch: at least one field, null clears date and notes', () => {
    expect(codes(DocumentPatchSchema, {})).toContain('no_changes');
    expect(DocumentPatchSchema.safeParse({ docDate: null, notes: null }).success).toBe(true);
    expect(codes(DocumentPatchSchema, { petIds: [ID, ID] })).toContain('duplicate_pet');
    expect(DocumentPatchSchema.safeParse({ docType: 'invoice', extra: 1 }).success).toBe(false);
  });
  it('[FR-116] viewer urls need 1 to 20 pages', () => {
    const page = { n: 1, url: 'https://x.example/a', width: 10, height: 20 };
    const base = { docId: ID, kind: 'pdf', expiresAt: NOW };
    expect(ViewerUrlsSchema.safeParse({ ...base, pages: [page] }).success).toBe(true);
    expect(ViewerUrlsSchema.safeParse({ ...base, pages: [] }).success).toBe(false);
    expect(ViewerUrlsSchema.safeParse({ ...base, pages: [{ ...page, n: 21 }] }).success).toBe(
      false,
    );
  });
  it('[FR-117] record document summary: only docId is required (005 payloads stay valid)', () => {
    expect(RecordDocumentSummarySchema.safeParse({ docId: ID }).success).toBe(true);
    expect(RecordDocumentSummarySchema.safeParse({}).success).toBe(false);
  });
  it('[FR-114] document_rejected notification params', () => {
    expect(
      DocumentRejectedNotificationParamsSchema.safeParse({
        docId: ID,
        title: 'T',
        reason: 'infected',
      }).success,
    ).toBe(true);
    expect(
      DocumentRejectedNotificationParamsSchema.safeParse({ docId: ID, title: 'T', reason: 'nope' })
        .success,
    ).toBe(false);
  });
});
