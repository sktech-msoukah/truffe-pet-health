# Implementation Plan: Rabies validity and versioned rules engine

**Branch**: `009-rabies-rules-engine` | **Date**: 2026-12-29 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/009-rabies-rules-engine/spec.md` (15 FRs, 4 USs, CL-01 to CL-33, OQ-1 to OQ-14), architecture (§5 rules context, §6.2, §8.2 AP-12 and AP-35 to AP-38, §11.2, §13, §16), global data model v1.11 (v1.12 delta in [data-model.md](./data-model.md)), ADR-0007, ADR-0016, ADR-0018, the 005 hand-offs (CL-04 provisional classifier, CL-16 dashboard slot, qa-report rows "009", spec-compliance S-3), 003 `pets/rule-params.ts`, 004 `notifications/write.ts`, 008 patterns (cross-table audit transactions, `If-Match`, staff routes).

## Owner constraints (from the owner brief for 009, binding on every task)

- AWS free tier expired: no new standing-cost resource without an owner cost decision (CD-x) with a monthly estimate and a default OFF
- no new CloudWatch alarm or custom metric by default
- no Bedrock in 009 (no FR needs it); no test or agent calls Bedrock
- SES stays OFF (OQ-1): no email step in this slice
- region eu-west-1; one shared AWS account: never touch `*-prod-*`; never deploy prod (owner `workflow_dispatch` only)
- Lambda account concurrency limit 10: no reserved or provisioned concurrency
- dev sign-ups per acceptance run ≤ 2 (Cognito email cap shared)
- legal content is not invented: the initial rules are copied from the product definition, shipped as an unpublishable draft, and must be verified by the owner / rules editor (OQ-2)

Lessons from 007 and 008 baked into the tasks: `npm run format:check` in every wave verification; full Playwright on 4 projects before the PR (dashboard card, pet profile, footer and back office navigation change); acceptance helpers respect the sign-up cap and restore what they change; date fields are not personal data for scrubbing; `ExpressionAttributeNames` for every attribute name.

## Owner decisions and cost gate

| ID | Decision | Default (used by this plan) | Estimate | Who / when |
|---|---|---|---|---|
| **CD-1** | Daily staleness schedule for FR-205: one EventBridge Scheduler schedule (in the existing jobs schedule group) invoking the new `rules-staleness-job` Lambda at 06:00 Europe/Paris, per env | **ON in dev and prod** (config `rules.stalenessSchedule.enabled = true`). It is **not a standing-cost resource**: no hourly or monthly fee, pay per use only (30 invocations/month). If the owner prefers OFF, set the flag to `false`: no schedule is synthesised and FR-205 degrades to the back office staleness list (CL-16, CL-23), recorded as a deviation | Scheduler ≈ 30 invocations/month (USD 1.00 per million beyond the Scheduler free allowance) ≈ **USD 0.00003**; Lambda 30 × < 1 s at 256 MB ≈ **USD 0.0001**; logs < 1 MB ≈ **USD 0.0005**. Total **< USD 0.001/month per env** | owner, confirm at PR review (default ON keeps FR-205 complete) |
| **CD-2** | Alarm on staleness job failures (NFR-029 style): one CloudWatch alarm on the function's `Errors` metric + SNS email | **OFF.** Free substitute: a Logs Insights widget query (`RulesStalenessChecked`, `RabiesEvaluationFailed`, `RulesContentInvalid`) added to the existing operator dashboard; the back office lists stale rules regardless | ≈ **USD 0.10/month per env** (standard alarm on an AWS metric; no custom metric) | owner, before go-live (011) |

No other new cost: `api-rules` (new HTTP Lambda, no reserved concurrency, 30-day log group), 10 new HTTP API routes (9 on `api-rules` of which one public and throttled, 1 on `api-records`), a few DynamoDB items per published version. See "Cost impact". **Legal verification** (OQ-2) is an owner / rules-editor action, not a cost decision; it gates the first **prod** publication only.

## Summary

Slice 009 turns the rules of F-030 and F-032 into code plus data and makes them administrable (F-043):

- **Engine** (`packages/rules-engine`, ADR-0007): pure, deterministic rule kinds (RULE-ID-1, RULE-RAB-1 to RULE-RAB-5 for rabies; RULE-TRV-1, RULE-TRV-2, RULE-PSP-1, RULE-ECH-1, RULE-NB-1, RULE-YNG-1, RULE-NAT-x for 010), version selection by date, the reference-case runner and ≥ 48 reference cases; a bundled initial draft `2026.1` copied from the product definition.
- **Rabies status** (computed on read, never stored): a new route `GET /v1/pets/{petId}/rabies-status?date=` in `api-records`, the compact slot filled on `GET /v1/dashboard` (`api-reminders`) and `GET /v1/pets/{petId}/health-status` (`api-records`), the 005 provisional classifier replaced by the engine.
- **Rules catalogue** (new Lambda `api-rules`): a public route for the "Rules and sources" page; back office routes for the overview, version view, draft create / edit / discard, reference-case runs, publication (gated, one transaction with the audit entry) and "mark verified".
- **Staleness job** (new Lambda `rules-staleness-job`, CD-1): daily in-app notice to rules editors at 6 months.
- **Web**: pet-profile rabies panel with explanation and DISC-4, dashboard card text, public `/rules` page, back office "Rules" (overview, version view, draft editor, run results, publish, verify), notification type `rules_stale`.
- **Data**: no new table, index, stream, TTL setting or capacity change. A `RulesCatalog` read-model item replaces the planned `RulesVerificationState` items and the LSI1 lookup for rules (data-model §1).

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js 22 (Lambda arm64), React 18 + Vite (web)
**Primary Dependencies**: existing only: AWS SDK v3 (`lib-dynamodb`, `client-cognito-identity-provider`), Powertools, middy, Zod, Luxon, TanStack Query, react-hook-form, i18next; Node `zlib` (gzip) and `crypto` (SHA-256). **No new external dependency.** One **new workspace package** `@truffe-pet-health/rules-engine` (needs one `npm install` by MAIN to link it; T004)
**Storage**: DynamoDB `main` (`RULES#eu-internal` partition; pet partition reads for the status; `USER#<editor>` notifications), `audit` table
**Testing**: Vitest (engine unit + reference cases, service and handler tests with the in-memory table and aws-sdk-client-mock, injected clocks), Playwright (mocked network, 4 projects), API acceptance on dev, CDK assertions, IAM policy tests, contract tests
**Target Platform**: AWS eu-west-1, browsers of NFR-024
**Performance Goals**: NFR-004 rabies status ≤ 1 s p95 (target ≤ 300 ms warm: 2 `GetItem` + 1 LSI2 query + 1 cached catalogue read + in-memory engine); NFR-001 on the admin and public routes
**Constraints**: owner constraints above; dev DynamoDB fixed provisioned capacity (free tier 25/25); item size 400 KB (content stored gzipped, ≤ 300 KB)
**Scale/Scope**: month 12: 2,000 MAU, ≈ 8,000 pets, ≈ 20,000 dashboard loads/month, a few rules publications per year, ≤ 50 reference cases

