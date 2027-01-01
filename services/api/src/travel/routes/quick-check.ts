// `POST /v1/travel-checks` (010 CL-04 to CL-14, CL-25, CL-27) [FR-165] [FR-160] [FR-163] [FR-166] [NFR-010] [NFR-011]:
// evaluates a trip for the caller's pets and stores NOTHING. `Cache-Control: no-store`. A pet of another user, missing or
// being deleted gives 404 (no oracle). Logs: counts and codes only.
import {
  TravelCheckInputSchema,
  TravelCheckResultSchema,
  type TravelCheckInput,
} from '@truffe-pet-health/shared/api/travel';
import { incrementMetric } from '../../metrics/direct.ts';
import { NotFoundError, ValidationError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { guarded, rulesNow } from '../../rules/common.ts';
import { assertEntryDate, destinationToday } from '../dates.ts';
import { evaluateTrip } from '../evaluate.ts';
import { logCheckFailed } from '../plan-common.ts';
import { readTravelProfile } from '../profile.ts';
import { TRAVEL_CHECK_RATE_LIMIT } from '../rate-limits.ts';
import { toCheckResultView } from '../view.ts';

export const runTravelCheck = route<undefined, undefined, TravelCheckInput>(
  { schemas: { body: TravelCheckInputSchema }, rateLimit: TRAVEL_CHECK_RATE_LIMIT },
  ({ auth, body, correlationId }) =>
    guarded(correlationId, async () => {
      const profile = await readTravelProfile(auth.sub);
      assertEntryDate(body.entryDate, await destinationToday(body, profile.timeZone));
      const outcome = await evaluateTrip({
        sub: auth.sub,
        petIds: body.petIds,
        trip: body,
        profileZone: profile.timeZone,
      });
      if (outcome.status !== 'ok') logCheckFailed(outcome, 'quick_check', correlationId);
      if (outcome.status === 'invalid') {
        throw new ValidationError({
          details: { issues: [{ path: ['body', outcome.field], code: outcome.code }] },
        });
      }
      if (outcome.status !== 'ok') throw new NotFoundError();
      const { evaluation } = outcome;
      const view = parseResponseBody(
        TravelCheckResultSchema,
        toCheckResultView(
          evaluation.core,
          rulesNow().toISOString(),
          evaluation.content,
          profile.lang,
        ),
      );
      await incrementMetric('travelChecks', 'quick');
      return json(200, view, { correlationId });
    }),
);

export default runTravelCheck;
