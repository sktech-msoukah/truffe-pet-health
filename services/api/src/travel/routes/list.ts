// `GET /v1/travel-plans?scope=upcoming|past&cursor=` (010 CL-19; AP-33) [FR-164] [NFR-010] [NFR-004]: 20 plans per page, each
// with its latest summary. Upcoming (`lastDay >= today` in the owner's zone): every page of LSI1 (<= 100 trips), sorted
// by entry instant in memory, paged with an HMAC cursor carrying the offset and the `lastDay` floor of the first page.
// Past: newest last day first, the cursor is the signed `LastEvaluatedKey`. A cursor of another scope or user is
// 400 `INVALID_CURSOR`. Nothing is evaluated here (the summary is the stored `latest`).
import {
  TravelPlanListQuerySchema,
  TravelPlanListSchema,
} from '@truffe-pet-health/shared/api/travel';
import { pk } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { decodeCursor, encodeCursor } from '../../platform/cursor.ts';
import { InvalidCursorError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { guarded, rulesNow } from '../../rules/common.ts';
import { toSummary } from '../plan-view.ts';
import { readTravelProfile } from '../profile.ts';
import { queryPastTrips, queryUpcomingTrips } from '../repository.ts';

interface ListQuery {
  scope: 'upcoming' | 'past';
  cursor?: string | undefined;
}

export const listTravelPlans = route<undefined, ListQuery, undefined>(
  { schemas: { query: TravelPlanListQuerySchema } },
  ({ auth, query, correlationId }) =>
    guarded(correlationId, async () => {
      const sub = auth.sub;
      const now = rulesNow();
      const profile = await readTravelProfile(sub);
      const today = todayInZone(profile.timeZone, now);
      const q = `travel-plans:${query.scope}:${sub}`;
      const partitionKey = pk.user(sub);
      const size = TRAVEL_LIMITS.listPageSize;

      if (query.scope === 'past') {
        const startKey =
          query.cursor === undefined
            ? undefined
            : await decodeCursor(query.cursor, { q, partitionKey });
        const page = await queryPastTrips(sub, today, startKey, size);
        const nextCursor =
          page.lastEvaluatedKey === undefined
            ? null
            : await encodeCursor({ q, k: page.lastEvaluatedKey });
        return json(
          200,
          parseResponseBody(TravelPlanListSchema, {
            items: page.items.map((t) => toSummary(t, today)),
            nextCursor,
          }),
          { correlationId },
        );
      }

      let offset = 0;
      let floor = today;
      if (query.cursor !== undefined) {
        const key = await decodeCursor(query.cursor, { q, partitionKey });
        if (
          typeof key.offset !== 'number' ||
          !Number.isInteger(key.offset) ||
          key.offset < 0 ||
          typeof key.floor !== 'string'
        ) {
          throw new InvalidCursorError();
        }
        offset = key.offset;
        floor = key.floor;
      }
      const all = await queryUpcomingTrips(sub, floor);
      const items = all.slice(offset, offset + size);
      const next = offset + size;
      const nextCursor =
        next < all.length
          ? await encodeCursor({ q, k: { PK: partitionKey, offset: next, floor } })
          : null;
      return json(
        200,
        parseResponseBody(TravelPlanListSchema, {
          items: items.map((t) => toSummary(t, today)),
          nextCursor,
        }),
        { correlationId },
      );
    }),
);

export default listTravelPlans;