## AWS Architecture Impact

### Routes

| Method | Path | Lambda | Auth / roles | FR | Notes |
|---|---|---|---|---|---|
| GET | `/v1/pets/{petId}/rabies-status` | `api-records` | JWT + session guard, owner | FR-152 to FR-155, FR-169, FR-170 | CL-10; `?date=`; `no-store` |
| GET | `/v1/public/rules` | `api-rules` (new) | **public** (no authorizer), route throttle rate 5 / burst 10 | FR-168, FR-170 | CL-15; `?lang=`; `public, max-age=300` |
| GET | `/v1/admin/rules` | `api-rules` | staff: rules-editor, admin | FR-202, FR-205 | CL-16 |
| GET | `/v1/admin/rules/versions/{version}` | `api-rules` | rules-editor, admin | FR-202, FR-203 | CL-16; `ETag` on drafts |
| POST | `/v1/admin/rules/drafts` | `api-rules` | rules-editor, admin | FR-200 | CL-17; one draft per pack |
| PUT | `/v1/admin/rules/drafts/{version}` | `api-rules` | rules-editor, admin | FR-200, FR-202 | CL-18; `If-Match` |
| DELETE | `/v1/admin/rules/drafts/{version}` | `api-rules` | rules-editor, admin | FR-200 | CL-17; `If-Match` |
| POST | `/v1/admin/rules/drafts/{version}/runs` | `api-rules` | rules-editor, admin | FR-201 | CL-20; synchronous |
| POST | `/v1/admin/rules/drafts/{version}/publish` | `api-rules` | rules-editor, admin | FR-201, FR-202, FR-204 | CL-21; `If-Match`; one transaction with audit |
| POST | `/v1/admin/rules/versions/{version}/verifications` | `api-rules` | rules-editor, admin | FR-203 | CL-22; `Idempotency-Key` |

Changed (no new path): `GET /v1/dashboard` (`pets[].rabies` filled, CL-11), `GET /v1/pets/{petId}/health-status` (`rabies` filled), record views (`rabiesClassification.provisional = false`, CL-07), `GET /v1/admin/me` (capability `rulesCatalog`, additive), `GET /v1/notifications` (type `rules_stale`, link `/admin/rules`: the `link` pattern widens from `^/app/` to `^/(app|admin)/`, additive).

