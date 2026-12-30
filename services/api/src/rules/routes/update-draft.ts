// `PUT /v1/admin/rules/drafts/{version}` (009 CL-18, CL-26; AP-64) [US-068] [FR-200] [FR-202] [FR-194]: replaces the whole
// content of the open draft. `If-Match: "v<n>"` is the draft `version`. The schema validates the content (bounds, countries,
// zones, texts, links; French typography is normalised); `lastVerified.date` may not be after today; `lastVerified.by` and
// `byName` are set here from the editor, never read from the body. 413 above 300 KB compressed, 400 `no_changes` for an
// identical body, 409 `version_published` / `draft_not_found` / `VERSION_CONFLICT` (with the current view). The latest
// run is cleared, so the cases must run again before publication. Logs: ids and counts only.
import {
  DraftUpdateSchema,
  RulesVersionParamsSchema,
  RulesVersionViewSchema,
  type DraftUpdate,
} from '@truffe-pet-health/shared/api/rules';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route, validationFailed } from '../../platform/middleware/index.ts';
import { toVersionView } from '../admin-view.ts';
import { readCatalog } from '../catalog.ts';
import { RULES_STAFF_ROLES, guarded, rulesNow, rulesToday } from '../common.ts';
import {
  diffContent,
  futureVerifiedIssues,
  packContent,
  stampLastVerified,
} from '../draft-content.ts';
import { RULES_ADMIN_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { decodeContent, getVersion, toStoredVersion } from '../repository.ts';
import { readEditorName, writeDraftUpdate } from '../write.ts';
import { missingDraft, versionConflict, versionPublished } from './draft-common.ts';

export const updateRulesDraft = route<{ version: string }, undefined, DraftUpdate>(
  {
    staff: { roles: RULES_STAFF_ROLES },
    schemas: { path: RulesVersionParamsSchema, body: DraftUpdateSchema },
    rateLimit: RULES_ADMIN_WRITE_RATE_LIMIT,
  },
  ({ auth, path, body, event, context, correlationId }) =>
    guarded(correlationId, async () => {
      const expected = expectedVersion(event.headers ?? {});
      const now = rulesNow();
      const today = rulesToday(now);
      const future = futureVerifiedIssues(body.content, today);
      if (future.length > 0) throw validationFailed(future);

      const [stored, catalog] = await Promise.all([
        getVersion(path.version, { withContent: true }),
        readCatalog({ consistent: true }),
      ]);
      if (stored === undefined) throw missingDraft(catalog, path.version);
      if (stored.status === 'published') throw versionPublished();
      if (stored.version !== expected) throw versionConflict(stored, catalog, today);

      const previous = decodeContent(stored);
      const name = await readEditorName(auth.sub);
      const content = stampLastVerified(body.content, previous, { sub: auth.sub, name });
      const packed = packContent(content);
      if (packed.sha === stored.contentSha256) {
        throw validationFailed([{ path: ['body'], code: 'no_changes' }]);
      }
      const diff = diffContent(previous, content);
      const result = await writeDraftUpdate({
        actor: {
          sub: auth.sub,
          roles: context.staffRoles ?? [],
          name,
          correlationId: correlationId ?? 'unknown',
        },
        now,
        stored,
        expectedVersion: expected,
        packed,
        diff,
        reason: body.reason,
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
        case 'updated': {
          const view = parseResponseBody(
            RulesVersionViewSchema,
            toVersionView({ stored: result.stored, content, catalog, today }),
          );
          logger.info('rules draft updated', {
            event: 'RulesDraftUpdated',
            correlationId,
            versionId: stored.versionId,
            version: result.stored.version,
            sections: diff.sections.length,
            rules: diff.rules.length,
          });
          return json(200, view, { correlationId, headers: etagHeaders(result.stored.version) });
        }
      }
    }),
);
