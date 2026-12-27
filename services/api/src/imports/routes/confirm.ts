// `POST /v1/imports/{importId}/confirm` (007, CL-15, CL-23, CL-27) [US-047] [US-048] [FR-137] [FR-142] [FR-143] [FR-214]
// [NFR-001] [NFR-034]: `{ disc3: true, keepOriginals? }` (the server refuses anything else: 400 `disc3_required`). The work
// is done by `confirm/index.ts`; a request that has worked about 7 s answers 202 `confirming` with `Retry-After`, and the
// client posts again (any `Idempotency-Key`) until 200. Records are created with deterministic ids, so double, concurrent
// or interrupted confirms save each record once. Rate scope `imports-confirm-sub`.
import {
  ConfirmRequestSchema,
  ConfirmResultSchema,
  ImportIdParamsSchema,
  type ConfirmRequest,
} from '@truffe-pet-health/shared/api/imports';
import { json, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { confirmImport } from '../confirm/index.ts';
import { IMPORT_CONFIRM_RATE_LIMIT } from '../rate-limits.ts';
import { idempotencyKeyOf, unavailableResponse } from './common.ts';

interface ImportPath {
  importId: string;
}

export const postConfirm = route<ImportPath, undefined, ConfirmRequest>(
  {
    schemas: { path: ImportIdParamsSchema, body: ConfirmRequestSchema },
    rateLimit: [IMPORT_CONFIRM_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    idempotencyKeyOf(event.headers ?? {});
    try {
      const outcome = await confirmImport({
        sub: auth.sub,
        importId: path.importId,
        request: body,
        correlationId,
      });
      return json(outcome.status, parseResponseBody(ConfirmResultSchema, outcome.body), {
        correlationId,
        ...(outcome.status === 202 && { headers: { 'retry-after': '1' } }),
      });
    } catch (err) {
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
  },
);
