// Review model of 007 (CL-17, CL-19, CL-20, CL-23) [FR-136] [FR-138] [FR-139] [FR-140]: the wire view of a stored proposal,
// the summary counts of the review, the group gaps that block a confirmation, and the validation context (owner date,
// species of the pet each group goes to). Shared by the review, proposal, accept-remaining and confirm routes.
import type {
  ImportReview,
  ProposalField,
  ProposalView,
  ReviewPage,
} from '@truffe-pet-health/shared/api/imports';
import { isAcknowledged } from '@truffe-pet-health/shared/imports/flags';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import type { Species } from '@truffe-pet-health/shared/pets/species';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { readOwnerContext } from '../platform/owner-context.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import type { ValidationIssue } from '../platform/middleware/validate.ts';
import {
  acknowledgedOf,
  editedOf,
  fieldCatalogue,
  flaggedFields,
  kindOf,
  petValuesOf,
  validateProposal,
  type ValidationContext,
} from './proposal-body.ts';
import { proposalIdOf } from './repository.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

export type Decision = 'undecided' | 'accepted' | 'rejected';
export const decisionOf = (p: PlainItem): Decision =>
  p.decision === 'accepted' || p.decision === 'rejected' ? p.decision : 'undecided';

export const groupsOf = (meta: PlainItem): Record<string, unknown>[] =>
  (Array.isArray(meta.groups) ? meta.groups : []).map((g) => rec(g) ?? {});

export const groupOf = (meta: PlainItem, groupId: unknown): Record<string, unknown> | undefined =>
  groupsOf(meta).find((g) => g.groupId === groupId);

/** `assignment` of a group: a pet, a new pet, or none. */
export const assignmentOf = (
  group: Record<string, unknown> | undefined,
): { kind: 'pet'; petId: string } | { kind: 'new_pet' } | undefined => {
  const a = rec(group?.assignment);
  if (a?.kind === 'pet' && str(a.petId) !== undefined)
    return { kind: 'pet', petId: String(a.petId) };
  if (a?.kind === 'new_pet') return { kind: 'new_pet' };
  return undefined;
};

/** The chosen contact of a proposal's vet match (CL-22): the explicit choice, `null` meaning none. */
export function vetContactIdOf(p: PlainItem): string | undefined {
  const vm = rec(p.vetMatch);
  if (vm === undefined) return undefined;
  const chosen = vm.chosenContactId;
  if (typeof chosen === 'string' && chosen !== '') return chosen;
  return undefined;
}

// ---------------------------------------------------------------------------
// Group gaps (CL-14, CL-15, CL-23)
// ---------------------------------------------------------------------------

export interface GroupGaps {
  /** Groups with an accepted proposal and no pet assignment. */
  unassignedGroups: string[];
  /** Groups with an accepted proposal and a chip mismatch that is not resolved. */
  unresolvedMismatches: string[];
}

export function groupGaps(meta: PlainItem, proposals: readonly PlainItem[]): GroupGaps {
  const accepted = new Set(
    proposals.filter((p) => decisionOf(p) === 'accepted').map((p) => String(p.groupId)),
  );
  const unassignedGroups: string[] = [];
  const unresolvedMismatches: string[] = [];
  for (const g of groupsOf(meta)) {
    if (!accepted.has(String(g.groupId))) continue;
    const mismatch = rec(g.mismatch);
    if (mismatch !== undefined && str(mismatch.resolution) === undefined)
      unresolvedMismatches.push(String(g.groupId));
    else if (assignmentOf(g) === undefined) unassignedGroups.push(String(g.groupId));
  }
  return { unassignedGroups, unresolvedMismatches };
}

// ---------------------------------------------------------------------------
// Validation context
// ---------------------------------------------------------------------------

/** The pet a group's records go to before the confirm creates anything (R-14 order, without a created pet). */
export const groupPetId = (
  meta: PlainItem,
  group: Record<string, unknown> | undefined,
): string | undefined => {
  const assigned = assignmentOf(group);
  if (assigned?.kind === 'pet') return assigned.petId;
  if (assigned?.kind === 'new_pet') return undefined;
  const matched = str(group?.matchedPetId);
  if (matched !== undefined) return matched;
  const target = rec(meta.target);
  return target?.kind === 'pet' ? str(target.petId) : undefined;
};

