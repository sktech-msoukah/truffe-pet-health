// `PATCH /v1/imports/{importId}/proposals/{proposalId}` (007, CL-19 to CL-22, CL-24) [US-047] [US-048] [FR-138] [FR-139]
// [FR-140] [FR-141] [FR-142] [FR-144] [FR-176] [NFR-034]: autosave of one proposal - acknowledge, edit, decision, duplicate
// action, vet contact choice, "use the document value". `If-Match` is the proposal version. An `accepted` decision is
// refused with 409 `ACKNOWLEDGEMENT_REQUIRED { fields }` while a flagged field is neither ticked nor edited, and with 400
// `VALIDATION_FAILED` (issues on `fields.<name>`) when the mapped body fails the manual-entry validation (CL-20).
// Once the import is `confirming` every patch is 409 `RESOURCE_READ_ONLY { reason: 'import_confirming' }`: the confirm
// claims each proposal (`version` bump), so a late autosave fails its own version condition (data-model 4.1 step 11.4).
// Rate scope `imports-write-sub`. Logs: ids and counts only, never a value.
import {
  ImportProposalParamsSchema,
  ProposalPatchSchema,
  ProposalViewSchema,
  type ProposalPatch,
  type ProposalView,
} from '@truffe-pet-health/shared/api/imports';
import { EXTRACTION_FIELDS } from '@truffe-pet-health/shared/imports/extraction';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import {
  AcknowledgementRequiredError,
  ConflictError,
  NotFoundError,
  ResourceReadOnlyError,
} from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { validationFailed, type ValidationIssue } from '../../platform/middleware/validate.ts';
import {
  acknowledgedOf,
  editedOf,
  fieldCatalogue,
  kindOf,
  pendingFlags,
} from '../proposal-body.ts';
import { IMPORT_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { getImportMetaAny, proposalIdOf, queryProposals, updateProposal } from '../repository.ts';
import { buildValidationEnv, decisionOf, issuesOf, toProposalView } from '../review-model.ts';
import { importsNow, loadImportDetail, unavailableResponse } from './common.ts';
import { PATCHABLE_STATUSES, readOnlyReasonOf } from './patch.ts';

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

export interface PatchProposalInput {
  sub: string;
  importId: string;
  proposalId: string;
  expectedVersion: number;
  patch: ProposalPatch;
  correlationId?: string | undefined;
}

/** Field names of a patch checked against the catalogue of the record type (they reach a DynamoDB expression). */
function unknownFieldIssues(item: PlainItem, patch: ProposalPatch): ValidationIssue[] {
  const names = fieldCatalogue(kindOf(item));
  const issues: ValidationIssue[] = [];
  const check = (
    list: readonly string[] | undefined,
    key: string,
    allowed: readonly string[],
  ): void => {
    (list ?? []).forEach((name, i) => {
      if (!allowed.includes(name)) issues.push({ path: ['body', key, i], code: 'unknown_field' });
    });
  };
  check(patch.acknowledge, 'acknowledge', names);
  check(patch.unacknowledge, 'unacknowledge', names);
  check(Object.keys(patch.edits ?? {}), 'edits', names);
  check(
    patch.useDocumentValue,
    'useDocumentValue',
    kindOf(item) === 'identification' ? EXTRACTION_FIELDS.identification : [],
  );
  return issues;
}

/** The vet contact choice of the patch applied to the stored `vetMatch` (CL-22). */
function nextVetMatch(
  item: PlainItem,
  patch: ProposalPatch,
  issues: ValidationIssue[],
): Record<string, unknown> | undefined {
  const stored = rec(item.vetMatch);
  if (patch.vetContact === undefined) return undefined;
  if (stored === undefined) {
    issues.push({ path: ['body', 'vetContact'], code: 'no_vet_match' });
    return undefined;
  }
  const next: Record<string, unknown> = { ...stored };
  const contactIds = Array.isArray(stored.contactIds) ? (stored.contactIds as unknown[]) : [];
  if (patch.vetContact.chosenContactId !== undefined) {
    const chosen = patch.vetContact.chosenContactId;
    if (chosen !== null && !contactIds.includes(chosen)) {
      issues.push({ path: ['body', 'vetContact', 'chosenContactId'], code: 'unknown_contact' });
    }
    next.chosenContactId = chosen;
    if (chosen !== null) next.createContact = false;
  }
  if (patch.vetContact.createContact !== undefined) {
    if (
      patch.vetContact.createContact &&
      next.chosenContactId !== null &&
      next.chosenContactId !== undefined
    ) {
      issues.push({
        path: ['body', 'vetContact', 'createContact'],
        code: 'contact_already_chosen',
      });
    }
    next.createContact = patch.vetContact.createContact;
  }
  return next;
}

export async function patchProposal(input: PatchProposalInput): Promise<ProposalView> {
  const { sub, importId, patch } = input;
  const now = importsNow();
  const detail = await loadImportDetail(sub, importId, now);
  if (!(PATCHABLE_STATUSES as readonly unknown[]).includes(detail.meta.status)) {
    throw new ResourceReadOnlyError({ details: { reason: readOnlyReasonOf(detail.meta.status) } });
  }
  const proposals = await queryProposals(importId, { now });
  const item = proposals.find((p) => proposalIdOf(p) === input.proposalId);
  if (item === undefined) throw new NotFoundError();
  // R-33: the record of a written proposal exists already (aborted confirm): its review can no longer change
  if (item.confirmState === 'done') {
    throw new ResourceReadOnlyError({ details: { reason: 'proposal_written' } });
  }
  if (Number(item.version) !== input.expectedVersion) {
    throw new ConflictError({ details: { current: toProposalView(item, []) } });
  }

  const issues = unknownFieldIssues(item, patch);
  if (patch.duplicateAction !== undefined && rec(item.duplicateOf) === undefined) {
    issues.push({ path: ['body', 'duplicateAction'], code: 'no_duplicate' });
  }
  const vetMatch = nextVetMatch(item, patch, issues);
  if (issues.length > 0) throw validationFailed(issues);

  const edited: Record<string, unknown> = { ...editedOf(item) };
  for (const [name, value] of Object.entries(patch.edits ?? {})) edited[name] = value ?? '';
  const acknowledged = [
    ...new Set(
      [...acknowledgedOf(item), ...(patch.acknowledge ?? [])].filter(
        (n) => !(patch.unacknowledge ?? []).includes(n),
      ),
    ),
  ];
  const current = decisionOf(item);
  // An edit of an accepted proposal sends it back to the owner (the new value must be accepted and validated again).
  const decision =
    patch.decision ?? (patch.edits !== undefined && current === 'accepted' ? 'undecided' : current);
  const next: PlainItem = {
    ...item,
    edited,
    acknowledged,
    decision,
    ...(patch.duplicateAction === undefined ? {} : { duplicateAction: patch.duplicateAction }),
    ...(vetMatch === undefined ? {} : { vetMatch }),
  };

  if (patch.decision === 'accepted') {
    const pending = pendingFlags(next);
    if (pending.length > 0)
      throw new AcknowledgementRequiredError({ details: { fields: pending } });
    const env = await buildValidationEnv(sub, detail.meta, proposals, now);
    const found = issuesOf(next, env);
    if (found.length > 0) throw validationFailed(found);
  }

  const set: Record<string, unknown> = { acknowledged, decision };
  if (decision !== 'undecided') set.decidedAt = now.toISOString();
  if (patch.duplicateAction !== undefined) set.duplicateAction = patch.duplicateAction;
  if (vetMatch !== undefined) set.vetMatch = vetMatch;
  if (patch.useDocumentValue !== undefined)
    set.useDocumentValue = [...new Set(patch.useDocumentValue)];
  const setEdited = Object.fromEntries(Object.keys(patch.edits ?? {}).map((n) => [n, edited[n]]));
  const result = await updateProposal({
    importId,
    sk: String(item.SK),
    expectedVersion: input.expectedVersion,
    set,
    ...(Object.keys(setEdited).length > 0 && { setEdited }),
    ...(decision === 'undecided' && { remove: ['decidedAt'] }),
  });
  if (result.outcome === 'not_found') throw new NotFoundError();
  if (result.outcome === 'conflict') {
    const meta = await getImportMetaAny(importId, { now });
    if (meta?.status === 'confirming' || meta?.status === 'confirmed') {
      throw new ResourceReadOnlyError({ details: { reason: readOnlyReasonOf(meta.status) } });
    }
    throw new ConflictError({ details: { current: toProposalView(result.current, []) } });
  }
  logger.info('import proposal patched', {
    event: 'ImportProposalPatched',
    correlationId: input.correlationId,
    importId,
    decision,
    edits: Object.keys(patch.edits ?? {}).length,
  });
  return parseResponseBody(ProposalViewSchema, toProposalView(result.item, []));
}

interface ProposalPath {
  importId: string;
  proposalId: string;
}

export const patchOneProposal = route<ProposalPath, undefined, ProposalPatch>(
  {
    schemas: { path: ImportProposalParamsSchema, body: ProposalPatchSchema },
    rateLimit: [IMPORT_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    try {
      const view = await patchProposal({
        sub: auth.sub,
        importId: path.importId,
        proposalId: path.proposalId,
        expectedVersion: expectedVersion(event.headers ?? {}),
        patch: body,
        correlationId,
      });
      return json(200, view, { correlationId, headers: etagHeaders(view.version) });
    } catch (err) {
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
  },
);
