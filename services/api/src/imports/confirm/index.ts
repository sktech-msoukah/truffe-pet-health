// Confirmation of an import (007 CL-23, CL-27, D12; data-model 007 section 4.1 step 11) [US-047] [FR-137] [FR-142] [FR-143]
// [FR-214] [NFR-034]. One request does about 7 s of work and answers 202 `confirming` (the client posts again until 200).
//   1. Preflight (first call only): every proposal decided, every group assigned, every mismatch resolved, the manual-entry
//      validation again (CL-20), the new pets fit the active-pets limit, the kept originals fit the storage quota.
//      Nothing is written before it passes. `keepOriginals` of the request overrides the stored value, then
//      META `ready_for_review | partially_completed -> confirming` (a call on `confirming` resumes).
//   2. Fixed order (CL-23): new pets, identification and passport updates, records (a vet contact is created just before
//      its record, so the record carries its `vetContactId`), merges. Each unit claims its proposal (`confirmState =
//      writing`, `version` bump: a late autosave fails its own condition), writes the target through the 003/005/006
//      services with a deterministic key, then stores the result on the proposal (`createdRecordId`, `mergedInto`,
//      `createdPetId`, `createdContactId`, `skippedReason`) with `confirmState = done`. Done proposals are skipped on a resume.
//   3. `deriveReminderProposals` (T020, RPROP#) from the saved records, then META `confirmed` + the `FILE#` expiry, then the
//      asynchronous originals job (doc-processor). A second call on a `confirmed` import answers 200 with the same counts.
// Logs: ids, statuses and counts only (CL-32).
import type { ConfirmRequest, ConfirmResult } from '@truffe-pet-health/shared/api/imports';
import { getStorageUsage } from '../../documents/usage.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { loadOwnedPet } from '../../platform/ownership.ts';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
  ValidationError,
} from '../../platform/errors.ts';
import { logger } from '../../platform/logger.ts';
import { validationFailed, type ValidationIssue } from '../../platform/middleware/validate.ts';
import { kindOf } from '../proposal-body.ts';
import { deriveReminderProposals } from '../reminder-proposals.ts';
import {
  abortConfirm,
  claimProposalForConfirm,
  completeProposalForConfirm,
  finishConfirm,
  getProposal,
  patchImportMeta,
  proposalIdOf,
  queryProposals,
  queryReminderProposals,
  setConfirmProgress,
  startConfirm,
} from '../repository.ts';
import {
  assignmentOf,
  buildValidationEnv,
  decisionOf,
  groupGaps,
  groupOf,
  groupPetId,
  groupsOf,
  issuesOf,
} from '../review-model.ts';
import { importsNow, loadImportDetail } from '../routes/common.ts';
import { PATCHABLE_STATUSES } from '../routes/patch.ts';
import { importConflict } from '../routes/view.ts';
import { resolveVetContact } from './contacts.ts';
import { mergeProposalInto } from './merge.ts';
import { invokeOriginalsJob, recordOrigin } from './origin.ts';
import {
  applyIdentification,
  applyPassport,
  assertPetCapacity,
  createPetFromProposal,
} from './pets.ts';
import { saveProposalRecord } from './records.ts';

/** Work budget of one request (CL-23). */
export const CONFIRM_BUDGET_MS = 7_000;

let budgetOverride: number | undefined;
/** Test hook: the work budget in ms (`undefined` restores the default). One unit of work is always done per request. */
export const setConfirmBudgetMs = (ms?: number): void => {
  budgetOverride = ms;
};

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

type UnitKind = 'pet' | 'identification' | 'passport' | 'record' | 'merge' | 'skip';
interface Unit {
  kind: UnitKind;
  proposal: PlainItem;
}

const bySk = (a: PlainItem, b: PlainItem): number => String(a.SK).localeCompare(String(b.SK));