export interface ValidationEnv {
  today: string;
  timeZone: string;
  /** Validation context of a proposal (species of its group's pet, new-pet rule). */
  contextOf: (p: PlainItem) => ValidationContext;
}

/** Reads what the validation needs once per request: the owner's date and the species of every group's pet. */
export async function buildValidationEnv(
  sub: string,
  meta: PlainItem,
  proposals: readonly PlainItem[],
  now: Date,
): Promise<ValidationEnv> {
  const owner = await readOwnerContext(sub);
  const today = todayInZone(owner.timeZone, now);
  const species = new Map<string, Species | undefined>();
  const newPet = new Set<string>();
  const petSpecies = new Map<string, Species | undefined>();
  for (const g of groupsOf(meta)) {
    const groupId = String(g.groupId);
    if (assignmentOf(g)?.kind === 'new_pet') {
      newPet.add(groupId);
      const ident = proposals.find((p) => p.groupId === groupId && kindOf(p) === 'identification');
      species.set(groupId, ident === undefined ? undefined : petValuesOf(ident).species);
      continue;
    }
    const petId = groupPetId(meta, g);
    if (petId === undefined) continue;
    if (!petSpecies.has(petId)) {
      try {
        const pet = await loadOwnedPet(sub, petId, { consistent: true });
        petSpecies.set(petId, str(pet.species) as Species | undefined);
      } catch {
        petSpecies.set(petId, undefined);
      }
    }
    species.set(groupId, petSpecies.get(petId));
  }
  return {
    today,
    timeZone: owner.timeZone,
    contextOf: (p) => ({
      today,
      timeZone: owner.timeZone,
      species: species.get(String(p.groupId)),
      newPet: newPet.has(String(p.groupId)),
    }),
  };
}

/** Validation issues of a proposal in its group's context. */
export const issuesOf = (p: PlainItem, env: ValidationEnv): ValidationIssue[] =>
  validateProposal(p, env.contextOf(p), vetContactIdOf(p));

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** The `ProposalView` of a stored proposal. `issues` are the validation issues (computed, never stored). */
export function toProposalView(p: PlainItem, issues: readonly ValidationIssue[]): ProposalView {
  const kind = kindOf(p);
  const stored = rec(p.fields) ?? {};
  const edited = editedOf(p);
  const acknowledged = acknowledgedOf(p);
  const flagged = new Set(flaggedFields(p));
  const names = new Set<string>([...Object.keys(stored), ...flagged]);
  for (const name of Object.keys(edited)) if (fieldCatalogue(kind).includes(name)) names.add(name);

  const fields: Record<string, ProposalField> = {};
  for (const name of names) {
    const f = rec(stored[name]);
    const isEdited = Object.hasOwn(edited, name);
    const editedValue =
      isEdited && typeof edited[name] === 'string' && String(edited[name]).trim() !== ''
        ? String(edited[name])
        : undefined;
    const sources = Array.isArray(f?.sources)
      ? (f.sources as ProposalField['sources']).slice(0, 10)
      : [];
    const field: Record<string, unknown> = {
      status: isEdited
        ? editedValue === undefined
          ? 'not_found'
          : 'found'
        : (f?.status ?? 'not_found'),
      sources,
      requiresAck: flagged.has(name),
      acknowledged: isAcknowledged(name, acknowledged, edited),
      edited: isEdited,
    };
    const value = isEdited ? editedValue : f?.status === 'found' ? str(f.value) : undefined;
    if (value !== undefined) field.value = value;
    if (!isEdited && f?.confidence !== undefined) field.confidence = f.confidence;
    fields[name] = field as unknown as ProposalField;
  }

  const view: Record<string, unknown> = {
    proposalId: proposalIdOf(p),
    groupId: String(p.groupId),
    recordType: kind,
    fields,
    decision: decisionOf(p),
    version: Number(p.version),
  };
  if (issues.length > 0) view.validationIssues = issues.slice(0, 20);
  const dup = rec(p.duplicateOf);
  if (dup !== undefined) {
    view.duplicateOf = { recordId: dup.recordId, date: dup.date };
    view.duplicateAction = str(p.duplicateAction) ?? 'skip';
  }
  const vm = rec(p.vetMatch);
  if (vm !== undefined) {
    const out: Record<string, unknown> = { kind: vm.kind };
    if (Array.isArray(vm.contactIds) && vm.contactIds.length > 0)
      out.contactIds = (vm.contactIds as unknown[]).slice(0, 5);
    if (vm.chosenContactId !== undefined) out.chosenContactId = vm.chosenContactId;
    if (typeof vm.createContact === 'boolean') out.createContact = vm.createContact;
    view.vetMatch = out;
  }
  view.canAccept =
    decisionOf(p) === 'undecided' &&
    issues.length === 0 &&
    [...flagged].every((n) => isAcknowledged(n, acknowledged, edited));
  const result: Record<string, unknown> = {};
  for (const key of [
    'createdRecordId',
    'mergedInto',
    'createdPetId',
    'createdContactId',
    'skippedReason',
  ] as const) {
    if (str(p[key]) !== undefined) result[key] = p[key];
  }
  if (Object.keys(result).length > 0) view.result = result;
  return view as unknown as ProposalView;
}

