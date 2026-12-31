// `GET /v1/travel-plans/{tripId}/results?before=` (010 CL-12; AP-79, T002 F-13) [FR-164] [FR-169] [NFR-010]: the stored
// results of a trip, newest first, at most 10, each with the rules version it used. The legal basis, the links and the
// national notes are read from the IMMUTABLE content of that version in the caller's language. Another user's trip is 404.
import {
  TravelResultsListSchema,
  TravelResultsQuerySchema,
  TripIdParamsSchema,
} from '@truffe-pet-health/shared/api/travel';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { NotFoundError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { guarded } from '../../rules/common.ts';
import { readTravelProfile } from '../profile.ts';
import { getTrip, queryResultsHistory } from '../repository.ts';
import { loadResultContent, resultFromItem, toStoredResultView } from '../view.ts';

export const listTravelPlanResults = route<
  { tripId: string },
  { before?: string | undefined },
  undefined
>(
  { schemas: { path: TripIdParamsSchema, query: TravelResultsQuerySchema } },
  ({ auth, path, query, correlationId }) =>
    guarded(correlationId, async () => {
      const sub = auth.sub;
      if ((await getTrip(sub, path.tripId)) === undefined) throw new NotFoundError();
      const [profile, items] = await Promise.all([
        readTravelProfile(sub),
        queryResultsHistory(sub, path.tripId, query.before),
      ]);
      const contents = new Map<string, RulesVersionContent | null>();
      const out = [];
      for (const item of items) {
        const record = resultFromItem(item);
        const version = record.rules?.version ?? '';
        if (!contents.has(version)) contents.set(version, await loadResultContent(record.rules));
        out.push(toStoredResultView(record, contents.get(version) ?? null, profile.lang));
      }
      return json(200, parseResponseBody(TravelResultsListSchema, { items: out }), {
        correlationId,
      });
    }),
);

export default listTravelPlanResults;
