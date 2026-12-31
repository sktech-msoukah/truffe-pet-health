// `GET /v1/travel/coverage?date=` (010 CL-03) [FR-159] [FR-158]: the origins, destinations and options of the rules
// version selected for `date` (default today, Europe/Paris; from today to today + TRIP_HORIZON_MONTHS). Nothing published or an
// unusable content: `{ status: 'rules_unavailable' }`. `Cache-Control: private, max-age=300`. Every value comes from the
// published content (never written here).
import {
  TravelCoverageQuerySchema,
  TravelCoverageSchema,
  type TravelCoverage,
} from '@truffe-pet-health/shared/api/travel';
import { rulesUsed } from '@truffe-pet-health/rules-engine';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import { json, parseResponseBody, type HttpResponse } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { RulesContentInvalid, readCatalog, resolveEngineVersion } from '../../rules/catalog.ts';
import { guarded, rulesNow, rulesToday } from '../../rules/common.ts';
import { assertEntryDate } from '../dates.ts';
import type { TravelLang } from '../view.ts';
import { readTravelProfile } from '../profile.ts';

export const COVERAGE_CACHE_CONTROL = 'private, max-age=300';

const UNAVAILABLE: TravelCoverage = { status: 'rules_unavailable' };

export const getTravelCoverage = route<undefined, { date?: string | undefined }>(
  { schemas: { query: TravelCoverageQuerySchema } },
  ({ auth, query, correlationId }) =>
    guarded(correlationId, async () => {
      const today = rulesToday(rulesNow());
      const date = query.date ?? today;
      if (query.date !== undefined) assertEntryDate(date, today, 'query');
      const { lang } = await readTravelProfile(auth.sub);
      const body = await coverageFor(date, today, lang);
      const view = parseResponseBody(TravelCoverageSchema, body);
      const res: HttpResponse = json(200, view, { correlationId });
      return { ...res, headers: { ...res.headers, 'cache-control': COVERAGE_CACHE_CONTROL } };
    }),
);

async function coverageFor(date: string, today: string, lang: TravelLang): Promise<TravelCoverage> {
  let version;
  try {
    const catalog = await readCatalog();
    version = await resolveEngineVersion(catalog, date, today);
  } catch (err) {
    if (err instanceof RulesContentInvalid) return UNAVAILABLE;
    throw err;
  }
  if (version === null) return UNAVAILABLE;
  const { content } = version;
  const codes = RULE_CODES.filter((c) => c in content.rules);
  const { ruleCodes: _codes, ...rules } = rulesUsed(version, codes, today);
  const notes = (code: string): number =>
    content.nationalNotes.filter((n) => n.destination === code).length;
  const ech = content.rules['RULE-ECH-1'].params;
  return {
    status: 'available',
    rules,
    origins: content.coverage.origins,
    destinations: content.coverage.destinations.map((code) => ({
      code,
      zone: content.countryZones[code] ?? '',
      echinococcus: ech.territories.includes(code),
      nationalNotes: notes(code),
    })),
    echinococcusSpecies: ech.species,
    maxAnimals: content.rules['RULE-NB-1'].params.maxAnimals,
    notCoveredLink: {
      label: content.coverage.notCoveredLink.label[lang],
      url: content.coverage.notCoveredLink.url,
    },
  };
}

export default getTravelCoverage;
