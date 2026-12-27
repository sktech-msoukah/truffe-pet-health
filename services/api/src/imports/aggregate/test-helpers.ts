// Helpers of the aggregation tests: fixture extractions as `PageInput`s and small builders.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { AggregateContext, PageInput } from './types.ts';

const FIXTURES = fileURLToPath(new URL('../ai/fixtures/', import.meta.url));

interface FixtureFile {
  pages: { page: number; extraction: unknown }[];
}

/** Pages of an extraction fixture (e.g. `passport-legacy-rabies`) as the n-th file of an import. */
export function fixturePages(
  name: string,
  fileOrder: number,
  fileId = `file${fileOrder}`,
): PageInput[] {
  const raw = JSON.parse(readFileSync(`${FIXTURES}${name}.json`, 'utf8')) as FixtureFile;
  return raw.pages.map((p) => ({
    fileId,
    fileOrder,
    page: p.page,
    extraction: structuredClone(p.extraction),
  }));
}

/** A found field as the model returns it. */
export const found = (
  value: string,
  confidence: 'high' | 'medium' | 'low' = 'high',
): { status: 'found'; value: string; confidence: 'high' | 'medium' | 'low' } => ({
  status: 'found' as const,
  value,
  confidence,
});

/** A one-item page. */
export function page(
  fileOrder: number,
  pageNo: number,
  extraction: { docType?: string; section?: string; items: unknown[] },
): PageInput {
  return {
    fileId: `file${fileOrder}`,
    fileOrder,
    page: pageNo,
    extraction: { docType: 'vaccination_record', ...extraction },
  };
}

export const NOW = new Date('2026-12-26T10:00:00Z');

export const baseContext: AggregateContext = {
  now: NOW,
  sub: 'user-sub-1',
  importId: '01JH8Z0000000000000000IMPT',
};
