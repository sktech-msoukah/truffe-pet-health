// Proposal building: mapping flags (CL-16) and acknowledgement flags (CL-19), size cap (data-model 007) [FR-128] [FR-138].
import { EXTRACTION_FIELDS } from '@truffe-pet-health/shared/imports/extraction';
import { requiresAck } from '@truffe-pet-health/shared/imports/flags';
import { IMPORT_LIMITS } from '@truffe-pet-health/shared/imports/limits';
import { mapValences, parseFrequency } from '@truffe-pet-health/shared/imports/mapping';

import { idFromKey } from '../../platform/deterministic-id.ts';
import type { MergedItem } from './merge.ts';
import type { Proposal, ProposalField } from './types.ts';

const foundValue = (item: MergedItem, name: string): string | undefined => {
  const f = item.fields[name];
  return f?.status === 'found' ? f.value : undefined;
};

/**
 * Synthetic fields for the values the mapping cannot settle (CL-16): `valences` (an unmapped or empty valence list),
 * `schedule` (always flagged: the dose times are defaults, or the text is not recognised) and `administeredBy`
 * (no vet or clinic found). They carry the sources of the text they come from.
 */
function mappingFields(item: MergedItem): Record<string, ProposalField> {
  const out: Record<string, ProposalField> = {};
  if (item.kind === 'vaccination') {
    const src = item.fields.valencesText;
    const mapped = mapValences(foundValue(item, 'valencesText'));
    if (mapped.unmapped.length > 0 || mapped.valences.length === 0) {
      out.valences = {
        status: mapped.valences.length > 0 ? 'found' : 'not_found',
        ...(mapped.valences.length > 0 ? { value: mapped.valences.join(',') } : {}),
        sources: src?.sources.slice(0, 1) ?? [],
        requiresAck: true,
      };
    }
  }
  if (item.kind === 'prescription') {
    const src = item.fields.frequencyText ?? item.fields.dosageText;
    const freq = parseFrequency(foundValue(item, 'frequencyText'));
    out.schedule = {
      status: freq === undefined ? 'not_found' : 'found',
      ...(freq === undefined ? {} : { value: foundValue(item, 'frequencyText')! }),
      sources: src?.sources.slice(0, 1) ?? [],
      requiresAck: true,
    };
  }
  if (item.kind === 'antiparasitic') {
    const vet = foundValue(item, 'vetName') ?? foundValue(item, 'clinicName');
    if (vet === undefined) {
      out.administeredBy = {
        status: 'not_found',
        sources: item.fields.date?.sources.slice(0, 1) ?? [],
        requiresAck: true,
      };
    }
  }
  return out;
}

/** Proposal id: deterministic from the owner, the import, the group, the record type and the merge key (FR-214). */
export function proposalIdOf(
  sub: string,
  importId: string,
  groupId: string,
  item: MergedItem,
): string {
  return idFromKey(sub, 'import-proposal', `${importId}|${groupId}|${item.key}`);
}

/** Builds a proposal (no duplicate or vet data yet) with the `requiresAck` flag of every field. */
export function buildProposal(
  item: MergedItem,
  ids: { sub: string; importId: string; groupId: string },
): Proposal {
  const fields: Record<string, ProposalField> = {};
  for (const name of EXTRACTION_FIELDS[item.kind]) {
    const f = item.fields[name];
    if (f === undefined) continue;
    const field: ProposalField = {
      status: f.status,
      sources: f.sources,
      requiresAck: requiresAck(item.kind, name, f),
    };
    if (f.value !== undefined) field.value = f.value;
    if (f.confidence !== undefined) field.confidence = f.confidence;
    fields[name] = field;
  }
  Object.assign(fields, mappingFields(item));
  return {
    proposalId: proposalIdOf(ids.sub, ids.importId, ids.groupId, item),
    groupId: ids.groupId,
    recordType: item.kind,
    fields,
    decision: 'undecided',
    acknowledged: [],
    edited: {},
    version: 1,
  };
}

const sizeOf = (p: Proposal): number => Buffer.byteLength(JSON.stringify(p), 'utf8');

/** Keeps a proposal under the 6 KB cap: sources are trimmed to 1 per field; undefined when it still does not fit. */
export function fitProposal(p: Proposal): Proposal | undefined {
  if (sizeOf(p) <= IMPORT_LIMITS.proposalMaxBytes) return p;
  const trimmed: Proposal = { ...p, fields: {} };
  for (const [name, f] of Object.entries(p.fields)) {
    trimmed.fields[name] = { ...f, sources: f.sources.slice(0, 1) };
  }
  return sizeOf(trimmed) <= IMPORT_LIMITS.proposalMaxBytes ? trimmed : undefined;
}