/** `ReviewPage[]` of the stored `PAGE#` checkpoints; sizes come from the `FILE#` items. */
export function toReviewPages(
  pages: readonly PlainItem[],
  files: readonly PlainItem[],
): ReviewPage[] {
  const sizes = new Map<string, unknown>(
    files.map((f) => [String(f.SK).replace(/^FILE#/, ''), f.pageSizes]),
  );
  return pages
    .map((p): ReviewPage => {
      const page = Number(p.page);
      const size = (
        Array.isArray(sizes.get(String(p.fileId))) ? (sizes.get(String(p.fileId)) as unknown[]) : []
      )[page - 1];
      const out: Record<string, unknown> = {
        fileId: String(p.fileId),
        page,
        docType: str(p.docType) ?? 'other_or_unreadable',
      };
      if (str(p.section) !== undefined) out.section = p.section;
      if (Array.isArray(size) && typeof size[0] === 'number' && typeof size[1] === 'number') {
        out.width = size[0];
        out.height = size[1];
      }
      if (p.outcome === 'done' || p.outcome === 'failed') out.outcome = p.outcome;
      if (str(p.failReason) !== undefined) out.failReason = p.failReason;
      if (p.ownerSectionIgnored === true) out.ownerSectionIgnored = true;
      return out as unknown as ReviewPage;
    })
    .sort((a, b) => a.fileId.localeCompare(b.fileId) || a.page - b.page);
}

/** Summary counts of the review (CL-19). */
export function summaryOf(
  meta: PlainItem,
  proposals: readonly PlainItem[],
  issuesByProposal: ReadonlyMap<string, readonly ValidationIssue[]>,
): ImportReview['summary'] {
  const undecided = proposals.filter((p) => decisionOf(p) === 'undecided');
  let unacknowledgedFlags = 0;
  let acceptable = true;
  for (const p of undecided) {
    const flags = flaggedFields(p).filter(
      (n) => !isAcknowledged(n, acknowledgedOf(p), editedOf(p)),
    );
    unacknowledgedFlags += flags.length;
    if (flags.length > 0 || (issuesByProposal.get(proposalIdOf(p))?.length ?? 0) > 0)
      acceptable = false;
  }
  const gaps = groupGaps(meta, proposals);
  const acceptedInvalid = proposals.some(
    (p) => decisionOf(p) === 'accepted' && (issuesByProposal.get(proposalIdOf(p))?.length ?? 0) > 0,
  );
  return {
    undecided: undecided.length,
    unacknowledgedFlags,
    canAcceptAllRemaining: undecided.length > 0 && acceptable,
    canConfirm:
      undecided.length === 0 &&
      gaps.unassignedGroups.length === 0 &&
      gaps.unresolvedMismatches.length === 0 &&
      !acceptedInvalid,
  };
}
