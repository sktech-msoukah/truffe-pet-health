// `POST /v1/travel-plans` (010 CL-19, CL-20; data-model 3 "Create trip", T002 F-06, F-07, F-12) [US-054] [FR-158] [FR-164]
// [FR-169] [NFR-034]: validates (CL-01, CL-02, CL-06), evaluates (trigger `create`), writes ONE transaction (trip with its
// `requestHash` and `defaultReminder`, pet links, first result, `tripCount`, a `META` ConditionCheck per pet), then
// creates the default reminder through 004 `createSeries` and answers 201 with the plan and an `ETag`.
// `tripId = idFromKey(sub, 'trip', Idempotency-Key)`. Order: replay check (same `requestHash` -> 200 `Idempotent-Replay:
// true`, the default series is created again, idempotent by key; another body -> 409 `VERSION_CONFLICT`
// `details.reason: idempotency_key_reused`) -> rate limit `travel-write-sub` -> validation and evaluation -> write.
// The 101st trip is 409 `LIMIT_REACHED`. Another user's pet is 404. Logs: ids and codes only.
import { TravelPlanInputSchema, type TravelPlanInput } from '@truffe-pet-health/shared/api/travel';
import { ID_SCOPES } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { idempotencyKeyOf } from '../../imports/routes/common.ts';
import { canonicalRequestHash } from '../../imports/repository.ts';
import { etagHeaders } from '../../pets/common.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { json } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { guarded, rulesNow } from '../../rules/common.ts';
import { assertEntryDate, destinationToday } from '../dates.ts';
import { evaluateTrip } from '../evaluate.ts';
import { loadOwnedPets, summaryOf } from '../facts.ts';
import { admitWrite, evaluationOrThrow, idempotencyKeyReused, planFields } from '../plan-common.ts';
import { buildPlanView } from '../plan-view.ts';
import { readTravelProfile, type TravelProfile } from '../profile.ts';
import {
  createDefaultReminder,
  planDefaultReminder,
  type DefaultReminderPlan,
} from '../reminders.ts';
import { getTrip, type TripItem } from '../repository.ts';
import {
  buildResultItem,
  buildTripItem,
  createTripTx,
  latestOf,
  type TripFields,
} from '../write.ts';

const reminderSource = (trip: TripItem) => ({
  tripId: String(trip.tripId),
  destination: String(trip.destination),
  entryDate: String(trip.entryDate),
  entryTime: typeof trip.entryTime === 'string' ? trip.entryTime : null,
  entryAtUtc: String(trip.entryAtUtc),
  petIds: (trip.petIds as string[] | undefined) ?? [],
});

/** Runs the 004 `createSeries` of the default reminder; a failure is logged, the replay of the request runs it again. */
async function ensureDefaultReminder(
  plan: DefaultReminderPlan | undefined,
  correlationId: string | undefined,
): Promise<void> {
  if (plan === undefined) return;
  try {
    await createDefaultReminder(plan);
  } catch (err) {
    logger.warn('TripDefaultReminderFailed', {
      event: 'TripDefaultReminderFailed',
      correlationId,
      errorName: err instanceof Error ? err.name : 'unknown',
    });
  }
}

export const createTravelPlan = route<undefined, undefined, TravelPlanInput>(
  { schemas: { body: TravelPlanInputSchema } },
  ({ auth, body, event, context, correlationId }) =>
    guarded(correlationId, async () => {
      const sub = auth.sub;
      const now = rulesNow();
      const tripId = idFromKey(sub, ID_SCOPES.trip, idempotencyKeyOf(event.headers ?? {}));
      const requestHash = canonicalRequestHash(body);
      const profile: TravelProfile = await readTravelProfile(sub);
      const today = todayInZone(profile.timeZone, now);

      const replay = async (existing: TripItem) => {
        if (existing.requestHash !== requestHash) throw idempotencyKeyReused();
        // F-12: the default series may be missing after a crash between the commit and `createSeries`.
        const stored = existing.defaultReminder as { deleted?: boolean } | undefined;
        if (stored !== undefined && stored.deleted !== true) {
          const owned = await loadOwnedPets(sub, (existing.petIds as string[] | undefined) ?? []);
          if (owned.status === 'ok') {
            await ensureDefaultReminder(
              planDefaultReminder({
                sub,
                trip: reminderSource(existing),
                pets: owned.pets.map(summaryOf),
                owner: profile,
                now,
                correlationId,
              }),
              correlationId,
            );
          }
        }
        const view = await buildPlanView({ sub, trip: existing, profile, today, now });
        return json(200, view, {
          correlationId,
          headers: { ...etagHeaders(Number(existing.version)), 'idempotent-replay': 'true' },
        });
      };

      // 1. Replay first: a retried request never fails on a rate limit or on a date that has since passed.
      const existing = await getTrip(sub, tripId);
      if (existing !== undefined) return replay(existing);

      // 2. Rate limit, then validation and evaluation.
      const limited = await admitWrite(event, context, correlationId);
      if (limited !== undefined) return limited;
      assertEntryDate(body.entryDate, await destinationToday(body, profile.timeZone));
      const ev = evaluationOrThrow(
        await evaluateTrip({
          sub,
          petIds: body.petIds,
          trip: body,
          profileZone: profile.timeZone,
        }),
      );

      // 3. One transaction.
      const fields: TripFields = {
        ...planFields(body),
        entryZone: ev.entryPoint.zone,
        entryAtUtc: ev.entryPoint.at,
      };
      const evaluatedAt = now.toISOString();
      const plan = planDefaultReminder({
        sub,
        trip: {
          tripId,
          destination: fields.destination,
          entryDate: fields.entryDate,
          entryTime: fields.entryTime,
          entryAtUtc: fields.entryAtUtc,
          petIds: fields.petIds,
        },
        pets: ev.pets,
        owner: profile,
        now,
        correlationId,
      });
      const trip = buildTripItem({
        sub,
        tripId,
        fields,
        latest: latestOf(ev.core, ev.resultHash, evaluatedAt),
        requestHash,
        defaultReminder: plan?.field,
        now,
      });
      const outcome = await createTripTx({
        sub,
        trip,
        result: buildResultItem({
          sub,
          tripId,
          evaluatedAt,
          trigger: 'create',
          core: ev.core,
          resultHash: ev.resultHash,
        }),
        now,
      });
      if (outcome.status === 'exists') {
        // Lost the race against the same key: the stored item decides (replay or 409).
        const raced = outcome.item ?? (await getTrip(sub, tripId));
        if (raced === undefined) throw idempotencyKeyReused();
        return replay(raced);
      }

      logger.info('travel plan created', {
        event: 'TravelPlanCreated',
        correlationId,
        tripId,
        petCount: fields.petIds.length,
        overall: ev.core.overall,
      });
      await ensureDefaultReminder(plan, correlationId);
      const view = await buildPlanView({
        sub,
        trip,
        profile,
        today,
        now,
        fresh: { core: ev.core, evaluatedAt, content: ev.content, pets: ev.pets },
      });
      return json(201, view, { correlationId, headers: etagHeaders(1) });
    }),
);

export default createTravelPlan;
