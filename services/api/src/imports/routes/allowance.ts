// `GET /v1/me/import-allowance` (008 CL-01) [US-050] [FR-148] [FR-149] [NFR-010]: remaining monthly imports, reset date,
// global pause and file limits. Strongly consistent reads (`QUOTA#`, `CONFIG#ai`, `AISPEND#`), `Cache-Control: no-store`.
// Read-only: no audit, no write.
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { computeAllowance, readAllowanceInputs } from '../allowance.ts';
import { importsNow, NO_STORE_HEADERS } from './common.ts';

export const getImportAllowance = route({ schemas: {} }, async ({ auth, correlationId }) => {
  const now = importsNow();
  const allowance = computeAllowance(await readAllowanceInputs(auth.sub, now));
  return json(200, allowance, { correlationId, headers: NO_STORE_HEADERS });
});
