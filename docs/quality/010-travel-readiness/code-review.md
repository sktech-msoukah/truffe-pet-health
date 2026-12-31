# Code review: 010-travel-readiness (T039, iteration 1)

Date: 2026-12-31 · Executor: code-reviewer · Scope: `git diff 68d5656...HEAD` on branch `010-travel-readiness` (13 commits, 299 files, +30,476 / -401). The untracked e2e specs in the working tree (`tests/e2e/trips.spec.ts`, `travel-*.spec.ts`, `trip-reminders.spec.ts`, `fixtures/travel-setup.ts`) are outside the reviewed commits.
Inputs: spec.md (CL-01 to CL-31), plan.md (D1 to D15, CD-1 ON, CD-2 OFF), data-model.md v1.1 (§3, §5, §9 F-01 to F-18), contracts/openapi.yaml, tasks.md T039.
Requirements in scope: FR-046, FR-158 to FR-172, US-052, US-053, US-054, US-056, NFR-004, NFR-010, NFR-013, NFR-019, NFR-020, NFR-023, NFR-034.
Mode: read-only. No product code changed, no AWS call, no commit, nothing left running.

## Verdict

**CHANGES_REQUESTED.** There is 1 high finding: the store retry after a lost version race writes an evaluation of the old trip onto the new one (CR-01). There are 2 medium findings: the fan-out month anchor moves between continuation runs (CR-02), and `vaccinate_by` is missing on failed rabies items, which CL-13 requires (CR-03). There are also 7 low findings, 3 of which are the known items. The rest is sound:
- The transactions match data-model §3 and F-04 to F-12.
- The stream handler reports failures per record.
- The CR-10 instants are enforced at the API and in the engine.
- The DST handling is consistent end to end on the API path.
- The bundle registrations are explicit.

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 1 (CR-01) |
| Medium | 2 (CR-02, CR-03) |
| Low | 7 (CR-04 to CR-10) |
| Info | 9 |

## Quality gates (run by the reviewer, foreground)

| Gate | Command | Result |
|---|---|---|
| API travel, depth, sender, series | `services/api`: `npx vitest run src/travel src/scenarios/travel.depth.test.ts src/notifications/sender.test.ts src/reminders/series.test.ts` | 25 files, 579 tests passed (97 s) |
| Engine | `packages/rules-engine`: `npx vitest run` | 16 files, 187 tests passed (28 s) |

The reviewer did not re-run lint, typecheck, web, contract or infra. The orchestrator's full run (T037) is the reference for those.

## Focus areas

