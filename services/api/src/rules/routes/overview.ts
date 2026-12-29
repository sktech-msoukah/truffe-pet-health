// `GET /v1/admin/rules` (009 CL-16; AP-69) [US-068] [FR-202] [FR-205] [NFR-013]: the rules administration overview.
// Roles `rules-editor`, `admin` (404 for anyone else, `support` included). Catalogue read strongly consistent (the back
// office must see its own writes); the open draft's metadata without its content; staleness of the version used today.
import { RulesOverviewSchema } from '@truffe-pet-health/shared/api/rules';
import { json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { toOverview } from '../admin-view.ts';
import { loadContent, readCatalog, selectForDate } from '../catalog.ts';
import { RULES_STAFF_ROLES, guarded, rulesNow, rulesToday } from '../common.ts';
import { RULES_ADMIN_READ_RATE_LIMIT } from '../rate-limits.ts';
import { getVersion } from '../repository.ts';

export const getRulesOverview = route(
  { staff: { roles: RULES_STAFF_ROLES }, rateLimit: RULES_ADMIN_READ_RATE_LIMIT },
  ({ correlationId }) =>
    guarded(correlationId, async () => {
      const now = rulesNow();
      const today = rulesToday(now);
      const catalog = await readCatalog({ consistent: true });
      const selected = selectForDate(catalog, today, today);
      const [selectedContent, draft] = await Promise.all([
        selected === null ? Promise.resolve(null) : loadContent(selected.entry, catalog.packId),
        catalog.draft === null
          ? Promise.resolve(undefined)
          : getVersion(catalog.draft.versionId, { withContent: false, packId: catalog.packId }),
      ]);
      const view = parseResponseBody(
        RulesOverviewSchema,
        toOverview({ catalog, draft, selectedContent, today, now: now.toISOString() }),
      );
      logger.info('rules overview read', {
        event: 'RulesOverviewRead',
        correlationId,
        published: view.versions.length,
        hasDraft: view.draft !== null,
        stale: view.staleness.twelveMonths.length,
      });
      return json(200, view, { correlationId });
    }),
);
