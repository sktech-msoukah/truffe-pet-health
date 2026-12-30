// `POST /v1/admin/rules/versions/{version}/verifications` (009 CL-22, CL-25, CL-27) [US-069] [FR-203] [FR-170] [FR-194]:
// marks rules of the version in force as re-verified, without new content. `Idempotency-Key` required; the same key
// returns the stored view (200, `Idempotent-Replay: true`). Roles `rules-editor`, `admin` (404 otherwise).
import {
  RulesVersionParamsSchema,
  VerificationRequestSchema,
  RulesVersionViewSchema,
  type VerificationRequest,
} from '@truffe-pet-health/shared/api/rules';
import { idempotencyKeyOf } from '../../imports/routes/common.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { RULES_STAFF_ROLES, guarded } from '../common.ts';
import { RULES_ADMIN_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { markVerified } from '../verify.ts';

export const postRulesVerification = route<{ version: string }, undefined, VerificationRequest>(
  {
    staff: { roles: RULES_STAFF_ROLES },
    schemas: { path: RulesVersionParamsSchema, body: VerificationRequestSchema },
    rateLimit: RULES_ADMIN_WRITE_RATE_LIMIT,
  },
  ({ auth, path, body, event, context, correlationId }) =>
    guarded(correlationId, async () => {
      const idempotencyKey = idempotencyKeyOf(event.headers ?? {});
      const result = await markVerified({
        sub: auth.sub,
        roles: context.staffRoles ?? [],
        versionId: path.version,
        request: body,
        idempotencyKey,
        correlationId: correlationId ?? 'unknown',
      });
      const view = parseResponseBody(RulesVersionViewSchema, result.view);
      return json(200, view, {
        correlationId,
        ...(result.replay ? { headers: { 'idempotent-replay': 'true' } } : {}),
      });
    }),
);