| Area | Result | Evidence |
|---|---|---|
| Transactions and conditions (§3, F-04 to F-12) | PASS, except CR-01 and CR-04 | Create (`write.ts:336-403`): `TRIP#` `attribute_not_exists` + `ALL_OLD`, links, first `RES#`, `COUNTERS` `attribute_not_exists(#tc) OR #tc < :max` with `if_not_exists(entityType)`, `META` checks (F-07); the reason indexes are right (`countersIndex = n + 2`, checks after it). Update (`:455-581`): `#version = :v AND #lastDay >= :today`, `ALL_OLD` gives gone / version / past, F-08 equal keys skipped, `META` checks for added pets only, SC result keys, ≤ 3 stale deletes in the transaction and the rest by batch (F-10). Delete (`:588-635`): `#version`, ≤ 10 `RES#` in the transaction, then the surplus. Store (`:691-841`): F-04 clause, `PROFILE #status = :active` (F-05) read first (`closed`), `NE#TRIPCHG#<tripId>#<notificationId>` (F-02, `keys.ts:763`). Purge unit (`purge-unit.ts`): F-11 in one transaction ≤ 13 items, re-queries from the start, missing trip or pet → link only. Every name goes through `ExpressionAttributeNames`, and cancellation reasons are read only through `ddb-errors.ts` |
| Idempotency | PASS with CR-06 | Create: `tripId = idFromKey(sub, trip, Idempotency-Key)`, replay before the rate limit, `requestHash` gives 409 `idempotency_key_reused` (F-06), a replay re-ensures the default series (F-12). `ClientRequestToken` = sha256 of the built items, computed once per build (`write.ts:56-77`). Store: the same hash gives `unchanged`. The notification id is `notificationIdAt(evaluatedAt, trip#id#hash)`, stable across the store retries. 004 `createSeries` and the deadline POST are keyed on a deterministic id |
| Stream handler, `batchItemFailures` | PASS | `reevaluator.ts:183-259`: an unreadable record is skipped with a log; a failed link query or trip marks every sequence number behind that pet or trip; `past`, `pet_unavailable`, `invalid` and `gone` do not fail the batch (F-16). Mapping: `bisectBatchOnError`, `reportBatchItemFailures`, 5 retries, 24 h, SQS failure queue (`infra/lib/constructs/travel.ts:312-321`). F-14 code guard: any `REMOVE` with `userIdentity` is skipped (`:86`), which is stricter than the data model. The F-15 and CL-17 allow-lists match §5 |
| Fan-out budget and continuation (CD-2 OFF) | CR-02, CR-05 | 240 s budget inside a 300 s timeout, 100 trips per run, a ≤ 10 s catalogue wait (3 reads), and a cursor that is always a valid `ExclusiveStartKey` (`pickKey` keeps all 4 GSI2 key attributes). A failed continuation invoke throws, and Lambda's async retry (2, 6 h, on-failure SQS) replays the run idempotently. No SQS fan-out, no schedule. The month anchor is recomputed per run (CR-02) |
| CR-10 instants with offset | PASS | `shared/time/instant.ts` (`INSTANT_WITH_OFFSET_PATTERN`, `OffsetInstantSchema`, `toUtcIso`); the engine's `parseInstant` uses the same pattern (`rules-engine/src/dates.ts:57`); the treatment instants are built `...Z` (`facts.ts:242-243`); the engine receives an offset-pinned `entryLocal` (`evaluate.ts:273`) |
| Instant and DST | PASS (CR-08 latent) | See I-1 |
| `sideEffects: false` registrations and markers | PASS (I-3) | `registerTripsPurgeUnit(registerPetPurgeUnit)` is called explicitly in `pet-purge-worker.ts:87`; `registerReevaluator()` and `registerTravelEvaluator()` run at load; `check-bundles.mjs` asserts `travel.pet-purge-unit`, `travel.routes-registered`, `travel.reevaluator-registered` and `rules-engine.evaluate-travel` |
| 004 sender, series, `buildNotificationItems` | PASS with CR-07 | The `trip_change` branch runs before the occurrence path, is email only, gives `TRIP_GONE` when the trip is gone, and `emailReminders` is re-checked at send (`sender.ts:1121`). The trips are read in one `batchGet` projected to `latest`. `cancelSeriesByKey` checks the owner and `active`. `cancelTripSeries` makes one query per pet, continues past a failure and rethrows the first. `buildNotificationItems` returns the same items as `writeNotification` |
| 005 `timeZone` stored as `zone` (F-18) | PASS (I-6) | `records/fields.ts:73-80,126-129`: a string overrides, `null` or `''` reverts to the profile zone, and `zone` is dropped without `time`. `records/view.ts:158-161` maps `zone` → `timeZone` |
| `platform/http.ts` private cache-control | PASS | `private, max-age=N` (N ≤ 3600) is honoured only when `publicRoute !== true`; public routes keep the `public` pattern only; error responses never set the header, so they stay `no-store` |
| Web i18n typing and lazy namespaces | PASS (I-7) | `CustomTypeOptions.resources` adds `travel` and merges `rules-travel` into `rules` as types only; the JSON is loaded by `travel/i18n.ts` with dynamic imports (deep merge, no overwrite); eager pages use `useTravelWords` with empty placeholders until the chunk arrives |

## Findings

