// [FR-123] [FR-126] [FR-130] [FR-136] [FR-138] [FR-141] [FR-143] [FR-144] [FR-146] 007 import schemas.
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ConfirmRequestSchema,
  ConfirmResultSchema,
  ImportCreateResponseSchema,
  ImportCreateSchema,
  ImportNotificationParamsSchema,
  ImportPageSchema,
  ImportPatchSchema,
  ImportReviewSchema,
  ImportViewSchema,
  ListImportsQuerySchema,
  PageUrlsSchema,
  ProposalPatchSchema,
  ProposalViewSchema,
  ReminderProposalDecisionSchema,
  ReminderProposalViewSchema,
  DashboardPendingImportSchema,
} from './imports.ts';

const ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const ID2 = 'Z7Q2M9C1K8T3N6V0B5X2R7W1HA';
const wire = (issue: z.core.$ZodIssue): string => {
  if (issue.code !== 'custom') return issue.code;
  return (issue.params as { code?: string } | undefined)?.code ?? issue.code;
};
const codes = (schema: z.ZodType, input: unknown): string[] => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map(wire);
};
const png = { mime: 'image/png', sizeBytes: 1000 };

const view = {
  importId: ID,
  status: 'ready_for_review',
  target: { kind: 'pet', petId: ID2 },
  files: [{ fileId: ID, index: 0, source: 'upload', status: 'done', pages: 2 }],
  fileCount: 1,
  keepOriginals: false,
  createdAt: '2026-12-26T10:00:00Z',
  deletesOn: '2027-01-25',
  version: 3,
};
const field = {
  value: 'A123',
  status: 'found',
  confidence: 'high',
  sources: [{ fileId: ID, page: 1, box: [0.1, 0.1, 0.5, 0.2] }],
  requiresAck: false,
  acknowledged: false,
  edited: false,
};
const proposal = {
  proposalId: ID,
  groupId: 'g1',
  recordType: 'rabies_vaccination',
  fields: { batchNumber: field },
  decision: 'undecided',
  version: 1,
};

describe('[FR-123] [FR-124] import create', () => {
  it('[FR-123] accepts files and vault documents, target pet or new pet', () => {
    expect(
      ImportCreateSchema.safeParse({
        target: { kind: 'new_pet' },
        files: [png, { mime: 'application/pdf', sizeBytes: 5, estimatedPages: 2, label: 'x' }],
        vaultDocIds: [ID],
      }).success,
    ).toBe(true);
    expect(
      ImportCreateSchema.safeParse({ target: { kind: 'pet', petId: ID }, files: [png] }).success,
    ).toBe(true);
  });
  it('[FR-123] no source gives no_files; 11 sources give too_many_files', () => {
    expect(codes(ImportCreateSchema, { target: { kind: 'new_pet' } })).toContain('no_files');
    expect(
      codes(ImportCreateSchema, {
        target: { kind: 'new_pet' },
        files: Array(10).fill(png),
        vaultDocIds: [ID],
      }),
    ).toContain('too_many_files');
  });
  it('[FR-123] 11 files alone, 11 vault ids alone and 6+5 combined give too_many_files and no too_big', () => {
    const ids = Array.from({ length: 11 }, (_, i) => `${ID.slice(0, 25)}${'ABCDEFGHJKM'[i]}`);
    const cases = [
      { target: { kind: 'new_pet' }, files: Array(11).fill(png) },
      { target: { kind: 'new_pet' }, vaultDocIds: ids },
      { target: { kind: 'new_pet' }, files: Array(6).fill(png), vaultDocIds: ids.slice(0, 5) },
    ];
    for (const c of cases) {
      const r = codes(ImportCreateSchema, c);
      expect(r).toContain('too_many_files');
      expect(r).not.toContain('too_big');
    }
  });
  it('[FR-123] 31 estimated pages give too_many_pages; 30 pass', () => {
    const pdf = (n: number) => ({ mime: 'application/pdf', sizeBytes: 5, estimatedPages: n });
    expect(
      codes(ImportCreateSchema, { target: { kind: 'new_pet' }, files: [pdf(20), pdf(11)] }),
    ).toContain('too_many_pages');
    expect(
      ImportCreateSchema.safeParse({ target: { kind: 'new_pet' }, files: [pdf(20), pdf(10)] })
        .success,
    ).toBe(true);
  });
  it('[FR-123] duplicate vault document, size and type issues carry contract codes', () => {
    expect(
      codes(ImportCreateSchema, { target: { kind: 'new_pet' }, vaultDocIds: [ID, ID] }),
    ).toContain('duplicate_document');
    expect(
      codes(ImportCreateSchema, {
        target: { kind: 'new_pet' },
        files: [{ ...png, sizeBytes: 10485761 }],
      }),
    ).toContain('file_too_large');
    expect(
      codes(ImportCreateSchema, { target: { kind: 'new_pet' }, files: [{ ...png, sizeBytes: 0 }] }),
    ).toContain('empty_file');
    expect(
      codes(ImportCreateSchema, {
        target: { kind: 'new_pet' },
        files: [{ mime: 'text/plain', sizeBytes: 5 }],
      }),
    ).toContain('unsupported_type');
  });
  it('[FR-123] rejects unknown fields', () => {
    expect(
      ImportCreateSchema.safeParse({ target: { kind: 'new_pet' }, files: [png], owner: 'x' })
        .success,
    ).toBe(false);
  });
  it('[FR-124] create response, DISC-2 acceptance body', () => {
    const form = {
      fileId: ID,
      index: 0,
      upload: {
        url: 'https://s3.example/b',
        fields: { key: 'k' },
        expiresAt: '2026-12-26T10:10:00Z',
      },
    };
    expect(ImportCreateResponseSchema.safeParse({ import: view, uploads: [form] }).success).toBe(
      true,
    );
  });
});

