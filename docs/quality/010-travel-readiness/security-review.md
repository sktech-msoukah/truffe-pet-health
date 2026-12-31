# Security review: 010-travel-readiness (T041)

Date: 2026-12-31 · Executor: aws-iam-security-engineer · Requirements: NFR-010, NFR-013, NFR-014, NFR-021 (FR-158 to FR-172, FR-046, CL-16, CL-19, CL-25, CL-27, CL-29, CR-10)

Inputs: spec.md, plan.md, data-model.md, contracts/openapi.yaml; [iam-precheck.md](iam-precheck.md) (T006), [iam-reconciliation.md](iam-reconciliation.md) (T032, PASS, F-4); code in `services/api/src/travel/**`, `services/api/src/reminders/series.ts` (new cancel helpers), `services/api/src/notifications/{sender,templates,write}.ts`, `services/api/src/platform/http.ts`, `packages/shared/src/{api/travel.ts,travel/limits.ts,time/instant.ts}`, `infra/lib/constructs/travel.ts`, `infra/lib/stacks/web-stack.ts`, `apps/web/src/travel/**`, `tests/acceptance/cross-account/registry.ts`, `tests/guards/no-ses-bedrock-in-travel.test.ts`. Diff base `68d5656`, branch `010-travel-readiness` at `6c9d41b`.

Mode: read-only. No product code change, no commit. **AWS: offline.** The SSO session was still expired at T032 and nothing in this review needs an AWS call; the IAM part relies on the synthesized-policy reconciliation of T032 (offline simulation, 42 / 42 role cases, 23 / 23 CFN cases) and on the current `infra/lib/constructs/travel.ts`. Nothing applied, no `*-prod-*` resource read.

## Verdict

**APPROVED.** No critical, high or medium finding. 1 low finding (input hygiene of the trip name, does not block the PR) and 5 informational notes. T032 F-4 is confirmed fixed (`REEVALUATOR_INDEXES = [LSI2]`).

| Severity | Count |
|---|---|
| Critical / High / Medium | 0 |
| Low | 1 (L-1) |
| Info | 5 (I-1 to I-5) |

Unit tests run (from `services/api`, foreground): `vitest run src/travel src/platform/http.test.ts src/reminders/series`. Result: **500 tests passed**.

## 1. Ownership on the 9 operations

Every route is JWT authorizer + session guard (`route()` default, no `public`, no `staff`). The trip key is always `keys.travelPlan(auth.sub, tripId)` (`repository.ts:18-30`), so a foreign `tripId` reads an empty key in the caller's own partition. Pets go through `loadOwnedPets(sub, petIds)` (`facts.ts:135-164`): missing, `ownerId !== sub` and `deleting` all give the same `pet_unavailable`, mapped to the same 404 (`plan-common.ts:31-39`). No oracle between "missing" and "someone else's".

| Route | Ownership check | Rate limit | Result |
|---|---|---|---|
| `GET /v1/travel/coverage` | No foreign id; reads the rules catalogue and the caller's profile (`lang`) | stage throttle | PASS (cache: section 7) |
| `POST /v1/travel-checks` | `evaluateTrip({ sub: auth.sub, petIds })` → foreign pet 404; stores nothing | `travel-check-sub` 60/h (route option) | PASS |
| `GET /v1/travel-plans` | `pk.user(sub)`; cursor HMAC-bound to `q = travel-plans:<scope>:<sub>` and `partitionKey` (`list.ts:34-37`), so another user's or scope's cursor is 400 `INVALID_CURSOR`; `offset`/`floor` are inside the signed payload | stage throttle | PASS |
| `POST /v1/travel-plans` | `tripId = idFromKey(sub, 'trip', Idempotency-Key)`; replay by own key; foreign pet 404; the transaction ConditionChecks each `PET#/META` with `ownerId = :sub AND status <> deleting` (`write.ts:314-320`), so a pet transferred or deleted between evaluation and write aborts | `travel-write-sub` 60/h after the replay check | PASS |
| `GET /v1/travel-plans/{tripId}` | `getTrip(sub, …)` → 404; re-evaluation uses `sub` and the trip's `petIds` | stage throttle | PASS |
| `PUT /v1/travel-plans/{tripId}` | `getTrip(sub, …)` → 404; new `petIds` re-checked by `evaluateTrip` (404) and by the ConditionCheck in the transaction | 60/h after If-Match and `no_changes` (I-3) | PASS |
| `DELETE /v1/travel-plans/{tripId}` | `getTrip(sub, …)` → 404; `deleteTripTx({ sub, stored })`; `cancelTripSeries` filtered on `ownerId === sub` (section 6) | 60/h after If-Match | PASS |
| `GET …/{tripId}/results` | `getTrip(sub, …)` → 404 before `queryResultsHistory(sub, …)` | stage throttle | PASS |
| `POST …/{tripId}/deadline-reminders` | `getTrip(sub, …, true)` and `trip.ownerId !== sub` → 404; `loadOwnedPets` → 404 | 60/h (route option) | PASS |