| Id | Severity | File:line | Owner | Finding | Fix |
|---|---|---|---|---|---|
| CR-01 | High | `services/api/src/travel/write.ts:811-818` (version retry), `:716-724` and `:740-752` (entry rewrite); callers `travel/notify.ts:255-304`, `travel/routes/get.ts:54-63` | backend-developer | When `TRIP#` loses `#version = :v`, `storeEvaluation` re-reads the trip (SC). If the stored hash differs, it retries with the fresh version, but it keeps the **old** `core`, `resultHash` and `entry`, which were evaluated from the trip as first read. Scenario: the fan-out (EC `BatchGetItem`), a stream event (EC `getTrip`) or a GET view evaluates trip T while it still says destination ES. The owner's PUT then commits destination IE, entry 10:00 (version 4, its own `RES#`, `action_needed` with ECH-1). The store fails, re-reads version 4 (hash differs) and retries. It writes `latest` = the ES result (`ready`), a `RES#`, and `entryZone`/`entryAtUtc`/`GSI2SK` of the old entry over the PUT's values. For the stream and the fan-out it also writes a `trip_result_changed` notification and `NE#` email "action needed → ready". The list, the dashboard card and the email then show a wrong readiness until the next detail view re-evaluates. Data-model §9 says "the SC re-read decides", but the re-read only checks absent or same hash [FR-164] [FR-169] [US-054] (CL-12, CL-15, CL-16) | On a `TRIP#` failure, retry only if the evaluated input is unchanged: compare `tripInputOf(fresh)` + `petIds` with the evaluated one (pass it in `StoreEvaluationInput`). Otherwise return `{ status: 'conflict' }` (view: answer with the fresh evaluation, nothing stored). In `reevaluateTrip`, optionally re-run once on `fresh`. Tests: (a) the PUT-between-read-and-store race stores nothing and sends no notification; (b) an unchanged input still retries once (existing test) |
| CR-02 | Medium | `services/api/src/travel/fanout.ts:191-192`, `:210`, `:262-268`; `FanoutEventSchema:32-37` | backend-developer | Each run recomputes `today` from its own clock, and `monthIndex` is relative to it. A chain that crosses a UTC month boundary (a run at 23:59:5x on the 31st whose continuation runs after 00:00 on the 1st) resumes month index k in the next month. With a cursor, `ExclusiveStartKey` (`GSI2PK = TRIPMONTH#<old month>`) is outside the query's partition. DynamoDB answers `ValidationException`, both async retries fail the same way, the event goes to the failure queue, and every remaining bucket of that publication is never re-evaluated (no CD-2 retry). Without a cursor, one month bucket is silently skipped [FR-164] [FR-204] (CL-18, F-01) | Fix the anchor at the start: `startFanout` writes `anchorMonth` (`yyyy-mm`) into the event, every continuation passes it on unchanged, and `bucketMonth(anchor, index)` uses it (keep the "past" test on each run's clock). Schema: `anchorMonth: /^\d{4}-\d{2}$/`. Test: two runs with clocks on 2027-01-31T23:59Z and 2027-02-01T00:01Z and a cursor |
| CR-03 | Medium | `packages/rules-engine/src/travel/evaluate.ts:110-113`; `packages/rules-engine/src/travel/checklist.ts:65-71` | backend-developer (engine), se-architect to confirm | CL-13 attaches `vaccinate_by` to `rabies_entry` items that are **not pass and not young**. The engine attaches it only when the rabies status is `unknown`. An expired or invalid vaccination (`fail`, reasons `rabies_expired` / `rabies_invalid`) gets no deadline, no `vaccinateBy` parameter and so no `vaccinate_by` reminder proposal (CL-21). The FR-161 "state the action and its deadline" is then missing on the most common fail. `not_yet_valid` is a separate case: there the entry falls in the waiting period, so "a primary vaccination must be given on or before" is not the right action, and the spec should say so explicitly [FR-161] [FR-171] [US-053] (CL-13) | Attach the deadline for `expired` and `invalid` (not young), with a reason-specific sentence if the wording differs. se-architect decides `not_yet_valid` (probably no `vaccinate_by`) and amends CL-13. Add reference cases `trv-rabies-expired-vaccinate-by` and `trv-rabies-invalid-vaccinate-by` (engine 1.1.x; the fixtures pin the result) |
| CR-04 | Low (known 1) | `services/api/src/travel/write.ts:546-553` + `:575-576` (update → `NotFoundError`); `:778-784` + `:838` (store → rethrow, 500 or stream retry) | backend-developer | `RES#<evaluatedAt>` has millisecond resolution. Two writes of the same trip whose `now` is the same millisecond collide: either two requests that start in the same ms, or two Lambda hosts whose clocks differ by the gap between the writes. The second `RES#` put fails `attribute_not_exists`. The update maps every non-`TRIP#` failure to 404, which is wrong for an existing trip. The store path rethrows (500 on a view, a retry on the stream). Clock skew can also order history results against the real order. Real-clock probability is very low; the T033 frozen clock shows it every time [FR-164] (F-10) | Make the key unique: `RES#<evaluatedAt>#<resultHash[0..8]>` (the AP-79 `BETWEEN` and newest-first ordering still hold), or on a cancellation where only the `RES#` index failed, retry once with `now + 1 ms`. Map a link or `RES#` failure separately from a `META` failure (only `META` is 404). Keep the T033 case as the regression test |
| CR-05 | Low (known 2) | `services/api/src/travel/fanout.ts:135-141`, `:192`; `packages/shared/src/travel/limits.ts:9`; `shared/api/travel.ts:166-181` (horizon in the destination zone) | backend-developer | Bucket 0 is the UTC month and bucket 36 the UTC month + 36. The horizon is checked against today **in the destination zone** (EET is UTC+2/+3). A trip created on the last day of a month after 21:00 UTC, at the 24-month entry horizon with a 365-day stay, has its `lastDay` in UTC month + 37, so no publication ever reaches it. At the other end, on the 1st before local midnight, an owner west of UTC can have a trip on its last day in the previous UTC month, which bucket 0 skips. Effect: no publication re-evaluation for those trips; the next view still corrects them [FR-164] (F-01) | Query from the anchor month − 1 to anchor + `TRIP_FANOUT_MONTHS` + 1 (39 buckets, two more empty queries ≈ 1 RCU), or define the horizon on the UTC date. Unit test on `bucketMonth` + a trip at `lastDay` = anchor + 37 months |
| CR-06 | Low | `services/api/src/travel/reevaluator.ts:210-222` | backend-developer | `reportBatchItemFailures` replays from the lowest failed sequence number. A failed pet record that sorts before a `RulesCatalog` record in the same batch makes the publication record come back, and `startFanout` starts a **second** chain. Writes stay idempotent (same hash gives `unchanged`), but the reads (37 bucket queries + every trip evaluated again) double [NFR-034] | Start a chain once per `versionId`: conditional `Put FANOUT#<versionId>` (`attribute_not_exists`, TTL 1 day) before the invoke, and skip on `ConditionalCheckFailed`. Alternatively, accept and document it in the runbook |
| CR-07 | Low (known 3 is CR-10) | `services/api/src/travel/routes/delete.ts:46-60`; `services/api/src/notifications/sender.ts` (trip series branch, `readiness` omitted when the trip is gone) | backend-developer | If `cancelTripSeries` fails after the delete commits, the error is only logged. A retried DELETE answers 404, so the user has no path to cancel them, and the trip's default and deadline reminders keep sending for a trip that no longer exists. The sender already batch-reads the trip and only drops `readiness` [FR-164] [FR-171] (CL-19, CL-20) | In the sender, skip a `trip` or `trip_deadline` series occurrence whose `sourceTripId` is gone (`TRIP_GONE`, as for `trip_change`) and cancel the series by key (`cancelSeriesByKey`). Test: delete with an injected cancel failure, then a sweep |
| CR-08 | Low (latent) | `packages/rules-engine/src/travel/time.ts:8-12` (`entryDateTime`) | backend-developer | Without an offset, `DateTime.fromISO(local, { zone })` takes Luxon's **later** instant for an ambiguous wall time and silently shifts a nonexistent one. The API never passes a bare local time (I-1), so the API path is consistent. Any other engine caller (reference-case runner, a future web quick preview) would get a window up to 1 h different from the stored `entryAtUtc` for the same trip. This is the purity concern of 009 CR-10 [NFR-023] (CL-06) | Resolve inside the engine with the same rule as `resolveLocalInstant` (move it to `shared/time`): ambiguous → earlier, nonexistent → `RangeError`. Or reject an `entryLocal` without an offset. Add a reference case for an ambiguous Dublin entry (2027-10-31 01:30) |
| CR-09 | Low | `services/api/src/travel/purge-unit.ts:117-154` | backend-developer | When a pet is purged from a trip that has other pets, the unit removes `latest.petOverall.<pet>` but keeps `latest.overall`, which was computed with that pet. The trips list and the dashboard can show `fail` caused by a deleted pet until the next detail view. The ≤ 10 `RES#` history items also keep the purged pet's id and per-item statuses (NFR-019, derived health data of a deleted pet) | In the same update, set `latest.overall` = worst of the remaining `petOverall` values (and trip items), or clear `latest.resultHash` so that the next view stores a new result. Decide with se-architect whether the history results drop the purged pet's entry (one update per result, ≤ 10, in the same unit) |
| CR-10 | Low (known 3) | `packages/rules-engine/src/travel/evaluate.ts:110-113`; `checklist.ts:65-75`; i18n `travel:item.rabies_entry.rabies_unknown` | se-architect (wording), backend-developer | `vaccinate_by` is attached for every `unknown` that is not young, including a vaccination recorded without a "valid until" date, where the real action is `enter_valid_until`. The checklist then shows "enter the valid-until date" and also "a primary vaccination must be given on or before …", and offers a `vaccinate_by` reminder. CL-13 allows this literally, but the owner may think a new vaccination is needed. Same for an unknown caused only by a missing identification date. It is a wording risk, not a rule error (FR-161 says "to discuss with your vet") [FR-161] (OQ-3, CL-13) | se-architect: limit `vaccinate_by` to `unknown` with no dated rabies vaccination, or use a conditional sentence ("if no valid vaccination is confirmed, a primary vaccination must be given on or before …") when `enter_valid_until` / `identification_date` is among the actions. Engine and i18n follow |

