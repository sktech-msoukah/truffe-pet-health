// Import reference of an extraction-problem report (CL-18, D11, data-model 008 AP-59) [FR-211] [NFR-021]: resolved by the
// server at report time, ids only, no S3 call. Reads (all strongly consistent): `META` and `FILE#` in one query
// (`getImportDetail`, the owner check), then every `PROP#` through the 007 `queryProposals` + `proposalIdOf` (the proposal sort
// key is `PROP#<groupId>#<recordType>#<proposalId>`, so a `GetItem PROP#<proposalId>` could never match). The source page is
// the field's first source reference, else the proposal's first source of any field; never a client value.
import type { FeedbackImportRefInput } from '@truffe-pet-health/shared/api/feedback';
import { fieldCatalogue, kindOf } from '../imports/proposal-body.ts';
import {
  fileIdOf,
  getImportDetail,
  proposalIdOf,
  queryProposals,
  type ImportDetail,
} from '../imports/repository.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import type { StoredImportRef } from './repository.ts';

/** Stored statuses that have proposals (CL-18). */
export const REPORTABLE_IMPORT_STATUSES = [
  'ready_for_review',
  'partially_completed',
  'confirming',
  'confirmed',
] as const;

interface SourcePointer {
  fileId: string;
  page: number;
}

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

const pointerOf = (field: unknown): SourcePointer | undefined => {
  const sources = rec(field)?.sources;
  if (!Array.isArray(sources)) return undefined;
  for (const raw of sources as unknown[]) {
    const s = rec(raw);
    if (typeof s?.fileId === 'string' && typeof s.page === 'number' && s.page >= 1) {
      return { fileId: s.fileId, page: s.page };
    }
  }
  return undefined;
};

/** The field's first source, else the proposal's first source (fields in stored order). */
export function sourceOf(proposal: PlainItem, field: string): SourcePointer | undefined {
  const fields = rec(proposal.fields) ?? {};
  const own = pointerOf(fields[field]);
  if (own !== undefined) return own;
  for (const candidate of Object.values(fields)) {
    const found = pointerOf(candidate);
    if (found !== undefined) return found;
  }
  return undefined;
}

export interface ResolvedImportRef {
  ref: StoredImportRef;
  allowPage: boolean;
}

export async function resolveImportRef(input: {
  sub: string;
  importRef: FeedbackImportRefInput;
  now: Date;
}): Promise<ResolvedImportRef> {
  const { sub, importRef, now } = input;
  const detail: ImportDetail | undefined = await getImportDetail(sub, importRef.importId, {
    consistent: true,
    now,
  });
  // Missing, foreign, expired and discarded are all 404 (no oracle, 007 CL-01).
  if (detail === undefined || detail.meta.status === 'discarded') throw new NotFoundError();
  if (!(REPORTABLE_IMPORT_STATUSES as readonly unknown[]).includes(detail.meta.status)) {
    throw new ResourceReadOnlyError({ details: { reason: 'import_not_ready' } });
  }
  const proposals = await queryProposals(importRef.importId, { consistent: true, now });
  const proposal = proposals.find((p) => proposalIdOf(p) === importRef.proposalId);
  if (proposal === undefined) throw new NotFoundError();
  if (!fieldCatalogue(kindOf(proposal)).includes(importRef.field)) {
    throw validationFailed([{ path: ['body', 'importRef', 'field'], code: 'unknown_field' }]);
  }
  const source = sourceOf(proposal, importRef.field);
  // No source reference at all (never produced by the 007 aggregation): there is no page to name, so no report on it.
  if (source === undefined) throw new NotFoundError();
  const file = detail.files.find((f) => fileIdOf(f) === source.fileId);
  if (file === undefined) throw new NotFoundError();
  const vaultDocId =
    file.source === 'vault' && typeof file.docId === 'string' ? file.docId : undefined;
  return {
    allowPage: importRef.allowPage,
    ref: {
      importId: importRef.importId,
      proposalId: importRef.proposalId,
      field: importRef.field,
      fileId: source.fileId,
      page: source.page,
      source: vaultDocId === undefined ? 'upload' : 'vault',
      ...(vaultDocId !== undefined && { docId: vaultDocId }),
    },
  };
}
