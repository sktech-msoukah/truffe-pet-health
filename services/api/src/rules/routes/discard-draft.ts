// `DELETE /v1/admin/rules/drafts/{version}` (009 CL-17, CL-26; AP-65) [US-068] [FR-200] [FR-202] [FR-194]: discards the open
// draft (item deleted, catalogue pointer removed, the id stays in `usedVersions` and is never reused). `If-Match` is the draft
// `version`. 204; 409 `version_published` / `draft_not_found` / `VERSION_CONFLICT` (current view). Logs: ids only.
import { RulesVersionParamsSchema } from '@truffe-pet-health/shared/api/rules';
import { expectedVersion } from '../../pets/common.ts';
import { noContent } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { readCatalog } from '../catalog.ts';
import { RULES_STAFF_ROLES, guarded, rulesNow, rulesToday } from '../common.ts';
import { RULES_ADMIN_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { getVersion, toStoredVersion } from '../repository.ts';
import { readEditorName, writeDraftDiscard } from '../write.ts';
import { missingDraft, versionConflict, versionPublished } from './draft-common.ts';

export const discardRulesDraft = route<{ version: string }>(
  {
    staff: { roles: RULES_STAFF_ROLES },
    schemas: { path: RulesVersionParamsSchema },
    rateLimit: RULES_ADMIN_WRITE_RATE_LIMIT,
  },
  ({ auth, path, event, context, correlationId }) =>
    guarded(correlationId, async () => {
      const expected = expectedVersion(event.headers ?? {});
      const now = rulesNow();
      const today = rulesToday(now);
      const [stored, catalog] = await Promise.all([
        getVersion(path.version, { withContent: true }),
        readCatalog({ consistent: true }),
      ]);
      if (stored === undefined) throw missingDraft(catalog, path.version);
      if (stored.status === 'published') throw versionPublished();
      if (stored.version !== expected) throw versionConflict(stored, catalog, today);

      const result = await writeDraftDiscard({
        actor: {
          sub: auth.sub,
          roles: context.staffRoles ?? [],
          name: await readEditorName(auth.sub),
          correlationId: correlationId ?? 'unknown',
        },
        now,
        versionId: stored.versionId,
        expectedVersion: expected,
      });
      switch (result.outcome) {
        case 'absent':
          throw missingDraft(catalog, path.version);
        case 'published':
          throw versionPublished();
        case 'conflict': {
          const current = toStoredVersion(result.item);
          if (current === undefined) throw missingDraft(catalog, path.version);
          throw versionConflict(current, catalog, today);
        }
        case 'discarded':
          logger.info('rules draft discarded', {
            event: 'RulesDraftDiscarded',
            correlationId,
            versionId: stored.versionId,
          });
          return noContent({ correlationId });
      }
    }),
);