### Tests (owner test-writer, with the fixes)

- CR-01: a race test (stored trip changed between the evaluation and the store) for the view, the stream and the fan-out.
- CR-02: a continuation across the month boundary with a cursor.
- CR-03: the two reference cases.
- CR-04: the T033 same-millisecond case, which should be green after the fix.
- CR-07: a delete with a cancel failure, then the sweep.

## Info (no action required)

- **I-1 (DST, confirmed consistent and safe).**
  - `resolveLocalInstant` (`facts.ts:53-75`) gives the earlier instant for an ambiguous wall time and flags a nonexistent one. The plan routes answer 400 `nonexistent_local_time` when the owner typed the time, and the default 12:00 never falls in a gap.
  - `evaluateTrip` then pins the engine's `entryLocal` with the zone offset of that instant (`evaluate.ts:194-196`, `:273`). Luxon reads an offset-bearing string as that exact instant, so the engine's later-instant default never applies: `result.entry.at` = `entryPoint.at` = stored `entryAtUtc` = `GSI2SK` prefix, and the ECH-1 windows are computed from the same millisecond.
  - Treatments use the same resolver (earlier instant) in their own zone.
  - On a 25-hour day the windows remain real hours (009 I-1). The risk is CR-08 only (other callers).
- **I-2 (CR-10).** `toZInstant(parseInstant(toZInstant(ms)).toMillis())` (`facts.ts:242-243`) is a redundant round trip but harmless.
- **I-3 (markers).** `travel.reevaluator-registered` lives in the entry module, so it only proves the entry was bundled. `rules-engine.evaluate-travel` proves the engine travel module was kept. Both are as T031 specified.
- **I-4.** The `ClientRequestToken` is reused on the conflict and throttle retries of one build. A rebuild (store retry with a new version) gets a new token. This is the 009 F-07 protocol.
- **I-5.** A create replay after the trip was deleted (same `Idempotency-Key`) creates the trip again. This is acceptable within the key's lifetime and consistent with 008.
- **I-6.** Because the record view always returns `timeZone` (`zone`), the web form always sends it back, so a time edit keeps the zone. A 005 client that patches `time` without `timeZone` still resets `zone` to the profile zone (unchanged 005 rule).
- **I-7.** If the lazy `travel` chunk fails to load, `useTravelWords` keeps empty labels until the component remounts (no retry). This is a cosmetic issue.
- **I-8.** An update may set `returnDate` to before today on a trip in progress, which makes it past at once. The schema checks only `date_order`. The spec is silent on this, so it is acceptable.
- **I-9.** The `trip_result_changed` notification compares `previous.resultHash` with `latest.resultHash` before computing the reason, so an AP-79 ordering anomaly (CR-04 skew) cannot produce a wrong reason.