/** The ordered work of a confirmation: pets, identification and passport, records, merges (CL-23). */
export function planUnits(meta: PlainItem, proposals: readonly PlainItem[]): Unit[] {
  const accepted = proposals.filter((p) => decisionOf(p) === 'accepted').sort(bySk);
  const pets: Unit[] = [];
  const profile: Unit[] = [];
  const records: Unit[] = [];
  const merges: Unit[] = [];
  for (const p of accepted) {
    const kind = kindOf(p);
    if (kind === 'identification') {
      const newPet = assignmentOf(groupOf(meta, p.groupId))?.kind === 'new_pet';
      (newPet ? pets : profile).push({ kind: newPet ? 'pet' : 'identification', proposal: p });
    } else if (kind === 'passport') {
      profile.push({ kind: 'passport', proposal: p });
    } else if (rec(p.duplicateOf) !== undefined && (str(p.duplicateAction) ?? 'skip') === 'skip') {
      records.push({ kind: 'skip', proposal: p });
    } else if (rec(p.duplicateOf) !== undefined && p.duplicateAction === 'merge') {
      merges.push({ kind: 'merge', proposal: p });
    } else {
      records.push({ kind: 'record', proposal: p });
    }
  }
  return [...pets, ...profile, ...records, ...merges];
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

/**
 * SC-007-02 [CL-33]: every existing pet a group with accepted proposals writes to must still be owned and `active`.
 * An archived pet answers 409 `pet_not_active`, a deleted or missing one too (the owner reassigns the group), before
 * anything is written and while the import is still `ready_for_review`.
 */
async function assertPetsUsable(
  sub: string,
  meta: PlainItem,
  accepted: readonly PlainItem[],
): Promise<void> {
  const checked = new Set<string>();
  for (const g of groupsOf(meta)) {
    const groupId = String(g.groupId);
    if (!accepted.some((p) => p.groupId === groupId)) continue;
    const petId = groupPetId(meta, g);
    if (petId === undefined || checked.has(petId)) continue;
    checked.add(petId);
    try {
      await loadOwnedPet(sub, petId, { consistent: true, requireActive: true });
    } catch (err) {
      if (err instanceof NotFoundError) throw petUnavailable(groupId);
      if (err instanceof ResourceReadOnlyError) throw petUnavailable(groupId);
      throw err;
    }
  }
}

const petUnavailable = (groupId: string): ResourceReadOnlyError =>
  new ResourceReadOnlyError({ details: { reason: 'pet_not_active', groupId } });

async function preflight(input: {
  sub: string;
  meta: PlainItem;
  files: readonly PlainItem[];
  proposals: readonly PlainItem[];
  keepOriginals: boolean;
  now: Date;
}): Promise<void> {
  const { sub, meta, proposals } = input;
  const undecided = proposals.filter((p) => decisionOf(p) === 'undecided').length;
  const gaps = groupGaps(meta, proposals);
  if (undecided > 0 || gaps.unassignedGroups.length > 0 || gaps.unresolvedMismatches.length > 0) {
    throw new ResourceReadOnlyError({
      details: {
        reason: 'review_incomplete',
        undecided,
        unassignedGroups: gaps.unassignedGroups,
        unresolvedMismatches: gaps.unresolvedMismatches,
      },
    });
  }
  const accepted = proposals.filter((p) => decisionOf(p) === 'accepted');
  const issues: ValidationIssue[] = [];
  const env = await buildValidationEnv(sub, meta, proposals, input.now);
  for (const p of accepted) {
    for (const issue of issuesOf(p, env)) {
      issues.push({ path: ['proposals', proposalIdOf(p), ...issue.path], code: issue.code });
    }
  }
  let newPets = 0;
  for (const g of groupsOf(meta)) {
    const groupId = String(g.groupId);
    if (!accepted.some((p) => p.groupId === groupId)) continue;
    const needsIdentification =
      assignmentOf(g)?.kind === 'new_pet' || rec(g.mismatch)?.resolution === 'confirm_correction';
    const hasIdentification = accepted.some(
      (p) => p.groupId === groupId && kindOf(p) === 'identification',
    );
    if (needsIdentification && !hasIdentification) {
      issues.push({ path: ['groups', groupId], code: 'identification_required' });
    }
    // R-33: a pet this import already created (an aborted confirm that is run again) is not counted twice
    const alreadyCreated = proposals.some(
      (p) => p.groupId === groupId && typeof p.createdPetId === 'string',
    );
    if (assignmentOf(g)?.kind === 'new_pet' && hasIdentification && !alreadyCreated) newPets += 1;
  }
  if (issues.length > 0) throw validationFailed(issues);
  await assertPetsUsable(sub, meta, accepted);
  await assertPetCapacity(sub, newPets);

  if (input.keepOriginals) {
    const uploaded = input.files.filter((f) => f.source !== 'vault' && f.status === 'done');
    const requestedBytes = uploaded.reduce(
      (sum, f) => sum + Number(f.sizeBytes ?? f.declaredSize ?? 0),
      0,
    );
    if (requestedBytes > 0) {
      const usage = await getStorageUsage(sub);
      if (usage.usedBytes + requestedBytes > usage.quotaBytes) {
        throw new LimitReachedError({
          details: {
            limit: 'storage_quota',
            usedBytes: usage.usedBytes,
            quotaBytes: usage.quotaBytes,
            requestedBytes,
          },
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

interface RunContext {
  sub: string;
  importId: string;
  meta: PlainItem;
  files: readonly PlainItem[];
  keepOriginals: boolean;
  now: Date;
  correlationId?: string | undefined;
  /** Pet created for a `new_pet` group, by group id (also read from the proposals of a resumed confirm). */
  createdPets: Map<string, string>;
}

/** R-14: the group's assignment, else the pet created for the group, else the matched pet, else the import target. */
function petIdOf(ctx: RunContext, groupId: string): string {
  const group = groupOf(ctx.meta, groupId);
  const assigned = assignmentOf(group);
  if (assigned?.kind === 'pet') return assigned.petId;
  const created = ctx.createdPets.get(groupId);
  if (created !== undefined) return created;
  if (assigned?.kind === 'new_pet')
    throw new ConflictError({ details: { reason: 'pet_not_created' } });
  const matched = str(group?.matchedPetId);
  if (matched !== undefined) return matched;
  const target = rec(ctx.meta.target);
  if (target?.kind === 'pet' && str(target.petId) !== undefined) return String(target.petId);
  throw new NotFoundError();
}

/** Claims a proposal for writing; undefined when there is nothing to do (done, or no longer accepted). */
async function claim(importId: string, first: PlainItem): Promise<PlainItem | undefined> {
  let p = first;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (p.confirmState === 'done') return undefined;
    if (p.confirmState === 'writing') return p;
    const claimed = await claimProposalForConfirm({
      importId,
      sk: String(p.SK),
      version: Number(p.version),
      decision: decisionOf(p),
    });
    if (claimed.outcome === 'claimed') return claimed.item;
    const current = claimed.current ?? (await getProposal(importId, String(p.SK)));
    if (current === undefined || decisionOf(current) !== 'accepted') return undefined;
    p = current;
  }
  throw new ConflictError({ details: { reason: 'proposal_busy' } });
}

async function writeUnit(
  ctx: RunContext,
  kind: UnitKind,
  p: PlainItem,
): Promise<Record<string, unknown>> {
  const groupId = String(p.groupId);
  switch (kind) {
    case 'pet': {
      const petId = await createPetFromProposal({
        sub: ctx.sub,
        importId: ctx.importId,
        groupId,
        proposal: p,
        now: ctx.now,
      });
      ctx.createdPets.set(groupId, petId);
      return { createdPetId: petId };
    }
    case 'identification': {
      const correction =
        rec(groupOf(ctx.meta, groupId)?.mismatch)?.resolution === 'confirm_correction';
      await applyIdentification({
        sub: ctx.sub,
        petId: petIdOf(ctx, groupId),
        proposal: p,
        correction,
        now: ctx.now,
      });
      return {};
    }
    case 'passport':
      await applyPassport({
        sub: ctx.sub,
        petId: petIdOf(ctx, groupId),
        proposal: p,
        now: ctx.now,
      });
      return {};
    case 'skip':
      return { skippedReason: 'duplicate_skipped' };
    case 'merge':
    case 'record': {
      const petId = petIdOf(ctx, groupId);
      const contact = await resolveVetContact({
        sub: ctx.sub,
        importId: ctx.importId,
        proposal: p,
        now: ctx.now,
        correlationId: ctx.correlationId,
      });
      const common = {
        ...(contact.createdContactId === undefined
          ? {}
          : { createdContactId: contact.createdContactId }),
        ...(contact.skipped === true ? { skippedReason: 'contacts_limit' } : {}),
      };
      if (kind === 'merge') {
        const duplicate = rec(p.duplicateOf);
        const merged = await mergeProposalInto({
          sub: ctx.sub,
          petId,
          recordId: String(duplicate?.recordId),
          proposal: p,
          vetContactId: contact.vetContactId,
          now: ctx.now,
          correlationId: ctx.correlationId,
        });
        if (merged !== undefined) return { mergedInto: merged, ...common };
      }
      const createdRecordId = await saveProposalRecord({
        sub: ctx.sub,
        importId: ctx.importId,
        petId,
        proposal: p,
        vetContactId: contact.vetContactId,
        origin: recordOrigin({
          sub: ctx.sub,
          importId: ctx.importId,
          proposal: p,
          files: ctx.files,
          keepOriginals: ctx.keepOriginals,
          confirmedAt: ctx.now.toISOString(),
        }),
        now: ctx.now,
        correlationId: ctx.correlationId,
      });
      return { createdRecordId, ...common };
    }
  }
}

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

function resultOf(
  meta: PlainItem,
  files: readonly PlainItem[],
  proposals: readonly PlainItem[],
  reminderProposals: number,
): ConfirmResult {
  const distinct = (key: string): string[] => [
    ...new Set(proposals.map((p) => str(p[key])).filter((v): v is string => v !== undefined)),
  ];
  const uploaded = files.some((f) => f.source !== 'vault' && f.status === 'done');
  return {
    status: 'confirmed',
    createdRecords: proposals.filter((p) => str(p.createdRecordId) !== undefined).length,
    mergedRecords: proposals.filter((p) => str(p.mergedInto) !== undefined).length,
    skippedDuplicates: proposals.filter((p) => p.skippedReason === 'duplicate_skipped').length,
    createdPetIds: distinct('createdPetId'),
    createdContacts: distinct('createdContactId').length,
    skippedContacts: proposals.filter((p) => p.skippedReason === 'contacts_limit').length,
    reminderProposals,
    originals: !uploaded ? 'none' : meta.keepOriginals === false ? 'deleted' : 'kept',
  };
}

export interface ConfirmInput {
  sub: string;
  importId: string;
  request: ConfirmRequest;
  correlationId?: string | undefined;
}

export interface ConfirmOutcome {
  status: 200 | 202;
  body: ConfirmResult;
}

/** Starts the originals job; a failure is logged (ids only) and never fails the confirmation (a replay retries it). */
async function tryInvokeOriginals(
  sub: string,
  importId: string,
  correlationId: string | undefined,
): Promise<void> {
  try {
    await invokeOriginalsJob({ kind: 'import-originals', sub, importId });
  } catch (err) {
    logger.warn('import originals invoke failed', {
      event: 'ImportOriginalsInvokeFailed',
      correlationId,
      importId,
      errorName: err instanceof Error ? err.name : 'unknown',
    });
  }
}

export async function confirmImport(input: ConfirmInput): Promise<ConfirmOutcome> {
  const startedAt = Date.now();
  const budget = budgetOverride ?? CONFIRM_BUDGET_MS;
  const { sub, importId } = input;
  const now = importsNow();
  const detail = await loadImportDetail(sub, importId, now);
  let meta = detail.meta;

  if (meta.status === 'confirmed') {
    const [proposals, reminders] = await Promise.all([
      queryProposals(importId, { now }),
      queryReminderProposals(importId, { now }),
    ]);
    // PB-007-01: a first invoke that failed leaves originalsJob pending; a replay invokes again (import-originals is idempotent, R-13).
    // CR-007-02: also when the marker is absent (a confirmed import written before the marker became atomic).
    const job = rec(meta.originalsJob);
    if (job === undefined || job.status === 'pending') {
      await tryInvokeOriginals(sub, importId, input.correlationId);
    }
    return { status: 200, body: resultOf(meta, detail.files, proposals, reminders.length) };
  }
  if (
    meta.status !== 'confirming' &&
    !(PATCHABLE_STATUSES as readonly unknown[]).includes(meta.status)
  ) {
    throw new ResourceReadOnlyError({ details: { reason: 'import_not_ready' } });
  }
  const proposals = (await queryProposals(importId, { now })).sort(bySk);
  const units = planUnits(meta, proposals);

  if (meta.status !== 'confirming') {
    const wantsKeep = input.request.keepOriginals ?? meta.keepOriginals !== false;
    await preflight({ sub, meta, files: detail.files, proposals, keepOriginals: wantsKeep, now });
    let version = Number(meta.version);
    if (wantsKeep !== (meta.keepOriginals !== false)) {
      const patched = await patchImportMeta({
        sub,
        importId,
        expectedVersion: version,
        statuses: PATCHABLE_STATUSES,
        set: { keepOriginals: wantsKeep },
        now,
      });
      if (patched.outcome !== 'updated') throw await importConflict(sub, importId, now);
      meta = patched.item;
      version = Number(meta.version);
    }
    const started = await startConfirm({
      sub,
      importId,
      meta,
      expectedVersion: version,
      total: units.length,
      now,
    });
    if (started.outcome === 'not_found') throw new NotFoundError();
    if (started.outcome === 'conflict') throw await importConflict(sub, importId, now);
  }

  const ctx: RunContext = {
    sub,
    importId,
    meta,
    files: detail.files,
    keepOriginals: meta.keepOriginals !== false,
    now,
    correlationId: input.correlationId,
    createdPets: new Map(
      proposals.flatMap((p): [string, string][] =>
        str(p.createdPetId) === undefined ? [] : [[String(p.groupId), String(p.createdPetId)]],
      ),
    ),
  };
  const total = units.length;
  let done = units.filter((u) => u.proposal.confirmState === 'done').length;
  let processed = 0;
  for (const unit of units) {
    if (unit.proposal.confirmState === 'done') continue;
    if (processed > 0 && Date.now() - startedAt >= budget) {
      await setConfirmProgress(importId, { step: unit.kind, done, total }, now);
      logger.info('import confirm continues', {
        event: 'ImportConfirmContinues',
        correlationId: input.correlationId,
        importId,
        done,
        total,
      });
      return { status: 202, body: { status: 'confirming', progress: { done, total } } };
    }
    const claimed = await claim(importId, unit.proposal);
    if (claimed !== undefined) {
      let results: Record<string, unknown>;
      try {
        results = await writeUnit(ctx, unit.kind, claimed);
      } catch (err) {
        // CR-007-06: a permanent failure (pet archived or deleted after the preflight, invalid extracted data) would repeat on
        // every resume and `confirming` has no discard: go back to `ready_for_review` so the owner can fix it and confirm again.
        if (
          err instanceof NotFoundError ||
          err instanceof ResourceReadOnlyError ||
          err instanceof ValidationError
        ) {
          // R-33: back to the status before the confirm; once a unit is written, discard and edits of written proposals are refused
          const pre = meta.status === 'confirming' ? meta.preConfirmStatus : meta.status;
          const written = (await queryProposals(importId, { now })).some(
            (p) => p.confirmState === 'done',
          );
          await abortConfirm({
            sub,
            importId,
            now,
            restoreTo: pre === 'partially_completed' ? 'partially_completed' : 'ready_for_review',
            partial: written,
          });
          logger.warn('import confirm aborted', {
            event: 'ImportConfirmAborted',
            correlationId: input.correlationId,
            importId,
            unit: unit.kind,
            errorName: err.name,
          });
          if (err instanceof NotFoundError) throw petUnavailable(String(claimed.groupId));
        }
        throw err;
      }
      await completeProposalForConfirm({ importId, sk: String(claimed.SK), results });
    }
    processed += 1;
    done += 1;
    if (done % 10 === 0) await setConfirmProgress(importId, { step: unit.kind, done, total }, now);
  }

  const reminderProposals = await deriveReminderProposals(sub, importId, now);
  const finished = await finishConfirm({
    sub,
    importId,
    fileIds: detail.files.map((f) => String(f.SK).replace(/^FILE#/, '')),
    now,
  });
  if (finished.outcome === 'confirmed') {
    await tryInvokeOriginals(sub, importId, input.correlationId);
  }
  const finalProposals = await queryProposals(importId, { now });
  const body = resultOf(meta, detail.files, finalProposals, reminderProposals);
  logger.info('import confirmed', {
    event: 'ImportConfirmed',
    correlationId: input.correlationId,
    importId,
    created: body.createdRecords,
    merged: body.mergedRecords,
    skipped: body.skippedDuplicates,
    pets: body.createdPetIds?.length ?? 0,
    reminders: reminderProposals,
  });
  return { status: 200, body };
}
