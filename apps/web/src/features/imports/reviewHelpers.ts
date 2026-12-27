// Pure helpers of the review screen of 007 [US-047] [US-048] [FR-136] [FR-138] [FR-139] (CL-17, CL-19): page order,
// flagged fields and labels. No I/O, no storage.
import { ApiClientError } from '../../api/client.ts';
import type { SourceRef } from '@truffe-pet-health/shared/api/imports';
import type { ImportReview, ImportView, ProposalView } from './api.ts';

/** One page of the source documents, in reading order (files by index, pages ascending). */
export interface ReviewPageRef {
  fileId: string;
  page: number;
  width?: number;
  height?: number;
  /** 1-based number of the file in the import ("File 2"). */
  fileNumber: number;
}

export function fileNumberOf(view: Pick<ImportView, 'files'>, fileId: string): number {
  const file = view.files.find((f) => f.fileId === fileId);
  return (file?.index ?? view.files.length) + 1;
}

/** Pages of the review sorted by file index then page; failed pages are kept (the image may still be shown). */
export function orderedPages(review: Pick<ImportReview, 'import' | 'pages'>): ReviewPageRef[] {
  return review.pages
    .map((p) => ({
      fileId: p.fileId,
      page: p.page,
      ...(p.width !== undefined ? { width: p.width } : {}),
      ...(p.height !== undefined ? { height: p.height } : {}),
      fileNumber: fileNumberOf(review.import, p.fileId),
    }))
    .sort((a, b) => a.fileNumber - b.fileNumber || a.page - b.page);
}

export function samePage(
  a: Pick<SourceRef, 'fileId' | 'page'>,
  b: Pick<SourceRef, 'fileId' | 'page'>,
): boolean {
  return a.fileId === b.fileId && a.page === b.page;
}

/** Names of the fields that need a check (or an edit) before the proposal can be accepted (CL-19). */
export function unacknowledgedFields(proposal: ProposalView): string[] {
  return Object.entries(proposal.fields)
    .filter(([, field]) => field.requiresAck && !field.acknowledged)
    .map(([name]) => name);
}

const DATE_FIELDS = ['date', 'issueDate', 'implantationDate', 'validFrom'] as const;

/** Date shown in the card title, when the proposal has one. */
export function proposalDate(proposal: ProposalView): string | undefined {
  for (const name of DATE_FIELDS) {
    const value = proposal.fields[name]?.value;
    if (value) return value;
  }
  return undefined;
}

/** Group ids in display order: the server order, `unassigned` last. */
export function groupIdsOf(review: ImportReview): string[] {
  const ids = (review.import.groups ?? []).map((g) => g.groupId);
  for (const p of review.proposals) if (!ids.includes(p.groupId)) ids.push(p.groupId);
  return ids.sort((a, b) => Number(a === 'unassigned') - Number(b === 'unassigned'));
}

const RECORD_ORDER = [
  'identification',
  'passport',
  'rabies_vaccination',
  'vaccination',
  'antiparasitic',
  'prescription',
  'clinical_examination',
] as const;

/** Proposals of one group ordered by record type (CL-17), then by date. */
export function proposalsOfGroup(review: ImportReview, groupId: string): ProposalView[] {
  return review.proposals
    .filter((p) => p.groupId === groupId)
    .sort(
      (a, b) =>
        RECORD_ORDER.indexOf(a.recordType) - RECORD_ORDER.indexOf(b.recordType) ||
        (proposalDate(a) ?? '').localeCompare(proposalDate(b) ?? ''),
    );
}

/** `true` when the review can be edited: the import is `ready_for_review` or `partially_completed`. */
export function isReviewable(status: ImportView['status']): boolean {
  return status === 'ready_for_review' || status === 'partially_completed';
}

export type Box = readonly [number, number, number, number];

/** Rectangle `{x, y, width, height}` of a normalised box (corners swapped when needed). */
export function boxRect(box: Box): { x: number; y: number; width: number; height: number } {
  const [x0, y0, x1, y1] = box;
  const x = Math.min(x0, x1);
  const y = Math.min(y0, y1);
  return { x, y, width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

/** 409 `RESOURCE_READ_ONLY` reasons of the imports contract that have their own message (`imports:readOnly.*`). */
export const READ_ONLY_MESSAGE_REASONS = [
  'review_in_progress',
  'import_partially_confirmed',
  'proposal_written',
] as const;
export type ReadOnlyMessageReason = (typeof READ_ONLY_MESSAGE_REASONS)[number];

export function readOnlyReasonOf(error: unknown): ReadOnlyMessageReason | undefined {
  if (!(error instanceof ApiClientError) || error.code !== 'RESOURCE_READ_ONLY') return undefined;
  const reason = error.details?.reason;
  return READ_ONLY_MESSAGE_REASONS.find((r) => r === reason);
}
