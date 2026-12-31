# Tasks: 010-travel-readiness

**Input**: [spec.md](./spec.md) (CL-01 to CL-31, OQ-1 to OQ-17, hand-offs H-1 to H-6), [plan.md](./plan.md) (owner constraints, CD-1 to CD-4, D1 to D15, reference cases added), [data-model.md](./data-model.md), [contracts/openapi.yaml](./contracts/openapi.yaml), [research.md](./research.md), [quickstart.md](./quickstart.md)
**Format**: `- [ ] Tnnn [P?] [US-xxx] [FR-xxx] [NFR-xxx] Description (files) (deps) → executor: <agent> · model: <sonnet|haiku|opus> · test: <files>`
`[P]` means the task can run in parallel with the other `[P]` tasks of the same wave (no shared file).

## Global rules (apply to every task)

**Read first.** Read spec.md CL-01 to CL-31, plan.md (owner constraints, D1 to D15) and data-model.md before coding.

**Libraries.** Check every library API in Context7 first:
- Luxon: `DateTime.fromObject` with `zone` for nonexistent and ambiguous local times, `toUTC`, `IANAZone.isValidZone`
- `@aws-sdk/lib-dynamodb`: `TransactWriteCommand` with `ClientRequestToken` and `ReturnValuesOnConditionCheckFailure`, nested attribute placeholders
- `@aws-sdk/util-dynamodb` `unmarshall`; `@aws-sdk/client-lambda` `InvokeCommand` with `InvocationType: 'Event'`
- aws-lambda types `DynamoDBStreamEvent` / `DynamoDBBatchResponse`
- CDK `DynamoEventSource` with `filters`, `FilterCriteria`, `FilterRule`, `SqsDlq`, `bisectBatchOnError`, `reportBatchItemFailures`, `parallelizationFactor`; `Function.configureAsyncInvoke`
- i18next `addResourceBundle`; TanStack Query; react-hook-form with Zod

**Dependencies.** **Do not run `npm install`.** There is no new dependency. If you think one is needed, list it in your result instead.

**Owner cost rules.**
- No new CloudWatch alarm, custom metric, metric filter or EMF metric (CD-3 OFF).
- No schedule (CD-4 OFF), no SQS event source mapping (CD-2 OFF), no Step Functions.
- No provisioned or **reserved concurrency** (account limit 10).
- The only new async resources are the CD-1 stream mapping (behind `travel.reevaluator.enabled`), the self-invoke config and the failure queue without consumer. A synth assertion enforces it (T030).

**No Bedrock, no SES.** No 010 module imports a Bedrock or SES client (guard in T031). Trip-change emails go only through the existing disabled 004 path (OQ-1).

**Legal content.** Never invent a rule value, citation, date or link. Values, citations, links, zones and coverage come from the published rules version (009). A test greps `services/api/src/travel` and `apps/web/src/travel` for the literals `24`, `120`, `2028-01-01`, `"FI"`, `"IE"`, `"MT"`, `"NO"` outside tests (T013).

**Prod.** **Never touch `*-prod-*` resources and never deploy prod.** No task publishes a rules version on dev (009 dev data is immutable; CL-28).

**DynamoDB access.**
- **No `Scan`.** Pet data and trips are read strongly consistent where the data model says SC. Only the rules catalogue (≤ 10 s) and immutable content (by checksum) are cached.
- Ids are validated with `Id26`.
- Condition-failure items are read **only** through `services/api/src/platform/ddb-errors.ts`.

**Reserved words.** Every attribute name in every DynamoDB expression goes through `ExpressionAttributeNames` (`version`, `name`, `status`, `latest`, `hash`, `lastDay`, `trigger`, `count`, `items`, `published`). Each repository, handler and worker test calls `expectAllCommandsSafe(ddbMock)`.

**Validation.** Refines carry `params.code`. Wire codes are those of the contract `ValidationIssue` and `ApiError.details.reason`.

**Instants (CR-10).** Every input instant is parsed with `OffsetInstantSchema` / `parseInstant` (offset required). Every stored instant is UTC `…Z`. Tests that parse instants run under two `TZ` values.

**`sideEffects: false` bundles.** Registrations are exported functions called at module load (`registerTravelRoutes()`, `registerReevaluator()`, `registerTripsPurgeUnit()`, `initRateLimitDeps()`), with `check-bundles` markers (T031).

**Handlers.** Lambda handlers take one argument, or `(event, context)`. Clocks, the Lambda client and readers are injected through module setters in tests.

**Grants.** **Every grant a code path needs is asserted by a CDK test.** Write new actions, keys, prefixes and env vars in your result under "Grants needed" so that T030 and T032 add and check them.

**Shared schemas.** Every new field on an earlier schema is **optional** or an additive enum value. The 004 calendar, 005 dashboard and 005 records payloads must still parse. A task that adds a client call to a new route also adds its default handler to `tests/e2e/fixtures` in the same task (T022).

**Privacy and logs (CL-29).** Logs carry ids, codes, statuses, counts, versions and outcome codes only. Never trip names, pet names, pet values or rule texts. **Date fields are not personal data**: never scrub `entryDate`, `returnDate`, `lastDay`, `validUntil`, `windowStart`, `windowEnd`, `evaluatedAt`.

**Front end.**
- Lazy routes, and the `travel` namespace loaded lazily (D13). The main bundle grows ≤ 5 KB gzip.
- No new browser storage (`storage-inventory.test.ts` unchanged). No inline styles.
- FR and EN strings with U+00A0 typography. WCAG 2.1 AA. 320 px. Grids `minmax(0, 1fr)`. Widgets reserve their height (CLS ≤ 0.1).
- A status is never shown by colour alone. Use the FR-163 words only (forbidden-wording test).

**Full Playwright.** Changes to the shared shell, navigation, dashboard, calendar, notification centre, record form or e2e fixtures (T022, T026, T027, T028) require the **full Playwright suite on the 4 projects** before the PR (T037).

**Acceptance (`RUN_ACCEPTANCE=1`, CL-28).**
- ≤ 2 sign-ups per run (target 0: reuse the 005/007 main user and "Rex"; the second user of the cross-account suite only if one already exists).
- Relative dates only. Every record or trip created is deleted at the end.
- Refuse to run unless the table name contains `-dev-`.
- Every request and poll has a timeout (≤ 2 min per step). No unbounded loop.

**Scope of test runs.** Agents run **only their own test files** and leave nothing running. Never commit: the orchestrator commits per wave.

### Wave gate (orchestrator, after every wave)

```
npm run lint && npm run typecheck && npm run format:check && npm test && npm run i18n:check -w @truffe-pet-health/shared && (cd infra && npx cdk synth -c env=dev)
```

Any failure is re-delegated to the owning task's executor with the exact output.

## Wave 0: setup

- [X] T001 Create the worktree and branch `010-travel-readiness` from main `68d5656`, and the spec folder (specs/010-travel-readiness/) → executor: MAIN · model: n/a · test: none

## Wave 1: foundations (all [P])