## Regressions 004 / 005 / 009

- 004: `trip_change` entries never take the occurrence path, and the prefixes `NE#<petId>#` and `NE#DIGEST#` never match `NE#TRIPCHG#` (F-03). The series helpers are additive. `buildNotificationItems` is a pure re-export of `buildItems`.
- 005: `zone` semantics are unchanged for every category except antiparasitic with an explicit `timeZone`.
- 009: the engine has 187 tests green. `parseInstant` now shares the shared pattern (009 CR-10 closed). The `http.ts` change keeps the 009 public-cache rule intact.

## Routing summary

| Owner | Findings |
|---|---|
| backend-developer | CR-01, CR-02, CR-03 (engine), CR-04, CR-05, CR-06, CR-07, CR-08, CR-09, CR-10 (after the wording decision) |
| se-architect | CR-03 (`not_yet_valid` and the CL-13 amendment), CR-09 (history scope), CR-10 (wording rule) |
| test-writer | the tests listed above |
| frontend-developer, aws-infrastructure-engineer | none |

Merge rule: fix CR-01, CR-02 and CR-03 before T043. The low findings may be fixed in the same pass or carried in the PR body with an explicit note. CR-04 should be fixed with CR-01 because both touch the store path.

## Iteration 2

Date: 2026-12-31 · Executor: code-reviewer · Scope: `git diff 6c9d41b c27b9a2 -- services packages apps infra` (51 files, +1,497 / -134). Read-only: no code changed, no commit, nothing left running.

### Verdict

**CHANGES_REQUESTED** on one medium finding: CR-01 is only partly fixed (CR2-01). The guard compares the trip fields, but the evaluation also reads the pet records, the owner zone and the catalogue. CR-02 to CR-10, SC-m2 and SC-m6 are fixed or reduced to accepted low residuals. No regression found.

### Tests run (touched files only, `--testTimeout=30000`, no timeouts)

| Package | Files | Result |
|---|---|---|
| services/api | sender, http, travel.depth, fanout, notify, purge-unit, reevaluator, reference-cases.service, reminders, routes/{create,deadline-reminders,get,log-hygiene,quick-check}, write | 15 files, 502 passed |
| packages/rules-engine | cases/fixtures, cases/runner, travel/evaluate, travel/time | 4 files, 71 passed |
| packages/shared | api/travel, i18n/travel-wording | 2 files, 44 passed |
| apps/web | app/routes, travel/TripRemindersSection, travel/TripWizard | 3 files, 29 passed |

### Round-1 findings

