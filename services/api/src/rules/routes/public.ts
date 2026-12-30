// `GET /v1/public/rules?lang=fr|en` (009 CL-15; D14) [US-055] [FR-168] [FR-170] [NFR-021]: the public "Rules and sources".
// No authorizer, no session, no staff guard. Returns the published version in force today (Europe/Paris) and, when one
// exists, the next scheduled published version (`upcoming`). A draft is never read; no editor name or `sub` is ever
// copied (`public-view.ts`). Nothing published: 200 `{ status: 'not_published' }`. `Cache-Control: public, max-age=300`.
import {
  PublicRulesQuerySchema,
  PublicRulesSchema,
  type PublicRules,
} from '@truffe-pet-health/shared/api/rules';
import { RULES_PACK_ID, RULES_PUBLIC_MAX_AGE_SEC } from '@truffe-pet-health/shared/rules/limits';
import { json, parseResponseBody, type HttpResponse } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import {
  loadContent,
  readCatalog,
  selectForDate,
  verificationDates,
  type Catalog,
  type CatalogEntry,
} from '../catalog.ts';
import { guarded, rulesNow, rulesToday } from '../common.ts';
import { toPublicVersion } from '../public-view.ts';
import type { RulesLang } from '../view.ts';

export const PUBLIC_CACHE_CONTROL = `public, max-age=${RULES_PUBLIC_MAX_AGE_SEC}`;

/** The next scheduled published version: earliest `effectiveFrom` after today, the last published on a tie. */
function upcomingEntry(
  catalog: Catalog,
  today: string,
  currentId: string,
): CatalogEntry | undefined {
  let best: CatalogEntry | undefined;
  for (const e of catalog.published) {
    if (e.effectiveFrom <= today || e.versionId === currentId) continue;
    if (
      best === undefined ||
      e.effectiveFrom < best.effectiveFrom ||
      (e.effectiveFrom === best.effectiveFrom &&
        Date.parse(e.publishedAt) > Date.parse(best.publishedAt))
    ) {
      best = e;
    }
  }
  return best;
}

const cached = (response: HttpResponse): HttpResponse => ({
  ...response,
  headers: { ...response.headers, 'cache-control': PUBLIC_CACHE_CONTROL },
});

export const getPublicRules = route<undefined, { lang: RulesLang }, undefined, true>(
  { public: true, schemas: { query: PublicRulesQuerySchema } },
  ({ query, correlationId }) =>
    guarded(correlationId, async () => {
      const lang = query.lang;
      const today = rulesToday(rulesNow());
      const catalog = await readCatalog();
      const selected = selectForDate(catalog, today, today);
      let body: PublicRules;
      if (selected === null) {
        body = { status: 'not_published', packId: catalog.packId || RULES_PACK_ID };
      } else {
        const currentContent = await loadContent(selected.entry, catalog.packId);
        const current = toPublicVersion(
          selected.entry,
          currentContent,
          verificationDates(catalog, selected.entry.versionId),
          lang,
          today,
        );
        const next = upcomingEntry(catalog, today, selected.entry.versionId);
        const upcoming =
          next === undefined
            ? undefined
            : toPublicVersion(
                next,
                await loadContent(next, catalog.packId),
                verificationDates(catalog, next.versionId),
                lang,
                today,
              );
        body = {
          status: 'published',
          packId: catalog.packId,
          lang,
          current,
          ...(upcoming === undefined ? {} : { upcoming }),
        };
      }
      logger.info('rules public served', {
        event: 'RulesPublicServed',
        correlationId,
        lang,
        status: body.status,
      });
      return cached(json(200, parseResponseBody(PublicRulesSchema, body), { correlationId }));
    }),
);