describe('[FR-126] [FR-047] views, list and query', () => {
  it('[FR-126] parses an import view with groups and a failed reason', () => {
    expect(
      ImportViewSchema.safeParse({
        ...view,
        status: 'failed',
        reason: 'processing_timeout',
        groups: [{ groupId: 'unassigned', label: 'x', proposalCount: 0 }],
        actions: ['retry', 'discard'],
      }).success,
    ).toBe(true);
    expect(ImportViewSchema.safeParse({ ...view, status: 'nope' }).success).toBe(false);
    expect(
      ImportViewSchema.safeParse({
        ...view,
        groups: [{ groupId: 'g11', label: 'x', proposalCount: 0 }],
      }).success,
    ).toBe(false);
  });
  it('[FR-126] list page and query defaults', () => {
    expect(
      ImportPageSchema.safeParse({
        items: [
          {
            importId: ID,
            status: 'draft',
            fileCount: 1,
            createdAt: '2026-12-26T10:00:00Z',
            notSaved: true,
          },
        ],
      }).success,
    ).toBe(true);
    expect(ListImportsQuerySchema.parse({}).limit).toBe(20);
    expect(ListImportsQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
  });
  it('[FR-047] dashboard pending import and notification params', () => {
    expect(
      DashboardPendingImportSchema.safeParse({
        importId: ID,
        status: 'ready_for_review',
        fileCount: 2,
        deletesOn: '2027-01-25',
      }).success,
    ).toBe(true);
    expect(
      DashboardPendingImportSchema.safeParse({
        importId: ID,
        status: 'draft',
        fileCount: 2,
        deletesOn: '2027-01-25',
      }).success,
    ).toBe(false);
    expect(
      ImportNotificationParamsSchema.safeParse({
        importId: ID,
        fileCount: 2,
        reason: 'all_files_failed',
      }).success,
    ).toBe(true);
  });
  it('[FR-144] patch needs a change and validates groups', () => {
    expect(codes(ImportPatchSchema, {})).toContain('no_changes');
    expect(ImportPatchSchema.safeParse({ keepOriginals: true }).success).toBe(true);
    expect(
      ImportPatchSchema.safeParse({
        groups: [{ groupId: 'g1', assignment: { kind: 'new_pet' }, resolution: 'new_pet' }],
      }).success,
    ).toBe(true);
    expect(ImportPatchSchema.safeParse({ groups: [{ groupId: 'g0' }] }).success).toBe(false);
  });
});

describe('[FR-130] [FR-136] [FR-138] [FR-141] review and proposals', () => {
  it('[FR-130] proposal fields carry value, status, confidence and source boxes', () => {
    expect(ProposalViewSchema.safeParse(proposal).success).toBe(true);
    expect(
      ProposalViewSchema.safeParse({
        ...proposal,
        fields: { x: { ...field, sources: [{ fileId: ID, page: 1, box: [0, 0, 2, 1] }] } },
      }).success,
    ).toBe(false);
    expect(
      ProposalViewSchema.safeParse({
        ...proposal,
        fields: { x: { ...field, value: 'v'.repeat(501) } },
      }).success,
    ).toBe(false);
  });
  it('[FR-142] [FR-141] proposal with duplicate, vet match and result', () => {
    expect(
      ProposalViewSchema.safeParse({
        ...proposal,
        duplicateOf: { recordId: ID2, date: '2026-03-01' },
        duplicateAction: 'skip',
        vetMatch: {
          kind: 'candidates',
          contactIds: [ID],
          chosenContactId: null,
          createContact: false,
        },
        result: { skippedReason: 'duplicate_skipped' },
      }).success,
    ).toBe(true);
  });
  it('[FR-136] review and page URLs', () => {
    const review = {
      import: view,
      pages: [
        {
          fileId: ID,
          page: 1,
          docType: 'eu_passport_legacy',
          section: 'owner',
          ownerSectionIgnored: true,
        },
      ],
      proposals: [proposal],
      summary: {
        undecided: 1,
        unacknowledgedFlags: 0,
        canAcceptAllRemaining: true,
        canConfirm: false,
      },
    };
    expect(ImportReviewSchema.safeParse(review).success).toBe(true);
    expect(
      PageUrlsSchema.safeParse({
        fileId: ID,
        pages: [{ page: 1, url: 'https://s3.example/x', expiresAt: '2026-12-26T10:05:00Z' }],
      }).success,
    ).toBe(true);
  });
  it('[FR-138] proposal patch: needs a change, null clears, values capped', () => {
    expect(codes(ProposalPatchSchema, {})).toContain('no_changes');
    expect(
      ProposalPatchSchema.safeParse({
        acknowledge: ['batchNumber'],
        edits: { batchNumber: null, date: '01/03/2026' },
        decision: 'accepted',
        vetContact: { chosenContactId: null },
      }).success,
    ).toBe(true);
    expect(ProposalPatchSchema.safeParse({ edits: { a: 'x'.repeat(501) } }).success).toBe(false);
    expect(ProposalPatchSchema.safeParse({ decision: 'maybe' }).success).toBe(false);
  });
});

describe('[FR-143] [FR-146] confirm and reminder proposals', () => {
  it('[FR-143] confirm requires disc3 true, issue disc3_required', () => {
    expect(ConfirmRequestSchema.safeParse({ disc3: true, keepOriginals: true }).success).toBe(true);
    expect(codes(ConfirmRequestSchema, { disc3: false })).toContain('disc3_required');
    expect(codes(ConfirmRequestSchema, {})).toContain('disc3_required');
  });
  it('[FR-143] confirm result', () => {
    expect(
      ConfirmResultSchema.safeParse({ status: 'confirming', progress: { done: 3, total: 9 } })
        .success,
    ).toBe(true);
    expect(
      ConfirmResultSchema.safeParse({
        status: 'confirmed',
        createdRecords: 2,
        createdPetIds: [ID],
        originals: 'kept',
      }).success,
    ).toBe(true);
    expect(ConfirmResultSchema.safeParse({ status: 'done' }).success).toBe(false);
  });
  it('[FR-146] [FR-147] reminder proposal view and decision', () => {
    const rp = {
      reminderProposalId: ID,
      kind: 'booster',
      action: 'update',
      petId: ID2,
      recordId: ID,
      title: 'Rage',
      dueDate: '2027-03-01',
      leadDays: [60, 30, 7],
      existing: { seriesId: ID2, title: 'Rage', dueDate: '2027-02-20' },
      decision: 'undecided',
    };
    expect(ReminderProposalViewSchema.safeParse(rp).success).toBe(true);
    expect(
      ReminderProposalViewSchema.safeParse({ ...rp, leadDays: [1, 2, 3, 4, 5, 6] }).success,
    ).toBe(false);
    expect(
      ReminderProposalDecisionSchema.safeParse({
        decision: 'accepted',
        edits: { title: 'T', dueDate: '2027-03-02', leadDays: [7] },
      }).success,
    ).toBe(true);
    expect(ReminderProposalDecisionSchema.safeParse({ decision: 'undecided' }).success).toBe(false);
    expect(
      ReminderProposalDecisionSchema.safeParse({ decision: 'accepted', edits: { title: '' } })
        .success,
    ).toBe(false);
  });
});

import { ImportAllowanceSchema } from './imports.ts';
import { AdminMeSchema } from './admin.ts';

describe('[FR-148] [FR-149] 008 additive ImportAllowanceSchema', () => {
  const base = {
    monthlyQuota: 20,
    used: 18,
    remaining: 2,
    resetsOn: '2026-12-01',
    aiPaused: false,
    pause: null,
    limits: { maxFiles: 10, maxPages: 30 },
  };
  it('[FR-148] two left', () => {
    expect(ImportAllowanceSchema.safeParse(base).success).toBe(true);
  });
  it('[FR-149] paused with and without resumesOn', () => {
    const paused = {
      ...base,
      aiPaused: true,
      pause: { reason: 'spend_cap', resumesOn: '2026-12-01' },
    };
    expect(ImportAllowanceSchema.safeParse(paused).success).toBe(true);
    expect(
      ImportAllowanceSchema.safeParse({ ...paused, pause: { reason: 'spend_cap' } }).success,
    ).toBe(true);
    expect(ImportAllowanceSchema.safeParse({ ...paused, pause: { reason: 'other' } }).success).toBe(
      false,
    );
  });
  it('[FR-148] negative remaining and unknown keys are refused', () => {
    expect(ImportAllowanceSchema.safeParse({ ...base, remaining: -1 }).success).toBe(false);
    expect(ImportAllowanceSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
  it('[FR-123] 007 payloads are untouched: AdminMe without capabilities still parses', () => {
    expect(AdminMeSchema.safeParse({ roles: ['support'] }).success).toBe(true);
  });
});
