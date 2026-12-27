// Worker finalise (ADR-0019, D10, D22; data-model 007 section 4.1 steps 6, 7 and 8) [US-044] [US-045] [US-046] [FR-126]
// [FR-127] [FR-128] [FR-133] [NFR-008].
// The I/O around the pure aggregation: pets by chip (GSI1), the target pet, the duplicate candidates (LSI2) and the
// contacts are read first, `aggregate()` runs (twice: the first pass only discovers the chip numbers), the proposals are
// written (sequential BatchWrite, stale `PROP#` deleted), the file statuses are updated and `finaliseImport` closes the
// import (status + quota commit or release in one transaction). A discard that lands during the write is detected by the
// post-write re-read and the proposals just written are deleted.
// Logs carry ids, counts and statuses only (CL-32).
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { IMPORT_LIMITS, type ImportFailReason } from '@truffe-pet-health/shared/imports/limits';
import { keys, MAIN_INDEX, ttl } from '@truffe-pet-health/shared/model/keys';
import type { VetMatchContact } from '@truffe-pet-health/shared/contacts/match';
import { listContactItems } from '../../contacts/repository.ts';
import { findDuplicates } from '../../pets/identification.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { logger } from '../../platform/logger.ts';
import {
  aggregate,
  type AggregateContext,
  type AggregateResult,
  type DuplicateCandidate,
  type Group,
  type PageInput,
  type Proposal,
} from '../aggregate/index.ts';
import type { MatchPet, TargetPet } from '../aggregate/types.ts';
import {
  batchDeleteByKeys,
  finaliseImport,
  proposalFitsCap,
  queryPageResults,
  queryProposals,
  readRunState,
  replaceProposals,
  runIsCurrent,
  type FinaliseOutcome,
} from '../repository.ts';
import type { ClaimedRun } from './claim.ts';
import { isEligibleFile } from './extract.ts';

const MAX_QUERY_PAGES = 5;

export interface FinaliseDeps {
  now: () => Date;
}

export interface FinishSummary {
  /** `stopped`: the run lost the import or it was discarded; nothing was finalised. */
  outcome: FinaliseOutcome | 'stopped' | 'not_current';
  reason?: ImportFailReason;
  pagesDone: number;
  pagesFailed: number;
  filesFailed: number;
  proposals: number;
}

const attr = (item: PlainItem, name: string): string | undefined =>
  typeof item[name] === 'string' ? item[name] : undefined;

// ---------------------------------------------------------------------------
// Reads for the aggregation context
// ---------------------------------------------------------------------------

/** The target pet (name and stored identification number), or undefined when it is gone, foreign or being deleted. */
async function readTargetPet(sub: string, petId: string): Promise<TargetPet | undefined> {
  const [pet, ident] = await Promise.all([
    getDocClient().send(
      new GetCommand({ TableName: mainTableName(), Key: keys.pet(petId), ConsistentRead: true }),
    ),
    getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.petIdentification(petId),
        ConsistentRead: true,
      }),
    ),
  ]);
  if (pet.Item?.ownerId !== sub || pet.Item.status === 'deleting') return undefined;
  const normalised = attr(ident.Item ?? {}, 'normalisedNumber');
  return {
    petId,
    name: String(pet.Item.name ?? ''),
    ...(normalised !== undefined && { normalisedNumber: normalised }),
  };
}

