// Validation of the stored page results against the CL-09 schema (D10 step 1) [FR-127] [FR-129].
import {
  ExtractionPageSchema,
  type ExtractionPage,
} from '@truffe-pet-health/shared/imports/extraction';

import type { PageInput, PageRef } from './types.ts';

export interface ValidPage {
  input: PageInput;
  page: ExtractionPage;
}

/** Splits the pages into valid ones (sorted by file then page) and refused ones. */
export function validatePages(pages: readonly PageInput[]): {
  valid: ValidPage[];
  invalid: PageRef[];
} {
  const valid: ValidPage[] = [];
  const invalid: PageRef[] = [];
  const sorted = [...pages].sort((a, b) => a.fileOrder - b.fileOrder || a.page - b.page);
  for (const input of sorted) {
    const parsed = ExtractionPageSchema.safeParse(input.extraction);
    if (parsed.success) valid.push({ input, page: parsed.data });
    else invalid.push({ fileId: input.fileId, page: input.page });
  }
  return { valid, invalid };
}
