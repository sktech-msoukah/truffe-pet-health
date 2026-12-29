// `GET /v1/admin/rules/versions/{version}` (009 CL-16, F-20; AP-70) [US-068] [FR-202] [FR-203] [NFR-013]: one version, draft
// or published, with its content, the effective last-verified state per rule and (draft) the latest run and the `ETag`
// `"v<version>"`. Roles `rules-editor`, `admin` (404 otherwise). The answer is 404 unless the stored `versionId` equals
// the path value (a non-canonical `2027.02` shares the sort key of `2027.2` and never resolves). The justification of a
// publication with failures is shown to staff only, here.
import {
  RulesVersionParamsSchema,
  RulesVersionViewSchema,
} from '@truffe-pet-health/shared/api/rules';
import { etagHeaders } from '../../pets/common.ts';
import { NotFoundError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { toVersionView } from '../admin-view.ts';
import { readCatalog } from '../catalog.ts';
import { RULES_STAFF_ROLES, guarded, rulesNow, rulesToday } from '../common.ts';
import { RULES_ADMIN_READ_RATE_LIMIT } from '../rate-limits.ts';
import { decodeContent, getVersion } from '../repository.ts';

export const getRulesVersion = route<{ version: string }>(
  {
    staff: { roles: RULES_STAFF_ROLES },
    schemas: { path: RulesVersionParamsSchema },
    rateLimit: RULES_ADMIN_READ_RATE_LIMIT,
  },
  ({ path, correlationId }) =>
    guarded(correlationId, async () => {
      const today = rulesToday(rulesNow());
      const [stored, catalog] = await Promise.all([
        getVersion(path.version, { withContent: true }),
        readCatalog({ consistent: true }),
      ]);
      if (stored === undefined) throw new NotFoundError();
      const content = decodeContent(stored);
      const view = parseResponseBody(
        RulesVersionViewSchema,
        toVersionView({ stored, content, catalog, today }),
      );
      logger.info('rules version read', {
        event: 'RulesVersionRead',
        correlationId,
        versionId: stored.versionId,
        status: stored.status,
      });
      return json(200, view, {
        correlationId,
        ...(stored.status === 'draft' ? { headers: etagHeaders(stored.version) } : {}),
      });
    }),
);
