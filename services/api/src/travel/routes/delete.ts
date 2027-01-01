// `DELETE /v1/travel-plans/{tripId}` (010 CL-19, CL-20; data-model 3 "Delete trip") [FR-164] [NFR-034]: `If-Match` required
// (stale: 409 `VERSION_CONFLICT` with `details.current`). ONE transaction deletes the trip, its pet links, its results
// (<= 10, keys read strongly consistent) and decrements `tripCount`; then, outside it and idempotent, the pending trip series
// (default and deadline reminders) are cancelled through the 004 cancel helper `cancelTripSeries` (a Query per pet of the
// trip, no GSI1, no BatchGetItem). A cancel failure is logged, never undoes the delete. A pending `NE#TRIPCHG#` entry is
// left to the sender (`TRIP_GONE`). Another user's trip is 404. Answers 204.
import { TripIdParamsSchema } from '@truffe-pet-health/shared/api/travel';
import { expectedVersion } from '../../pets/common.ts';
import { NotFoundError } from '../../platform/errors.ts';
import { noContent } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { cancelTripSeries } from '../../reminders/series.ts';
import { guarded, rulesNow } from '../../rules/common.ts';
import { admitWrite, versionConflict } from '../plan-common.ts';
import { readTravelProfile } from '../profile.ts';
import { getTrip } from '../repository.ts';
import { TripWriteError, deleteTripTx } from '../write.ts';

export const deleteTravelPlan = route<{ tripId: string }, undefined, undefined>(
  { schemas: { path: TripIdParamsSchema } },
  ({ auth, path, event, context, correlationId }) =>
    guarded(correlationId, async () => {
      const sub = auth.sub;
      const now = rulesNow();
      const expected = expectedVersion(event.headers ?? {});
      const stored = await getTrip(sub, path.tripId);
      if (stored === undefined) throw new NotFoundError();
      if (Number(stored.version) !== expected) {
        throw await versionConflict(sub, stored, await readTravelProfile(sub), now);
      }
      const limited = await admitWrite(event, context, correlationId);
      if (limited !== undefined) return limited;
      try {
        await deleteTripTx({ sub, stored });
      } catch (err) {
        if (!(err instanceof TripWriteError)) throw err;
        if (err.kind === 'gone') throw new NotFoundError();
        throw await versionConflict(sub, err.current ?? stored, await readTravelProfile(sub), now);
      }
      logger.info('travel plan deleted', {
        event: 'TravelPlanDeleted',
        correlationId,
        tripId: path.tripId,
      });
      try {
        await cancelTripSeries({
          sub,
          tripId: path.tripId,
          petIds: (stored.petIds as string[] | undefined) ?? [],
          now,
        });
      } catch (err) {
        logger.error('TripSeriesCancelFailed', {
          event: 'TripSeriesCancelFailed',
          correlationId,
          tripId: path.tripId,
          errorName: err instanceof Error ? err.name : 'unknown',
        });
      }
      return noContent({ correlationId });
    }),
);

export default deleteTravelPlan;
