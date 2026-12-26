// Merge of the same record found on several pages into one proposal with several sources (CL-16, T002) [FR-128] [FR-130].
import type { ItemKind } from '@truffe-pet-health/shared/imports/extraction';
import { EXTRACTION_FIELDS } from '@truffe-pet-health/shared/imports/extraction';

import { foldText } from './normalise.ts';
import type { FieldValue, PageItem, ProposalField, Source } from './types.ts';

/** At most 5 sources per field (data-model 007, T002). */
export const MAX_SOURCES = 5;

export interface MergedItem {
  kind: ItemKind;
  /** Stable key of the record inside its group (seed of the proposal id). */
  key: string;
  fields: Record<string, Omit<ProposalField, 'requiresAck'>>;
  /** Pages of every merged item. */
  pages: Source[];
}

const STATUS_RANK = { found: 2, not_readable: 1, not_found: 0 } as const;
const CONF_RANK = { high: 3, medium: 2, low: 1 } as const;
const confRank = (c: FieldValue['confidence']): number => (c === undefined ? 2 : CONF_RANK[c]);

function sourceOf(item: PageItem, field?: FieldValue): Source {
  const s: Source = { fileId: item.fileId, page: item.page };
  if (field?.status === 'found' && field.box !== undefined) s.box = field.box;
  return s;
}

function valueOf(item: PageItem, name: string): string | undefined {
  const f = item.fields[name];
  return f?.status === 'found' ? f.value : undefined;
}

/** True when an item carries at least one found or unreadable field (else there is nothing to propose). */
export function hasContent(item: PageItem): boolean {
  return Object.values(item.fields).some((f) => f.status !== 'not_found');
}

function recordKey(item: PageItem, seq: number): string {
  const date = valueOf(item, 'date') ?? '';
  switch (item.kind) {
    case 'identification':
    case 'passport':
      return item.kind;
    case 'rabies_vaccination':
    case 'vaccination': {
      const id = foldText(valueOf(item, 'product')) || foldText(valueOf(item, 'batch'));
      return date !== '' && id !== '' ? `${item.kind}|${date}|${id}` : `${item.kind}|u${seq}`;
    }
    case 'antiparasitic': {
      const id = foldText(valueOf(item, 'product'));
      return date !== '' && id !== '' ? `${item.kind}|${date}|${id}` : `${item.kind}|u${seq}`;
    }
    case 'prescription': {
      const id = foldText(valueOf(item, 'medication'));
      return date !== '' && id !== '' ? `${item.kind}|${date}|${id}` : `${item.kind}|u${seq}`;
    }
    case 'clinical_examination':
      return date !== '' ? `${item.kind}|${date}` : `${item.kind}|u${seq}`;
  }
}

function mergeField(items: readonly PageItem[], name: string): Omit<ProposalField, 'requiresAck'> {
  interface Cand {
    item: PageItem;
    field: FieldValue;
  }
  const cands: Cand[] = [];
  for (const item of items) {
    const field = item.fields[name];
    if (field !== undefined) cands.push({ item, field });
  }
  const first = items[0];
  if (first === undefined) return { status: 'not_found', sources: [] };
  if (cands.length === 0) return { status: 'not_found', sources: [sourceOf(first)] };

  const order = (a: Cand, b: Cand): number =>
    STATUS_RANK[b.field.status] - STATUS_RANK[a.field.status] ||
    confRank(b.field.confidence) - confRank(a.field.confidence) ||
    a.item.fileOrder - b.item.fileOrder ||
    a.item.page - b.item.page;
  cands.sort(order);
  const best = cands[0]!;

  if (best.field.status !== 'found') {
    const same = cands.filter((c) => c.field.status === best.field.status);
    return {
      status: best.field.status,
      sources: same.slice(0, MAX_SOURCES).map((c) => sourceOf(c.item)),
    };
  }
  const agreeing = cands.filter(
    (c) => c.field.status === 'found' && c.field.value === best.field.value,
  );
  const out: Omit<ProposalField, 'requiresAck'> = {
    status: 'found',
    sources: agreeing.slice(0, MAX_SOURCES).map((c) => sourceOf(c.item, c.field)),
  };
  if (best.field.value !== undefined) out.value = best.field.value;
  if (best.field.confidence !== undefined) out.confidence = best.field.confidence;
  return out;
}

/**
 * Merges the items of one group: the same record (same type, date and product) on several pages becomes one
 * item. Per field the best value wins (found, then confidence, then lowest file and page); its sources are every
 * page that shows that value (at most 5). Items without any content are dropped.
 */
export function mergeItems(items: readonly PageItem[]): MergedItem[] {
  const buckets = new Map<string, PageItem[]>();
  let seq = 0;
  for (const item of items) {
    if (!hasContent(item)) continue;
    const key = recordKey(item, seq++);
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
  }
  const out: MergedItem[] = [];
  for (const [key, list] of buckets) {
    const kind = list[0]!.kind;
    const fields: MergedItem['fields'] = {};
    for (const name of EXTRACTION_FIELDS[kind]) fields[name] = mergeField(list, name);
    out.push({ kind, key, fields, pages: list.map((i) => sourceOf(i)) });
  }
  return out;
}