- [X] T002 [P] [FR-158] [FR-164] [FR-171] [FR-172] [FR-046] [NFR-004] [NFR-034] Review data-model.md and write the global data model **v1.13**.
  - Review points:
    - the `TravelPlan`, `CheckResult` and `PetTripLink` attributes;
    - the 5 transactions of §3 with their conditions, item counts and `ALL_OLD` handling, including the nested `#latest.#hash <> :hash` condition;
    - LSI1 `TRIP#` ranges against the other LSI1 families;
    - the AP-34 floor date, the AP-35 GSI2 paging and the EC base reads;
    - the stream filters of §5, including the `userIdentity` `exists: false` matcher;
    - the `NE#TRIPCHG#` key against the 004 parsers;
    - dev WCU for 10-pet creates;
    - the `CheckResult` size guard;
    - the purge-unit continuation;
    - invariants §8.
  - Fill §9 and mark the amendments **(T002)**.
  - Write v1.13 in docs/architecture/data-model.md: header, §4.1, §4.2, §5.1, §5.2, §6 AP-33 to AP-35 and AP-73 to AP-88, §9, §11, §12, §14, §17 point 4.
  - (deps: none) → executor: dynamodb-data-modeler · model: opus · test: none (review)
- [X] T003 [P] [FR-167] [NFR-023] Shared instant pattern (CL-07, CR-10, H-5).
  - Add `packages/shared/src/time/instant.ts`: `INSTANT_WITH_OFFSET_PATTERN`, `OffsetInstantSchema` (Zod, refine `params.code: 'invalid_offset'`) and `toUtcIso`.
  - `packages/rules-engine/src/dates.ts` `parseInstant` imports the pattern (behaviour unchanged for valid input).
  - Export `./time/*` in `packages/shared/package.json`.
  - (packages/shared/src/time/instant.ts, packages/shared/package.json, packages/rules-engine/src/dates.ts) (deps: none) → executor: backend-developer · model: sonnet · test: packages/shared/src/time/instant.test.ts. It runs under `TZ=UTC` and `TZ=Pacific/Kiritimati` through two Vitest projects or a `process.env.TZ` child run. Cases: `2026-12-20T10:00:00` refused, `…Z` and `…+01:00` accepted. Also packages/rules-engine/src/dates.test.ts (green)
- [X] T004 [P] [FR-046] [FR-158] [FR-159] [FR-160] [FR-161] [FR-162] [FR-163] [FR-164] [FR-165] [FR-166] [FR-171] [FR-172] Shared API schemas mirroring contracts/openapi.yaml.
  - New `api/travel.ts`:
    - inputs: `TravelCheckInputSchema`, `TravelPlanInputSchema`;
    - checklist types: `ChecklistItemSchema`, `TravelCheckResultSchema`, `StoredCheckResultSchema`;
    - plan views: `TravelPlanSummarySchema`, `TravelPlanViewSchema`, `TravelPlanListSchema`;
    - coverage and reminders: `TravelCoverageSchema` union, `DeadlineProposalSchema`, `TripReminderRefSchema`, `DeadlineRemindersRequestSchema`;
    - notifications: `TripResultChangedParamsSchema`.
    - Refines: `entry_time_required` is checked server-side with the coverage; the client refines `date_in_past`, `date_order`, `out_of_range`, `duplicate_id` and `invalid_characters`.
  - New `travel/limits.ts`: 10 pets, 100 trips, stay 365 days, horizon `TRIP_HORIZON_MONTHS`, name 80, default entry time `12:00`, rate scopes `travel-check-sub` and `travel-write-sub` 60/h, results kept 10, dashboard 3, fan-out chunk 100.
  - Additive changes (every refine sets `params.code`):
    - `api/dashboard.ts`: `DashboardTripSchema`, `trips`, `tripsTotal`;
    - `api/reminders.ts`: `CalendarTripSchema`, an optional `trips` layer, series `kind` values `trip` and `trip_deadline`, and `sourceTripId` in views;
    - `api/notifications.ts`: type `trip_result_changed`;
    - `api/records.ts`: antiparasitic `timeZone` (optional, `invalid_zone`);
    - `api/errors.ts`: reasons `trip_past`, `proposal_outdated`, `details.limit: trips`, and the new issue codes;
    - `model/keys.ts`: ID scope `trip`, `COUNTERS.tripCount`.
  - (packages/shared/src/api/{travel,dashboard,reminders,notifications,records,errors}.ts, packages/shared/src/travel/limits.ts, packages/shared/src/model/keys.ts, packages/shared/package.json) (deps: T003 for `OffsetInstantSchema`; can stub then reconcile) → executor: backend-developer · model: sonnet · test: packages/shared/src/api/travel.test.ts. Also packages/shared/src/api/{dashboard,reminders,notifications,records}.test.ts: the earlier 004 and 005 payloads still parse. Also packages/shared/src/api/refine-codes.test.ts (extended)
