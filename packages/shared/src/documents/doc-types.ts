// Document types (CL-03, data-model.md section 2.1) [FR-115].
export const DOC_TYPES = [
  'eu_passport',
  'vaccination_record',
  'prescription',
  'invoice',
  'lab_result',
  'insurance_certificate',
  'official_proof',
  'other',
] as const;
export type DocType = (typeof DOC_TYPES)[number];

export function isDocType(value: unknown): value is DocType {
  return typeof value === 'string' && (DOC_TYPES as readonly string[]).includes(value);
}

/** i18n key of a document type label (`documents` namespace). */
export function docTypeLabelKey(docType: DocType): string {
  return `documents.types.${docType}`;
}
