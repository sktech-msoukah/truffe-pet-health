# Quickstart: 010-travel-readiness (reviewer and verifier run book)

Use this to check the slice locally and on dev. Never point any of it at `*-prod-*`.

## 1. Local checks

```bash
# from PROJECT_DIR
npm run lint && npm run typecheck && npm run format:check && npm test
npm test -w @truffe-pet-health/rules-engine          # travel reference cases (the 20 of 009 + the 010 ones) and checklist tests
npm test -w @truffe-pet-health/api -- travel          # facts, evaluate, routes, reevaluator, fan-out, purge unit
npm run i18n:check -w @truffe-pet-health/shared       # includes the lazy travel and rules-travel files
(cd infra && npx cdk synth -c env=dev)                # one stream mapping, one queue without consumer, no alarm, no schedule
npx playwright test                                   # full suite, 4 projects (required before the PR)
```

Expected:
- every `kind: travel` case is green, and through the service path (T034) the checklist overall equals the engine overall;
- `infra/test/travel.test.ts` asserts:
  - the filters (4);
  - `ParallelizationFactor 1`;
  - no `ReservedConcurrentExecutions`;
  - the self-invoke policy on the function's own ARN only;
  - no `AWS::CloudWatch::Alarm` added.

## 2. Dev walkthrough (after merge, auto-deploy dev)

Prerequisites: the 005/007 main dev user and the pet "Rex" (never deleted), a token from the acceptance helper, and the base URL from the stack outputs.

1. `GET /v1/travel/coverage` returns `available` with version `2026.1`, 27 + 2 destinations, and `IE` with `echinococcus: true`.
2. `POST /v1/travel-checks` for Rex to `ES` with an entry 60 days ahead, no time, returns `overall` and the version `2026.1` with `selection: effective`. Nothing appears in `GET /v1/travel-plans`.
3. `POST /v1/travel-plans` (Idempotency-Key) to `IE` with an entry 30 h ahead at 10:00 returns `action_needed` (echinococcus missing).
   - The window is shown in Europe/Dublin.
   - A default reminder exists (`GET /v1/reminders` lists a series with `kind: trip` and `sourceTripId`; also returned in the trip view `defaultReminder`), unless no lead date is in the future.
4. Record a vet echinococcus treatment for Rex now minus 1 h with `timeZone: Europe/Dublin`, through the 005 route. Within 60 s:
   - `GET /v1/notifications` shows `trip_result_changed` (`action_needed` to `pass`);
   - `GET /v1/travel-plans/{id}/results` lists 2 results, each with `rules.version`.
5. `GET /v1/dashboard` shows `trips[0]` with `overall: pass`. `GET /v1/calendar?from…to…` shows `trips[]`.
6. `DELETE /v1/travel-plans/{id}` (If-Match) returns 204. Its pending trip reminders are cancelled. Restore the treatment record you created (delete it).

Sign-ups: 0 (the cross-account check reuses the existing second dev user if present, else it is skipped as ENV-BLOCKED). No rules publication on dev: the publication fan-out is proven by depth tests only.

## 3. Operator checks

- Logs Insights (operator dashboard widget): `TripReevaluated`, `TripFanoutProgress`, `TripReevaluationFailed`, `TravelCheckFailed`.
- Failure queue `truffe-pet-health-dev-trip-reevaluation-failed`: should be empty. A message holds the failed stream batch metadata or the fan-out cursor. Re-drive by hand (runbook `docs/runbooks/travel.md`).
- Shard count: `aws dynamodbstreams describe-stream --stream-arn <main table stream>` (read-only; record it in the dev verification).
