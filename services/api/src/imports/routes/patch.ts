// `PATCH /v1/imports/{importId}` (007, CL-14, CL-15, CL-24; data-model 007 step 8) [FR-132] [FR-134] [FR-142] [FR-144]
// [NFR-010]: assign pet groups, resolve a chip mismatch, set `keepOriginals`. Allowed in `ready_for_review` and
// `partially_completed` (stored status), `If-Match` on the import version. The duplicate check of every reassigned group is
// re-run before the META write (a repeated PATCH converges): one `UpdateItem` per changed proposal. Rate scope
// `imports-write-sub`. Logs: ids and counts only.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  ImportIdParamsSchema,
  ImportPatchSchema,
  type ImportPatch,
  type ImportView,
} from '@truffe-pet-health/shared/api/imports';
import { RECORD_TYPE_TARGETS } from '@truffe-pet-health/shared/imports/mapping';
import { keys, MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { ResourceReadOnlyError, ServiceUnavailableError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { validationFailed, type ValidationIssue } from '../../platform/middleware/validate.ts';
import { loadOwnedPet } from '../../platform/ownership.ts';
import { logger } from '../../platform/logger.ts';
import { findDuplicate } from '../aggregate/duplicates.ts';
import type { DuplicateCandidate, Proposal } from '../aggregate/types.ts';
import { IMPORT_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import {
  getProposal,
  patchImportMeta,
  queryProposals,
  updateProposal,
  type ChildUpdateResult,
} from '../repository.ts';
import { importsNow, loadImportDetail, unavailableResponse } from './common.ts';
import { buildImportView, importConflict, loadViewExtras } from './view.ts';
import { readOwnerContext } from '../../platform/owner-context.ts';

type Assignment = { kind: 'pet'; petId: string } | { kind: 'new_pet' };
type Group = Record<string, unknown>;

/** Stored statuses in which groups, resolutions and `keepOriginals` can change. */
export const PATCHABLE_STATUSES = ['ready_for_review', 'partially_completed'] as const;

/** 409 `RESOURCE_READ_ONLY` for a status that refuses review writes. */
export const readOnlyReasonOf = (status: unknown): string =>
  status === 'confirming'
    ? 'import_confirming'
    : status === 'confirmed'
      ? 'import_confirmed'
      : 'import_not_ready';

const MAX_QUERY_PAGES = 5;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

const assignmentOf = (group: Group): Assignment | undefined => {
  const a = rec(group.assignment);
  if (a?.kind === 'pet' && typeof a.petId === 'string') return { kind: 'pet', petId: a.petId };
  if (a?.kind === 'new_pet') return { kind: 'new_pet' };
  return undefined;
};

const sameAssignment = (a: Assignment | undefined, b: Assignment | undefined): boolean =>
  a?.kind === b?.kind && (a?.kind !== 'pet' || (b?.kind === 'pet' && a.petId === b.petId));

/** Existing records of a pet for the duplicate check (LSI2 `REC#`, strongly consistent, bounded). */
async function loadCandidates(petId: string): Promise<DuplicateCandidate[]> {
  const out: DuplicateCandidate[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const res = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI2,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ProjectionExpression: '#recordId, #category, #date, #product, #batch',
        ExpressionAttributeNames: {
          '#pk': 'PK',
          '#sk': 'LSI2SK',
          '#recordId': 'recordId',
          '#category': 'category',
          '#date': 'date',
          '#product': 'product',
          '#batch': 'batch',
        },
        ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ':prefix': 'REC#' },
        ConsistentRead: true,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of res.Items ?? []) {
      const candidate: DuplicateCandidate = {
        recordId: String(item.recordId),
        category: String(item.category),
        date: String(item.date),
      };
      if (typeof item.product === 'string') candidate.product = item.product;
      if (typeof item.batch === 'string') candidate.batch = item.batch;
      out.push(candidate);
    }
    startKey = res.LastEvaluatedKey;
    if (startKey === undefined) return out;
  }
  throw new ServiceUnavailableError();
}

/** The fields of a stored proposal with the user's edits applied (a duplicate is judged on what will be saved). */
const effectiveFields = (item: PlainItem): Proposal['fields'] => {
  const fields = { ...(rec(item.fields) ?? {}) } as Proposal['fields'];
  const edited = rec(item.edited) ?? {};
  for (const [name, value] of Object.entries(edited)) {
    if (typeof value !== 'string') continue;
    const base = fields[name];
    fields[name] = { sources: [], requiresAck: false, ...base, status: 'found', value };
  }
  return fields;
};

/**
 * Re-runs the duplicate check of one group's proposals against the records of its (new) effective pet, and writes the
 * ones whose `duplicateOf` changed. A decided proposal whose duplicate changed returns to `undecided` (the user sees it
 * again). One re-read on a version conflict.
 */
async function refreshGroupDuplicates(
  importId: string,
  proposals: readonly PlainItem[],
  candidates: readonly DuplicateCandidate[],
): Promise<number> {
  let changed = 0;
  for (const original of proposals) {
    let item: PlainItem | undefined = original;
    for (let attempt = 0; attempt < 2 && item !== undefined; attempt += 1) {
      const recordType = String(item.recordType) as Proposal['recordType'];
      if (RECORD_TYPE_TARGETS[recordType]?.target !== 'record') break;
      const dup = findDuplicate({ recordType, fields: effectiveFields(item) }, candidates);
      const before = rec(item.duplicateOf);
      if (dup?.recordId === before?.recordId) break;
      const decided = item.decision !== 'undecided';
      const result: ChildUpdateResult = await updateProposal({
        importId,
        sk: String(item.SK),
        expectedVersion: Number(item.version),
        requireDecision: String(item.decision),
        set: {
          ...(dup !== undefined && { duplicateOf: dup, duplicateAction: 'skip' }),
          ...(decided && { decision: 'undecided' }),
        },
        remove: [
          ...(dup === undefined ? ['duplicateOf', 'duplicateAction'] : []),
          ...(decided ? ['decidedAt'] : []),
        ],
      });
      if (result.outcome === 'updated') {
        changed += 1;
        break;
      }
      if (result.outcome === 'not_found') break;
      item = await getProposal(importId, String(item.SK));
    }
  }
  return changed;
}

export interface PatchImportInput {
  sub: string;
  importId: string;
  expectedVersion: number;
  patch: ImportPatch;
  correlationId?: string | undefined;
}

export async function patchImport(input: PatchImportInput): Promise<ImportView> {
  const { sub, importId, patch } = input;
  const now = importsNow();
  const detail = await loadImportDetail(sub, importId, now);
  const meta = detail.meta;
  if (!(PATCHABLE_STATUSES as readonly unknown[]).includes(meta.status)) {
    throw new ResourceReadOnlyError({ details: { reason: readOnlyReasonOf(meta.status) } });
  }
  if (Number(meta.version) !== input.expectedVersion)
    throw await importConflict(sub, importId, now);

  const issues: ValidationIssue[] = [];
  const groups: Group[] = (Array.isArray(meta.groups) ? meta.groups : []).map((g) => ({
    ...(rec(g) ?? {}),
  }));
  const target = rec(meta.target);
  const reassigned: { index: number; before: Assignment | undefined; after: Assignment }[] = [];

  for (const [i, change] of (patch.groups ?? []).entries()) {
    const index = groups.findIndex((g) => g.groupId === change.groupId);
    const group = groups[index];
    if (group === undefined) {
      issues.push({ path: ['body', 'groups', i, 'groupId'], code: 'unknown_group' });
      continue;
    }
    const before = assignmentOf(group);
    let after: Assignment | undefined = change.assignment;
    if (change.resolution !== undefined) {
      const mismatch = rec(group.mismatch);
      if (mismatch === undefined) {
        issues.push({ path: ['body', 'groups', i, 'resolution'], code: 'no_mismatch' });
        continue;
      }
      group.mismatch = { ...mismatch, resolution: change.resolution };
      if (after === undefined) {
        if (change.resolution === 'new_pet') after = { kind: 'new_pet' };
        else if (change.resolution === 'confirm_correction') {
          if (target?.kind === 'pet' && typeof target.petId === 'string') {
            after = { kind: 'pet', petId: target.petId };
          }
        } else {
          const other = str(mismatch.otherPetId) ?? str(group.matchedPetId);
          if (other === undefined) {
            issues.push({ path: ['body', 'groups', i, 'resolution'], code: 'no_other_pet' });
            continue;
          }
          after = { kind: 'pet', petId: other };
        }
      }
    }
    if (after !== undefined) {
      group.assignment = after;
      group.assignedBy = 'owner'; // CR-007-22: owner work for the retry rule, even when it equals the automatic choice
      if (!sameAssignment(before, after)) reassigned.push({ index, before, after });
    }
  }
  if (issues.length > 0) throw validationFailed(issues);

  // Every assigned pet is owned and active (404 / 409 `pet_not_active`), uncached.
  const petIds = new Set(
    reassigned.flatMap((r) => (r.after.kind === 'pet' ? [r.after.petId] : [])),
  );
  await Promise.all(
    [...petIds].map((petId) => loadOwnedPet(sub, petId, { requireActive: true, consistent: true })),
  );

  // Duplicates of the reassigned groups, before the META write (a repeated PATCH converges).
  let refreshed = 0;
  if (reassigned.length > 0) {
    const proposals = await queryProposals(importId);
    const candidatesByPet = new Map<string, DuplicateCandidate[]>();
    for (const r of reassigned) {
      const group = groups[r.index]!;
      // CR-007-24: a written proposal's decision is final
      const own = proposals.filter(
        (p) => p.groupId === group.groupId && p.confirmState === undefined,
      );
      if (own.length === 0) continue;
      let candidates: DuplicateCandidate[] = [];
      if (r.after.kind === 'pet') {
        const known = candidatesByPet.get(r.after.petId);
        candidates = known ?? (await loadCandidates(r.after.petId));
        candidatesByPet.set(r.after.petId, candidates);
      }
      refreshed += await refreshGroupDuplicates(importId, own, candidates);
    }
  }

  const set: Record<string, unknown> = {};
  if (patch.groups !== undefined) set.groups = groups;
  if (patch.keepOriginals !== undefined) set.keepOriginals = patch.keepOriginals;
  const result = await patchImportMeta({
    sub,
    importId,
    expectedVersion: input.expectedVersion,
    statuses: PATCHABLE_STATUSES,
    set,
    now,
  });
  if (result.outcome === 'not_found') throw await importConflict(sub, importId, now);
  if (result.outcome === 'conflict') {
    if (!(PATCHABLE_STATUSES as readonly unknown[]).includes(result.current.status)) {
      throw new ResourceReadOnlyError({
        details: { reason: readOnlyReasonOf(result.current.status) },
      });
    }
    throw await importConflict(sub, importId, now);
  }
  logger.info('import patched', {
    event: 'ImportPatched',
    correlationId: input.correlationId,
    importId,
    groupsChanged: reassigned.length,
    proposalsRefreshed: refreshed,
  });
  const [owner, extras] = await Promise.all([readOwnerContext(sub), loadViewExtras(result.item)]);
  return buildImportView({
    meta: result.item,
    files: detail.files,
    now,
    timeZone: owner.timeZone,
    extras,
  });
}

interface ImportPath {
  importId: string;
}

export const patchOneImport = route<ImportPath, undefined, ImportPatch>(
  {
    schemas: { path: ImportIdParamsSchema, body: ImportPatchSchema },
    rateLimit: [IMPORT_WRITE_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    try {
      const view = await patchImport({
        sub: auth.sub,
        importId: path.importId,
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