/** Records of a pet for the duplicate check (007-H): LSI2 `REC#<category>#<date>#<id>`, strongly consistent. */
async function readCandidates(petId: string): Promise<DuplicateCandidate[]> {
  const out: DuplicateCandidate[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const res = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI2,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sort, :prefix)',
        ProjectionExpression: '#sort, #product, #batch, #medication',
        ExpressionAttributeNames: {
          '#pk': 'PK',
          '#sort': 'LSI2SK',
          '#product': 'product',
          '#batch': 'batch',
          '#medication': 'medication',
        },
        ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ':prefix': 'REC#' },
        ConsistentRead: true,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of res.Items ?? []) {
      const [, category, date, recordId] = String(item.LSI2SK).split('#');
      if (category === undefined || date === undefined || recordId === undefined) continue;
      const product = attr(item, 'product') ?? attr(item, 'medication');
      const batch = attr(item, 'batch');
      out.push({
        recordId,
        category,
        date,
        ...(product !== undefined && { product }),
        ...(batch !== undefined && { batch }),
      });
    }
    startKey = res.LastEvaluatedKey;
    if (startKey === undefined) break;
  }
  return out;
}

async function readContacts(sub: string): Promise<VetMatchContact[]> {
  const items = await listContactItems(sub);
  return items.map((c) => ({
    contactId: String(c.contactId),
    ...(attr(c, 'clinicName') !== undefined && { clinicName: attr(c, 'clinicName') }),
    ...(attr(c, 'vetName') !== undefined && { vetName: attr(c, 'vetName') }),
  }));
}

interface Lookups {
  context: AggregateContext;
}

/** Pass 1 finds the chip numbers; the I/O then fills the pets, the candidates and the contacts for pass 2. */
async function buildContext(
  run: ClaimedRun,
  pages: readonly PageInput[],
  now: Date,
): Promise<Lookups> {
  const base: AggregateContext = { now, sub: run.sub, importId: run.importId };
  const target = run.meta.target as { kind?: string; petId?: string } | undefined;
  const targetPet =
    target?.kind === 'pet' && typeof target.petId === 'string'
      ? await readTargetPet(run.sub, target.petId)
      : undefined;

  const numbers = new Set<string>();
  for (const g of aggregate(pages, base).groups) {
    if (g.identificationNumber !== undefined) numbers.add(g.identificationNumber);
  }
  const petsByNumber = new Map<string, MatchPet>();
  for (const n of numbers) {
    const found = (await findDuplicates(run.sub, n))[0];
    if (found !== undefined) petsByNumber.set(n, found);
  }
  const petIds = new Set<string>(
    [...petsByNumber.values()].map((p) => p.petId).concat(targetPet === undefined ? [] : [targetPet.petId]),
  );
  const recordsByPet = new Map<string, readonly DuplicateCandidate[]>();
  for (const petId of petIds) recordsByPet.set(petId, await readCandidates(petId));
  const contacts = await readContacts(run.sub);
  return {
    context: {
      ...base,
      ...(targetPet !== undefined && { targetPet }),
      petsByNumber,
      recordsByPet,
      contacts,
    },
  };
}

// ---------------------------------------------------------------------------
// Stored shapes
// ---------------------------------------------------------------------------

/** A group as stored in `META.groups` (no label: derived at read; identity only, data-model 2.1). */
export function storedGroup(
  group: Group,
  newPetTarget: boolean,
  targetNumber: string | undefined,
): Record<string, unknown> {
  const pm = group.petMatch;
  const assignment =
    pm.assignedPetId !== undefined
      ? { kind: 'pet', petId: pm.assignedPetId }
      : newPetTarget && pm.matchedPet === undefined
        ? { kind: 'new_pet' }
        : undefined;
  return {
    groupId: group.groupId,
    identity: {
      ...(group.identificationNumber !== undefined && { number: group.identificationNumber }),
      ...(group.name !== undefined && { name: group.name.slice(0, 120) }),
    },
    ...(assignment !== undefined && { assignment }),
    ...(pm.matchedPet !== undefined && { matchedPetId: pm.matchedPet.petId }),
    ...(pm.mismatch !== undefined && {
      mismatch: {
        targetNumber: targetNumber ?? '',
        documentNumber: pm.mismatch.extractedNumber,
      },
    }),
  };
}

