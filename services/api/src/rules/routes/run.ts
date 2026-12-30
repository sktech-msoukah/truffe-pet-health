// `POST /v1/admin/rules/drafts/{version}/runs` (009 CL-20, CL-26; AP-66) [US-068] [FR-201] [FR-194] [NFR-013]: runs the
// bundled reference cases synchronously on the draft and on the version in force (or the draft's published base) and
// stores the run in ONE transaction (RUN item, `latestRun` conditioned on the checksum, audit `rules.cases_run`).
// Roles `rules-editor`, `admin`. Nothing is stored when the content changed meanwhile (409 with the current view).
import { randomUUID } from 'node:crypto';
import {
  ENGINE_VERSION,
  runReferenceCases,
  supportsContent,
} from '@truffe-pet-health/rules-engine';
import {
  RulesVersionParamsSchema,
  RunResultSchema,
  type RunResult,
} from '@truffe-pet-health/shared/api/rules';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { ulid } from 'ulid';
import { ResourceReadOnlyError } from '../../platform/errors.ts';
import { created, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { loadContent, readCatalog, selectForDate, type Catalog } from '../catalog.ts';
import {
  RULES_STAFF_ROLES,
  assertCanonicalVersionId,
  guarded,
  rulesNow,
  rulesToday,
} from '../common.ts';
import { RULES_RUN_RATE_LIMIT } from '../rate-limits.ts';
import { bundledReferenceCases } from '../reference-cases.ts';
import { decodeContent, getVersion } from '../repository.ts';
import { writeRun } from '../run.ts';

interface Compared {
  versionId: string;
  content: RulesVersionContent;
}

/** The version in force today (selection of CL-08), null when nothing is published (nothing to compare with). */
async function comparedVersion(catalog: Catalog, today: string): Promise<Compared | null> {
  const selected = selectForDate(catalog, today, today);
  if (selected === null) return null;
  return {
    versionId: selected.entry.versionId,
    content: await loadContent(selected.entry, catalog.packId),
  };
}

export const runReferenceCasesRoute = route<{ version: string }>(
  {
    staff: { roles: RULES_STAFF_ROLES },
    schemas: { path: RulesVersionParamsSchema },
    rateLimit: RULES_RUN_RATE_LIMIT,
  },
  ({ path, auth, context, correlationId }) =>
    guarded(correlationId, async () => {
      assertCanonicalVersionId(path.version);
      const at = rulesNow();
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
      const content = decodeContent(stored);
      // Same refusal as the publication gate 2: a content this engine cannot evaluate is never run.
      if (!supportsContent(content)) {
        throw new ResourceReadOnlyError({ details: { reason: 'engine_incompatible' } });
      }
      const compared = await comparedVersion(catalog, rulesToday(at));
      const summary = runReferenceCases(content, bundledReferenceCases(), compared?.content);
      const runId = ulid(at.getTime());
      const run = await writeRun({
        packId: catalog.packId,
        versionId: stored.versionId,
        contentSha256: stored.contentSha256,
        comparedWith: compared?.versionId ?? null,
        summary,
        runId,
        staffSub: auth.sub,
        actorRoles: context.staffRoles ?? [],
        correlationId: correlationId ?? randomUUID(),
        at,
      });
      logger.info('rules cases run', {
        event: 'RulesCasesRun',
        correlationId,
        versionId: stored.versionId,
        runId,
        total: summary.total,
        passed: summary.passed,
        failed: summary.failed,
        differs: summary.differs,
      });
      const body: RunResult = {
        runId,
        runAt: run.runAt,
        contentSha256: stored.contentSha256,
        engineVersion: ENGINE_VERSION,
        comparedWith: compared?.versionId ?? null,
        total: summary.total,
        passed: summary.passed,
        failed: summary.failed,
        differs: summary.differs,
        results: summary.results.map((r) => ({
          caseId: r.caseId,
          title: r.title,
          kind: r.kind,
          status: r.status,
          differs: r.differs,
          expected: r.expected as Record<string, unknown>,
          actual: r.actual as Record<string, unknown>,
        })),
      };
      return created(parseResponseBody(RunResultSchema, body), { correlationId });
    }),
);
