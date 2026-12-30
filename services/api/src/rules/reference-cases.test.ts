// The bundled reference cases equal the fixtures directory (CL-20) [FR-201] [NFR-028].
import { readdirSync } from 'node:fs';
import { loadReferenceCases } from '../../../../packages/rules-engine/src/cases/fixtures-loader.ts';
import { describe, expect, it } from 'vitest';
import { bundledReferenceCases } from './reference-cases.ts';
import { REFERENCE_CASE_FILES } from './reference-cases.generated.ts';

describe('bundled reference cases', () => {
  it('[FR-201] list every fixture file (regenerate with services/api/scripts/generate-reference-cases.mjs)', () => {
    const dir = new URL(
      '../../../../packages/rules-engine/fixtures/reference-cases/',
      import.meta.url,
    );
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort();
    expect([...REFERENCE_CASE_FILES]).toEqual(files);
  });

  it('[FR-201] hold the same validated cases as the fs loader, at least 48', () => {
    const bundled = bundledReferenceCases();
    expect(bundled.length).toBeGreaterThanOrEqual(48);
    expect(bundled).toEqual(loadReferenceCases());
  });
});
