// `POST /v1/admin/rules/drafts` (009 CL-17, CL-26; AP-63) [US-068] [FR-200] [FR-202] [FR-194]: opens the one draft of the
// pack, a copy of the version in force (default), of a given published version or of the bundled seed. The server assigns
// the id (`<year>.<n>`, never reused). Roles `rules-editor`, `admin` (404 otherwise). One transaction holds the draft item,
// the catalogue and the audit entry (`writeDraftCreate`). Logs: ids only.
import { selectForDate } from '../catalog.ts';
import seedJson from '@truffe-pet-health/rules-engine/seed/eu-internal-2026.1.json' with { type: 'json' };
import {
  DraftCreateSchema,
  RulesVersionViewSchema,
  type DraftCreate,
} from '@truffe-pet-health/shared/api/rules';
import {
  RulesVersionContentSchema,
  type RulesVersionContent,
} from '@truffe-pet-health/shared/rules/version';
import { etagHeaders } from '../../pets/common.ts';
import { NotFoundError } from '../../platform/errors.ts';
import { created, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { toVersionView } from '../admin-view.ts';
import { loadContent, type Catalog } from '../catalog.ts';
import { RULES_STAFF_ROLES, guarded, rulesNow, rulesToday } from '../common.ts';
import { SEED_VERSION_ID, packContent } from '../draft-content.ts';
import { RULES_ADMIN_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { readEditorName, writeDraftCreate, type DraftBase } from '../write.ts';

const seedContent = (): RulesVersionContent => RulesVersionContentSchema.parse(seedJson);

/** The base of the new draft: the given version, else the one in force, else the newest published, else the seed. */
async function resolveBase(
  catalog: Catalog,
  basedOn: string | undefined,
  today: string,
): Promise<DraftBase> {
  const published = catalog.published;
  if (basedOn !== undefined) {
    const entry = published.find((e) => e.versionId === basedOn);
    if (entry !== undefined) {
      return { basedOn: entry.versionId, content: await loadContent(entry, catalog.packId) };
    }
    if (published.length === 0 && basedOn === SEED_VERSION_ID) {
      return { basedOn: 'seed', content: seedContent(), preferredId: SEED_VERSION_ID };
    }
    throw new NotFoundError();
  }
  if (published.length === 0) {
    return { basedOn: 'seed', content: seedContent(), preferredId: SEED_VERSION_ID };
  }
  const inForce = selectForDate(catalog, today, today);
  const entry =
    inForce !== null && inForce.entry.effectiveFrom <= today
      ? inForce.entry
      : published[published.length - 1]!;
  return { basedOn: entry.versionId, content: await loadContent(entry, catalog.packId) };
}

export const createRulesDraft = route<undefined, undefined, DraftCreate | undefined>(
  {
    staff: { roles: RULES_STAFF_ROLES },
    schemas: { body: DraftCreateSchema.optional() },
    rateLimit: RULES_ADMIN_WRITE_RATE_LIMIT,
  },
  ({ auth, body, context, correlationId }) =>
    guarded(correlationId, async () => {
      const now = rulesNow();
      const today = rulesToday(now);
      const name = await readEditorName(auth.sub);
      const result = await writeDraftCreate({
        actor: {
          sub: auth.sub,
          roles: context.staffRoles ?? [],
          name,
          correlationId: correlationId ?? 'unknown',
        },
        now,
        year: today.slice(0, 4),
        resolveBase: (catalog) => resolveBase(catalog, body?.basedOn, today),
        pack: packContent,
      });
      const view = parseResponseBody(
        RulesVersionViewSchema,
        toVersionView({
          stored: result.stored,
          content: result.content,
          catalog: result.catalog,
          today,
        }),
      );
      logger.info('rules draft created', {
        event: 'RulesDraftCreated',
        correlationId,
        versionId: result.stored.versionId,
        basedOn: result.stored.basedOn,
      });
      return created(view, { correlationId, headers: etagHeaders(result.stored.version) });
    }),
);
