// `POST /v1/admin/rules/drafts/{version}/publish` (009 CL-21, CL-24, CL-26; AP-67) [US-068] [FR-201] [FR-202] [FR-204]
// [FR-194] [NFR-013]: publishes the draft, immutable afterwards. Roles `rules-editor`, `admin`. `If-Match: "v<n>"` and
// `{ runId, justification? }`. Gates, in order, each refusing with nothing written:
//   1. the draft's latest run is `runId`, on the current content (`contentSha256`) and by the deployed engine
//      (`engineVersion = ENGINE_VERSION`), else 409 `run_required`;
//   2. `engineMajor` and the rule kinds are supported, else 409 `engine_incompatible`;
//   3. every rule has `lastVerified { date, source }`, else 400 `not_verified` on each rule path;
//   4. `failed > 0` needs a `justification` (10-1,000 code points), else 400 `justification_required`.
// Then one transaction (`publish.ts`). Logs ids, counts and flags only; never the justification or an editor name (CL-30).
import { randomUUID } from 'node:crypto';
import { ENGINE_VERSION, supportsContent } from '@truffe-pet-health/rules-engine';
import {
  PublishRequestSchema,
  RulesVersionParamsSchema,
  RulesVersionViewSchema,
  type PublishRequest,
} from '@truffe-pet-health/shared/api/rules';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { RULE_CODES, type RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { expectedVersion } from '../../pets/common.ts';
import { ResourceReadOnlyError } from '../../platform/errors.ts';
import { ok, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { validationFailed, type ValidationIssue } from '../../platform/middleware/validate.ts';
import { toVersionView } from '../admin-view.ts';
import { readCatalog } from '../catalog.ts';
import {
  RULES_STAFF_ROLES,
  assertCanonicalVersionId,
  guarded,
  rulesNow,
  rulesToday,
} from '../common.ts';
import { conflictWithCurrent } from '../current-conflict.ts';
import { editorDisplayName } from '../editor-name.ts';
import { RULES_ADMIN_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { decodeContent, getVersion } from '../repository.ts';
import { writePublication } from '../publish.ts';

/** `not_verified` issues: one per rule without `lastVerified { date, source }`, in rule code order. */
function unverifiedRules(content: RulesVersionContent): ValidationIssue[] {
  return [...RULE_CODES]
    .sort()
    .filter((code) => {
      const v = content.rules[code].lastVerified;
      return v === undefined || v.date === '' || v.source === '';
    })
    .map((code) => ({
      path: ['content', 'rules', code, 'lastVerified'],
      code: 'not_verified',
    }));
}

export const publishRulesDraft = route<{ version: string }, undefined, PublishRequest>(
  {
    staff: { roles: RULES_STAFF_ROLES },
    schemas: { path: RulesVersionParamsSchema, body: PublishRequestSchema },
    rateLimit: RULES_ADMIN_WRITE_RATE_LIMIT,
  },
  ({ path, body, auth, context, event, correlationId }) =>
    guarded(correlationId, async () => {
      assertCanonicalVersionId(path.version);
      const version = expectedVersion(event.headers ?? {});
      const now = rulesNow();
      const [stored, catalog] = await Promise.all([
        getVersion(path.version, { withContent: true }),
        readCatalog({ consistent: true }),
      ]);
      if (stored === undefined) {
        throw new ResourceReadOnlyError({ details: { reason: 'draft_not_found' } });
      }
      if (stored.status === 'published') {
        throw new ResourceReadOnlyError({ details: { reason: 'version_published' } });
      }
      if (stored.version !== version) throw await conflictWithCurrent(stored.versionId);
      const content = decodeContent(stored);

      // Gate 1: the latest run, on this content, by this engine.
      const run = stored.latestRun;
      const runOk =
        run?.runId === body.runId &&
        run.contentSha256 === stored.contentSha256 &&
        run.engineVersion === ENGINE_VERSION;
      if (run === undefined || !runOk) {
        throw new ResourceReadOnlyError({ details: { reason: 'run_required' } });
      }
      // Gate 2: engine compatibility.
      if (!supportsContent(content)) {
        throw new ResourceReadOnlyError({ details: { reason: 'engine_incompatible' } });
      }
      // Gate 3: every rule verified.
      const unverified = unverifiedRules(content);
      if (unverified.length > 0) throw validationFailed(unverified);
      // Gate 4: failures need a justification.
      const failed = run.failed > 0;
      if (failed && body.justification === undefined) {
        throw validationFailed([
          { path: ['body', 'justification'], code: 'justification_required' },
        ]);
      }

      const name = await editorDisplayName(auth.sub);
      await writePublication(
        {
          packId: catalog.packId,
          versionId: stored.versionId,
          sortKey: keys.rulesVersion(catalog.packId, stored.versionId).SK.slice('VER#'.length),
          expectedVersion: version,
          contentSha256: stored.contentSha256,
          effectiveFrom: content.effectiveFrom,
          engineMajor: content.engineMajor,
          runId: run.runId,
          run: {
            total: run.total ?? 0,
            passed: run.passed,
            failed: run.failed,
            differs: run.differs,
          },
          justification: failed ? body.justification : undefined,
          staffSub: auth.sub,
          staffName: name,
          actorRoles: context.staffRoles ?? [],
          correlationId: correlationId ?? randomUUID(),
          now,
          today: rulesToday(now),
        },
        catalog,
      );

      logger.info('rules version published', {
        event: 'RulesVersionPublished',
        correlationId,
        packId: catalog.packId,
        version: stored.versionId,
        effectiveFrom: content.effectiveFrom,
        withFailures: failed,
        passed: run.passed,
        failed: run.failed,
        differs: run.differs,
      });

      const [published, fresh] = await Promise.all([
        getVersion(stored.versionId, { withContent: true }),
        readCatalog({ consistent: true }),
      ]);
      if (published === undefined)
        throw new ResourceReadOnlyError({ details: { reason: 'draft_not_found' } });
      const view = parseResponseBody(
        RulesVersionViewSchema,
        toVersionView({ stored: published, content, catalog: fresh, today: rulesToday(now) }),
      );
      return ok(view, { correlationId });
    }),
);
