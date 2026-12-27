// Pet groups (CL-14) [FR-132]: proposals are grouped per pet identity, number first, else name.
import { groupId as makeGroupId, IMPORT_LIMITS } from '@truffe-pet-health/shared/imports/limits';

import { foldText, normaliseNumber } from './normalise.ts';
import type { PageItem } from './types.ts';

export interface GroupDraft {
  groupId: string;
  identity: 'number' | 'name' | 'unassigned';
  identificationNumber?: string;
  name?: string;
  items: PageItem[];
}

interface PageIdentity {
  number?: string;
  name?: string;
}

const pageKey = (i: { fileOrder: number; page: number }): string => `${i.fileOrder}:${i.page}`;

function identityOfPage(items: readonly PageItem[]): PageIdentity {
  const out: PageIdentity = {};
  for (const item of items) {
    if (item.kind !== 'identification') continue;
    const n = item.fields.identificationNumber;
    if (out.number === undefined && n?.status === 'found' && n.value !== undefined) {
      out.number = normaliseNumber(n.value) ?? n.value;
    }
    const name = item.fields.name;
    if (out.name === undefined && name?.status === 'found' && name.value !== undefined) {
      out.name = name.value;
    }
  }
  return out;
}

/**
 * Assigns the items to pet groups. A page takes the identity shown on it; a page without identity follows the
 * nearest identity of its file (the previous page, else the next); a file without identity goes to the only group
 * of the batch, else to the "unassigned" group (always last). At most 10 groups; the overflow goes to "unassigned".
 * A name-only identity joins the numbered identity with the same name when exactly one exists.
 * Items must be sorted by file then page.
 */
export function groupItems(items: readonly PageItem[]): GroupDraft[] {
  // 1. Pages in order.
  const pages = new Map<string, { fileOrder: number; page: number; items: PageItem[] }>();
  for (const item of items) {
    const k = pageKey(item);
    const p = pages.get(k);
    if (p === undefined)
      pages.set(k, { fileOrder: item.fileOrder, page: item.page, items: [item] });
    else p.items.push(item);
  }
  const pageList = [...pages.values()];
  const identities = new Map<string, PageIdentity>();
  for (const p of pageList) identities.set(pageKey(p), identityOfPage(p.items));

  // 2. Identity keys.
  const numberedNames = new Map<string, Set<string>>(); // folded name -> number keys
  for (const id of identities.values()) {
    if (id.number === undefined || id.name === undefined) continue;
    const f = foldText(id.name);
    const set = numberedNames.get(f) ?? new Set<string>();
    set.add(`n:${id.number}`);
    numberedNames.set(f, set);
  }
  const keyOf = (id: PageIdentity): string | undefined => {
    if (id.number !== undefined) return `n:${id.number}`;
    if (id.name === undefined) return undefined;
    const f = foldText(id.name);
    const joined = numberedNames.get(f);
    if (joined?.size === 1) return [...joined][0];
    return `p:${f}`;
  };

  // 3. Per file: pages without identity follow the nearest one.
  const pageKeys = new Map<string, string | undefined>();
  const byFile = new Map<number, typeof pageList>();
  for (const p of pageList) {
    const list = byFile.get(p.fileOrder) ?? [];
    list.push(p);
    byFile.set(p.fileOrder, list);
  }
  for (const list of byFile.values()) {
    const own = list.map((p) => keyOf(identities.get(pageKey(p)) ?? {}));
    let previous: string | undefined;
    const filled = own.map((k) => {
      if (k !== undefined) previous = k;
      return k ?? previous;
    });
    const firstFollowing = own.find((k) => k !== undefined);
    list.forEach((p, i) => pageKeys.set(pageKey(p), filled[i] ?? firstFollowing));
  }

  // 4. Distinct identity keys in order of appearance; files without identity.
  const orderedKeys: string[] = [];
  for (const p of pageList) {
    const k = pageKeys.get(pageKey(p));
    if (k !== undefined && !orderedKeys.includes(k)) orderedKeys.push(k);
  }
  const hasUnidentified = pageList.some((p) => pageKeys.get(pageKey(p)) === undefined);
  const onlyKey = orderedKeys.length === 1 ? orderedKeys[0] : undefined;
  const unassignedNeeded = hasUnidentified && onlyKey === undefined;
  const slots =
    IMPORT_LIMITS.maxGroups -
    (unassignedNeeded || orderedKeys.length > IMPORT_LIMITS.maxGroups ? 1 : 0);
  const keptKeys = orderedKeys.slice(0, slots);
  const overflow = orderedKeys.length > keptKeys.length;

  // 5. Build the groups.
  const drafts = new Map<string, GroupDraft>();
  const keyOfDraft = new Map<GroupDraft, string>();
  keptKeys.forEach((k, i) => {
    const d: GroupDraft = {
      groupId: makeGroupId(i + 1),
      identity: k.startsWith('n:') ? 'number' : 'name',
      items: [],
    };
    drafts.set(k, d);
    keyOfDraft.set(d, k);
  });
  let unassigned: GroupDraft | undefined;
  const unassignedDraft = (): GroupDraft => {
    unassigned ??= {
      groupId: makeGroupId(keptKeys.length + 1),
      identity: 'unassigned',
      items: [],
    };
    return unassigned;
  };
  for (const p of pageList) {
    let k = pageKeys.get(pageKey(p));
    if (k === undefined && onlyKey !== undefined) k = onlyKey;
    const target = k === undefined ? undefined : drafts.get(k);
    const draft = target ?? unassignedDraft();
    draft.items.push(...p.items);
  }
  if (overflow || unassignedNeeded) unassignedDraft();

  // 6. Identity details from the identification items of each group.
  const result = [...drafts.values()];
  if (unassigned !== undefined && unassigned.items.length > 0) {
    result.push(unassigned);
  }
  for (const g of result) {
    if (g.identity === 'unassigned') continue;
    const id = identityOfItems(g.items, keyOfDraft.get(g) ?? '');
    if (id.number !== undefined) g.identificationNumber = id.number;
    if (id.name !== undefined) g.name = id.name;
  }
  return result;
}

function identityOfItems(items: readonly PageItem[], key: string): PageIdentity {
  const out: PageIdentity = {};
  for (const item of items) {
    if (item.kind !== 'identification') continue;
    const n = item.fields.identificationNumber;
    const num = n?.status === 'found' && n.value !== undefined ? n.value : undefined;
    if (key.startsWith('n:') && num !== undefined && `n:${num}` !== key) continue;
    if (out.number === undefined && num !== undefined) out.number = num;
    const name = item.fields.name;
    if (out.name === undefined && name?.status === 'found' && name.value !== undefined) {
      out.name = name.value;
    }
  }
  return out;
}
