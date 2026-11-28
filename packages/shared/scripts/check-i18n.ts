/**
 * CLI of the i18n completeness check (PFR-021, NFR-023): `npm run i18n:check`.
 *
 * Loads every `src/i18n/<lang>/<namespace>.json` from disk (so an unregistered file
 * is checked too), runs `checkCatalogues` and exits with code 1 on any issue.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type CatalogueSet, checkCatalogues } from '../src/i18n/check.ts';
import { DEFAULT_LANG, SUPPORTED_LANGS } from '../src/i18n/index.ts';

const I18N_DIR = fileURLToPath(new URL('../src/i18n/', import.meta.url));

function loadCatalogues(dir: string): CatalogueSet {
  const catalogues: Record<string, Record<string, unknown>> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const namespaces: Record<string, unknown> = {};
    for (const file of readdirSync(join(dir, entry.name))) {
      if (!file.endsWith('.json')) continue;
      const path = join(dir, entry.name, file);
      try {
        namespaces[file.slice(0, -'.json'.length)] = JSON.parse(
          readFileSync(path, 'utf8'),
        ) as unknown;
      } catch (error: unknown) {
        throw new Error(
          `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
          {
            cause: error,
          },
        );
      }
    }
    catalogues[entry.name] = namespaces;
  }
  return catalogues;
}

const catalogues = loadCatalogues(I18N_DIR);
const issues = checkCatalogues(catalogues, {
  reference: DEFAULT_LANG,
  expectedLangs: SUPPORTED_LANGS,
});

if (issues.length > 0) {
  console.error(`i18n check failed: ${issues.length} issue(s)`);
  for (const issue of issues) console.error(`  [${issue.kind}] ${issue.message}`);
  process.exitCode = 1;
} else {
  const summary = Object.entries(catalogues)
    .map(([lang, ns]) => `${lang} (${Object.keys(ns).join(', ')})`)
    .join(', ');
  process.stdout.write(`i18n check passed: ${summary}\n`);
}