Path note: `/v1/admin/rules/versions/{version}` and `/v1/admin/rules/drafts/{version}` take `version` as `^[0-9]{4}\.[0-9]{1,4}$` (dots are valid path characters; the middy router matches them as one segment).

### Lambda functions

| Function | New / changed | Memory / timeout | Grants (each asserted by a CDK test) |
|---|---|---|---|
| `api-rules` | **new** (`AppFunction`) | 512 MB / 10 s | DynamoDB on `main`: `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem` (draft discard only), `Query` with `ForAllValues:StringLike dynamodb:LeadingKeys` = `RULES#*`, `RATE#*` (rate-limit counters) and a second statement `GetItem` with LeadingKeys `USER#*` (the editor's own `PROFILE` display name, CL-22); no `Scan`, no index access. Audit table `PutItem` (also inside `TransactWriteItems`). Cognito `AdminGetUser`, `AdminListGroupsForUser` (staff guard). SSM `GetParameter` on the rate-limit key used by `initRateLimitDeps()`. No S3, KMS, Bedrock, SES |
| `rules-staleness-job` | **new** (`AppFunction`), invoked by Scheduler (CD-1) | 256 MB / 60 s | DynamoDB on `main`: `GetItem`, `Query` with LeadingKeys `RULES#*`; `PutItem`, `UpdateItem` with LeadingKeys `USER#*` (the 004 `writeNotification`: `NOTIF` put + `COUNTERS` update, inside `TransactWriteItems`); Cognito `ListUsersInGroup` on the user pool. No audit, S3, KMS, Bedrock, SES |
| `api-records` | changed | unchanged | none new expected (its table statement already allows `GetItem`/`Query` on `main` without LeadingKeys, which covers `RULES#eu-internal`; T008 confirms); env `RULES_PACK_ID` |
| `api-reminders` | changed | unchanged | none new expected (same reason); env `RULES_PACK_ID` |
| `api-admin` | changed | unchanged | none (capability flag only) |

No reserved or provisioned concurrency. No new asynchronous path except the CD-1 schedule. Bundles: `api-records`, `api-reminders` and `api-rules` include the engine (pure TypeScript, ≈ 40-60 KB minified) and `api-rules` the seed and reference-case JSON (≈ 150 KB); `check-bundles` asserts the markers (T036).

### DynamoDB

No new table, index, stream, TTL setting or capacity change. Items in `RULES#eu-internal`: `CATALOG` (read model, ≤ 50 KB), `VER#<yyyy.nnnn>` (content gzipped ≈ 10-25 KB), `VERIFY#…` (≈ 0.3 KB each), `RUN#…` (results gzipped ≤ 20 KB). Notifications `rules_stale` in editors' partitions. Pet partition: read only (no `rabiesSnapshot`). No seed script: the first draft is created from the bundled seed by `POST /v1/admin/rules/drafts` (CL-17).

### S3

No change.

### EventBridge Scheduler (CD-1)

One schedule `rules-staleness` (cron `0 6 * * ? *`, zone Europe/Paris, retry 2, in the existing jobs schedule group), created only when `rules.stalenessSchedule.enabled` is true. The Scheduler execution role invokes only `rules-staleness-job` (CDK-generated, boundary attached).

### CloudWatch

- No new alarm, custom metric, metric filter or EMF metric (CD-2 OFF).
- Log groups of `api-rules` and `rules-staleness-job` with the 30-day retention (ADR-0011).
- One Logs Insights query widget (`RulesStalenessChecked`, `RabiesEvaluationFailed`, `RulesContentInvalid`, `RulesVersionPublished`) added to the existing operator dashboard (no new dashboard).

### IAM impact (input for aws-iam-security-engineer, T008 and T037)

- **New role `api-rules`** (table above) with the env permissions boundary. First function with a two-statement LeadingKeys split (all actions on `RULES#*`/`RATE#*`, `GetItem` only on `USER#*`).
- **New role `rules-staleness-job`** with the boundary. **`cognito-idp:ListUsersInGroup`** is new to the app roles: T008 checks whether the env boundary allows it; if not, the boundary gains that one action on the user pool ARN (owner must then re-run `iam/apply-iam.sh` for the boundary policy version, flagged in the PR body).
- **Scheduler execution role** for the new schedule: same pattern as the 002/004 schedules (CFN execution policy already covers `scheduler:*Schedule` and `iam:PassRole` scoped to the project roles; T008 confirms).
- **`api-records`, `api-reminders`**: no change expected (T008 confirms that their statements reach `RULES#*` items).
- **CFN execution and deploy policies**: no change expected (Lambda, log group, routes, Scheduler already covered by 002/004).
- **Maintainer policies**: no change expected. Optional (T008 to decide): operator `lambda:InvokeFunction` on `*-dev-rules-staleness-job` for a manual run; prod not included.
- Owner action: `iam/apply-iam.sh` only if T037 says a JSON file changed (expected: only if the boundary lacks `ListUsersInGroup`).

### CI/CD impact

- `ci.yml`: no new job; the engine package is covered by the workspace `lint`, `typecheck` and `test` scripts (the reference cases run in `npm test`). `check-bundles` gains the `api-rules` marker (`rules.routes-registered`), the engine marker in `api-records` and `api-reminders` (`rules-engine.evaluate-rabies`), and `rules-staleness-job` (`rules.staleness-registered`).
- `lighthouserc.json`: + `http://127.0.0.1:4173/rules` (new public page).
- `deploy.yml`: unchanged. Smoke: `GET /v1/public/rules` → 200 (`not_published` or a version) without a token; `GET /v1/admin/rules` and `GET /v1/pets/<id>/rabies-status` → 401 without a token.
- The 007 guard `tests/guards/no-bedrock-in-tests.test.ts` stays green.

### Stack deviations

None. Two refinements of ADR-0007 (no deviation from the default stack), recorded as an ADR-0007 amendment by T010: (1) engine compatibility is an integer `engineMajor` (not a semver range, so no `semver` dependency); (2) the "effective version" lookup reads a `RulesCatalog` item instead of an LSI1 query, and reference cases are repository fixtures only in the MVP (OQ-9).

## Cost impact

| Item | dev idle | dev with acceptance runs | prod month 1 | prod month 12 |
|---|---|---|---|---|
| `api-rules` Lambda (admin ≈ 100 requests/month; public page ≈ 1,000-10,000/month, 512 MB, ≈ 50 ms warm) | 0 | ≈ 0 | ≈ 0.001 | ≈ 0.01 |
| Rabies evaluation in `api-records` / `api-reminders` (≈ +5-15 ms CPU per pet per dashboard load) | 0 | ≈ 0 | ≈ 0.001 | ≈ 0.02 |
| DynamoDB reads: catalogue ≤ 1 per 10 s per container, content once per container, + 1 LSI2 query and 1 `IDENT` read per pet on the dashboard (≈ 20,000 loads × ≈ 2 pets × ≈ 1.5 RCU at month 12, on-demand) | 0 (provisioned free) | 0 | ≈ 0.002 | ≈ 0.02 |
| DynamoDB writes (publications, verifications, runs, notifications) | 0 | 0 | ≈ 0 | ≈ 0 |
| API Gateway (10 routes; public page + rabies reads ≈ 20,000 requests/month at month 12) | 0 | ≈ 0 | ≈ 0.002 | ≈ 0.02 |
| CloudWatch Logs (2 new log groups) | 0 | ≈ 0 | ≈ 0.01 | ≈ 0.02 |
| CD-1 schedule + `rules-staleness-job` (30 runs/month) | < 0.001 | < 0.001 | < 0.001 | < 0.001 |
| **009 total, defaults** | **< 0.001** | **≈ 0.00** | **≈ 0.02** | **≈ 0.09** |
| CD-2 job-failure alarm (if approved) | +0.10 | +0.10 | +0.10 | +0.10 |

NFR-031 holds: prod month 12 stays within the architecture §14 envelope (+ ≈ USD 0.09), dev unchanged. No Bedrock or SES spend.

## Design decisions

- **D1 — Rule kinds in code, values in data** (ADR-0007). The engine knows a closed set of rule codes; a version document must contain exactly those codes (CL-02). Editors change parameters, lists, dates, texts, legal bases, links, notes and dates; a new rule kind needs an engine release (`engineMajor` bump when a document shape changes, `supportsContent` otherwise).
- **D2 — Computed on read, never stored** (CL-14). The rabies status depends on "today", on pet data and on the rules; storing it would need a refresh on every change of any of them (and on the passing of time). Reads are cheap (2 `GetItem` + 1 LSI2 query + an in-memory evaluation), so FR-157 and the rabies half of FR-204 hold by construction. Closes data-model open point 3 (no `rabiesSnapshot`).
- **D3 — `RulesCatalog` read model** (data-model §2.1). One small item lists the published versions (with checksums), the open draft and the verification overlay, so every evaluation needs one cached `GetItem` (10 s) plus the immutable content (cached by checksum for the container lifetime). It replaces the LSI1 "effective at D" query (which would return the large content items) and the per-version `VERIFYSTATE#` items. Writers: `api-rules` only, always in a transaction with the audit entry, conditioned on `catalogVersion`.
- **D4 — Content storage**: `contentGz` (gzip of the canonical JSON) + `contentSha256` of the canonical JSON (keys sorted) + `contentBytes`. The loader verifies the checksum and the schema before use; a mismatch → `RulesContentInvalid` and `unknown` results (fail safe).
- **D5 — Shared rules service** (`services/api/src/rules/`): `catalog.ts` (cached catalogue + content loader + selection), `rabies-facts.ts` (pet facts), `rabies-status.ts` (`computeRabiesStatus(owner, petId, date)` and `computeRabiesSlots(owner, pets, today)` with a concurrency of 5), `view.ts` (engine result → contract `RabiesStatus` / `RabiesSlot`). Used by `api-records` and `api-reminders` (bounded contexts keep their Lambdas; the module is shared code, the 008 `ai-config/read.ts` precedent).
- **D6 — Local-date arithmetic** in the engine: `YYYY-MM-DD` values only for rabies (Luxon `DateTime.fromISO(d, { zone: 'UTC' })` + `plus({ days })`, `diff('days')`), never `Date` objects with times; month arithmetic (6 and 12 months) with Luxon `minus({ months })`, which clamps month ends (31 August − 6 months = 28/29 February). Travel windows (010 kinds) use zoned instants in the destination zone (`countryZones`) and real elapsed hours across DST.
- **D7 — Classification adapter** (CL-07): `packages/shared/src/records/rabies-classification.ts` keeps its exported signature and becomes a re-export of `@truffe-pet-health/rules-engine` `classifyRabiesChain` result for one record (`provisional = false`). The shared package must not depend on AWS; the engine depends on shared (types), so the adapter lives in the **engine** package and `shared/records/rabies-classification.ts` is deleted, its importers (`services/api/src/records/view.ts`, web `recordFields.tsx`) switched to the engine import (no cycle: shared ← engine ← api/web).
- **D8 — Version ids** (CL-17): server-assigned, sortable key `VER#<yyyy>.<nnnn>` (`rulesVersionSortKey`, existing in `keys.ts`), `usedVersions` in the catalogue so a discarded id is never reused.
- **D9 — Publication transaction** (CL-21): [Update `VER#` draft → published, Update `CATALOG`, Put audit] across `main` and `audit`, built once with `buildAuditItem` (008) and a `ClientRequestToken`; cancellation reasons only through `platform/ddb-errors.ts` (`VER#` condition → 409 `VERSION_CONFLICT` with `details.current`; `CATALOG` condition → retry ≤ 3 after a fresh read, then 503).
- **D10 — Draft writes** (CL-17, CL-18): create = [Put `VER#` (`attribute_not_exists`), Update `CATALOG` (`attribute_not_exists(draft)` or `draft = :null`, `catalogVersion`), Put audit]; update = [Update `VER#` (`#status = :draft AND #version = :v`), Put audit]; discard = [Delete `VER#` (`#status = :draft AND #version = :v`), Update `CATALOG` (clear draft, keep `usedVersions`), Put audit]. A transaction item for a draft of ≈ 25 KB costs ≈ 50 WCU: absorbed by dev burst capacity (staff action, rare); SDK retries on throttling.
- **D11 — Runs are synchronous** (CL-20): ≤ 50 cases × 2 versions in memory take < 100 ms; no worker, no queue. Results stored gzipped in `RUN#` with the draft's checksum; publication requires the latest run to match the current checksum.
- **D12 — Verification overlay** (CL-22): `CATALOG.verification[<version>][<ruleCode>] = { date, by, byName, source, at }` updated in the same transaction as the `VERIFY#` history items; the effective last-verified date = max(content date, overlay date). Content stays immutable.
- **D13 — Staleness job** (CL-23): `ListUsersInGroup` (≤ 60 per page, ≤ 10 pages, `sub` attribute only), one `writeNotification` per member (deterministic id `idFromKey(member, 'rules-stale', <version>|<codes and dates>)`), conditional put so retries and later runs never duplicate. Runs < 2 s for a handful of editors. A failure is logged and retried by Scheduler (2 retries).
- **D14 — Public route in `api-rules`**, not a new `api-public` function (architecture §5 named one; it does not exist, and 004 already serves its public unsubscribe from `api-reminders`). No authorizer; the router marks the route public; the response has no user data.
- **D15 — Web**: hooks `useRabiesStatus(petId, date?)`, `usePublicRules(lang)`, `useRulesAdmin*` (TanStack Query, `staleTime` 0 for admin, 60 s for public); lazy routes `/rules` (public) and `/admin/rules/*`; the draft editor uses react-hook-form with the shared Zod schema and maps server issues to fields; no browser storage (storage inventory unchanged).
- **D16 — Explanations are keys** (CL-01, CL-28): the engine returns `explanationKey` + params; the web renders them with i18next (`rules:check.<ruleCode>.<status>`), dates through `useUserFormat()`, so a third language needs catalogue entries only (NFR-023). Rule plain texts and legal bases come from the version content in the user's language.

## Reference case catalogue (CL-20; T013 writes them before the engine, ≥ 48)

| Group | Cases |
|---|---|
| US-051 values (rabies, 12) | `rab-us051-not-yet-valid-2026-03-21`, `rab-us051-valid-92-days-2026-11-28`, `rab-us051-checks-explanation`, `rab-before-chip`, `rab-too-young`, `rab-approx-birth-to-verify`, `rab-booster-on-time`, `rab-late-booster-expired-2027-03-04`, `rab-late-booster-not-yet-valid-2027-03-25`, `rab-vet-valid-from-later`, `rab-missing-valid-until`, `rab-invalid-then-valid` |
| Rabies boundaries (14) | `rab-day-20-not-yet-valid`, `rab-day-21-valid`, `rab-age-83-days-fail`, `rab-age-84-days-pass`, `rab-chip-same-day-pass`, `rab-valid-until-inclusive`, `rab-day-after-valid-until-expired`, `rab-leap-year-valid-from-0229`, `rab-leap-birth-0229-age-84`, `rab-approx-birth-certain-fail`, `rab-vet-valid-from-earlier-ignored`, `rab-two-same-date-by-id`, `rab-future-record-ignored`, `rab-month-end-31` |
| Rabies data and classification (12) | `rab-no-identification`, `rab-no-ident-date`, `rab-no-birth-date`, `rab-no-vaccination`, `rab-tattoo-before-cutoff-to-verify`, `rab-tattoo-after-cutoff-invalid`, `rab-dose1-without-dose2`, `rab-dose2-two-dose-protocol`, `rab-user-booster-no-previous`, `rab-user-booster-after-expiry-primary`, `rab-booster-during-wait`, `rab-previous-without-valid-until-unknown` |
| Version selection (4) | `ver-2027-07-10-uses-2027.1`, `ver-2027-01-10-uses-2026.1`, `ver-before-all-current-fallback`, `ver-same-effective-date-latest-published` |
| Staleness (3) | `stale-13-months-warning`, `stale-11-months-no-warning`, `stale-missing-date` |
| Travel kinds for 010 (19) | `trv-spain-ready-no-ech`, `ech-ireland-window-15-to-19-dec`, `ech-22h-before-fail`, `ech-24h-exact-pass`, `ech-120h-exact-pass`, `ech-121h-fail`, `ech-owner-administered-action`, `ech-direct-fi-to-no-exempt`, `ech-cat-not-applicable`, `ech-dst-dublin-2027-03-29`, `psp-legacy-before-2028-pass`, `psp-legacy-2028-02-01-fail`, `psp-unknown-model-cannot-determine`, `nb-6-animals-warning`, `nb-5-animals-ok`, `yng-10-weeks-cannot-determine`, `trv-not-covered-us`, `trv-rabies-expires-during-stay`, `nat-fr-category-1-note` |

Total 64 (≥ 48 required by this plan, ≥ 40 by NFR-028). A separate runner fixture set of 50 synthetic cases (48 pass, 2 fail, 3 differ against a fixture previous version) proves the literal US-068 counts (T016).

## Constitution Check

| Gate | Status | Evidence |
|---|---|---|
| I. Context first | PASS | spec "Input" lists the read sources; tasks require reading CL-01 to CL-33 |
| II. Single source of truth | PASS | schemas in `packages/shared` (`rules/version.ts`, `api/rules.ts`), engine in one package, contract mirrored by Zod (T040) |
| III. Library first | PASS | Luxon, Zod, Node zlib/crypto; no new external dependency |
| IV. DRY | PASS | one rules service for `api-records` and `api-reminders` (D5); 008 audit transaction builder reused |
| V. Strict types | PASS | strict TS; engine exhaustive `switch` on rule codes |
| VI. Atomic tasks | PASS | tasks.md, one task per agent call |
| VII. Quality gates | PASS | wave gate (lint, typecheck, format, tests, synth) |
| VIII. Progressive specification | PASS | spec → plan → data model → contract → tasks |
| IX. Traceability | PASS | tasks.md traceability table; checklist; reference cases named after the Gherkin |
| X. AWS serverless by default | PASS | Lambda, HTTP API, DynamoDB, Scheduler; no new service family |
| XI. OIDC and IAM as code | PASS | T008 / T037; boundary on both new roles |
| XII-XIII. Errors and observability | PASS | `ApiError` contract; structured logs with ids only; free Logs Insights widget; no alarm (CD-2) |
| XIV. Accessibility | PASS | CL-12, CL-15, CL-29; T039, T041 |
| Security: staff MFA, staff never see pet data | PASS | 002 staff guard; `api-rules` has no pet-partition grant (LeadingKeys) |
| Cost: no standing cost without an owner decision | PASS | CD-1 pay-per-use < USD 0.001 (default ON, confirmable), CD-2 OFF; SC-009-006 synth assertion |
| Legal content not invented | PASS | seed copied from the product definition, unpublishable until verified (OQ-2) |

## Project Structure

Legend: `+` new, `~` changed, `−` removed.

```text
packages/rules-engine/                      + new workspace @truffe-pet-health/rules-engine
  package.json, tsconfig.json, vitest.config.ts, eslint.config.js (copy of shared's)
  src/
    index.ts                                # ENGINE_VERSION, ENGINE_MAJOR, exports
    types.ts                                # facts, RuleCheck, results, catalogue view
    dates.ts                                # local-date and zoned helpers (D6)
    select.ts                               # selectVersion (CL-08)
    staleness.ts                            # effective last-verified, stale, oldest (CL-09)
    rabies/{identification,vaccination,chain,evaluate,classify}.ts   # RULE-ID-1, RAB-1..5 (CL-05..CL-07)
    travel/{scope,passport,echinococcus,count,young,notes,evaluate}.ts  # 010 kinds
    cases/{schema,runner}.ts                # reference cases (CL-20)
    supports.ts                             # supportsContent (CL-21)
  seed/eu-internal-2026.1.json              # CL-03 (no lastVerified)
  fixtures/reference-cases/*.json           # ≥ 60 cases
  fixtures/runner-counts/*.json             # 50-case set for the US-068 counts
packages/shared/src/
  rules/
    + version.ts           # RulesVersionContentSchema, rule codes, param bounds, typography normaliser
    + limits.ts            # text, link, justification, source bounds; rate scopes; cache TTLs
  api/
    + rules.ts             # RabiesStatus, public rules, admin schemas (mirror of contracts/openapi.yaml)
    ~ records.ts           # RabiesSlotSchema widened (additive)
    ~ dashboard.ts         # uses the widened slot
    ~ admin.ts             # capabilities.rulesCatalog (optional)
    ~ notifications.ts     # type rules_stale, link pattern ^/(app|admin)/
    ~ errors.ts            # new reasons and issue codes
  governance/~ audit-actions.ts     # rules.* actions
  model/~ keys.ts                   # rulesCatalog key, ID scope 'rules-stale', deprecate rulesVerificationState/referenceCase/lsi1.rulesEffective
  records/− rabies-classification.ts (+ test)  # moved to the engine (D7)
  i18n/~ fr/*.json, en/*.json       # rules (new), dashboard, notifications, errors, admin
services/api/src/
  rules/
    + catalog.ts, rabies-facts.ts, rabies-status.ts, view.ts   # D3 to D5 (shared by api-records, api-reminders)
    + handler.ts           # api-rules router (9 routes: 1 public + 8 admin), registerRulesRoutes()
    + routes/{public,overview,get-version,create-draft,update-draft,discard-draft,run,publish,verify}.ts
    + repository.ts, write.ts, rate-limits.ts, admin-view.ts
    + staleness-job.ts     # rules-staleness-job handler, registerStalenessJob()
  records/
    + routes/rabies-status.ts   # GET /v1/pets/{petId}/rabies-status
    ~ handler.ts, health-status.ts, view.ts
  reminders/~ dashboard.ts
  admin/~ me.ts
  notifications/~ (type list only, if needed)
apps/web/src/
  rules/
    + api.ts, RabiesPanel.tsx, RabiesCheckList.tsx, Disc4.tsx, StaleWarning.tsx
    + PublicRulesPage.tsx (route /rules)
  admin/
    + RulesOverview.tsx, RulesVersionView.tsx, RulesDraftEditor.tsx, RulesRunResults.tsx,
      PublishDialog.tsx, VerifyDialog.tsx, api-rules.ts
    ~ AdminApp.tsx, AdminLayout.tsx, labels.ts   # replaces RulesPlaceholder
  dashboard/components/~ PetCard.tsx
  pets/~ PetProfilePage.tsx            # mounts RabiesPanel
  records/components/~ recordFields.tsx, forms/VaccinationFields.tsx  # classification import path, no provisional hint
  notifications/~ (rules_stale rendering)
  app/~ Footer.tsx, routes            # /rules link and route
  components/ui/+ CheckList.tsx, DateField (reuse if present)
infra/
  config/~ shared.ts, dev.ts, prod.ts, schema.ts, types.ts   # rules.packId, rules.stalenessSchedule
  lib/constructs/+ rules.ts            # api-rules, routes, public throttle, staleness job, schedule
  lib/stacks/~ api-stack.ts            # rabies route on api-records, env RULES_PACK_ID
  lib/stacks/~ observability-stack.ts  # Logs Insights widget query
  test/+ rules.test.ts, ~ api-stack.test.ts, ~ config.test.ts, ~ invariants.test.ts
infra/scripts/~ check-bundles.mjs
lighthouserc.json ~ (+ /rules)
tests/
  + acceptance/rules/{us-051,us-055,us-068,us-069}.acceptance.test.ts, helpers.ts
  ~ acceptance/cross-account/registry.ts
  + contract/openapi-009.test.ts
  + e2e/{rabies-status,public-rules,backoffice-rules}.spec.ts
  ~ e2e/fixtures/*          # default handlers for the new routes
  ~ smoke/*
docs/
  rules/+ eu-internal-2026.1-sources.md   # CL-03, OQ-2 (every value and link with its source and "to verify")
  runbooks/+ rules.md
  adr/~ 0007-versioned-data-driven-rules-engine.md (amendment)
```

## Configuration (deploy config, `infra/config/*.ts`)

| Key | dev | prod | Notes |
|---|---|---|---|
| `rules.packId` | `eu-internal` | `eu-internal` | env `RULES_PACK_ID` on `api-rules`, `api-records`, `api-reminders`, `rules-staleness-job` |
| `rules.stalenessSchedule.enabled` | `true` | `true` | CD-1 (owner may set `false`) |
| `rules.stalenessSchedule.cron` | `0 6 * * ? *` Europe/Paris | same | |
| `rules.catalogCacheMs` | 10,000 | 10,000 | CL-14 (validator: 0-60,000) |
| `api.publicRulesThrottle` | rate 5 / burst 10 | same | CL-15 |

## Changes to earlier slices

- 003: none (CL-31 invariant test only).
- 004: notification `link` pattern widened, type `rules_stale` rendered by the notification centre.
- 005: `RabiesSlotSchema` widened; dashboard and health-status slot filled; classifier moved to the engine (`provisional: false`); the "provisional" hint removed from the vaccination form and record view; the 005 tests updated for the new values (their 005 scenarios stay green, the slot assertions move from `unknown` to the computed values).
- 002: `GET /v1/admin/me` capability, back office navigation (replaces `RulesPlaceholder`), audit action list merged.
- 008: none (the rule-error inbox filter is linked from the rules overview).

## Risks

| Risk | Mitigation |
|---|---|
| A wrong rule value is published | reference cases (≥ 48) must run on the exact content; failures need an audited justification; every rule needs a verification date and source; publication with failures is visible in the history (`withFailures`) |
| The initial content is not legally verified at launch | unpublishable until verified (CL-21); prod shows "Rules being verified"; 011 launch check (OQ-2, OQ-14) |
| Legal reading of edge cases differs from the defaults (OQ-4, OQ-5, OQ-6, OQ-11) | each default is a named reference case, so a changed reading is one case and one engine change; listed in the sources document for the rules editor |
| Dashboard latency with many pets | ≤ 20 pets, concurrency 5, per-pet failure isolation (CL-11); depth test with 20 pets; T048 timing |
| A future-dated dev version leaks into today's dev results | dev publications always `effectiveFrom = 2099-12-31` after the baseline (CL-32) |
| Shared shell and dashboard changes break older e2e specs | full Playwright on 4 projects before the PR (T041) |
| Classifier move breaks 005/007 imports | T016 moves it with the importers in one task; 005 tests stay green |
| Content near the item size limit after pack extensions (016) | 300 KB compressed cap with 413; split items planned in data-model v1.11 §12 |

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| Separate engine package | NFR-028 and ADR-0007: pure, testable regulatory logic used by 3 Lambdas and the web | inside `packages/shared` would mix regulatory logic with shared types and make the engine version less visible |
| Travel rule kinds in 009 | FR-200 edits and FR-201 cases cover travel parameters | waiting for 010 would make the 009 editor and case runner unable to validate half of the document |
| `RulesCatalog` read model | one cached read per evaluation; atomic with publication and verification | the LSI1 query returns the large content items; separate `VERIFYSTATE#` items add a read per evaluation |
| Cross-table transactions for drafts, publication, verification | every staff change audit-logged atomically (FR-201, NFR-014) | a best-effort audit after the write can lose the record |

## Open questions

See spec.md "Open questions" OQ-1 to OQ-14; all have defaults. Cost decisions CD-1 (default ON, pay-per-use < USD 0.001) and CD-2 (default OFF) above.
