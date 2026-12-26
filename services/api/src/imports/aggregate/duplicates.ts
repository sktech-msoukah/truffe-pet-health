// Duplicate detection (CL-21) [FR-141]: same pet, category, date, and same product or same batch.
import { RECORD_TYPE_TARGETS } from '@truffe-pet-health/shared/imports/mapping';

import { foldText } from './normalise.ts';
import type { DuplicateCandidate, DuplicateOf, Proposal } from './types.ts';

const PRODUCT_FIELD: Partial<Record<Proposal['recordType'], string>> = {
  rabies_vaccination: 'product',
  vaccination: 'product',
  antiparasitic: 'product',
  prescription: 'medication',
};
const BATCH_FIELD: Partial<Record<Proposal['recordType'], string>> = {
  rabies_vaccination: 'batch',
  vaccination: 'batch',
};

const found = (p: Proposal, name: string | undefined): string => {
  if (name === undefined) return '';
  const f = p.fields[name];
  return f?.status === 'found' ? foldText(f.value) : '';
};

/**
 * Finds the existing record a proposal duplicates: same category and date, and the same normalised product or the
 * same normalised batch. The first match by record id wins. Visits and the pet profile have no product: none.
 */
export function findDuplicate(
  proposal: Pick<Proposal, 'recordType' | 'fields'>,
  candidates: readonly DuplicateCandidate[],
): DuplicateOf | undefined {
  const target = RECORD_TYPE_TARGETS[proposal.recordType];
  if (target.target !== 'record') return undefined;
  const p = proposal as Proposal;
  const date = p.fields.date;
  if (date?.status !== 'found' || date.value === undefined) return undefined;
  const product = found(p, PRODUCT_FIELD[proposal.recordType]);
  const batch = found(p, BATCH_FIELD[proposal.recordType]);
  if (product === '' && batch === '') return undefined;
  const sorted = [...candidates].sort((a, b) => a.recordId.localeCompare(b.recordId));
  for (const c of sorted) {
    if (c.category !== target.category || c.date !== date.value) continue;
    const sameProduct = product !== '' && foldText(c.product) === product;
    const sameBatch = batch !== '' && foldText(c.batch) === batch;
    if (sameProduct || sameBatch)
      return { recordId: c.recordId, category: c.category, date: c.date };
  }
  return undefined;
}
