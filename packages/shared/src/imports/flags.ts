// Key fields and acknowledgement rules of 007 (CL-19) [FR-138] [FR-139].
import type { Confidence, FieldStatus, ItemKind } from './extraction.ts';

/** Key fields of each record type: a missing one (`not_found`) must be acknowledged before the proposal is accepted. */
export const KEY_FIELDS: Readonly<Record<ItemKind, readonly string[]>> = {
  identification: ['identificationNumber', 'name', 'species'],
  passport: [],
  rabies_vaccination: ['product', 'batch', 'date', 'validUntil'],
  vaccination: ['product', 'batch', 'date', 'validUntil'],
  antiparasitic: ['product', 'date'],
  prescription: ['medication', 'dosageText', 'date'],
  clinical_examination: ['date'],
};

/** Target-body fields that the mapping itself can flag (CL-16): the user must confirm them. */
export const MAPPING_FLAG_FIELDS = ['valences', 'schedule', 'administeredBy'] as const;
export type MappingFlagField = (typeof MAPPING_FLAG_FIELDS)[number];

export interface FlagInput {
  readonly status: FieldStatus;
  readonly confidence?: Confidence | undefined;
}

export interface RequiresAckOptions {
  /** The mapping flagged this field (unmapped valence, unrecognised schedule, no vet found, ...). */
  readonly mappingFlag?: boolean;
}

/**
 * True when a field requires acknowledgement: low confidence, `not_readable`, `not_found` on a key field of its
 * type, or flagged by the mapping. A missing field (`undefined`) counts as `not_found`.
 */
export function requiresAck(
  kind: ItemKind,
  name: string,
  field: FlagInput | undefined,
  options: RequiresAckOptions = {},
): boolean {
  if (options.mappingFlag === true) return true;
  const status: FieldStatus = field?.status ?? 'not_found';
  if (status === 'not_readable') return true;
  if (status === 'not_found') return KEY_FIELDS[kind].includes(name);
  return field?.confidence === 'low';
}

/** A field is acknowledged when it is ticked "Checked" or edited (CL-19). */
export function isAcknowledged(
  name: string,
  acknowledged: readonly string[],
  edited: Readonly<Record<string, unknown>>,
): boolean {
  return acknowledged.includes(name) || Object.hasOwn(edited, name);
}

/** Names of the flagged fields that are not acknowledged yet (the `details.fields` of `ACKNOWLEDGEMENT_REQUIRED`). */
export function unacknowledgedFields(
  flagged: readonly string[],
  acknowledged: readonly string[],
  edited: Readonly<Record<string, unknown>>,
): string[] {
  return flagged.filter((name) => !isAcknowledged(name, acknowledged, edited));
}
