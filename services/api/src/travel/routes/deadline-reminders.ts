// `POST /v1/travel-plans/{tripId}/deadline-reminders` (010 CL-21, D10; AP-80) [US-056] [FR-171] [NFR-010] [NFR-011]
// [NFR-034]: creates the deadline reminders the owner confirmed (`proposalIds`, 1 to 20), nothing else. Owner only (404
// for another user's trip). The proposals are derived again from the latest stored result: an id that is not in the
// current list is 409 `RESOURCE_READ_ONLY { reason: 'proposal_outdated', proposals }`. Each reminder goes through the 004
// `createSeries` with a deterministic key, so a second call (or "create all" after one by one) creates nothing twice and
// answers the existing ones. The `Idempotency-Key` header is required and validated; the keys of the series are derived
// from the proposals, so a retry is safe with any key. Logs: ids and counts only.
import {
  DeadlineRemindersRequestSchema,
  DeadlineRemindersResponseSchema,
  TripIdParamsSchema,
  type DeadlineRemindersRequest,
} from '@truffe-pet-health/shared/api/travel';
import { ReminderIdempotencyKeySchema } from '@truffe-pet-health/shared/api/reminders';
import { NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { validationFailed } from '../../platform/middleware/validate.ts';
import { loadOwnedPets, summaryOf } from '../facts.ts';
import { readTravelProfile } from '../profile.ts';
import { TRAVEL_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import {
  createDeadlineReminders,
  deriveProposals,
  withCreatedFlags,
  type ReminderPet,
} from '../reminders.ts';
import { getLatestResult, getTrip } from '../repository.ts';
import { resultFromItem } from '../view.ts';

let clock: () => Date = () => new Date();
/** Tests only. */
export const setDeadlineRemindersClock = (fn: (() => Date) | undefined): void => {
  clock = fn ?? (() => new Date());
};

const assertIdempotencyKey = (headers: Record<string, string | undefined>): void => {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  if (ReminderIdempotencyKeySchema.safeParse(raw).success) return;
  throw validationFailed([
    {
      path: ['header', 'Idempotency-Key'],
      code: raw === undefined ? 'required' : 'invalid_format',
    },
  ]);
};

export default route<{ tripId: string }, undefined, DeadlineRemindersRequest>(
  {
    schemas: { path: TripIdParamsSchema, body: DeadlineRemindersRequestSchema },
    rateLimit: TRAVEL_WRITE_RATE_LIMIT,
  },
  async ({ auth, path, body, event, correlationId }) => {
    assertIdempotencyKey(event.headers ?? {});
    const sub = auth.sub;
    const now = clock();
    const trip = await getTrip(sub, path.tripId, true);
    if (trip?.ownerId !== sub) throw new NotFoundError();
    const petIds = Array.isArray(trip.petIds) ? (trip.petIds as string[]) : [];
    const [owned, latest, owner] = await Promise.all([
      loadOwnedPets(sub, petIds),
      getLatestResult(sub, path.tripId),
      readTravelProfile(sub),
    ]);
    if (owned.status !== 'ok') throw new NotFoundError();
    const pets: ReminderPet[] = owned.pets.map((p) => {
      const s = summaryOf(p);
      return { petId: s.petId, status: s.status, name: s.name };
    });
    const current =
      latest === undefined
        ? []
        : await withCreatedFlags(
            sub,
            path.tripId,
            deriveProposals({
              sub,
              trip: { tripId: path.tripId, destination: String(trip.destination) },
              result: resultFromItem(latest),
              pets,
              owner,
              now,
            }),
          );

    const chosen = body.proposalIds.map((id) => current.find((p) => p.proposalId === id));
    if (chosen.some((p) => p === undefined)) {
      throw new ResourceReadOnlyError({
        details: {
          reason: 'proposal_outdated',
          proposals: parseResponseBody(DeadlineRemindersResponseSchema, {
            created: [],
            existing: [],
            proposals: current,
          }).proposals,
        },
      });
    }
    const outcome = await createDeadlineReminders({
      sub,
      tripId: path.tripId,
      chosen: chosen.filter((p) => p !== undefined),
      now,
      ...(correlationId === undefined ? {} : { correlationId }),
    });
    const createdIds = new Set(outcome.created.map((r) => r.proposalId));
    const proposals = current.map((p) =>
      createdIds.has(p.proposalId)
        ? {
            ...p,
            created: true,
            seriesId: outcome.created.find((r) => r.proposalId === p.proposalId)!.seriesId,
          }
        : p,
    );
    return json(
      200,
      parseResponseBody(DeadlineRemindersResponseSchema, { ...outcome, proposals }),
      { correlationId },
    );
  },
);
