// `PUT /v1/travel-plans/{tripId}` (010 CL-19, CL-20; data-model 3 "Update trip", T002 F-07, F-08, F-10) [US-054] [FR-158]
// [FR-164] [NFR-034]: replaces the whole input. `If-Match` is required: a stale version is 409 `VERSION_CONFLICT` with
// `details.current`; an identical body is 400 `no_changes`; a past trip (`lastDay < today`, owner's zone) is 409
// `RESOURCE_READ_ONLY { reason: 'trip_past' }`. The trip is evaluated again (trigger `update`, NEVER a notification) and ONE
// transaction rewrites the trip, moves the pet links whose key changed (equal keys: no operation), stores the result when
// the hash changed (oldest beyond the newest 9 deleted) and ConditionChecks the pets added. The default reminder is then
// re-anchored (CL-20): only an unchanged pending series is moved or cancelled, a deleted one is never recreated.
// Another user's trip is 404. Logs: ids and codes only.
import {
  TravelPlanInputSchema,
  TripIdParamsSchema,
  type TravelPlanInput,
} from '@truffe-pet-health/shared/api/travel';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import { NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { validationFailed } from '../../platform/middleware/validate.ts';
import { guarded, rulesNow } from '../../rules/common.ts';
import { assertEntryDate, destinationToday } from '../dates.ts';
import { evaluateTrip } from '../evaluate.ts';
import {
  admitWrite,
  evaluationOrThrow,
  planFields,
  tripHashOf,
  versionConflict,
} from '../plan-common.ts';
import { buildPlanView, isPast } from '../plan-view.ts';
import { readTravelProfile } from '../profile.ts';
import {
  applyDefaultReminderChange,
  cancelRemovedPetsDeadlineSeries,
  resolveDefaultReminderUpdate,
  type DefaultReminderChange,
} from '../reminders.ts';
import { getTrip, type TripItem } from '../repository.ts';
import {
  TripWriteError,
  buildResultItem,
  fieldsOf,
  latestOf,
  updateTripTx,
  type TripFields,
} from '../write.ts';

const sameInput = (a: TripFields, b: ReturnType<typeof planFields>): boolean =>
  a.name === b.name &&
  a.origin === b.origin &&
  a.destination === b.destination &&
  a.directFromOrigin === b.directFromOrigin &&
  a.entryDate === b.entryDate &&
  a.entryTime === b.entryTime &&
  a.returnDate === b.returnDate &&
  a.petIds.length === b.petIds.length &&
  a.petIds.every((id, i) => id === b.petIds[i]);

/** The 004 side of a default reminder change, after the commit: cancel by key (no GSI1), then create. Both idempotent. */
async function applyReminderChange(
  sub: string,
  change: DefaultReminderChange,
  correlationId: string | undefined,
): Promise<void> {
  try {
    await applyDefaultReminderChange(sub, change, correlationId);
  } catch (err) {
    logger.warn('TripDefaultReminderFailed', {
      event: 'TripDefaultReminderFailed',
      correlationId,
      errorName: err instanceof Error ? err.name : 'unknown',
    });
  }
}

export const updateTravelPlan = route<{ tripId: string }, undefined, TravelPlanInput>(
  { schemas: { path: TripIdParamsSchema, body: TravelPlanInputSchema } },
  ({ auth, path, body, event, context, correlationId }) =>
    guarded(correlationId, async () => {
      const sub = auth.sub;
      const now = rulesNow();
      const expected = expectedVersion(event.headers ?? {});
      const stored = await getTrip(sub, path.tripId);
      if (stored === undefined) throw new NotFoundError();
      const profile = await readTravelProfile(sub);
      const today = todayInZone(profile.timeZone, now);
      if (isPast(stored, today)) {
        throw new ResourceReadOnlyError({ details: { reason: 'trip_past' } });
      }
      if (Number(stored.version) !== expected) {
        throw await versionConflict(sub, stored, profile, now);
      }
      const input = planFields(body);
      if (sameInput(fieldsOf(stored), input)) {
        throw validationFailed([{ path: ['body'], code: 'no_changes' }]);
      }
      const limited = await admitWrite(event, context, correlationId);
      if (limited !== undefined) return limited;
      if (body.entryDate !== stored.entryDate) {
        assertEntryDate(body.entryDate, await destinationToday(body, profile.timeZone));
      }
      const ev = evaluationOrThrow(
        await evaluateTrip({
          sub,
          petIds: body.petIds,
          trip: body,
          profileZone: profile.timeZone,
        }),
      );

      const fields: TripFields = {
        ...input,
        entryZone: ev.entryPoint.zone,
        entryAtUtc: ev.entryPoint.at,
      };
      const evaluatedAt = now.toISOString();
      const result =
        ev.resultHash === tripHashOf(stored)
          ? undefined
          : {
              item: buildResultItem({
                sub,
                tripId: path.tripId,
                evaluatedAt,
                trigger: 'update',
                core: ev.core,
                resultHash: ev.resultHash,
              }),
              latest: latestOf(ev.core, ev.resultHash, evaluatedAt),
            };
      const change = await resolveDefaultReminderUpdate({
        sub,
        trip: {
          tripId: path.tripId,
          destination: fields.destination,
          entryDate: fields.entryDate,
          entryTime: fields.entryTime,
          entryAtUtc: fields.entryAtUtc,
          petIds: fields.petIds,
          defaultReminder: stored.defaultReminder as never,
        },
        pets: ev.pets,
        owner: profile,
        now,
        correlationId,
      });
      const args = {
        sub,
        stored,
        fields,
        result,
        today,
        now,
        ...(change.changed ? { defaultReminder: { field: change.field } } : {}),
      };
      let trip: TripItem;
      try {
        trip = await updateTripTx(args);
      } catch (err) {
        if (!(err instanceof TripWriteError)) throw err;
        if (err.kind === 'gone') throw new NotFoundError();
        if (err.kind === 'past')
          throw new ResourceReadOnlyError({ details: { reason: 'trip_past' } });
        throw await versionConflict(sub, err.current ?? stored, profile, now);
      }
      logger.info('travel plan updated', {
        event: 'TravelPlanUpdated',
        correlationId,
        tripId: path.tripId,
        stored: result !== undefined,
        overall: ev.core.overall,
      });
      await applyReminderChange(sub, change, correlationId);
      const storedPets = (stored.petIds as string[] | undefined) ?? [];
      const removedPetIds = storedPets.filter((id) => !fields.petIds.includes(id));
      if (removedPetIds.length > 0) {
        await cancelRemovedPetsDeadlineSeries({
          sub,
          tripId: path.tripId,
          removedPetIds,
          correlationId,
        });
      }
      const view = await buildPlanView({
        sub,
        trip,
        profile,
        today,
        now,
        fresh: { core: ev.core, evaluatedAt, content: ev.content, pets: ev.pets },
      });
      return json(200, view, { correlationId, headers: etagHeaders(Number(trip.version)) });
    }),
);

export default updateTravelPlan;
