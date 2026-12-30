// Loads the reference case fixtures from `fixtures/` (spec 009 CL-20, T013). Node only: used by tests and by the
// runner's CI wrapper, never bundled in a Lambda (the back office run reads the cases through its own bundle).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CatalogFixtureSchema,
  ReferenceCaseSchema,
  type CatalogEntry,
  type CatalogName,
  type ReferenceCase,
} from './schema.ts';

export const FIXTURES_DIR = fileURLToPath(new URL('../../fixtures/', import.meta.url));

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8')) as unknown;
}

/** Raw files of `fixtures/reference-cases/`, sorted by file name: `[fileName, parsed JSON]`. */
export function readReferenceCaseFiles(
  dir = join(FIXTURES_DIR, 'reference-cases'),
): [string, unknown][] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f): [string, unknown] => [f, readJson(join(dir, f))]);
}

/** Every reference case, validated (throws a `ZodError` naming the file on the first invalid case). */
export function loadReferenceCases(dir?: string): ReferenceCase[] {
  return readReferenceCaseFiles(dir).map(([file, json]) => {
    const parsed = ReferenceCaseSchema.safeParse(json);
    if (!parsed.success) throw new Error(`${file}: ${parsed.error.message}`);
    return parsed.data;
  });
}

/** Published versions of a catalogue fixture (`fixtures/catalogs/<name>.json`). */
export function loadCatalog(
  name: CatalogName,
  dir = join(FIXTURES_DIR, 'catalogs'),
): CatalogEntry[] {
  return CatalogFixtureSchema.parse(readJson(join(dir, `${name}.json`)));
}
