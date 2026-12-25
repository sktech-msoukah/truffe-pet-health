// Search text of health records (FR-080, CL-12, plan D18). Pure: used by the API to write `searchText`
// and to normalise `q`; the client never needs it.

/** Fields that feed the search text, in the order of CL-12. All optional. */
export interface SearchableRecord {
  readonly product?: string | undefined;
  readonly manufacturer?: string | undefined;
  readonly batch?: string | undefined;
  readonly medication?: string | undefined;
  readonly dosageText?: string | undefined;
  readonly prescriber?: string | undefined;
  readonly reason?: string | undefined;
  /** Condition name. */
  readonly name?: string | undefined;
  readonly vetName?: string | undefined;
  readonly clinic?: string | undefined;
  readonly notes?: string | undefined;
}

export const SEARCHABLE_FIELDS = [
  'product',
  'manufacturer',
  'batch',
  'medication',
  'dosageText',
  'prescriber',
  'reason',
  'name',
  'vetName',
  'clinic',
  'notes',
] as const satisfies readonly (keyof SearchableRecord)[];

/** NFKD, combining marks removed, lower case, whitespace collapsed and trimmed. */
export function normaliseSearch(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Upper bound of the stored search text, in code points (data-model §2.1, T002 A1). */
export const SEARCH_TEXT_MAX_CODE_POINTS = 3_000;

/**
 * Search text of a record: the normalised fields split into tokens, unique, in first-seen order, joined by a space and
 * cut on a token boundary so that it holds at most 3,000 code points. `undefined` when nothing is left (the
 * `searchText` attribute is then absent).
 */
export function buildSearchText(record: SearchableRecord): string | undefined {
  const seen = new Set<string>();
  const kept: string[] = [];
  let length = 0;
  for (const field of SEARCHABLE_FIELDS) {
    const value = record[field];
    if (typeof value !== 'string') continue;
    const normalised = normaliseSearch(value);
    if (normalised === '') continue;
    for (const token of normalised.split(' ')) {
      if (seen.has(token)) continue;
      const size = [...token].length + (kept.length === 0 ? 0 : 1);
      if (length + size > SEARCH_TEXT_MAX_CODE_POINTS)
        return kept.length === 0 ? undefined : kept.join(' ');
      seen.add(token);
      kept.push(token);
      length += size;
    }
  }
  return kept.length === 0 ? undefined : kept.join(' ');
}

/** Distinct words of a normalised query; every word must match (CL-12). */
export function searchWords(q: string): string[] {
  const n = normaliseSearch(q);
  return n === '' ? [] : [...new Set(n.split(' '))];
}

/** True when every word of `q` occurs in `searchText` (same rule as the DynamoDB `contains` filter). */
export function matchesSearch(searchText: string | undefined, q: string): boolean {
  const words = searchWords(q);
  return searchText !== undefined && words.length > 0 && words.every((w) => searchText.includes(w));
}
