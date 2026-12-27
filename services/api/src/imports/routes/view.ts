// Wire views of an import (OpenAPI `ImportView`, `ImportListItem`) [FR-126] [FR-132] [FR-133] [FR-134] [NFR-010].
// Pure builders over the stored `META` + `FILE#` items, plus the two small reads the view needs (proposal counts per group,
// pending reminder proposals). A stale in-flight import reads `failed: processing_timeout` without a write (D20). Stored
// `groups` carry no label: it is derived here from the group's position and identity (data-model 2.1, T002).
import type {
  ImportGroupView,
  ImportListItem,
  ImportView,
} from '@truffe-pet-health/shared/api/imports';
import { hasOwnerWork } from '../owner-work.ts';
import { ConflictError, NotFoundError } from '../../platform/errors.ts';
import { readOwnerContext } from '../../platform/owner-context.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import {
  getImportDetail,
  listProposalKeys,
  queryProposals,
  queryReminderProposals,
  type ImportDetail,
} from '../repository.ts';
import { deriveImportState, deletesOn, importActions, type ImportState } from '../status.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** Last three characters of an identification number (`...678`), never the whole number. */
const suffix3 = (v: unknown): string | undefined => {
  const s = str(v);
  return s === undefined ? undefined : s.slice(-3);
};

export interface ViewExtras {
  /** Proposal count per group id. */
  proposalCounts?: ReadonlyMap<string, number> | undefined;
  /** A proposal already has a decision (`partially_completed` can no longer be retried, CL-26). */
  hasDecision?: boolean | undefined;
  /** A reminder proposal of a confirmed import is still undecided. */
  hasPendingReminders?: boolean | undefined;
}

const isUnassignedGroup = (g: Record<string, unknown>): boolean =>
  g.groupId === 'unassigned' || g.unassigned === true || g.identity === 'unassigned';

/** `ImportGroupView[]` from the stored groups. */
export function groupViews(
  stored: unknown,
  counts: ReadonlyMap<string, number> | undefined,
): ImportGroupView[] | undefined {
  if (!Array.isArray(stored)) return undefined;
  const groups = stored.map(rec).filter((g): g is Record<string, unknown> => g !== undefined);
  const petTargets = new Map<string, number>();
  for (const g of groups) {
    const a = rec(g.assignment);
    if (a?.kind === 'pet' && typeof a.petId === 'string') {
      petTargets.set(a.petId, (petTargets.get(a.petId) ?? 0) + 1);
    }
  }
  let index = 0;
  return groups.map((g): ImportGroupView => {
    const groupId = String(g.groupId);
    const identity = rec(g.identity);
    const unassigned = isUnassignedGroup(g);
    if (!unassigned) index += 1;
    const chipSuffix = unassigned ? undefined : suffix3(identity?.number ?? g.identificationNumber);
    const name = unassigned ? undefined : str(identity?.name ?? g.name)?.slice(0, 60);
    const label = unassigned
      ? 'Unassigned pages'
      : chipSuffix !== undefined
        ? `Pet ${index} (chip …${chipSuffix})`
        : name !== undefined
          ? `Pet ${index} (${name})`
          : `Pet ${index}`;
    const view: Record<string, unknown> = {
      groupId,
      label,
      proposalCount: counts?.get(groupId) ?? 0,
    };
    if (!unassigned) {
      view.labelParams = {
        index,
        ...(chipSuffix !== undefined && { chipSuffix }),
        ...(chipSuffix === undefined && name !== undefined && { name }),
      };
    }
    const assignment = rec(g.assignment);
    if (assignment !== undefined) view.assignment = assignment;
    const matched = str(g.matchedPetId);
    if (matched !== undefined) view.matchedPetId = matched;
    const mm = rec(g.mismatch);
    if (mm !== undefined) {
      const otherPetId = str(mm.otherPetId) ?? matched;
      const resolution = str(mm.resolution);
      view.mismatch = {
        targetNumberSuffix: suffix3(mm.targetNumber ?? mm.targetNumberSuffix) ?? '',
        documentNumberSuffix: suffix3(mm.documentNumber ?? mm.documentNumberSuffix) ?? '',
        ...(otherPetId !== undefined && { otherPetId }),
        ...(resolution !== undefined && { resolution }),
      };
    }
    if (assignment?.kind === 'pet' && (petTargets.get(String(assignment.petId)) ?? 0) > 1) {
      view.sharedTargetWarning = true;
    }
    return view as unknown as ImportGroupView;
  });
}

