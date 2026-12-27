// Owner work on a review (R-32): what a retry of a `partially_completed` import would throw away or misplace.
// A proposal carries owner work when it was edited, acknowledged, decided, or patched at all (`version > 1` covers a
// `duplicateAction`, `useDocumentValue` or `vetMatch` choice: the aggregation writes them with `version = 1`). A group
// carries owner work when its assignment differs from the automatic one (the matched pet, else the target pet, else
// `new_pet` for a new-pet target) or when a chip mismatch was resolved.
import type { PlainItem } from '../platform/ddb-errors.ts';

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

const nonEmpty = (v: unknown): boolean =>
  Array.isArray(v) ? v.length > 0 : rec(v) !== undefined && Object.keys(rec(v) ?? {}).length > 0;

export const proposalHasOwnerWork = (p: PlainItem): boolean =>
  nonEmpty(p.edited) ||
  nonEmpty(p.acknowledged) ||
  nonEmpty(p.useDocumentValue) ||
  (p.decision !== undefined && p.decision !== 'undecided') ||
  Number(p.version ?? 1) > 1;

export function groupHasOwnerWork(meta: PlainItem, group: Record<string, unknown>): boolean {
  if (rec(group.mismatch)?.resolution !== undefined) return true;
  const assignment = rec(group.assignment);
  if (assignment === undefined) return false;
  const target = rec(meta.target);
  if (assignment.kind === 'new_pet') return target?.kind !== 'new_pet';
  const automatic =
    typeof group.matchedPetId === 'string' ? group.matchedPetId : target?.kind === 'pet' ? target.petId : undefined;
  return assignment.kind === 'pet' && assignment.petId !== automatic;
}

export function hasOwnerWork(meta: PlainItem, proposals: readonly PlainItem[]): boolean {
  const groups = Array.isArray(meta.groups) ? (meta.groups as unknown[]) : [];
  return (
    proposals.some(proposalHasOwnerWork) ||
    groups.some((g) => rec(g) !== undefined && groupHasOwnerWork(meta, rec(g)!))
  );
}
