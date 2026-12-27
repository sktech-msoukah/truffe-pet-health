// Aggregation pipeline (D10), pure: validate, normalise, scrub, group, merge, map and flag, match pets, duplicates,
// vet contacts. The worker only does the I/O around it [FR-127] [FR-128] [FR-129] [FR-130] [FR-131] [FR-132] [FR-135]
// [FR-141] [FR-142] [FR-176].
// Deviation from the D10 order: items are grouped per pet BEFORE the merge, because the same record (type, date,
// product) of two different pets must never become one proposal.
import { ITEM_KINDS } from '@truffe-pet-health/shared/imports/extraction';

import { buildProposal, fitProposal } from './build.ts';
import { findDuplicate } from './duplicates.ts';
import { groupItems } from './group.ts';
import { mergeItems } from './merge.ts';
import { normalisePage } from './normalise.ts';
import { matchPet } from './pet-match.ts';
import { scrubItems } from './scrub.ts';
import type {
  AggregateContext,
  AggregateResult,
  Group,
  PageInput,
  PageItem,
  PageRef,
  Proposal,
} from './types.ts';
import { validatePages } from './validate.ts';
import { matchVet } from './vet-match.ts';

/** At most 200 proposals per import (AP-28). */
export const MAX_PROPOSALS = 200;

export type {
  AggregateContext,
  AggregateResult,
  DuplicateCandidate,
  Group,
  PageInput,
  Proposal,
  ProposalField,
  Source,
} from './types.ts';

const dateOf = (p: Proposal): string => p.fields.date?.value ?? '';

/** Aggregates the extracted pages of an import into pet groups and reviewable proposals. */
export function aggregate(pages: readonly PageInput[], context: AggregateContext): AggregateResult {
  const { valid, invalid } = validatePages(pages);

  const items: PageItem[] = [];
  for (const v of valid) {
    const normalised = normalisePage(v.input, v.page, context.now);
    items.push(...scrubItems(v.page.section, normalised));
  }

  const drafts = groupItems(items);
  const groups: Group[] = [];
  const proposals: Proposal[] = [];
  const overflowPages = new Map<string, PageRef>();

  for (const draft of drafts) {
    const petMatch = matchPet({
      identificationNumber: draft.identificationNumber,
      target: context.targetPet,
      petsByNumber: context.petsByNumber,
      groupCount: drafts.length,
    });
    const group: Group = { groupId: draft.groupId, identity: draft.identity, petMatch };
    if (draft.identificationNumber !== undefined)
      group.identificationNumber = draft.identificationNumber;
    if (draft.name !== undefined) group.name = draft.name;
    groups.push(group);

    const candidates =
      petMatch.effectivePetId === undefined
        ? []
        : (context.recordsByPet?.get(petMatch.effectivePetId) ?? []);

    const built: Proposal[] = [];
    for (const merged of mergeItems(draft.items)) {
      const proposal = buildProposal(merged, {
        sub: context.sub,
        importId: context.importId,
        groupId: draft.groupId,
      });
      const dup = findDuplicate(proposal, candidates);
      if (dup !== undefined) {
        proposal.duplicateOf = dup;
        proposal.duplicateAction = 'skip';
      }
      const vet = matchVet(proposal, context.contacts ?? []);
      if (vet !== undefined) proposal.vetMatch = vet;
      const fitted = fitProposal(proposal);
      if (fitted === undefined || proposals.length + built.length >= MAX_PROPOSALS) {
        for (const s of merged.pages) overflowPages.set(`${s.fileId}:${s.page}`, s);
        continue;
      }
      built.push(fitted);
    }
    built.sort(
      (a, b) =>
        ITEM_KINDS.indexOf(a.recordType) - ITEM_KINDS.indexOf(b.recordType) ||
        dateOf(a).localeCompare(dateOf(b)) ||
        a.proposalId.localeCompare(b.proposalId),
    );
    proposals.push(...built);
  }

  return { groups, proposals, invalidPages: invalid, overflowPages: [...overflowPages.values()] };
}