| Id | Status | Evidence |
|---|---|---|
| CR-01 | **PARTIAL**, see CR2-01 | `write.ts:714-728` `sameEvaluatedInputs` compares `petIds, destination, origin, entryDate, entryTime, returnDate, directFromOrigin`, and `:866-867` returns `conflict` when they differ. That covers the PUT race from round 1 (4 tests). It does not cover a lost version race against another evaluator that read fresher pet or catalogue data |
| CR-02 | FIXED | `anchorMonth` is set once in `startFanout` (`fanout.ts:122-128`), validated (`/^\d{4}-(0[1-9]|1[0-2])$/`), passed on by every continuation (`:323-330`) and used by `bucketMonth(event.anchorMonth, i)`. The "past" horizon still uses each run's own clock. Tested across a month boundary with a cursor (`fanout.test.ts:353`) |
| CR-03 | FIXED | `needsVaccinateBy` (`evaluate.ts:87-93`) covers `unknown`, `expired` and `invalid` (not young), but not `not_yet_valid`. It is used by both the item deadline and the checklist param. The new `expired` and `invalid` reference cases pin the result. The sentences have no date, but `ChecklistItem.tsx:84` renders the `vaccinate_by` deadline |
| CR-04 | FIXED | Store: an index-2 (`RES#`) failure moves `evaluatedAt`, the `RES#` SK, `latest.evaluatedAt` and `createdAt` 1 ms on, at most 3 times, then gives `conflict` (`write.ts:873-890`). Update: `bumpResult` does the same, then gives `TripWriteError('version')`, which becomes a 412 with the stored trip. `META` failures alone are 404 now (`i >= checksFrom`). A link put failure is rethrown (500). That is honest and tested. **AP-79 cursor:** the bump changes the SK and `latest.evaluatedAt` together. `toISOString` has a fixed width, so the lexicographic order holds. The `before` value the client gets is the bumped instant, so the `BETWEEN` query and the equal-item drop (`repository.ts:113-139`) stay exact. The only effect is up to 3 ms of reordering against a truly concurrent write, which is negligible |
| CR-05 | FIXED | Buckets run from −1 to `TRIP_FANOUT_MONTHS + 1` (39). `bucketMonth` handles negative indexes across the year start. The schema bounds were widened. Both ends are tested (`fanout.test.ts:156,343`) |
| CR-06 | FIXED (residual CR2-03) | `startFanoutOnce` (`fanout.ts:138-170`): a conditional Put of `USER#FANOUT#<versionId>/MARKER`, then the invoke. The marker is deleted if the invoke fails. **Partition check:** Cognito subs are UUIDs, so `FANOUT#…` cannot collide. Export, account purge and account deletion query `PK = USER#<sub>` only. The codebase has no `ScanCommand` and no `begins_with` on PK (grep). The item has no GSI attributes, so it never enters an index. The CD-1 stream filters (`infra/lib/constructs/travel.ts:112-145`) allow-list entity types, and `JobWatermark` is not among them, so the Put does not re-trigger the worker and its TTL removal is dropped too. The existing `REEVALUATOR_LEADING_KEYS = ['USER#*','PET#*']` covers the write, so IAM needs no change. **TTL:** `expiresAt` (= `ATTR.TTL` = the table's `timeToLiveAttribute`) is set to now + 86,400 s |
| CR-07 | FIXED (residual accepted) | The sender batch-reads trips for `trip` and `trip_deadline` series and skips with `TRIP_GONE` (`sender.ts:955-962`). The series itself is not cancelled. It stays `active` in the 004 reminder list and keeps producing skipped entries until it ends. This is low and can be carried |
| CR-08 | PARTIAL (accepted) | An ambiguous bare local time now gives the earlier instant (`time.ts:11-21`, tested). A nonexistent bare local time is still shifted silently. The API never passes a bare local time (I-1), so this stays latent |
| CR-09 | FIXED (Info CR2-05) | The purge sets `latest.overall` to the worst remaining `petOverall` (the same order as the engine) and REMOVEs `latest.resultHash`. The next view stores a full result, because F-04 accepts an absent hash. The `RES#` history residual is documented in code |
| CR-10 | FIXED | New reason `rabies_valid_until_missing`, with `enter_valid_until` ordered first and conditional wording ("If needed, …") in EN and FR. Reference case `trv-rabies-missing-valid-until-enter-first` |
| SC-m2 | FIXED (Low CR2-02) | `listTripDeadlineSeries` (`reminders.ts:443-479`) checks `ownerId === sub`, `sourceTripId`, `kind === 'trip_deadline'` and `state === 'active'` on every item, so the owner filter is correct. `plan-view.ts:149-168` lists the unmatched series with `matchesChecklist: false`, and `TripRemindersSection` renders them with an edit link |
| SC-m6 | FIXED | `identificationPart` gives `cannot_determine` / `identification_missing` (`evaluate.ts:54-62`). Its only callers are the travel checklist and `generalConditionsItem`. The reason key is unchanged, so i18n is unaffected. The overall is unchanged in practice (rabies is then `unknown`) |

### Findings

| Id | Severity | File:line | Owner | Finding | Fix |
|---|---|---|---|---|---|
| CR2-01 | Medium | `services/api/src/travel/write.ts:714-728`, `:862-871` | backend-developer | `sameEvaluatedInputs` covers only the trip attributes. `evaluateTrip` also reads the pets (`loadOwnedPets`: identification, passport, vaccination and antiparasitic records, birth date), the owner zone (`profileZone` into `entryPointOf`), the catalogue version (`selectVersion`) and today. Scenario: the fan-out (`rules_published`) evaluates trip T while pet P still has the old rabies record. The owner saves a new vaccination, and the stream evaluator stores `ready` (version n+1). The fan-out store then loses `#version`, re-reads, sees a different hash but the same trip fields, and retries. It writes the older `action_needed` over `ready` and sends a `trip_result_changed` email ("ready → action needed"). No later event corrects it, so the list, the dashboard and the email stay wrong until the next detail view. A GET view racing a stream store can overwrite the same way, without the email. This is the round-1 scenario with a different source of change, and my round-1 fix suggestion (trip input + `petIds`) was incomplete [FR-164] [FR-169] [US-054] (CL-12, CL-15, CL-16) | On a `TRIP#` failure, retry only when `fresh.latest` equals `input.trip.latest` (same `resultHash` and `evaluatedAt`), meaning the version moved without a new stored result (a rename, a default-reminder change). Otherwise return `conflict`. Keep `sameEvaluatedInputs` as well. Optionally, `reevaluateTrip` re-runs once on `fresh`, which re-reads the pets. Test: a version lost to a store with a different `latest`, identical trip fields → `conflict`, one transaction, no retry notification. Also, a purge-unit hash REMOVE racing a store → `conflict` |
| CR2-02 | Low | `services/api/src/travel/reminders.ts:443-479`; `plan-view.ts:149-168` | backend-developer | Every GET plan view (and every PUT answer) now makes one `Query PK=PET#<id>, begins_with(SK,'RSER#')` per pet, up to 6. Each query reads every series of the pet, of all kinds and all trips, including ended and cancelled ones, as full items without a projection. Cost grows with each pet's series history, about 1 RCU per 8 KB read (EC) per pet per view. The 10-page cap truncates silently, and the series ids are hashed, so a prefix query is impossible [NFR-004] [NFR-034] (CL-21) | Keep the ids of the created deadline series on the trip (`deadlineSeriesIds`, bounded) and `BatchGet` them, as SC-m2 suggested. At a minimum, add a `ProjectionExpression` and a `FilterExpression` (`kind`, `sourceTripId`, `state`) to cut the payload, and log when the page cap is reached |
| CR2-03 | Low | `services/api/src/travel/fanout.ts:160-168` | backend-developer | If the worker dies between the marker Put and the invoke (a timeout mid-batch), or the cleanup Delete fails after a failed invoke (the error is swallowed with no log), the marker stays. Every replay then returns `false`, and that publication gets no fan-out for 24 h, with no alarm [FR-204] [NFR-034] | Log `TripFanoutMarkerCleanupFailed` (versionId only) on a Delete error, and add a runbook line (delete the marker, then republish or invoke `startFanout`). Optional: store `startedAt` and treat a marker older than 15 min with no `TripFanoutProgress` as re-startable |
| CR2-04 | Info | `fanout.ts:138-150`; `packages/shared/src/model/keys.ts:1410` | backend-developer | The marker key is built inline, not in `keys.ts`. `JobWatermark` is registered as `location: 'global'` but now also lives in a pseudo `USER#` partition | Add `keys.fanoutMarker(versionId)` and a registry note ("also `USER#FANOUT#*`, TTL 1 d, never exported or purged; no Cognito sub can match") |
| CR2-05 | Info | `services/api/src/travel/purge-unit.ts:145-157` | none | The recomputed `latest.overall` ignores trip-level items (RULE-NB-1 `count`). Removing one pet from a 7-pet trip leaves 6 (still `action_needed`), but the list can show the pets' overall. The hash removal makes the next view correct. Acceptable | none |
| CR2-06 | Info | `fanout.ts:40-47` | aws-infrastructure-engineer (deploy note) | `FanoutEventSchema` is strict and now requires `anchorMonth`. A continuation event in flight when this version is deployed fails to parse and lands in the failure queue | Deploy outside a publication, or replay the failure queue as `startFanout(versionId)` |

### Routing

| Owner | Findings |
|---|---|
| backend-developer | CR2-01 (must fix), CR2-02, CR2-03, CR2-04 (may be carried in the PR body) |
| test-writer | the CR2-01 tests |
| aws-infrastructure-engineer | CR2-06 (a deploy note only) |
| frontend-developer, se-architect | none |

Merge rule: fix CR2-01 before T043. The low and info items may be carried with an explicit note.

## Iteration 3

Date: 2026-12-31 · Executor: code-reviewer · Scope: `git diff c27b9a2 d919f29` (CR2-01 to CR2-04, plus SC-m11). Read-only: no code changed, no commit, nothing left running.

### Verdict

**APPROVED** (with low items to carry). CR2-01 is fixed. No regression. The miss named in SC-m11 is a real defect, but it is low severity and not a merge blocker (CR3-01). It was there before this diff.

### Tests run (touched files only, `--testTimeout=30000`)

| Package | Files | Result |
|---|---|---|
| services/api | travel/fanout, travel/write, travel/reminders, travel/routes/get | 4 files, 85 passed |
| services/api | `tsc --noEmit` | clean |

### Round-2 findings

| Id | Status | Evidence |
|---|---|---|
| CR2-01 | FIXED | `write.ts:733-738` `sameLatest` compares `resultHash` and `evaluatedAt`. `:875-876` returns `conflict` when `fresh.latest` moved, after the `unchanged` and `sameEvaluatedInputs` checks. A rename or a default-reminder change does not move `latest`, so it still retries. A purge-unit hash REMOVE moves `latest` and gives `conflict`, as asked. Tests `write.test.ts:394` (a stream result in between: `conflict`, 1 transaction, the notification is built once and never committed) and `:422` (a rename: retried, `stored`). The fan-out treats `conflict` as "nothing written", which was already the case after CR-01 |
| CR2-02 | PARTIAL (accepted) | `reminders.ts:462-464` adds a `ProjectionExpression` (9 attributes) and `:481-487` logs `TripDeadlineSeriesCapReached` (tripId only). There is still one Query per pet, with no `FilterExpression`. A filter would not cut RCUs anyway, since DynamoDB bills the items it reads. Accepted as low. The AP entry and the T044 timing check are under SC-m11 (data modeller) |
| CR2-03 | PARTIAL, see CR3-02 | `fanout.ts:161-169` logs `FanoutMarkerCleanupFailed` (versionId and error name). Test `fanout.test.ts:195`. The marker TTL went from 1 day to 1 hour. The runbook line I asked for is missing, and `docs/runbooks/travel.md` section 3 step 1 still says "a TTL of 1 day" |
| CR2-04 | FIXED | `keys.fanoutMarker(versionId)` (`keys.ts:728-732`) is used by `startFanoutOnce`. The test still checks the `USER#FANOUT#` PK. The registry note on `JobWatermark` was not added (Info, carry) |
| CR2-05, CR2-06 | unchanged | Info / deploy note, as in iteration 2 |

### SC-m11: is the missing list entry for a removed pet a real defect?

Yes, for the reminders the owner keeps getting, not for the view. Trace:

- `routes/update.ts:56-66` calls only `applyDefaultReminderChange`. That function (`reminders.ts:276-286`) cancels only the **default** `trip` series, through `resolveDefaultReminderUpdate` (`:237-273`), which covers the case where the anchor pet left the trip. Nothing in the update path reads or cancels `trip_deadline` series. `updateTripTx` (`write.ts:475`) moves the trip and its links only. `purge-unit.ts:12` covers the pet-deleted case, where the series partition goes too, not a pet removed from the trip.
- The sender (`notifications/sender.ts:955-962`) skips a `trip_deadline` entry only when the **trip** is gone (`TRIP_GONE`) or the pet is not active. A pet removed from a trip that still exists stays active, so its deadline reminders (for example "Echinococcus treatment window opens: Rex, Ireland trip") are **still sent**, in-app and by email, for a trip the pet no longer takes.
- After the change, `plan-view.ts:152-156` queries only the current `petIds`, so the trip view no longer shows these series and gives no edit link from the trip. They can still be seen and cancelled in the 004 reminder list and the calendar ("Trip deadline", linking to a checklist that no longer lists the pet).

The spec does not cover this case. CL-20 cancels deadline series only on a trip delete, and CL-21 keeps an outdated series as "the user's", but only for a changed deadline. So this is a spec gap that produces a misleading notification. It is low (no data loss, and the owner created the reminder and can cancel it), but it should be fixed or decided, not ignored.

### Findings

| Id | Severity | File:line | Owner | Finding | Fix |
|---|---|---|---|---|---|
| CR3-01 | Low | `services/api/src/travel/routes/update.ts:56-66`; `reminders.ts:276-286`, `:449-490`; `plan-view.ts:152-156` | se-architect (decide), then backend-developer | A pet removed from a trip by a PUT keeps its active `trip_deadline` series. They are never cancelled, the sender still delivers them (the trip still exists and the pet is still active), and the trip view no longer lists them [FR-171] [FR-172] (CL-20, CL-21) | se-architect picks one: (a) the update route cancels the unchanged pending series (`version` 1, `active`) of the removed pets with `cancelSeriesByKey`, after the commit, the same way the default series is handled (one `listTripDeadlineSeries` over `oldPetIds − newPetIds`; no extra query when no pet is removed); or (b) keep them and list them, by querying the old pets too or by keeping `deadlineSeriesIds` on the trip. (a) fits CL-20 best. Amend CL-21 either way. Test: a PUT that removes pet P cancels P's version-1 deadline series and keeps a changed one |
| CR3-02 | Low | `services/api/src/travel/fanout.ts:130-131`, `:143-150`; `docs/runbooks/travel.md` section 3 step 1 | backend-developer (code), technical-writer (runbook) | The comment says a crash "blocks a restart for one hour at most". That is not true: DynamoDB TTL deletes expired items lazily (usually within a few days, with no guarantee). An expired marker still exists, so `attribute_not_exists(PK)` still fails until the sweep deletes it. The runbook still says "1 day" and has no step for a stuck marker [FR-204] [NFR-034] | Make the condition `attribute_not_exists(PK) OR #exp < :nowSec` so the 1-hour TTL holds. Fix the runbook: TTL 1 hour, and a stuck marker (`FanoutMarkerCleanupFailed`, or no `TripFanoutProgress` after a publication) is fixed by deleting `USER#FANOUT#<versionId>`/`MARKER`, then invoking `startFanout`. Add a test for the expired-marker restart |
| CR3-03 | Info | `fanout.ts:127-131` | none (note) | With a 1-hour marker, a stream redelivery of the publication record more than 1 hour later (possible within the 24-hour stream retention) starts a second chain. That is harmless: writes are idempotent by hash (runbook step 4) and the notifications follow the hash change, so nothing is sent twice | none |

### Routing

| Owner | Findings |
|---|---|
| se-architect | CR3-01 (decide (a) or (b), amend CL-21; this also answers the scope question in SC-m11) |
| backend-developer | CR3-01 (after the decision), CR3-02 code; CR2-04 registry note (Info) |
| technical-writer | CR3-02 runbook lines |
| dynamodb-data-modeler | SC-m11 AP entry for the `RSER#` per-pet query (from spec compliance) |
| test-writer | CR3-01 and CR3-02 tests, written with the fixes |
| frontend-developer, aws-infrastructure-engineer, aws-iam-security-engineer | none |

Merge rule: nothing blocks T043. CR3-01 and CR3-02 may be fixed in this branch (small) or carried with an explicit note in the PR body.