/** Owner choices of a stored `PROP#` that a re-run must never overwrite (CR-007-03). */
const OWNER_FIELDS = ['edited', 'acknowledged', 'decision', 'duplicateAction', 'useDocumentValue', 'vetMatch'] as const;

const hasOwnerWork = (p: PlainItem): boolean =>
  (p.decision !== undefined && p.decision !== 'undecided') ||
  (typeof p.edited === 'object' && p.edited !== null && Object.keys(p.edited).length > 0) ||
  (Array.isArray(p.acknowledged) ? p.acknowledged.length > 0 : typeof p.acknowledged === 'object' && p.acknowledged !== null && Object.keys(p.acknowledged).length > 0) ||
  p.useDocumentValue !== undefined;

/**
 * Merges a re-run's proposals with the stored ones (retry of a `partially_completed` import, CR-007-03): same identity
 * (the deterministic `PROP#` key) keeps the owner's choices and takes the new extracted fields; new identities are added;
 * a stored proposal with owner work that the re-run no longer produces is kept rather than dropped.
 */
export function mergeProposals(stored: readonly PlainItem[], fresh: readonly PlainItem[]): PlainItem[] {
  const old = new Map(stored.map((p) => [String(p.SK), p]));
  const out = new Map<string, PlainItem>();
  for (const item of fresh) {
    const previous = old.get(String(item.SK));
    if (previous === undefined) {
      out.set(String(item.SK), item);
      continue;
    }
    const merged: PlainItem = { ...item };
    for (const name of OWNER_FIELDS) {
      if (previous[name] !== undefined) merged[name] = previous[name];
    }
    merged.version = Number(previous.version ?? 1) + 1;
    out.set(String(item.SK), merged);
  }
  for (const previous of stored) {
    if (!out.has(String(previous.SK)) && hasOwnerWork(previous)) out.set(String(previous.SK), previous);
  }
  return [...out.values()];
}

/**
 * Keeps the owner's group work across a re-run: a group with the same id keeps its `assignment` and the `mismatch`
 * resolution; a stored group still referenced by a kept proposal is carried over.
 */
/** A group as stored in `META.groups` (only the parts the merge reads are typed). */
export interface StoredGroup {
  groupId: string;
  assignment?: unknown;
  mismatch?: unknown;
  [key: string]: unknown;
}

export function mergeGroups(
  stored: readonly StoredGroup[],
  fresh: readonly StoredGroup[],
  keptGroupIds: ReadonlySet<string>,
): StoredGroup[] {
  const old = new Map(stored.map((g) => [String(g.groupId), g]));
  const out = fresh.map((g): StoredGroup => {
    const previous = old.get(String(g.groupId));
    if (previous === undefined) return g;
    return {
      ...g,
      ...(previous.assignment !== undefined && { assignment: previous.assignment }),
      ...(previous.mismatch !== undefined && g.mismatch !== undefined && { mismatch: previous.mismatch }),
    };
  });
  const present = new Set(out.map((g) => String(g.groupId)));
  for (const id of keptGroupIds) {
    const previous = old.get(id);
    if (previous !== undefined && !present.has(id)) out.push(previous);
  }
  return out;
}

/** A `PROP#` item (decision `undecided`, nothing acknowledged, nothing edited). `body` is never stored. */
export function proposalItem(importId: string, p: Proposal, expiresAt: number): PlainItem {
  return {
    ...keys.extractionProposal(importId, p.groupId, p.recordType, p.proposalId),
    entityType: 'ExtractionProposal',
    groupId: p.groupId,
    recordType: p.recordType,
    fields: p.fields,
    ...(p.duplicateOf !== undefined && { duplicateOf: p.duplicateOf }),
    ...(p.duplicateAction !== undefined && { duplicateAction: p.duplicateAction }),
    ...(p.vetMatch !== undefined && { vetMatch: p.vetMatch }),
    decision: p.decision,
    acknowledged: p.acknowledged,
    edited: p.edited,
    version: p.version,
    expiresAt,
  };
}