Cross-account: `tests/acceptance/cross-account/registry.ts:810-893` registers the 7 id-taking operations (including the foreign-`petIds` bodies of the quick check and the create) and lists coverage and the list in `selfOnlyRoutes`. The registry contract test (`tests/contract/cross-account-registry.test.ts`) enforces that every contract route is in one of the two lists. The live 404 proof is the T044 dev run.

## 2. Ownership in the worker (`trip-reevaluator`)

The owner never comes from the event.

- **Stream path** (`reevaluator.ts:83-250`): `classifyRecord` extracts only a `petId` (from the image `PK` matched by `^PET#([A-Za-z0-9]+)$`) or a `versionId` (from a `RulesCatalog` MODIFY). Owners come from the `TRIPREF#` links of that pet (`queryPetTrips`: `ownerId`, `tripId` projection, written by `createTripTx` with the caller's `sub`), then `getTrip(ref.sub, ref.tripId)` reads the trip in that owner's partition (absent → skipped). `reevaluateTrip` takes `sub = trip.ownerId` (`notify.ts:248`) and re-runs `loadOwnedPets(sub, petIds)`, so a pet that has changed owner or is `deleting` gives `pet_unavailable` and nothing is stored. The store transaction ConditionChecks `USER#<sub>/PROFILE.status = active` (`write.ts:769-775`).
- **Fan-out path** (`fanout.ts`): the self-invoke payload is parsed by a strict `FanoutEventSchema` (`kind`, `versionId` ≤ 64, `monthIndex` 0 to 36, `lastEvaluatedKey` string map); it carries no owner. Trips are listed from GSI2 `TRIPMONTH#<yyyy-mm>` (KEYS_ONLY) and read with `BatchGetItem` on their own `PK`/`SK`; the owner is again `trip.ownerId`. Only principals with `lambda:InvokeFunction` on the function (itself, by IAM) can send this payload.
- TTL and service removals are ignored twice (filter `userIdentity.principalId notExists` and the `REMOVE && userIdentity !== undefined` code check, F-14).
- Defence in depth: `trip.ownerId` is trusted, not cross-checked against the item `PK` (I-4).

PASS.

## 3. Input handling

| Input | Handling | Result |
|---|---|---|
| `tripId`, `petIds[]` | `Id26Schema`; `petIds` 1 to 10, `duplicate_id` refused; strict objects everywhere | PASS |
| `proposalIds[]` | `^[0-9A-HJKMNP-TV-Z]{16}$`, 1 to 20, de-duplicated; `Idempotency-Key` validated by the 004 `ReminderIdempotencyKeySchema` before any read | PASS |
| `origin` / `destination` | `^[A-Z]{2}$` / `^([A-Z]{2}\|GB-NIR)$`; coverage checked server-side against the selected rules version (`not_covered` result, never a lookup outside the content) | PASS |
| Dates and time | `LocalDateSchema`, `HH:mm` 00:00 to 23:59, `date_order`, stay ≤ 365 days; `date_in_past` and horizon (24 months) judged server-side on today in the **destination zone** of the selected version (`dates.ts`), profile zone otherwise; `nonexistent_local_time` and `entry_time_required` from the engine | PASS |
| Instants (`before`) | `OffsetInstantSchema`: anchored pattern requiring `Z` or `±hh[:mm]`, then Luxon `setZone` validity (`time/instant.ts`). A naive instant (host `TZ`) is refused with `invalid_offset`; the query bound is the UTC form (`repository.ts:116`). The pattern is linear (no nested quantifiers); length is bounded by the URL | PASS |
| Zones | Never user input: destination zones come from the published content `countryZones` (validated by `IANAZone.isValidZone` in 009), the owner zone from the profile | PASS |
| `scope`, `cursor`, `lang`, `date` | enums; cursor ≤ 512 and HMAC-verified (`cursor-hmac-key`); `date` bounded by `assertEntryDate` | PASS |
| Trip `name` | trim, 1 to 80, C0 controls and DEL refused (`api/travel.ts:110-122`) | **L-1** |
| Rendering | No `dangerouslySetInnerHTML` or `innerHTML` in `apps/web/src/travel` (grep); the name is a React text node | PASS |

## 4. Least privilege of the two new roles

Checked on `infra/lib/constructs/travel.ts` at `6c9d41b` against the T032 synth.

| Role | Statement | Scope | Result |
|---|---|---|---|
| `api-travel` | `TravelItems` (8 item actions) | table, `index/LSI1`, `index/LSI2` (literal ARNs); LeadingKeys `USER#*`, `PET#*`, `RATE#*` + `Null` guard | PASS |
| | `RulesRead` | Get/BatchGet/Query on the table, LeadingKeys `RULES#*` | PASS |
| | `HmacKeys` | `ssm:GetParameter` on the 2 env parameters | PASS |
| | none | no GSI1, no GSI2, no Scan, no `lambda:InvokeFunction`, no audit, S3, Cognito, SES, Bedrock | PASS |
| `trip-reevaluator` | `TripItems` | table + `index/LSI2` only (**F-4 fixed**: `REEVALUATOR_INDEXES = [MAIN_INDEX.LSI2]`, commit `6c9d41b`); LeadingKeys `USER#*`, `PET#*` (no `RATE#*`) + `Null` guard | PASS |
| | `RulesRead` | read-only `RULES#*` | PASS |
| | `TripMonthIndex` | `dynamodb:Query` on `index/GSI2` only. **GSI2 is granted to the worker only**; `api-travel` has none (T032 row 12 implicit deny) | PASS |
| | `SelfInvoke` | `lambda:InvokeFunction` on the literal ARN `function:truffe-pet-health-<env>-trip-reevaluator` (its own name, no wildcard, no alias); T032 rows 28 and 29 deny `api-travel` and the prod function | PASS |
| | CDK-managed | stream read on the main table stream ARN; `sqs:SendMessage` on `trip-reevaluation-failed` only (SSE-SQS, `enforceSSL`) | PASS |

Both roles carry the env permissions boundary (`infra/test/invariants.test.ts`). The boundary and `iam/*.json` are unchanged for 010 (T032), so `apply-iam.sh` is not needed.

## 5. Notification params and the email path

- `buildNotify` (`notify.ts:140-205`) writes `params = { tripId, destination, from, to, reasonItem?, reasonKey? }`: an id, a country code, overall status codes, a checklist item kind and a reason key. **No trip name, pet name or value.** The link is `/app/trips/<tripId>`. The same params are copied to the `NE#TRIPCHG#` entry, and the sender renders them through i18n (`templates.ts:180`), reading `latest` of the trip only (`PK, SK, latest` projection) and skipping with `TRIP_GONE` when the trip no longer exists.
- **Email stays off.** No travel file imports an SES or Bedrock client (`tests/guards/no-ses-bedrock-in-travel.test.ts`). The `NE#TRIPCHG#` entry is written only when the owner's 004 email preference is on, and delivery goes through the 004 sweep, whose mailer returns `NO_SENDER` while `/truffe-pet-health/<env>/messaging/from-email` is unset (`identity/mail/mailer.ts:176-178`); dev and prod have no sender configured. The recipient address is read from Cognito at send time and never stored or logged (004 design). PASS.

## 6. 004 cancel helpers (`reminders/series.ts:820-871`)

- `cancelSeriesByKey({ sub, petId, seriesId })`: `GetItem` of the series by key; a missing series, `ownerId !== sub` or `state !== 'active'` is a silent `skipped` (no oracle, idempotent). Then the existing `runCancel` (history kept).
- `cancelTripSeries({ sub, tripId, petIds })`: one base-table `Query PET#<id>` `RSER#` per pet of the stored trip (pet ids from the trip in the caller's partition, not from the request), filtered on `ownerId === sub && sourceTripId === tripId && state === 'active'`. No GSI1, no `BatchGetItem`. One failure does not stop the others; the first error is rethrown and the route logs `TripSeriesCancelFailed { tripId, errorName }` without undoing the delete.
- Log `TripSeriesCancelled { tripId, cancelledSeries }`. PASS.

## 7. Platform `http.ts` private cache exception

`withStandardHeaders` now keeps a handler-set `cache-control` on a **non-public** route when it matches `^private, max-age=(\d{1,4})$` with N ≤ 3600 (`platform/http.ts:83-114`); a public route still only accepts `public, max-age=N`, and everything else becomes `no-store`. Only `travel/routes/coverage.ts` sets it (`private, max-age=300`, 200 only; errors and the `guarded()` 503 keep `no-store`). Shared-cache analysis:

| Cache | Can it store an authenticated response? | Result |
|---|---|---|
| API Gateway (HTTP API) | HTTP APIs have no response cache (stage caching exists only on REST APIs) | PASS |
| CloudFront | The API is not behind CloudFront: `web-stack.ts` has an S3 origin only (`S3BucketOrigin.withOriginAccessControl`), no `HttpOrigin`/`RestApiOrigin` anywhere in `infra/lib`, and the web stack is unchanged by 010. `private` also forbids any shared cache by RFC 9111 | PASS |
| Forward or corporate proxies | `private` forbids storage; the request carries `Authorization`, which shared caches must not reuse without `public` | PASS |
| PWA service worker | Workbox `runtimeCaching` matches `/config.json` only (`apps/web/vite.config.ts:103-110`); API calls are not cached by the worker | PASS |
| Browser HTTP cache | Stores it for 300 s keyed by URL. The body is published rules data (origins, destinations, zones, rule metadata, counts) plus one user-derived element: the `notCoveredLink.label` in the profile language. No pet, trip, name or account data | PASS (I-2) |

Result: **no user data can leak through a shared cache.** The exception is route-agnostic and has no unit test of its own (I-1).

## 8. Rate limits

- `travel-check-sub` (quick check) and `travel-write-sub` (create, update, delete, deadline reminders): 60 per hour per Cognito `sub` each (`packages/shared/src/travel/limits.ts`, `travel/rate-limits.ts`). Quick check and deadline reminders use the route `rateLimit` option; create, update and delete call `admitWrite` so that a replay, a 404, a stale `If-Match` and `no_changes` do not consume the budget, and a limited request answers 429 with `Retry-After`.
- Reads (coverage, list, get, results) rely on the stage throttle; `GET {tripId}` may store a result (trigger `view`, never a notification) only when the hash changed, so repeated views do not write.
- Fail-open on a DynamoDB error (platform default, 008 I-2 / 009 I-3 carry-over) and the uncounted 409 path: I-3.

## 9. Log hygiene (NFR-014, NFR-021, CL-29)

Every `logger.*` in `services/api/src/travel` (tests excluded) carries ids, codes, counts and error class names only: `TravelPlanDeleted { tripId }`, `TripViewStoreSkipped`, `TripDefaultReminderFailed { errorName }`, `TripReevaluated { tripId, trigger, outcome, overall, notified }`, `TripReevaluationSkipped { tripId, code }`, `TripStreamRecordUnreadable { sequenceNumber, error: name }`, `TripLinksReadFailed { petId, error }`, `TripFanoutStarted/StartFailed { versionId }`, `TripFanoutCatalogLag`, `TripSeriesCancelled/CancelFailed`. No trip name, pet name, species, birth date, identification, record value, destination detail beyond a code, request body or error message (grep of the 2-line context of every logger call). Platform defaults unchanged (no event logging; 4xx logs `{ errorCode, statusCode }`). `toUtcIso` puts the value in its `RangeError` message, but it only runs on values that passed `OffsetInstantSchema`, and errors are logged by name. PASS.

## 10. Secrets

No credential, key or token in the 010 code, fixtures or tests (grep for `AKIA`, private-key headers and literal secrets over `services/api/src/travel`, `packages/shared/src/{travel,api/travel.ts}`, `infra/lib/constructs/travel.ts`, `apps/web/src/travel`, `tests/acceptance/travel`). HMAC keys are read from SSM at runtime. The `Idempotency-Key` is hashed into the `tripId` (`idFromKey`), never stored raw. No new external package (`package-lock.json` adds only workspace links). PASS.

## 11. Findings

| Id | Severity | File:line | Owner | Finding and fix |
|---|---|---|---|---|
| L-1 | Low | `packages/shared/src/api/travel.ts:110-122` | backend-developer | `TripNameSchema` refuses only C0 controls and DEL, and counts length in UTF-16 units. C1 controls, bidi overrides (U+202E, U+2066 to U+2069), zero-width and other `\p{Cf}` characters, and lone surrogates are stored and shown in the list, detail, dashboard card and calendar item, so a name can render misleadingly (same class as 008 L-2 and 009 L-1). React renders it as text and it never reaches notifications or logs, so there is no injection and no leak. Fix: run `sanitiseFeedbackText` before the checks and count 1 to 80 **code points**; keep the `invalid_characters` code for what is still refused; add unit cases (U+202E, U+200B, NUL, U+0085, 80 emoji) |
| I-1 | Info | `services/api/src/platform/http.ts:83-114`; `platform/http.test.ts:89-117` | backend-developer (optional) | The private exception is honoured for any authenticated handler that sets `private, max-age≤3600`, not only coverage, and `http.test.ts` has no case for it (kept at 300 and 3600; refused at 3601, with extra directives, and on a public route). Only `coverage.test.ts:77-80` asserts the value end to end. Hardening: add those unit cases, and either an allow-list of route templates or a test that walks every route table and asserts that only coverage emits `private, max-age` |
| I-2 | Info | `services/api/src/travel/routes/coverage.ts:20-35` | none (accepted) | The browser keeps the coverage answer 300 s by URL: after a language change, or for the next user on a shared device, the `notCoveredLink` label may be in the previous language for up to 5 minutes, and a `rules_unavailable` answer may outlive a publication by 5 minutes. No personal data is involved. Optional: `no-store` for `rules_unavailable`, or `Vary: Authorization` |
| I-3 | Info | `services/api/src/travel/plan-common.ts:85-105`; `platform/middleware/rate-limit.ts` | none (platform design) | The travel limits fail open on a DynamoDB error (carry-over 008 I-2, 009 I-3). Stale `If-Match` and `no_changes` on update and delete are answered before the limit, and the 409 builds a plan view (reads only, no evaluation); this is bounded by the stage throttle. Carry both to the 011 hardening review |
| I-4 | Info | `services/api/src/travel/notify.ts:248`; `fanout.ts` | backend-developer (optional) | The worker takes the owner from the trip's `ownerId` attribute without checking it equals the `USER#` of the item `PK`. Only `api-travel` writes trips, with `ownerId = auth.sub` and `PK = USER#<auth.sub>`, and the pets are re-checked against that owner, so this needs a write outside the code. Hardening: skip (and log `TripOwnerMismatch { tripId }`) when `PK !== USER#<ownerId>` |
| I-5 | Info | `infra/lib/constructs/travel.ts:246-253` | none | The `SelfInvoke` ARN is the unqualified function ARN; versions and aliases would need `:*`, which is correctly absent. The fan-out payload has no owner and is strict, so self-invoke grants nothing beyond the function's own role. Noted for completeness |

## 12. Residuals and T032 items

| Id | Status after T041 |
|---|---|
| T032 F-4 (`index/LSI1` on `trip-reevaluator`) | **Fixed** in `6c9d41b` (`REEVALUATOR_INDEXES = [LSI2]`) |
| T032 D-2 (`ConditionCheckItem`) | Confirmed needed: store transaction ConditionCheck `PROFILE.status = active` (`write.ts:769-775`) |
| T032 D-3 (`BatchWriteItem`) | Confirmed needed: `deleteResultKeys` best-effort delete of `RES#` on `USER#<sub>` |
| T032 stale `cancelSeries` comment | Fixed (`travel/reminders.ts:3` names `cancelSeriesByKey`) |
| Access Analyzer / `simulate-custom-policy` | Still skipped (SSO expired, no JSON changed); commands in [iam-reconciliation.md](iam-reconciliation.md) section 6 |

## 13. Owner actions

1. None blocking for 010: no `iam/*.json` change and no `apply-iam.sh` run (dev or prod). The T043 PR body should say "no apply-iam".
2. Optional, once the SSO session is renewed (`aws sso login --profile AdministratorAccess-704031302855`): the read-only Access Analyzer and simulation commands of iam-reconciliation section 6.
3. Carried: `archiver` moderate advisories (008, 009) for the deps health workflow.
