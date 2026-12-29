// The reference cases of the back office run (009 CL-20) as data bundled into the Lambda: `reference-cases.generated.ts`
// imports every `fixtures/reference-cases/*.json` statically (the engine's fs loader is Node/test-only). Parsed once per
// container with the engine's strict schema; an invalid fixture fails loudly (CI catches it in `reference-cases.test.ts`).
import { ReferenceCaseSchema, type ReferenceCase } from '@truffe-pet-health/rules-engine';
import { REFERENCE_CASE_FILES, RAW_REFERENCE_CASES } from './reference-cases.generated.ts';

let parsed: readonly ReferenceCase[] | undefined;

/** Every bundled reference case, validated, in file-name order. */
export function bundledReferenceCases(): readonly ReferenceCase[] {
  parsed ??= RAW_REFERENCE_CASES.map((raw, i) => {
    const result = ReferenceCaseSchema.safeParse(raw);
    if (!result.success) {
      throw new Error(`reference case ${REFERENCE_CASE_FILES[i] ?? i} is invalid`);
    }
    return result.data;
  });
  return parsed;
}