const fileView = (file: PlainItem): Record<string, unknown> => {
  const out: Record<string, unknown> = {
    fileId: String(file.SK).replace(/^FILE#/, ''),
    index: num(file.index) ?? 0,
    source: file.source === 'vault' ? 'vault' : 'upload',
    status: file.status,
  };
  const docId = str(file.docId);
  if (docId !== undefined) out.docId = docId;
  const label = str(file.label);
  if (label !== undefined) out.label = label;
  const mime = str(file.mime) ?? str(file.declaredMime);
  if (mime !== undefined) out.mime = mime;
  const pages = num(file.pages);
  if (pages !== undefined && pages >= 1) out.pages = pages;
  const reason = str(file.reason);
  if (reason !== undefined) out.reason = reason;
  return out;
};

export interface BuildViewInput {
  meta: PlainItem;
  files: readonly PlainItem[];
  now: Date;
  timeZone: string;
  extras?: ViewExtras;
}

/** The displayed state of a stored `META` (stale in-flight imports read `failed: processing_timeout`). */
export const stateOf = (meta: PlainItem, now: Date): ImportState => deriveImportState(meta, now);

/** `ImportView` of a stored import. */
export function buildImportView(input: BuildViewInput): ImportView {
  const { meta, now } = input;
  const state = deriveImportState(meta, now);
  const extras = input.extras ?? {};
  const files = [...input.files].sort((a, b) => (num(a.index) ?? 0) - (num(b.index) ?? 0));
  const view: Record<string, unknown> = {
    importId: String(meta.PK).replace(/^IMPORT#/, ''),
    status: state.status,
    target: meta.target,
    files: files.map(fileView),
    fileCount: num(meta.fileCount) ?? files.length,
    keepOriginals: meta.keepOriginals !== false,
    createdAt: meta.createdAt,
    version: num(meta.version) ?? 1,
  };
  if (state.reason !== undefined) view.reason = state.reason;
  const pageCount = num(meta.pageCount);
  if (pageCount !== undefined) view.pageCount = pageCount;
  const groups = groupViews(meta.groups, extras.proposalCounts);
  if (groups !== undefined) view.groups = groups;
  const processor = str(meta.processor);
  if (processor !== undefined) view.processor = processor;
  for (const name of ['submittedAt', 'readyAt', 'confirmedAt'] as const) {
    const v = str(meta[name]);
    if (v !== undefined) view[name] = v;
  }
  const date = deletesOn(meta, input.timeZone);
  if (date !== undefined) view.deletesOn = date;
  const actions = importActions(state, {
    hasDecision: extras.hasDecision === true,
    hasPendingReminders: extras.hasPendingReminders === true,
    partialConfirm: meta.partialConfirm === true,
  });
  if (actions.length > 0) view.actions = actions;
  return view as unknown as ImportView;
}

const GROUP_OF_SK = /^PROP#([^#]+)#/;

/**
 * The extras a view needs, read only when the stored status makes them relevant: proposal counts per group once the
 * import has groups, the decisions of a `partially_completed` import, pending reminder proposals of a confirmed one.
 */
export async function loadViewExtras(meta: PlainItem): Promise<ViewExtras> {
  const importId = String(meta.PK).replace(/^IMPORT#/, '');
  const extras: ViewExtras = {};
  const status = meta.status;
  if (status === 'partially_completed') {
    const proposals = await queryProposals(importId);
    extras.hasDecision = hasOwnerWork(meta, proposals); // R-32: any owner work hides Retry
    extras.proposalCounts = countByGroup(proposals.map((p) => String(p.SK)));
  } else if (
    Array.isArray(meta.groups) &&
    meta.groups.length > 0 &&
    (status === 'ready_for_review' || status === 'confirming' || status === 'confirmed')
  ) {
    extras.proposalCounts = countByGroup(await listProposalKeys(importId));
  }
  if (status === 'confirmed') {
    const reminders = await queryReminderProposals(importId);
    extras.hasPendingReminders = reminders.some((r) => r.decision === 'undecided');
  }
  return extras;
}

const countByGroup = (sks: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const sk of sks) {
    const group = GROUP_OF_SK.exec(sk)?.[1];
    if (group !== undefined) counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return counts;
};

/** View of a freshly read detail: reads the owner's time zone and the extras. */
export async function viewOfDetail(
  sub: string,
  detail: ImportDetail,
  now: Date,
): Promise<ImportView> {
  const [owner, extras] = await Promise.all([readOwnerContext(sub), loadViewExtras(detail.meta)]);
  return buildImportView({
    meta: detail.meta,
    files: detail.files,
    now,
    timeZone: owner.timeZone,
    extras,
  });
}

/** `ImportListItem` of a stored `META` (`petName` is passed in, read from the target pet). */
export function buildListItem(
  meta: PlainItem,
  now: Date,
  timeZone: string,
  petName: string | undefined,
): ImportListItem {
  const state = deriveImportState(meta, now);
  const out: Record<string, unknown> = {
    importId: String(meta.PK).replace(/^IMPORT#/, ''),
    status: state.status,
    fileCount: num(meta.fileCount) ?? 1,
    createdAt: meta.createdAt,
  };
  if (state.reason !== undefined) out.reason = state.reason;
  const pageCount = num(meta.pageCount);
  if (pageCount !== undefined) out.pageCount = pageCount;
  const target = rec(meta.target);
  if (target?.kind === 'pet' && typeof target.petId === 'string') {
    out.petId = target.petId;
    if (petName !== undefined) out.petName = petName;
  }
  const date = deletesOn(meta, timeZone);
  if (date !== undefined) out.deletesOn = date;
  if (
    state.status === 'ready_for_review' ||
    state.status === 'partially_completed' ||
    state.status === 'confirming'
  ) {
    out.notSaved = true;
  }
  return out as unknown as ImportListItem;
}

/**
 * 409 `VERSION_CONFLICT` with `details.current` = the stored import as a view (the client refreshes without another
 * GET). A missing or discarded import is 404.
 */
export async function importConflict(sub: string, importId: string, now: Date): Promise<Error> {
  const detail = await getImportDetail(sub, importId, { consistent: true, now });
  if (detail === undefined || detail.meta.status === 'discarded') return new NotFoundError();
  return new ConflictError({ details: { current: await viewOfDetail(sub, detail, now) } });
}
