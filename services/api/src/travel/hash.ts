// `resultHash` of a travel result (spec 010 CL-12, D3; data-model 010 section 2.2) [FR-164] [FR-169].
// SHA-256 of the canonical JSON (009 `canonicalJson`: sorted keys, `undefined` dropped) of everything except
// `evaluatedAt`, `trigger` and the hash itself. A re-verification of a rule (`rules.lastVerifiedOn`) changes the
// hash, so it stores a new result; the overall is unchanged, so it never notifies.
import { createHash } from 'node:crypto';
import { canonicalJson } from '@truffe-pet-health/shared/rules/version';
import type {
  Overall,
  RulesSummary,
  ChecklistItem as WireChecklistItem,
} from '@truffe-pet-health/shared/api/travel';

type Deadline = WireChecklistItem['deadlines'][number];

/** One stored checklist item: the engine item (reason suffix as `reasonKey`) plus its freshness (CL-10). */
export interface StoredItem {
  item: WireChecklistItem['item'];
  ruleCode: WireChecklistItem['ruleCode'];
  status: WireChecklistItem['status'];
  /** The suffix of `travel:item.<item>.<reasonKey>` (contract pattern `^[a-z_]{1,40}$`). */
  reasonKey: string;
  params: WireChecklistItem['params'];
  deadlines: Deadline[];
  actions: WireChecklistItem['actions'];
  warning?: WireChecklistItem['warning'];
  lastVerifiedOn: string | null;
  stale: boolean;
}

export interface StoredPetResult {
  petId: string;
  overall: Overall;
  items: StoredItem[];
  nationalNoteIds?: string[];
}

/** The hashed part of a `CheckResult` (everything but `evaluatedAt`, `trigger`, `resultHash`). */
export interface ResultCore {
  engineVersion: string;
  rules: RulesSummary | null;
  overall: Overall;
  reason: 'rules_unavailable' | null;
  entry: { at: string; localDate: string; zone: string } | null;
  tripItems: StoredItem[];
  pets: StoredPetResult[];
  nationalNoteIds: string[];
}

/** 64 lowercase hex characters. Stable under key order (canonical JSON). */
export function computeResultHash(core: ResultCore): string {
  const { engineVersion, rules, overall, reason, entry, tripItems, pets, nationalNoteIds } = core;
  return createHash('sha256')
    .update(
      canonicalJson({
        engineVersion,
        rules,
        overall,
        reason,
        entry,
        tripItems,
        pets,
        nationalNoteIds,
      }),
    )
    .digest('hex');
}