- [X] T005 [P] [US-052] [US-053] [US-054] [US-056] [FR-046] [FR-160] [FR-161] [FR-162] [FR-163] [FR-166] [FR-171] [FR-172] [NFR-023] i18n FR and EN (CL-24).
  - New **lazy** namespaces `travel` and `rules-travel`, in packages/shared/src/i18n/{fr,en}/travel.json and rules-travel.json:
    - wizard steps and fields, quick check, checklist item labels per item kind;
    - sentences per item and `reasonKey` with params;
    - the FR-163 overall words, deadlines (dates in the destination zone with the zone label), national notes "information, not evaluated", "not covered by Truffe";
    - the trips list, detail, history, the reminders dialog and proposal titles, the past and archived labels, the errors.
    - The `rules:check.RULE-TRV-*`, `RULE-PSP-1`, `RULE-ECH-1`, `RULE-NB-1`, `RULE-YNG-1` keys go in `rules-travel.json`.
  - Small eager additions:
    - `dashboard`: the trips card;
    - `calendar`: the trip item;
    - `notifications`: `tripResultChanged.title` and body, and the readiness line of trip reminders;
    - `records`: the treatment time-zone field;
    - `errors`: new reasons and codes;
    - navigation: "Trips".
  - `check.ts` includes the lazy files. Add a **forbidden-wording test**: no "compliant", "guaranteed", "conforme", "garanti", "valid for travel" in travel or rules-travel, FR or EN.
  - French typography with U+00A0.
  - (packages/shared/src/i18n/**) (deps: none) → executor: frontend-developer · model: sonnet · test: `npm run i18n:check -w @truffe-pet-health/shared`, packages/shared/src/i18n/travel-wording.test.ts
- [X] T006 [P] [NFR-013] [NFR-014] **IAM pre-check.**
  - (a) Design the `api-travel` and `trip-reevaluator` roles of plan "Lambda functions" and check them against the env boundary:
    - stream read actions, GSI2 query, `lambda:InvokeFunction` on its own ARN, `sqs:SendMessage` on the failure queue;
    - LeadingKeys `USER#*`, `PET#*`, `RULES#*`, `RATE#*`;
    - SSM rate-limit key and cursor key.
  - (b) Confirm that `api-reminders` (LSI1 `TRIP#` reads), `notification-sweep` (`GetItem USER#…/TRIP#…`) and `pet-purge-worker` (trip writes in `USER#*`, `TRIPREF#` in `PET#*`, 004 cancel) are covered by their current statements, or list the missing actions.
  - (c) CFN execution policies (dev and prod): `lambda:CreateEventSourceMapping`, `UpdateEventSourceMapping`, `DeleteEventSourceMapping`, `GetEventSourceMapping`, `lambda:PutFunctionEventInvokeConfig`, `UpdateFunctionEventInvokeConfig`, `DeleteFunctionEventInvokeConfig`, and the SQS queue actions.
  - (d) Are the deploy and maintainer policies unchanged? Decide on an optional operator `sqs:ReceiveMessage` on `*-dev-trip-reevaluation-failed`.
  - Record everything in docs/quality/010-travel-readiness/iam-precheck.md. Draft JSON changes only if needed, and note that the orchestrator applies **dev only** and prod is owner-run at the end of the project.
  - (deps: none) → executor: aws-iam-security-engineer · model: opus · test: iam size check, `aws accessanalyzer validate-policy` when available, and a simulation table:
    - allowed: `Query` on GSI2 for `trip-reevaluator`;
    - denied: `Query` on GSI2 for `api-travel`;
    - denied: `lambda:InvokeFunction` on another function for `trip-reevaluator`;
    - denied: `Scan`.
- [X] T007 [P] [NFR-031] Deploy config: the `travel.*` keys of plan "Configuration".
  - Keys: `reevaluator.enabled`, `batchSize`, `batchWindowSeconds`, `fanout.mode` (`self-invoke` only), `chunkTrips`, `budgetSeconds`, `alarms.enabled` (the schema refuses `true`), `dailyRefresh.enabled` (false).
  - Include the schema, types and validators.
  - (infra/config/{shared,dev,prod,schema,types}.ts) (deps: none) → executor: aws-infrastructure-engineer · model: haiku · test: infra/test/config.test.ts (extended). Refused: batch 0, budget 280, `fanout.mode: 'sqs'`, `alarms.enabled: true`. Dev and prod synth.
- [X] T008 [P] ADR amendments (2026-12-31, spec 010).
  - ADR-0003: the publication fan-out uses an asynchronous self-invoked chain instead of the `trip-reevaluation` SQS queue (CD-2, cost and concurrency).
  - ADR-0007: engine 1.1.0, covering the checklist mapping in the engine, the deadline kinds `vaccinate_by` and `passport_before`, and RULE-TRV-2 `cannot_determine` on missing rabies data (OQ-3, with the reason: the US-052 "Missing data" scenario).
  - (docs/adr/0003-async-job-orchestration.md, docs/adr/0007-versioned-data-driven-rules-engine.md) (deps: none) → executor: technical-writer · model: haiku · test: none
- [X] T009 [P] [NFR-022] Design-system additions (props only, no inline styles):
  - `Stepper` (wizard steps with `aria-current`, keyboard operable);
  - `ZoneLabel` (date and time with the zone name, e.g. "10:00 (Dublin time)");
  - an `OverallBadge` variant of `StatusBadge` for the 5 overall values, with an icon and text, never colour alone;
  - reuse `CheckList`, `DisclaimerBox` and `StaleWarning` from 009.
  - (apps/web/src/components/ui/{Stepper,ZoneLabel,OverallBadge}.tsx, apps/web/src/styles/tokens.css) (deps: none) → executor: nextjs-ui-designer · model: sonnet · test: apps/web/src/components/ui/ui-010.test.tsx (axe; each status has a text label; the stepper keyboard works)
- [X] T010 [P] [FR-158] [NFR-022] Web travel scaffold (CL-31, D13).
  - `apps/web/src/travel/i18n.ts`: `loadTravelI18n()` imports the FR and EN `travel` and `rules-travel` JSON in a dynamic chunk and calls `i18n.addResourceBundle(lng, ns, res, true, false)` once.
  - `apps/web/src/travel/routes.ts`: lazy routes `/app/trips`, `/app/trips/new`, `/app/trips/check`, `/app/trips/:tripId`, whose loaders await `loadTravelI18n()`. Placeholder pages with headings.
  - Navigation entry "Trips" in `Layout.tsx`, and route registration in `app/routes.tsx`.
  - (apps/web/src/travel/{i18n,routes}.ts, apps/web/src/app/{routes.tsx,Layout.tsx}) (deps: T005 for the JSON files; can start with empty stubs) → executor: frontend-developer · model: sonnet · test: apps/web/src/travel/i18n.test.ts (registered once; a page renders translated text after the loader). Also apps/web/src/app/routes.test.tsx (extended), and a bundle check that `travel.json` is not in the entry chunk (Vite manifest test or the existing size script)

## Wave 2: engine 1.1.0 (test-first)

T011 runs first: the cases are written before the engine. T012 follows.

- [X] T011 [NFR-028] [FR-160] [FR-161] [FR-163] [FR-167] [FR-169] Reference cases, test-first.
  - Extend the case schema: expected `checklist` (optional; per pet the items `{ item, status, reasonKey, warning? }` plus the trip items), expected deadline kinds `vaccinate_by` and `passport_before` with `date`, and an optional `today`.
  - Write the 10 fixtures of plan "Reference cases added", with synthetic data. **Recompute every instant with Luxon before writing it**, in particular `ech-dst-dublin-2027-03-29-0800`.
  - Add the expected `checklist` to the 20 existing travel cases **without changing their per-rule expectations**, except the TRV-2 change, which becomes `cannot_determine`. Record every changed expectation in the result.
  - Engine calls stay `it.todo` until T012.
  - (packages/rules-engine/src/cases/schema.ts, packages/rules-engine/fixtures/reference-cases/*.json) (deps: T003) → executor: test-writer · model: sonnet · test: packages/rules-engine/src/cases/fixtures.test.ts (counts ≥ 30 travel cases and ≥ 79 cases in total)
- [X] T012 [US-052] [US-053] [FR-160] [FR-161] [FR-163] [FR-167] [FR-169] [NFR-023] [NFR-028] Engine 1.1.0 (D1).
  - `travel/checklist.ts`: `buildChecklist(travelResult, facts, version)` maps rule items to the FR-160 items (CL-05):
    - the rabies-at-return item, as pass, pass with the warning, or not required;
    - passport: TRV-2 presence plus PSP-1 model;
    - echinococcus omitted when `not_applicable`;
    - young; the trip item `count`;
    - overall by worst item (`not_required` and information items ignored).
  - FR-161 deadlines `vaccinate_by` (entry date − wait days − the 009 rule offsets, from the version params) and `passport_before` (the PSP-1 legacy cut-off date from the params).
  - `evaluate.ts`: RULE-TRV-2 with rabies `unknown` gives `cannot_determine`, with actions `add_vaccination` and `import_passport` (OQ-3).
  - Types in `travel/types.ts`. `ENGINE_VERSION = '1.1.0'`; `ENGINE_MAJOR` stays 1.
  - Runner: when a case expects a checklist, it projects one.
  - Regenerate `services/api/src/rules/reference-cases.generated.ts` with the existing generator script, and check that `api-rules` draft runs still count correctly.
  - (packages/rules-engine/src/travel/{checklist,evaluate,types,index}.ts, packages/rules-engine/src/{version,index}.ts, packages/rules-engine/src/cases/runner.ts, services/api/src/rules/reference-cases.generated.ts) (deps: T011) → executor: backend-developer · model: sonnet · test: packages/rules-engine/src/travel/checklist.test.ts, every `kind: travel` case green, every `kind: rabies` case unchanged and green, packages/rules-engine/src/cases/runner.test.ts (the 009 counts 48 / 2 / 3 unchanged), services/api/src/rules/*.test.ts (green)

## Wave 3: services

T013 runs first. Then T014, T015, T016, T017 in parallel (T015 and T016 share `write.ts`: T015 owns it, T016 imports it). T018 to T021 can run at any time in the wave. T022 runs after T004.

- [X] T013 [US-052] [US-053] [FR-160] [FR-161] [FR-162] [FR-163] [FR-166] [FR-167] [FR-169] [FR-170] [NFR-004] [NFR-014] Travel service core, shared by the API and the worker (D2, D3, D7, CL-08 to CL-14). → Artifacts: [facts.ts](../../services/api/src/travel/facts.ts), [evaluate.ts](../../services/api/src/travel/evaluate.ts), [view.ts](../../services/api/src/travel/view.ts), [hash.ts](../../services/api/src/travel/hash.ts), [repository.ts](../../services/api/src/travel/repository.ts)
  - `facts.ts`: AP-74. Reuse 009 `rabies-facts.ts` and the 003 passport helper; SC reads; concurrency 5; ownership check on every pet (`ownerId`, `status != deleting`); treatments with `timeZone`, else the profile zone.
  - `evaluate.ts`:
    - select the version by entry date (destination zone) with 009 `readCatalog` and `selectForDate`;
    - compute the entry instant (CL-06: nonexistent gives a `nonexistent_local_time` error, ambiguous takes the earlier instant, `12:00` default, `entry_time_required`);
    - call `evaluateTravel` and `buildChecklist`;
    - build `rulesUsed` and the staleness per item;
    - `rules_unavailable` (CL-11); `not_covered` (D14).
  - `view.ts`: localised legal basis, links and national notes for the caller's language, from the immutable content.
  - `hash.ts`: `resultHash` with 009 `canonicalJson`.
  - `repository.ts`: reads of AP-33, AP-76, AP-79.
  - Logs: ids and codes only.
  - Literal-values grep test (global rules).
  - (services/api/src/travel/{facts,evaluate,view,hash,repository}.ts) (deps: T004, T012) → executor: backend-developer · model: sonnet · test: services/api/src/travel/{facts,evaluate,view,hash}.test.ts. Cases:
    - `Europe/Dublin` record versus profile zone;
    - a DST nonexistent 02:30 refused;
    - a version-by-date selection;
    - stale per item;
    - not covered;
    - rules unavailable;
    - hash stable under key order and different on a `lastVerifiedOn` change.
    - Also services/api/src/travel/no-literals.test.ts and log hygiene.
- [X] T014 [P] [US-052] [FR-158] [FR-159] [FR-165] [NFR-010] [NFR-011] `api-travel` router, coverage and quick check (CL-03, CL-19, CL-25, CL-27).
  - `handler.ts` with `registerTravelRoutes()`: session guard, error mapping, `initRateLimitDeps()`.
  - `routes/coverage.ts`: `?date=` range; `Cache-Control: private, max-age=300`.
  - `routes/quick-check.ts`: nothing stored; rate limit `travel-check-sub`; `no-store`.
  - `rate-limits.ts`.
  - Another user's pet gives 404.
  - (services/api/src/travel/{handler,rate-limits}.ts, services/api/src/travel/routes/{coverage,quick-check}.ts) (deps: T013) → executor: backend-developer · model: sonnet · test: services/api/src/travel/routes/{coverage,quick-check}.test.ts. Cases:
    - nothing written (`ddbMock` receives no write command);
    - 429 with `Retry-After`;
    - 404 for a foreign pet;
    - `entry_time_required` for a dog to IE without a time;
    - 11 pets refused;
    - entry beyond 24 months refused;
    - `expectAllCommandsSafe`.
- [X] T015 [P] [US-054] [FR-158] [FR-164] [FR-169] [NFR-010] [NFR-034] Travel plans CRUD and results (CL-12, CL-15, CL-19; data-model §3).
  - `write.ts`: the create, update, delete and store-evaluation transactions, with `ClientRequestToken`, `ALL_OLD` through `ddb-errors.ts`, the last-10 rule, and the `tripCount` limit.
  - Routes `list` (upcoming sorted by entry with the HMAC cursor; past newest first), `create` (Idempotency-Key replay), `get` (re-evaluates upcoming trips, stores only on change, no notification, `ETag`), `update` (`If-Match`; `trip_past`; links moved), `delete` (`If-Match`; then the 004 cancel of pending trip series), `results`.
  - The default reminder is called through T016's `reminders.ts` (stub the import until T016 lands).
  - (services/api/src/travel/write.ts, services/api/src/travel/routes/{list,create,get,update,delete,results}.ts) (deps: T013) → executor: backend-developer · model: sonnet · test: services/api/src/travel/{write}.test.ts and services/api/src/travel/routes/{list,create,get,update,delete,results}.test.ts. Cases:
    - the 101st trip is refused with `LIMIT_REACHED`;
    - a create replay gives 200 with `Idempotent-Replay`;
    - a stale `If-Match` gives 409 with `details.current`;
    - a past trip update gives 409 `trip_past`;
    - a view with an unchanged hash writes nothing;
    - an 11th result deletes the oldest;
    - 404 for another user's trip on every route;
    - `expectAllCommandsSafe`.
  → Artifacts: [write.ts](../../services/api/src/travel/write.ts), [plan-view.ts](../../services/api/src/travel/plan-view.ts), [plan-common.ts](../../services/api/src/travel/plan-common.ts), [routes](../../services/api/src/travel/routes/), [cancel helper](../../services/api/src/reminders/series.ts)
- [X] T016 [P] [US-056] [FR-171] [FR-172] [NFR-034] Trip reminders (CL-20, CL-21; D10).
  - `reminders.ts`:
    - the default series (`kind: trip`, anchor = the first active pet, leads `[30, 7]` filtered to future send dates, key `trip#<tripId>#default#<entryDate>`);
    - re-anchoring on update: only unchanged pending default series are moved or cancelled, and a deleted one is never recreated;
    - the deadline proposals from the latest result (`proposalId` = a 16-character digest of trip, kind, pet and due), with their `created` flag (AP-80);
    - `routes/deadline-reminders.ts`: confirmed ids only; 409 `proposal_outdated` with the current proposals; created versus existing; rate limit `travel-write-sub`.
  - Everything goes through 004 `createSeries` and the cancel helper. No new series code.
  - (services/api/src/travel/reminders.ts, services/api/src/travel/routes/deadline-reminders.ts) (deps: T013) → executor: backend-developer · model: sonnet · test: services/api/src/travel/reminders.test.ts and services/api/src/travel/routes/deadline-reminders.test.ts. Cases:
    - an entry 20 days ahead keeps only the 7-day lead;
    - an entry 5 days ahead creates no default reminder;
    - "create all" twice creates no duplicates;
    - a user-edited series (version > 1) is not moved;
    - an outdated proposal gives 409;
    - US-056 literal dates with an injected clock.
- [X] T017 [P] [US-054] [FR-164] [FR-169] [NFR-034] `trip-reevaluator` worker (CL-16 to CL-18; D4 to D6; data-model §5). → Artifacts: [reevaluator.ts](../../services/api/src/travel/reevaluator.ts), [fanout.ts](../../services/api/src/travel/fanout.ts), [notify.ts](../../services/api/src/travel/notify.ts)
  - `reevaluator.ts` with `registerReevaluator()`:
    - a stream batch handler with `reportBatchItemFailures`, applying the code filters (Pet evaluated fields old versus new; echinococcus only; `RulesCatalog` `published` grew);
    - groups by pet, then AP-34, then evaluate and store, with the change notification;
    - catalogue publication starts the fan-out.
  - `fanout.ts`:
    - waits for the catalogue to show the version;
    - AP-35 chunks of ≤ 100 trips or 240 s, then self-invoke (`InvocationType: 'Event'`) with `{ versionId, monthIndex, lastEvaluatedKey }`;
    - logs `TripFanoutProgress`.
  - `notify.ts`: `trip_result_changed` (params are codes only) and the `NE#TRIPCHG#` email entry when the 004 email preference is on, inside the store transaction (≤ 6 items).
  - (services/api/src/travel/{reevaluator,fanout,notify}.ts) (deps: T013, T015 for `write.ts`) → executor: backend-developer · model: sonnet · test: services/api/src/travel/{reevaluator,fanout,notify}.test.ts, with stream event fixtures. Cases:
    - a Pet weight MODIFY makes no read;
    - one notification for two pets of the same trip;
    - a duplicate record gives no second result;
    - a past trip is skipped;
    - a 250-trip fan-out with a forced continuation;
    - the catalogue lag waits;
    - a batch item failure reports its sequence number;
    - `expectAllCommandsSafe`.
- [X] T018 [P] [US-056] [FR-172] [FR-164] 004 sender changes (CL-16, CL-20; D11).
  - For entries of `kind: trip` series, read `TRIP.latest.overall` (AP-86) and add `params.readiness`; a missing trip omits it.
  - Email template kind `trip_change` (FR and EN, codes rendered through i18n).
  - With SES OFF the outcome stays `skipped: NO_SENDER`.
  - (services/api/src/notifications/{sender,templates}.ts, services/api/src/reminders/series.ts if the `kind` union is closed) (deps: T004) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/{sender,templates}.test.ts (extended; 004 tests green)
  - → Artifacts: [sender.ts](../../services/api/src/notifications/sender.ts), [templates.ts](../../services/api/src/notifications/templates.ts)
- [X] T019 [P] [US-054] [FR-046] [FR-172] Dashboard trips and the calendar trip layer (CL-22, CL-23; D12).
  - `GET /v1/dashboard` fills `trips` (≤ 3 upcoming, soonest first, from `latest`) and `tripsTotal` (AP-84), with `DashboardTripsFailed` degrading to an empty list.
  - `GET /v1/calendar` adds `trips` for the range (AP-85).
  - No evaluation on these reads.
  - (services/api/src/reminders/{dashboard,calendar}.ts) (deps: T004) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/{dashboard,calendar}.test.ts (extended; 004 and 005 tests green; a past trip is not shown)
  - → Artifacts: [dashboard.ts](../../services/api/src/reminders/dashboard.ts), [calendar.ts](../../services/api/src/reminders/calendar.ts)
- [X] T020 [P] [FR-164] [NFR-019] Pet purge `trips` unit (CL-26; AP-87; data-model §3 purge step).
  - `purge-unit.ts` with `registerTripsPurgeUnit()`: removes the pet from its trips, deletes a trip, its results and its counter entry when no pet is left, and cancels the trip's pending series.
  - Idempotent, with continuation.
  - `pet-purge-worker.ts` imports the registration.
  - (services/api/src/travel/purge-unit.ts, services/api/src/pets/pet-purge-worker.ts) (deps: T013) → executor: backend-developer · model: sonnet · test: services/api/src/travel/purge-unit.test.ts (two-pet trip keeps 1 pet; one-pet trip is deleted with its results; a second run is a no-op), services/api/src/pets/pet-purge-worker.test.ts (green)
- [X] T021 [P] [FR-167] 005 antiparasitic `timeZone` (CL-07, OQ-2; D9).
  - Create and update accept an optional IANA `timeZone` (`invalid_zone`), defaulting to the profile zone for `type: echinococcus`.
  - The view returns it. 007 import writes nothing.
  - (services/api/src/records/{create,update,fields,view}.ts) (deps: T004) → executor: backend-developer · model: sonnet · test: services/api/src/records/{create,update,view}.test.ts (extended; 005 and 007 tests green) → Artifacts: [fields.ts](../../services/api/src/records/fields.ts), [view.ts](../../services/api/src/records/view.ts)
- [X] T022 [P] [FR-046] [FR-158] [FR-164] [FR-171] [FR-172] Web travel data layer and e2e fixtures.
  - `apps/web/src/travel/api.ts`: TanStack Query hooks for the 9 operations, with `If-Match` and `Idempotency-Key` (`crypto.randomUUID`-based keys kept per form submit), invalidation of the dashboard, calendar and reminders on writes, and 409 handling with `details.current`.
  - Default e2e handlers: coverage, empty trips, empty dashboard and calendar `trips`, the `trip_result_changed` notification sample.
  - (apps/web/src/travel/api.ts, tests/e2e/fixtures/*) (deps: T004) → executor: frontend-developer · model: sonnet · test: apps/web/src/travel/api.test.ts

## Wave 4: screens and registry

T023 to T027 run in parallel after T010 and T022. T028 and T029 can run at any time.

- [X] T023 [P] [US-052] [FR-158] [FR-159] [FR-165] [FR-167] [NFR-022] Trip wizard and quick check (CL-01, CL-06, CL-31).
  - Steps: pets, destination with the coverage list and "not covered", dates, entry time with `ZoneLabel` (required only when coverage says echinococcus and a dog is selected), direct movement (OQ-8), review.
  - "Check without saving" calls the quick check; "Save" calls the create.
  - Field errors are mapped from the contract codes.
  - (apps/web/src/travel/{TripWizard,QuickCheckPage,NotCovered}.tsx) (deps: T009, T010, T022) → executor: frontend-developer · model: sonnet · test: apps/web/src/travel/{TripWizard,QuickCheckPage}.test.tsx (axe; keyboard; time field conditional; `nonexistent_local_time` message)
- [X] T024 [P] [US-052] [US-053] [FR-160] [FR-161] [FR-162] [FR-163] [FR-166] [FR-170] [NFR-022] Checklist (CL-05, CL-10, CL-13, CL-14).
  - Overall with `OverallBadge` and DISC-4.
  - Per pet: items with status, sentence, deadlines in the destination zone, actions (links to add a record or import), and legal basis with version, last verified, link and the stale warning.
  - National notes "information, not evaluated".
  - Rules-unavailable state.
  - (apps/web/src/travel/{TripChecklist,ChecklistItem,DeadlineText,NationalNotes}.tsx) (deps: T009, T010, T022) → executor: frontend-developer · model: sonnet · test: apps/web/src/travel/{TripChecklist,ChecklistItem}.test.tsx (each status with text; US-052 and US-053 sentences FR and EN; stale warning; axe)
- [X] T025 [P] [US-054] [FR-164] [NFR-022] Trips list and detail (CL-15, CL-19).
  - List: upcoming and past tabs with the cursor, and the empty state.
  - Detail: re-evaluated on open, edit (wizard prefilled), delete with confirmation, conflict dialog, past read-only, archived pet label, results history (`TripHistory`).
  - (apps/web/src/travel/{TripsListPage,TripDetailPage,TripHistory}.tsx) (deps: T010, T022, T024) → executor: frontend-developer · model: sonnet · test: apps/web/src/travel/{TripsListPage,TripDetailPage,TripHistory}.test.tsx
- [X] T026 [P] [US-056] [FR-171] [FR-172] [NFR-022] Reminders from the checklist (CL-20, CL-21).
  - `CreateRemindersDialog`: the proposals with checkboxes, "Create selected" and "Create all", created ones disabled with "already created", the outdated refresh.
  - `TripRemindersSection` on the detail page: the default reminder, the "the trip moved" hint when `matchesEntry` is false, links to the 004 edit.
  - (apps/web/src/travel/{CreateRemindersDialog,TripRemindersSection}.tsx) (deps: T010, T022) → executor: frontend-developer · model: sonnet · test: apps/web/src/travel/{CreateRemindersDialog,TripRemindersSection}.test.tsx (nothing created without confirmation; axe; focus trap)
- [X] T027 [P] [FR-046] [FR-172] [FR-164] [NFR-022] Dashboard, calendar and notification UI (CL-16, CL-22, CL-23).
  - `TripsCard` on the dashboard: ≤ 3 trips with status and "Plan a trip", reserving its height.
  - Calendar trip item and its detail panel (004 US-032), with reminders of `kind` trip and trip_deadline labelled.
  - Notification centre rendering of `trip_result_changed`, and the readiness line on trip reminders.
  - (apps/web/src/dashboard/components/TripsCard.tsx, apps/web/src/dashboard/DashboardPage.tsx, apps/web/src/calendar/**, apps/web/src/notifications/**) (deps: T005, T022) → executor: frontend-developer · model: sonnet · test: apps/web/src/dashboard/components/TripsCard.test.tsx, the calendar and notifications tests (extended; earlier tests green)
- [X] T028 [P] [FR-167] Treatment form time zone. `AntiparasiticFields` gains a time-zone select for echinococcus treatments, defaulting to the profile zone, with "time in {zone}" (apps/web/src/records/forms/AntiparasiticFields.tsx) (deps: T004, T005) → executor: frontend-developer · model: haiku · test: apps/web/src/records/forms/AntiparasiticFields.test.tsx (extended)
- [X] T029 [P] [NFR-019] [NFR-010] Registry, export and purge tests (H-6, CL-26).
  - The export worker includes `TravelPlan` and `CheckResult` and excludes `PetTripLink`.
  - Account purge removes every `TRIP#` item and `TRIPREF#`.
  - The registry entries match the key builders.
  - (services/api/src/account/*.test.ts, packages/shared/src/model/registry.test.ts, as found) (deps: T015) → executor: test-writer · model: haiku · test: the files listed

## Wave 5: infrastructure, CI, IAM, depth and visual

- [X] T030 [NFR-004] [NFR-013] [NFR-020] [NFR-031] Infrastructure (plan "AWS Architecture Impact").
  - Construct `infra/lib/constructs/travel.ts`:
    - `api-travel` (512 MB / 10 s) with the 9 routes and the grants;
    - `trip-reevaluator` (512 MB / 300 s);
    - the stream mapping with the 4 filters, batch 50, window 5 s, bisect, `reportBatchItemFailures`, 5 retries, 24 h max age, parallelization 1, behind `travel.reevaluator.enabled`;
    - the failure queue `trip-reevaluation-failed` (SSE-SQS, 14 days, `enforceSSL`, no consumer);
    - `configureAsyncInvoke` (2 retries, 6 h, on-failure queue);
    - the self-invoke policy on an ARN built from the function name;
    - env `RULES_PACK_ID`, `FANOUT_CHUNK`, `FANOUT_BUDGET_SECONDS`;
    - 30-day log groups.
  - Changed grants from T006.
  - The Logs Insights widget on the existing operator dashboard.
  - (infra/lib/constructs/travel.ts, infra/lib/stacks/{api-stack,workflows-stack,observability-stack}.ts) (deps: T006, T007, Wave 3) → executor: aws-infrastructure-engineer · model: sonnet · test: infra/test/travel.test.ts (filters, settings, grants, no reserved concurrency, self-invoke only on its own ARN, queue has no event source mapping); infra/test/invariants.test.ts (extended: no new `AWS::CloudWatch::Alarm`, no `AWS::Scheduler::Schedule`, no SQS event source mapping, exactly one new DynamoDB event source mapping: SC-010-006); `cdk synth` dev and prod
- [X] T031 [P] CI.
  - `check-bundles` markers: `-api-travel` → `travel.routes-registered`; `-trip-reevaluator` → `travel.reevaluator-registered` and `rules-engine.evaluate-travel`; `-pet-purge-worker` → `travel.purge-unit-registered`.
  - Smoke `tests/smoke/travel.smoke.test.ts`: 3 routes give 401 without a token.
  - `lighthouserc.json`: add `/app/trips` and `/app/trips/new` to the default 2,500 ms matrix.
  - Guard `tests/guards/no-ses-bedrock-in-travel.test.ts`.
  - (infra/scripts/check-bundles.mjs, tests/smoke/travel.smoke.test.ts, lighthouserc.json, tests/guards/no-ses-bedrock-in-travel.test.ts) (deps: T030) → executor: cicd-github-actions-engineer · model: haiku · test: `node infra/scripts/check-bundles.mjs` after a synth, the guard test
- [X] T032 [NFR-013] **IAM reconciliation.**
  - Compare the synthesised roles with T006.
  - Update the `iam/` JSON (CFN execution policies, boundary, operator policy) and `iam/README.md` changelog **only if needed**.
  - State whether `apply-iam.sh` must run. The orchestrator applies dev; prod is owner-run at the end of the project.
  - (iam/**, docs/quality/010-travel-readiness/iam-reconciliation.md) (deps: T030) → executor: aws-iam-security-engineer · model: opus · test: iam policy tests (`npm test -w iam` or the existing script), size check
- [X] T033 [P] [US-054] [US-056] [FR-164] [FR-172] [NFR-004] [NFR-034] Depth suite (in-memory table, injected clocks).
  - Pet data change: an `action_needed` to `pass` notification exactly once (duplicates, retries, two pets).
  - Publication fan-out over 250 trips in 3 months plus past trips, with a forced continuation (SC-010-004).
  - The trip half of US-068 "Re-evaluation" with the `two-versions` catalogue.
  - Past trips: listed, not re-evaluated, not notified, read-only.
  - Reminder moves when the trip moves.
  - Pet purge with a shared trip.
  - A 10-pet trip view under 1 s in-process.
  - (tests/depth/travel/*.test.ts or services/api/src/travel/depth/*.test.ts, following the 009 location) (deps: Wave 3) → executor: test-writer · model: sonnet · test: the suite
- [X] T034 [P] [US-052] [US-053] [FR-160] [FR-161] [FR-162] [FR-163] [FR-167] [FR-169] [NFR-028] **FR-169 travel acceptance through the service path** (H-3, H-4, SC-010-001).
  - Every travel reference case is converted into in-memory pets and records and a published catalogue.
  - It is run through `facts → evaluate → buildChecklist → view`.
  - Assertions: equality with the expected per-rule statuses and checklist, the rules version recorded, the stale warning (`stale-ech-1-13-months-travel`), worst-item-wins, ECH-1 and NB-1.
  - (services/api/src/travel/reference-cases.service.test.ts) (deps: T013) → executor: test-writer · model: sonnet · test: the file
- [X] T035 [P] [NFR-022] [NFR-024] Visual and accessibility pass on the trip pages, the dashboard card, the calendar item and the dialog: 320 px and desktop, FR and EN, contrast, focus, reduced motion, CLS (docs/quality/010-travel-readiness/visual-a11y.md, fixes in the 010 components) (deps: Wave 4) → executor: nextjs-ui-designer · model: sonnet · test: the component tests (axe), a Playwright screenshot pass

## Wave 6: verification

- [X] T036 [P] [NFR-010] Contract and cross-account.
  - `tests/contract/openapi-010.test.ts`: every Zod schema of `api/travel.ts` against contracts/openapi.yaml, the examples parse, and the error codes match.
  - Cross-account registry entries for the 9 operations: a foreign `tripId` gives 404; a foreign `petId` in the body gives 404.
  - (tests/contract/openapi-010.test.ts, tests/acceptance/cross-account/registry.ts) (deps: Wave 3) → executor: test-writer · model: sonnet · test: the files
- [ ] T037 [P] [US-052] [US-053] [US-054] [US-056] [NFR-022] [NFR-024] Playwright specs `travel-wizard`, `travel-checklist`, `trips`, `trip-reminders` (mocked network). Then the **full suite on the 4 projects**, recorded in docs/quality/010-travel-readiness/e2e-full-run.md (SC-010-008) (tests/e2e/*.spec.ts) (deps: Wave 4) → executor: test-writer · model: sonnet · test: `npx playwright test`
- [X] T038 [P] [US-052] [US-053] [US-054] [US-056] [FR-046] Dev acceptance suites (CL-28).
  - `tests/acceptance/travel/{helpers,us-052,us-053,us-054,us-056,us-018-trips}.acceptance.test.ts`.
  - Sign-ups 0 (reuse the main user and "Rex"), relative dates.
  - Results are compared with a local engine run on the same facts.
  - The US-054 notification poll is ≤ 2 min.
  - Created trips and records are cleaned up.
  - `-dev-` guard; no publication.
  - (deps: Wave 3) → executor: test-writer · model: sonnet · test: `RUN_ACCEPTANCE=1` run by T044 (locally: skipped)
- [ ] T039 Code review of the slice: correctness, transactions and conditions, idempotency, stream handler error handling, the fan-out budget, CR-10, the bundle registrations, the instant and DST handling, and the earlier slice changes (docs/quality/010-travel-readiness/code-review.md) (deps: T030 to T038) → executor: code-reviewer · model: opus · test: none
- [ ] T040 Spec compliance against spec.md, plan.md, data-model.md, the contract and checklists/requirements.md, including the hand-offs H-1 to H-6 and the re-run scenarios (docs/quality/010-travel-readiness/spec-compliance.md) (deps: T030 to T038) → executor: spec-compliance-reviewer · model: opus · test: none
- [ ] T041 [P] [NFR-010] [NFR-013] [NFR-014] [NFR-021] Security review.
  - Ownership on the 9 operations and in the worker (the owner comes from the link and the trip, never from the event).
  - Input handling (name, ids, instants, zones).
  - Least privilege of the two new roles (self-invoke scope, GSI2 only on the worker).
  - Notification params with codes only; log hygiene; the email path stays off.
  - (docs/quality/010-travel-readiness/security-review.md) (deps: T032, T036) → executor: aws-iam-security-engineer · model: opus · test: none

## Wave 7: release of the slice

- [ ] T042 [P] Runbook docs/runbooks/travel.md.
  - How readiness is computed and where it comes from; the stream mapping and the shard check.
  - The fan-out chain and the re-drive from the failure queue.
  - Disabling the re-evaluator (CD-1 flag).
  - CD-2, CD-3 and CD-4: what each would add, and how.
  - Trip-change emails once SES is enabled (OQ-1).
  - (deps: T030) → executor: technical-writer · model: haiku · test: none
- [ ] T043 Open the PR, wait for green CI, and merge to main (auto-deploy dev).
  - The PR body lists CD-1 (default ON, ≈ USD 0.01-0.07/month prod month 12, < USD 0.001 dev; confirm), CD-2 to CD-4 (OFF), the OQ defaults (OQ-2, OQ-3 and OQ-4 highlighted), the ADR amendments, and `apply-iam.sh` only if T032 says so.
  - (deps: T039, T040, T041 all passing; T037 full-suite result recorded) → executor: MAIN · model: n/a · test: CI
- [ ] T044 Dev verification (quickstart §2): the 010 acceptance suites (sign-ups ≤ 2, target 0), smoke, cross-account, and the 005 us-018 trips re-run. Record in docs/quality/010-travel-readiness/dev-verification.md:
  - SC-010-002 (p95 over ≥ 20 requests, warm and with a catalogue miss);
  - SC-010-003 (notification latency);
  - SC-010-006 (deployed resources: one stream mapping, one queue without consumer, no alarm or schedule; 0 Bedrock and 0 SES calls);
  - the stream shard count;
  - the bundle sizes.
  - (deps: T043) → executor: integration-tester · model: sonnet · test: T038 suites, T031 smoke
- [ ] T045 [US-052] [US-053] [US-054] [US-056] QA acceptance against spec.md, with the dev-adapted values, the engine and service proofs of the literal dates (T034), the depth-only proofs (publication, past trips) and the 011 hand-offs (CD-2 to CD-4, OQ-1 email) (docs/quality/010-travel-readiness/qa-report.md) (deps: T044) → executor: qa-acceptance-tester · model: sonnet · test: none
- [ ] T046 [P] Traceability matrix: rows for FR-046, FR-158 to FR-167, FR-171, FR-172, US-052, US-053, US-054, US-056, the re-runs (005 US-018, US-026; 009 US-055, US-068; 004 US-032), the hand-offs H-1 to H-6 (closing the 009 "handed off to 010" entries), NFR-004, NFR-023 and NFR-028, with test files, reference case ids and dev adaptations (docs/quality/traceability-matrix.md) (deps: T045) → executor: technical-writer · model: haiku · test: none
- [ ] T047 [P] As-built pass on the architecture: §5 travel context, functions, routes, the stream mapping, the fan-out, bundle sizes and measured timings from T044 (docs/architecture/architecture.md) (deps: T044) → executor: technical-writer · model: haiku · test: none
- [ ] T048 [P] Mark the tasks and checklist items done after verifying that each file exists and each test passes (specs/010-travel-readiness/{tasks.md,checklists/requirements.md}) (deps: T045) → executor: test-writer · model: haiku · test: none

## Dependencies

| Task | Depends on |
|---|---|
| T004 | T003 (can stub) |
| T010 | T005 (can stub) |
| T011 | T003 |
| T012 | T011 |
| T013 | T004, T012 |
| T014, T015, T016, T020 | T013 |
| T017 | T013, T015 |
| T018, T019, T021, T022 | T004 |
| T023, T024 | T009, T010, T022 |
| T025 | T010, T022, T024 |
| T026 | T010, T022 |
| T027 | T005, T022 |
| T028 | T004, T005 |
| T029 | T015 |
| T030 | T006, T007, Wave 3 |
| T031, T032 | T030 |
| T033, T036, T038 | Wave 3 |
| T034 | T013 |
| T035, T037 | Wave 4 |
| T039, T040 | T030 to T038 |
| T041 | T032, T036 |
| T042 | T030 |
| T043 | T039, T040, T041; T037 recorded |
| T044 | T043 |
| T045 | T044 |
| T046, T048 | T045 |
| T047 | T044 |

T002 runs in Wave 1 next to T004. If it amends keys or attributes, T004 and T013 apply the amendment before Wave 3 code depends on it.

**Critical path**: T003 → T011 → T012 → T013 → T015 → T017 → T030 → T032 → T041 → T043 → T044 → T045.

## Wave plan

| Wave | Tasks | Count | Executors |
|---|---|---|---|
| 0 | T001 (done) | 1 | MAIN |
| 1 | T002 to T010 (parallel) | 9 | dynamodb-data-modeler, backend-developer ×2, frontend-developer ×2, aws-iam-security-engineer, aws-infrastructure-engineer, technical-writer, nextjs-ui-designer |
| 2 | T011; then T012 | 2 | test-writer, backend-developer |
| 3 | T013 first; then T014, T015, T016, T020; T017 after T015; T018, T019, T021, T022 any time | 10 | backend-developer ×9, frontend-developer |
| 4 | T023 to T029 | 7 | frontend-developer ×6, test-writer |
| 5 | T030; T031, T032 after T030; T033, T034, T035 in parallel | 6 | aws-infrastructure-engineer, cicd-github-actions-engineer, aws-iam-security-engineer, test-writer ×2, nextjs-ui-designer |
| 6 | T036, T037, T038 in parallel; then T039, T040, T041 | 6 | test-writer ×3, code-reviewer, spec-compliance-reviewer, aws-iam-security-engineer |
| 7 | T042; T043 (MAIN); T044; T045; then T046, T047, T048 | 7 | technical-writer ×3, MAIN, integration-tester, qa-acceptance-tester, test-writer |
| **Total** | | **48** | |

## Executor summary

| Executor | Tasks | Count | Model |
|---|---|---|---|
| backend-developer | T003, T004, T012, T013, T014, T015, T016, T017, T018, T019, T020, T021 | 12 | sonnet ×12 |
| frontend-developer | T005, T010, T022, T023, T024, T025, T026, T027 (sonnet); T028 (haiku) | 9 | sonnet ×8, haiku ×1 |
| nextjs-ui-designer | T009, T035 | 2 | sonnet |
| aws-infrastructure-engineer | T030 (sonnet); T007 (haiku) | 2 | sonnet ×1, haiku ×1 |
| cicd-github-actions-engineer | T031 | 1 | haiku |
| aws-iam-security-engineer | T006, T032, T041 | 3 | opus |
| dynamodb-data-modeler | T002 | 1 | opus |
| test-writer | T011, T033, T034, T036, T037, T038 (sonnet); T029, T048 (haiku) | 8 | sonnet ×6, haiku ×2 |
| code-reviewer | T039 | 1 | opus |
| spec-compliance-reviewer | T040 | 1 | opus |
| integration-tester | T044 | 1 | sonnet |
| qa-acceptance-tester | T045 | 1 | sonnet |
| technical-writer | T008, T042, T046, T047 | 4 | haiku |
| MAIN | T001 (done), T043 | 2 | n/a |
| **Total** | | **48** | sonnet 31 · opus 6 · haiku 9 · n/a 2 |

## Traceability

| Requirement | Tasks (implementation → tests) |
|---|---|
| FR-046 | T004, T019, T027 → T019, T027 tests, T037, T038 (us-018-trips) |
| FR-158 | T004, T014, T015, T023 → T014, T015, T023 tests, T038 (US-052) |
| FR-159 | T013, T014, T023 → `trv-not-covered-us`, T014 tests, T038 |
| FR-160 | T011, T012, T013, T024 → checklist cases, T034, T024 tests |
| FR-161 | T011, T012, T024 → `us053-*` cases, T024 tests, T038 (US-053) |
| FR-162 | T013, T024 → T013 tests, T034 (stale), T024 tests |
| FR-163 | T005, T012, T024 → T005 wording test, T034, T024 tests |
| FR-164 | T015, T017, T025 → T015, T017 tests, T033, T038 (US-054), T044 |
| FR-165 | T014, T023 → T014 tests, T023 tests, T038 |
| FR-166 | T013, T024 → `nat-fr-category-1-note`, T024 tests |
| FR-167 | T003, T013, T021, T023, T028 → `ech-dst-*` cases, T003 (two `TZ`), T013, T021 tests, T034 |
| FR-171 | T016, T026 → T016, T026 tests, T038 (US-056) |
| FR-172 | T016, T018, T019, T026, T027 → T016, T019 tests, T033, T038 (US-056) |
| US-052, US-053, US-054, US-056 | T038 (acceptance), T034 (literal values), T037 (UI), T045 (QA) |
| H-1 (FR-204 trip half; 009 US-068 "Re-evaluation") | T017 → T017 tests, T033 |
| H-2 (US-055 trip "Version by date"; FR-169 recorded) | T011, T013, T015 → `ver-trip-*`, T015 tests, T038 |
| H-3 (FR-169 travel acceptance) | T011, T012 → T034 |
| H-4 (stale warning on travel) | T013, T024 → T034, T024 tests |
| H-5 (CR-10) | T003, T004 → T003 tests, T036, T039 |
| H-6 (registries, cross-account) | T020, T029, T036 |
| Re-runs 005 US-018, US-026; 009 US-055, US-068; 004 US-032 | T019, T027, T034, T033, T024 → T038, T037, T033 |
| NFR-004 | T013, T030 → T033, T044 (SC-010-002) |
| NFR-010 | T014, T015, T036 → T036, T041 |
| NFR-011 | T014, T016 → T014 tests |
| NFR-013, NFR-014 | T006, T030, T032 → T041 |
| NFR-019, NFR-020 | T015, T020, T029, T030 → T020, T029 tests |
| NFR-021 | T017 → T017 tests, T041 |
| NFR-022, NFR-024 | T009, T023 to T028 → T035, T037 |
| NFR-023 | T003, T005, T013 → T005, `ech-dst-*`, T037 |
| NFR-028 | T011, T012 → T034 |
| NFR-031 | T007, T030 → T030 synth assertion, T044 |
| NFR-032 | T038, T046 |
| NFR-034 | T015, T016, T017 → T033 |
