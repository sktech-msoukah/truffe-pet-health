// `GET /v1/travel-plans/{tripId}` (010 CL-15, CL-21; AP-76) [FR-164] [FR-160] [FR-171] [NFR-010]: an UPCOMING trip is
// evaluated again and a result is stored only when its hash changed (trigger `view`, NEVER a notification, OQ-13). A past
// trip (`lastDay < today` in the owner's zone) returns its latest stored result. If the conditional store loses to another
// writer the answer still shows the fresh evaluation. Another user's trip is 404 (the key is the caller's partition).
// `ETag` = `"v<version>"`. Logs: ids, codes and counts only.
import { TravelPlanGetQuerySchema, TripIdParamsSchema } from '@truffe-pet-health/shared/api/travel';
import { etagHeaders } from '../../pets/common.ts';
import { NotFoundError, ServiceUnavailableError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { guarded, rulesNow } from '../../rules/common.ts';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { evaluateTrip } from '../evaluate.ts';
import { evaluationOrThrow, logCheckFailed, tripHashOf, tripInputOf } from '../plan-common.ts';
import { buildPlanView, isPast, type FreshResult } from '../plan-view.ts';
import { readTravelProfile } from '../profile.ts';
import { getTrip } from '../repository.ts';
import { storeEvaluation } from '../write.ts';

export const getTravelPlan = route<
  { tripId: string },
  { lang?: 'fr' | 'en' | undefined },
  undefined
>(
  { schemas: { path: TripIdParamsSchema, query: TravelPlanGetQuerySchema } },
  ({ auth, path, query, correlationId }) =>
    guarded(correlationId, async () => {
      const sub = auth.sub;
      const now = rulesNow();
      let trip = await getTrip(sub, path.tripId);
      if (trip === undefined) throw new NotFoundError();
      const owner = await readTravelProfile(sub);
      const profile = { ...owner, ...(query.lang === undefined ? {} : { lang: query.lang }) };
      const today = todayInZone(profile.timeZone, now);

      let fresh: FreshResult | undefined;
      if (!isPast(trip, today)) {
        const outcome = await evaluateTrip({
          sub,
          petIds: (trip.petIds as string[] | undefined) ?? [],
          trip: tripInputOf(trip),
          profileZone: profile.timeZone,
        });
        // A pet that is gone or an entry time the rules no longer accept: the stored result is shown (F-16).
        if (outcome.status !== 'ok') logCheckFailed(outcome, 'view', correlationId);
        if (outcome.status === 'ok') {
          const ev = evaluationOrThrow(outcome);
          fresh = {
            core: ev.core,
            evaluatedAt: now.toISOString(),
            content: ev.content,
            pets: ev.pets,
          };
          if (ev.resultHash !== tripHashOf(trip)) {
            try {
              const stored = await storeEvaluation({
                sub,
                trip,
                core: ev.core,
                resultHash: ev.resultHash,
                entry: { zone: ev.entryPoint.zone, at: ev.entryPoint.at },
                trigger: 'view',
                now,
              });
              if (stored.status === 'stored' || stored.status === 'unchanged') trip = stored.trip;
            } catch (err) {
              if (!(err instanceof ServiceUnavailableError)) throw err;
              logger.warn('TripViewStoreSkipped', { event: 'TripViewStoreSkipped', correlationId });
            }
          }
        }
      }
      const view = await buildPlanView({ sub, trip, profile, today, now, fresh });
      return json(200, view, { correlationId, headers: etagHeaders(Number(trip.version)) });
    }),
);

export default getTravelPlan;