const pageKey = (fileId: string, page: number): string => `${fileId}:${page}`;

async function failPages(importId: string, pages: readonly { fileId: string; page: number }[]): Promise<void> {
  for (const p of pages) {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.importPageResult(importId, p.fileId, p.page),
        UpdateExpression: 'SET #outcome = :failed, #failReason = :reason REMOVE #items',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: {
          '#outcome': 'outcome',
          '#failReason': 'failReason',
          '#items': 'items',
        },
        ExpressionAttributeValues: { ':failed': 'failed', ':reason': 'ai_invalid_output' },
      }),
    );
  }
}

async function markFile(
  importId: string,
  file: PlainItem,
  ok: boolean,
): Promise<void> {
  const fileId = String(file.SK).replace(/^FILE#/, '');
  const wanted = ok ? 'done' : 'failed';
  if (file.status === wanted && (ok || file.reason === 'all_pages_failed')) return;
  await getDocClient().send(
    new UpdateCommand({
      TableName: mainTableName(),
      Key: keys.importFile(importId, fileId),
      UpdateExpression: ok ? 'SET #status = :s REMOVE #reason' : 'SET #status = :s, #reason = :r',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#status': 'status', '#reason': 'reason' },
      ExpressionAttributeValues: ok ? { ':s': 'done' } : { ':s': 'failed', ':r': 'all_pages_failed' },
    }),
  );
}

// ---------------------------------------------------------------------------
// Finalise
// ---------------------------------------------------------------------------

/** Ends the import `failed` with a reason, before or without any extraction (too many pages, nothing usable). */
export async function finaliseFailed(
  run: ClaimedRun,
  reason: ImportFailReason,
  deps: FinaliseDeps,
): Promise<FinishSummary> {
  const res = await finaliseImport({
    sub: run.sub,
    importId: run.importId,
    meta: run.meta,
    requestId: run.requestId,
    outcome: 'failed',
    reason,
    pages: 0,
    now: deps.now(),
  });
  return {
    outcome: res.outcome === 'finalised' ? 'failed' : 'not_current',
    reason,
    pagesDone: 0,
    pagesFailed: 0,
    filesFailed: run.files.length,
    proposals: 0,
  };
}

/** Aggregates the checkpoints, writes the proposals, updates the files and closes the import. */
export async function finaliseRun(run: ClaimedRun, deps: FinaliseDeps): Promise<FinishSummary> {
  const now = deps.now();
  const checkpoints = await queryPageResults(run.importId);
  const eligible = run.files.filter(isEligibleFile);
  const fileOrder = new Map(eligible.map((f) => [String(f.SK).replace(/^FILE#/, ''), Number(f.index ?? 0)]));

  const pages: PageInput[] = checkpoints
    .filter((c) => c.outcome === 'done' && fileOrder.has(String(c.fileId)))
    .map((c) => ({
      fileId: String(c.fileId),
      fileOrder: fileOrder.get(String(c.fileId)) ?? 0,
      page: Number(c.page),
      extraction: {
        docType: c.docType,
        ...(c.section !== undefined && { section: c.section }),
        items: c.items ?? [],
      },
    }));

  const { context } = await buildContext(run, pages, now);
  const result: AggregateResult = aggregate(pages, context);

  // Pages the aggregation refused (invalid or over the caps) count as failed `ai_invalid_output`.
  const refused = new Map<string, { fileId: string; page: number }>();
  for (const p of [...result.invalidPages, ...result.overflowPages]) refused.set(pageKey(p.fileId, p.page), p);

  const expiresAt = Math.floor(Date.parse(String(run.meta.createdAt)) / 1000) + ttl.unconfirmedImport;
  const items: PlainItem[] = [];
  for (const proposal of result.proposals) {
    const item = proposalItem(run.importId, proposal, expiresAt);
    if (proposalFitsCap(item)) {
      items.push(item);
      continue;
    }
    for (const field of Object.values(proposal.fields)) {
      for (const s of field.sources) refused.set(pageKey(s.fileId, s.page), s);
    }
  }

  // Retry of an import the owner already worked on: keep the owner's edits, acknowledgements and decisions (CR-007-03).
  const stored = await queryProposals(run.importId);
  const merged = mergeProposals(stored, items);
  items.splice(0, items.length, ...merged);

  const donePages = pages.filter((p) => !refused.has(pageKey(p.fileId, p.page)));
  const doneByFile = new Map<string, number>();
  for (const p of donePages) doneByFile.set(p.fileId, (doneByFile.get(p.fileId) ?? 0) + 1);
  const okFiles = eligible.filter((f) => (doneByFile.get(String(f.SK).replace(/^FILE#/, '')) ?? 0) > 0);
  const totalPageCount = eligible.reduce((n, f) => n + Number(f.pages), 0);
  const pagesFailed = totalPageCount - donePages.length;
  const filesFailed = run.files.length - okFiles.length;

  const base = { pagesDone: donePages.length, pagesFailed, filesFailed, proposals: items.length };

  // Write the children only while the run still owns the import; delete what was just written after a discard.
  const before = await readRunState(run.importId);
  if (!runIsCurrent(before, run.requestId)) return { outcome: 'stopped', ...base, proposals: 0 };

  // R-15: pages read but no proposal (all unreadable) stays `ready_for_review` with 0 proposals, as the spec says; the
  // review screen shows an empty state with "Enter manually" and "Discard" (T024).
  const status: FinaliseOutcome =
    donePages.length === 0
      ? 'failed'
      : filesFailed > 0 || pagesFailed > 0
        ? 'partially_completed'
        : 'ready_for_review';

  if (status !== 'failed') {
    await replaceProposals(run.importId, items);
    const after = await readRunState(run.importId);
    if (!runIsCurrent(after, run.requestId)) {
      if (after.status === 'discarded') {
        await batchDeleteByKeys(run.importId, items.map((i) => String(i.SK)));
      }
      return { outcome: 'stopped', ...base, proposals: 0 };
    }
  }
  if (refused.size > 0) await failPages(run.importId, [...refused.values()]);
  for (const file of eligible) {
    await markFile(run.importId, file, (doneByFile.get(String(file.SK).replace(/^FILE#/, '')) ?? 0) > 0);
  }

  const readyAt = typeof run.meta.readyAt === 'string' ? Date.parse(run.meta.readyAt) : undefined;
  const newPages =
    run.meta.quotaCommitted === true && readyAt !== undefined
      ? checkpoints.filter(
          (c) =>
            c.outcome === 'done' &&
            typeof c.extractedAt === 'string' &&
            Date.parse(c.extractedAt) > readyAt,
        ).length
      : donePages.length;

  const target = run.meta.target as { kind?: string } | undefined;
  const groups = mergeGroups(
    (run.meta.groups as StoredGroup[] | undefined) ?? [],
    result.groups.map((g) => storedGroup(g, target?.kind === 'new_pet', context.targetPet?.normalisedNumber) as StoredGroup),
    new Set(items.map((i) => String(i.groupId))),
  );
  const fin = await finaliseImport({
    sub: run.sub,
    importId: run.importId,
    meta: run.meta,
    requestId: run.requestId,
    outcome: status,
    ...(status === 'failed' && { reason: 'all_files_failed' as const }),
    groups: groups.slice(0, IMPORT_LIMITS.maxGroups + 1),
    pages: newPages,
    now,
  });
  if (fin.outcome !== 'finalised') {
    logger.warn('ImportFinaliseSkipped', { importId: run.importId });
    return { outcome: 'not_current', ...base };
  }
  return {
    outcome: status,
    ...(status === 'failed' && { reason: 'all_files_failed' as const }),
    ...base,
  };
}
