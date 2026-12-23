# Implementation Plan: Account, privacy, legal and back office

**Branch**: `002-account-privacy-backoffice` | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/002-account-privacy-backoffice/spec.md`, architecture v1.1 (§5, §6, §8, §12, §15, §17), global data model v1.3, ADR-0003 (amended 2026-12-22), ADR-0010 (amendment 2), ADR-0012, ADR-0016, ADR-0018 (new), slice 001 as delivered (`services/api/src/identity/*`, `services/api/src/platform/*`, `packages/shared/src/*`, `apps/web/src/*`, `infra/lib/*`), `iam/README.md` (size table of 2026-12-20).

## Summary

Give users control of their account and data, and give staff a minimal, privacy-respecting back office:
profile and notification preferences, server-side email change, GDPR export (async ZIP), account deletion with a Step Functions purge and minimal evidence, inactivity purge, legal pages and versioned acceptance (Terms, Privacy, DISC-1) with a server-side gate, the staff MFA gate, support actions on account metadata, role management and the audit log viewer. Everything reuses 001's building blocks (server re-authentication `reauth.ts`, session guard, rate limits, audit writer, mailer, neutral responses, i18n catalogues, UI components) and runs without a domain (SES app emails switch on by config).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js 22, ESM (unchanged)
**Primary Dependencies (new)**: `archiver` (streaming ZIP) + `@aws-sdk/lib-storage` (multipart upload), `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (presigned GET), `@aws-sdk/client-sfn` (start/describe executions); web: `react-markdown` (legal pages, lazy chunk, raw HTML off). Native `<dialog>` for modal dialogs (no UI library). Executors check each library's current API in Context7 and pin versions (constitution III). Amplify Auth v6 forbidden APIs of 001 stay forbidden (`updateUserAttributes`, `deleteUser`, ...): the email change and the deletion are API routes.
**Storage**: DynamoDB main + audit (existing tables, new items/attributes only), S3 `exports` (existing bucket, CMK), S3 `documents` (read for export file sources, delete for purge), Cognito.
**Testing**: Vitest per workspace (+ `aws-sdk-client-mock`), CDK assertions, Playwright (mocked network) incl. axe, opt-in acceptance against dev (`RUN_ACCEPTANCE=1`) with `otplib` for staff TOTP.
**Target Platform**: AWS eu-west-1; browsers per NFR-024.
**Performance Goals**: JWT routes p95 ≤ 400/800 ms warm (NFR-001); re-authenticating routes ≤ 1,500 ms; export ready ≤ 5 min on dev (FR-021 target 1 h); purge ≤ 15 min for a fixture account.
**Constraints**: no domain; Cognito default email 50/day per account (only the email-change code uses it); SES app sender open (OQ-1); no QA mailbox (OQ-2); dev DynamoDB inside the 25/25 free tier; boundary headroom 94 (dev) / 129 (prod) characters; no SQS event source mapping (idle polling cost); no WAF; no new always-on resource.
**Scale/Scope**: 5 new Lambda functions per env (`api-account`, `api-admin`, `export-worker`, `purge-worker`, `account-jobs`), 1 state machine, 1 schedule, 1 SQS queue without consumer (export failures), 24 routes (2 changed + 22 new), ~15 new web screens/components groups.

### AWS Architecture Impact (factory default stack, see the `aws-stack-standards` skill)

**Requirements covered**: FR-014, FR-016 to FR-031, FR-190 to FR-195, FR-215; US-007 to US-014, US-065, US-066; NFR-009, NFR-010, NFR-011, NFR-013, NFR-014, NFR-019, NFR-020, NFR-021, NFR-022, NFR-023, NFR-024, NFR-029, NFR-031, NFR-033 (002 parts, spec table).

**API Gateway (HTTP API)** (`truffe-pet-health-<env>-api`, JWT authorizer unchanged, no new public route):
- `api-identity` (changed): `GET /v1/me/session` (extended), `POST /v1/me/mfa/disable` (staff refusal).
- `api-account` (new): `GET|PUT /v1/me/preferences`, `POST /v1/me/email-change`, `POST /v1/me/email-change/verify`, `POST|GET /v1/me/exports`, `GET /v1/me/exports/{exportId}`, `GET /v1/me/exports/{exportId}/download`, `POST /v1/me/deletion`, `POST /v1/me/acceptances`.
- `api-admin` (new): `GET /v1/admin/me`, `POST /v1/admin/users/search`, `GET /v1/admin/users/{userId}`, `POST /v1/admin/users/{userId}/{disable|enable|resend-verification|quota-reset|suppression-clear|mfa-reset|deletion}`, `PUT /v1/admin/users/{userId}/roles`, `GET /v1/admin/audit`.
- Route throttles: `/v1/admin/*` rate 2 / burst 10 (staff traffic is tiny; abuse ceiling); `POST /v1/me/deletion` and `POST /v1/me/email-change*` rate 2 / burst 5.

**Lambda** (all via `AppFunction`: Node 22, arm64, explicit log group 30 d, X-Ray, boundary):

| Function | Stack | Memory / timeout | Trigger | Grants (least privilege) |
|---|---|---|---|---|
| `truffe-pet-health-<env>-api-account` | Api | 512 MB / 10 s | HTTP API | main: Get/Put/Update/Delete/Query/TransactWrite (table-level, keys by code review); audit: PutItem; Cognito (pool): `AdminGetUser`, `Admin*Auth*` (re-auth), `AdminUpdateUserAttributes`, `AdminUserGlobalSignOut` (no `AdminDeleteUser`); `VerifyUserAttribute`/`RevokeToken` are token-authorised (no IAM); `lambda:InvokeFunction` on `export-worker`; `states:StartExecution` on `account-purge`; S3 `GetObject` on `exports/*` (presign) + KMS `Decrypt` via S3; SES send (env identity + config set); SSM `email-hmac-key`, Messaging sender params |
| `truffe-pet-health-<env>-api-admin` | Api | 512 MB / 10 s | HTTP API | main (**table ARN only, no `index/*`**): GetItem/Query/UpdateItem/PutItem/TransactWrite **with `ForAllValues:StringLike dynamodb:LeadingKeys` = `USER#*`, `DELETION#*`, `RATE#*`, `CONFIG#*`, `SYS#*` AND `Null: { dynamodb:LeadingKeys: "false" }`** (F-02: `ForAllValues` alone is true when the key is absent); audit: PutItem + Query (table + GSIs) in a **separate statement without the LeadingKeys condition** (otherwise every `AUDIT#` write is denied); no `IDEMP#*` (002 admin routes do not use Powertools idempotency; a later slice that adopts it adds `IDEMP#*` with `AISPEND#*`/`RULES#*`/`METRICS#*`); Cognito (pool): `AdminGetUser`, `AdminListGroupsForUser`, `AdminAddUserToGroup`, `AdminRemoveUserFromGroup`, `AdminDisableUser`, `AdminEnableUser`, `AdminSetUserMFAPreference`, `AdminUserGlobalSignOut` (`ResendConfirmationCode` is public, no IAM); `states:StartExecution` on `account-purge`; SES `DeleteSuppressedDestination` (`Resource: *`, no resource type) + send; SSM `cursor-hmac-key`, `email-hmac-key`, Messaging params. **No documents bucket, no exports bucket, no KMS** |
| `truffe-pet-health-<env>-export-worker` | Workflows | 1,024 MB / 10 min | async invoke from `api-account` (`retryAttempts: 2`, `maxEventAge: 6 h`, on-failure → SQS `export-failed`) | main: GetItem/Query/UpdateItem/PutItem (+ GSI1 Query); audit PutItem; S3 `PutObject`/multipart on `exports/*`, `GetObject` on documents `photos/*` and `vault/*/original` (file sources of 003/006, scan gate still applies); KMS `GenerateDataKey`/`Decrypt` via S3; Cognito `AdminGetUser`; SES send; SSM |
| `truffe-pet-health-<env>-purge-worker` | Workflows | 512 MB / 60 s | invoked by `account-purge` | main: Query/GetItem/UpdateItem/DeleteItem/BatchWriteItem (+ GSI1 Query); audit PutItem; S3 `ListBucket` (+ versions), `DeleteObject`, `DeleteObjectVersion` on documents (`vault/`, `uploads/`, `photos/`) and exports (`exports/`, `summaries/`); Cognito `AdminUserGlobalSignOut`, **`AdminDeleteUser` (only role with it besides `identity-signup-replay`)** |
| `truffe-pet-health-<env>-account-jobs` | Workflows | 512 MB / 10 min | EventBridge Scheduler, daily 03:00 `Europe/Paris` | main: Query (GSI2), GetItem, UpdateItem, PutItem, DeleteItem, TransactWrite; audit PutItem; Cognito `AdminGetUser`, `AdminUserGlobalSignOut`; `states:StartExecution`, `states:DescribeExecution` on `account-purge`; SES send; SSM. Env `ALLOW_CLOCK_OVERRIDE` = `true` in dev only |
| `cognito-post-auth` (001, changed) | Auth | unchanged | Cognito | unchanged (UpdateItem ACTIVITY, now conditional `attribute_not_exists(PK) OR attribute_exists(GSI2PK)` so a deleting account is not re-indexed (F-04); audit PutItem) |
| `cognito-post-confirmation` (001, changed) | Auth | unchanged | Cognito | unchanged (`UpdateItem` already granted in `identity-triggers.ts`; ACTIVITY is now an `if_not_exists` **Update** in the transaction, not a conditional Put, F-01) |
| `api-identity` (001, changed) | Api | unchanged | HTTP API | unchanged (`POST /v1/me/consents` also upserts ACTIVITY with `if_not_exists`, F-01; session reads `PROFILE` only) |

**Step Functions**: `truffe-pet-health-<env>-account-purge` (Standard; `Identity` task → `Parallel/Map` over units {pets, imports, grants, lookups, s3} (max concurrency 2) → `UserPartition` → `Complete`; each task loops on a continuation token through a `Choice`; `Retry` on `Lambda.TooManyRequestsException`, `States.TaskFailed` with backoff (3 attempts, 2.0 rate); execution timeout 1 h; logging to `/truffe-pet-health/<env>/states/account-purge` with level `ERROR` and `includeExecutionData: false` (no personal data in logs; cdk-nag SF1 suppression documented), X-Ray tracing on). Execution role: `lambda:InvokeFunction` on `purge-worker` only, log delivery, X-Ray.

**EventBridge Scheduler**: `truffe-pet-health-<env>-account-jobs-daily` (`cron(0 3 * * ? *)`, `Europe/Paris`, flexible window off, retry 2), role `lambda:InvokeFunction` on `account-jobs` only.

**SQS**: `truffe-pet-health-<env>-export-failed` (SSE-SQS, 14-day retention, **no consumer**: no idle polling cost), on-failure destination of the export async invoke.

**Cognito**: no pool or client change (groups `admin`, `support`, `rules-editor` exist since 000; `keepOriginal: { email: true }` exists; email stays writable on every client, 001 lesson). The custom-message trigger already renders `CustomMessage_UpdateUserAttribute` (FR/EN). First admin added by the owner with `aws cognito-idp admin-add-user-to-group` (runbook, OQ-7).

**DynamoDB**: no new table, index or capacity change ([data-model.md](./data-model.md)). Dev writes stay far below 8 WCU except the purge of a large account (burst + backoff).

**S3**: no bucket change. `exports/` lifecycle 7 days (000) is the hard limit on archives.

**CloudWatch**: one alarm `truffe-pet-health-<env>-account-errors` (metric math: `Errors` of the 5 new functions + `ExecutionsFailed` + `ExecutionsTimedOut` of `account-purge` + `ApproximateNumberOfMessagesVisible` of `export-failed`, > 0 over 15 min → SNS alarm topic); dashboard widgets (purge executions, export durations, job counts from structured logs). No new custom metric in dev; prod EMF `ExportDurationMs` only (D11).

**IAM impact** (owner: aws-iam-security-engineer, T008 + T054):
- **Boundary** (dev 94 / prod 129 characters left): add `ses:DeleteSuppressedDestination` to the `NoResourceLevel` statement (the action has no resource type; ≈ 34 characters). Everything else is already allowed: `Admin*ableUser`, `Admin*Group*`, `AdminSetUserMFAPreference`, `AdminDeleteUser`, `AdminUpdateUserAttributes`, `Admin*Auth*`, `AdminGetUser`, `AdminUserGlobalSignOut` (`CognitoAdmin`), `states:StartExecution`/`DescribeExecution` + `lambda:InvokeFunction` (`SfnLambda`), `dynamodb:*Item` incl. `BatchWriteItem` on the main table (`DdbItems`; still denied on the audit table by `AuditAppendOnly`), S3 object/list/version actions (`S3Env`), SES send, SSM, KMS via S3. Re-measure; never split the boundary.
- **CFN execution policies**: state machine, schedule, queue, log groups and alarms are covered by part 2 (`QueuesTopicsStateMachines`, `EventRulesAndSchedules`, `LogGroupsOfEnv`, `AlarmsAndDashboardsOfEnv`) **provided** the SFN log group is named under `/truffe-pet-health/<env>/` and the schedule under the env prefix; the new roles by part 4 (boundary condition); `iam:PassRole` of the SFN and Scheduler execution roles to `states.amazonaws.com` / `scheduler.amazonaws.com`: **check part 4** and add if missing (part 4 has 1,351 / 1,156 characters left); Lambda event-invoke config by part 1.
- **Identity policies of note**: `api-admin` `dynamodb:LeadingKeys` condition (defence in depth for FR-191), written in CDK as two statements: (1) main table ARN, `ForAllValues:StringLike` allow-list + `Null: false` guard; (2) audit table + its index ARNs, `PutItem`/`Query`, unconditioned (data-model review F-02; identity policy only, **no boundary change, no boundary characters needed**); `AdminDeleteUser` only on `purge-worker`; no app role gets `UpdateItem`/`DeleteItem`/`BatchWriteItem` on the audit table (asserted).
- **Maintainer policies**: operator: `cognito-idp:AdminAddUserToGroup`/`AdminRemoveUserFromGroup`/`AdminListGroupsForUser` on the env pool (first admin bootstrap and recovery), `states:RedriveExecution`/`StartExecution`/`DescribeExecution`/`ListExecutions` on `account-purge`, `lambda:InvokeFunction` on `truffe-pet-health-dev-account-jobs` (dev clock override); read-only: `states:Describe*`/`List*` on the env state machines. Check sizes (operator 1,946 left).
- **Deploy policy / trust**: unchanged.

**CI/CD impact**: `ci.yml`: the legal manifest integrity test runs inside `npm test` (no new job); the i18n check covers the new namespaces and the manifest content. `deploy.yml`: acceptance step gains `ACCEPTANCE_STAFF_*` variables read from the maintainer profile only when run manually (never in CI). No new secret, no new repository variable.

**Cost impact**: see below. Summary **≈ +USD 0.15-0.80/month per env**, no fixed-price resource.

**Stack deviations**: none. ADR-0018 (legal documents as repository content) and the ADR-0003 amendment (export by async invoke) are refinements inside the default stack.

## Cost impact (owner constraint)

Prices: eu-west-1 list prices, 2026-12, to verify. The 12-month free tier is expired; only always-free offers are counted; dev and prod share one account (ADR-0016), so the allowances are shared.

| Item added by 002 | Always-free / pricing | dev (≈ 20 users) | prod month 1 (100 MAU) | Notes |
|---|---|---|---|---|
| 5 Lambda functions | 1M requests + 400,000 GB-s/month shared | 0 | 0 | daily job 30 runs/month; exports and purges rare; export worker 1 GB × ≤ 60 s |
| Step Functions Standard `account-purge` | 4,000 state transitions/month always free (per account) | 0 | 0 | ≈ 15-40 transitions per deletion; > 100 deletions/month needed to leave the free tier (then USD 0.025 per 1,000) |
| EventBridge Scheduler (1 schedule) | 14M invocations/month free | 0 | 0 | 30 invocations/month |
| SQS `export-failed` (no consumer) | 1M requests/month free | 0 | 0 | no polling (ADR-0003 amendment); an SQS event source would have cost ≈ USD 0.13/env/month |
| S3 exports (PUT, GET, storage ≤ 7 days) | USD 0.005 per 1,000 PUT, 0.023/GB-month | < 0.01 | < 0.01 | archives a few MB, kept ≤ 7 days |
| KMS via S3 (bucket key) | 20,000 requests/month free | 0 | 0 | |
| SES `SendEmail` (002 emails) | USD 0.10 per 1,000 | < 0.01 | < 0.01 | a material-terms campaign at 5,000 users = USD 0.50 once |
| Cognito | Essentials, 10,000 MAU free | 0 | 0 | the email-change code uses the Cognito default email (cap, not cost) |
| DynamoDB | dev inside 25/25 provisioned; prod on-demand | 0 | < 0.05 | |
| API Gateway HTTP API | USD 1.11 per million (no always-free) | < 0.01 | < 0.01 | |
| CloudWatch alarm `account-errors` (metric math, 8 metrics) | the account is above the 10 free alarms; metric-math alarms are billed per metric (to verify: up to USD 0.10 × 8) | 0.10-0.80 | 0.10-0.80 | **flag**: if billed per metric, the T043 executor may split into a cheaper single-metric alarm on the SFN failures plus the existing 5xx alarm; 001's estimate assumed USD 0.10 per metric-math alarm |
| CloudWatch Logs (5 log groups + SFN, 30 d) | 5 GB ingestion free per account | ≈ 0.01 | ≈ 0.02 | no execution data in SFN logs |
| X-Ray | 100,000 traces/month free | 0 | 0 | prod 5% |
| Custom metrics | 10 free per account (used) | 0 | 0.30 | prod `ExportDurationMs` only |
| **Total added** | | **≈ USD 0.15-0.85/month** | **≈ USD 0.45-1.15/month** | well inside NFR-031 |

No new paid service. Future cost triggers: > 100 deletions/month (Step Functions beyond the free transitions, cents), very large exports (S3 storage for 7 days, cents).

### Design decisions recorded for 002

| # | Decision | Rationale |
|---|---|---|
| D1 | **Legal documents as repository content** (ADR-0018): shared manifest + markdown, static public pages, gate and 001 resolver read the manifest; `LegalDocumentVersion` items dropped. | no FR asks for an admin publishing UI; PR review is the legal change record; no new route, item, seed or custom resource |
| D2 | **Two new HTTP Lambdas**: `api-account` (user self-service: preferences, email change, exports, deletion, acceptances) and `api-admin` (back office). `api-identity` keeps the auth routes and gets only the session extension and the staff MFA refusal. | architecture §5 contexts; least privilege: `AdminDeleteUser` stays off internet-facing roles (001 D19), staff-only Cognito actions only on `api-admin` |
| D3 | **Email change via Cognito pending attribute** (keep-original, code by Cognito, verification with a server-client token after a second re-authentication). Rejected: own code sent by the SES mailer (single re-auth, but untestable in dev until OQ-1 and a second verification mechanism to maintain). | architecture §6.1 text; works with the Cognito default email today; Cognito stays the single source of the email |
| D4 | **Export by async Lambda invoke** (ADR-0003 amendment) with 2 retries, on-failure SQS queue without consumer, daily reconciliation of stuck jobs. | zero idle cost vs an SQS event source; same retry/failure visibility |
| D5 | **Purge by Step Functions Standard** with one generic `purge-worker` and continuation tokens; the `identity` unit (Cognito delete) runs first, before any data unit (F-04: closes the password sign-in window; post-auth also skips the `ACTIVITY` write for a deleting account). Purge of a large dev fixture (~500 items) costs ≈ 700-1,000 base WCU with LSI/GSI copies, ≈ 1.5-2 min at 8 WCU (F-07); tests and acceptance polls are sized on ≥ 3 min, the 1-h execution timeout is unchanged. | ADR-0003; reliable 30-day SLA, redrive, free at our volume; email re-use within seconds |
| D6 | **Deletion start is a shared service** `services/api/src/account/deletion.ts#startAccountDeletion` used by the user route, the support route and the inactivity job; the evidence item carries `pendingSub` and a `PURGEPENDING` index key until completion, which the daily reconciler uses. | one process for FR-023/FR-195/FR-215; no lost purge if a start fails |
| D7 | **Acceptance gate inside the session guard** (no extra read: `PROFILE.consents` + manifest), with a route allow-list option `allowPendingAcceptances`. | FR-029 refusal path (export/delete still allowed); architecture §5 middleware step 4 |
| D8 | **Staff gate = token claim AND live Cognito check** (`AdminGetUser` for TOTP + `AdminListGroupsForUser`, 60-s cache), 404 on any failure. Group grants take effect at the next token refresh, removals within 60 s. Staff cannot disable their own MFA. | FR-014/FR-190; ADR-0010 (5-min cache tightened to 60 s for faster revocation) |
| D9 | **Support search through `AdminGetUser(email)`** (exact by construction) instead of the GSI2 email lookup; no `ListUsers` (not in the boundary, cannot be tag-scoped). | FR-191 "exact email, no partial match"; no boundary change; Cognito is the email source of truth |
| D10 | **`api-admin` restricted by `dynamodb:LeadingKeys`** to non-pet partitions, no documents/exports bucket, no KMS. | FR-191 "MUST NOT see pet details, health records or documents" enforced by IAM, not only by code |
| D11 | **Metrics budget**: job and purge outcomes are structured log lines (`event`, `outcome`, counts, no PII); dev publishes no new custom metric; prod adds `ExportDurationMs` only. | custom metrics are not free (001 D12) |
| D12 | **Inactivity on the existing GSI2 buckets** (`INACTIVE#<month>` → `PURGEDUE#<date>`); sign-in cancels by moving the key back (post-auth, existing write); every account gets an `ACTIVITY` item at confirmation. | no new index; race-free cancellation through conditional updates |
| D13 | **Material-terms emails from the daily job** in bounded, resumable batches (≤ 2,000 per run, ≤ 10/s). | FR-029 "all users informed" without a queue; rare event |
| D14 | **Back office in the web app** as a lazy `admin` chunk under `/admin/*` (000 placeholder), guarded by `AdminGuard` (session `staffRoles` + `mfaEnabled`, then `GET /v1/admin/me`); sections per role so 008/009/011 plug in. | ADR-0008, single app, no extra hosting |
| D15 | **Accessible modal dialogs with the native `<dialog>`** (`showModal()`, focus return, `aria-labelledby`), no UI library. | library-first check: the platform element is sufficient and adds 0 KB |
| D16 | **FR-019 through `useUserFormat()`** bound to the profile zone and language; lint rule `no-restricted-imports` of raw `Intl.DateTimeFormat`/`toLocale*` in `apps/web/src/pages/**` (except the format module). | single formatting path; DST-safe 001 helpers |
| D17 | **Clock override for the inactivity job in dev only** (`ALLOW_CLOCK_OVERRIDE`, synth assertion that prod never sets it). | FR-215 cannot be waited for in dev; testable deploy verification |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- [x] Every FR/US/NFR in spec.md is mapped to tasks and tests (Principle IX): tasks.md "Traceability" maps the 24 FRs, 10 USs and 15 NFRs.
- [x] Default AWS serverless stack (Principle X): Cognito, HTTP API, Lambda, DynamoDB, S3, Step Functions, EventBridge Scheduler, SQS, SES, CDK. No deviation; ADR-0018 and the ADR-0003 amendment are refinements.
- [x] OIDC-only delivery; `iam/` JSON updated for every new permission (Principle XI): T008 (boundary `ses:DeleteSuppressedDestination`, CFN PassRole check, maintainer policies) and T054 (reconciliation), changelog and size table.
- [x] Authorizer + in-handler authorization on every non-public route; Zod at boundaries: `/v1/me/*` routes act on the token `sub` (export ids keyed under it); `/v1/admin/*` add the staff guard (404); every body/query/path validated by `packages/shared` schemas; no new public route.
- [x] No `Scan` on request paths; keys match data-model.md: every access is GetItem/Query/UpdateItem/BatchWrite on keyed items; jobs use GSI2 buckets.
- [x] Types/schemas in `packages/shared` (Principle II); strict TypeScript (Principle V).
- [x] Pay-per-use, no idle fixed cost, Budgets per env (Principle X): cost ≈ USD 0.15-0.85/month per env; no event source mapping, no always-on resource.
- [x] Naming `truffe-pet-health-<env>-<name>` and mandatory tags: new functions, state machine, schedule, queue, alarm, log groups follow the 000 helpers.
- [x] Accessibility (Principle XIV): axe in Vitest and Playwright on every 002 screen, keyboard flows (dialogs, tables), 44 px targets.
- [x] Prod only by owner dispatch: unchanged.
- [x] Security baseline not weakened: re-authentication for deletion and email change (password + TOTP), staff MFA enforced, least privilege (LeadingKeys, `AdminDeleteUser` only on the purge worker), audit append-only, no secret in the client, no new public route.

Post-design re-check: PASS (no violation, Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/002-account-privacy-backoffice/
├── spec.md
├── plan.md                 # this file
├── data-model.md           # deltas only, references docs/architecture/data-model.md
├── contracts/openapi.yaml  # new and changed routes only
├── checklists/requirements.md
└── tasks.md
docs/adr/0018-legal-documents-as-versioned-repository-content.md   # new (done with this spec)
docs/adr/0003-async-job-orchestration.md                           # amendment (done with this spec)
```

### Source Code (repository root; new files marked +, changed files marked ~)

```text
packages/shared/src/
├── ~errors.ts                         # + 5 codes (CL-25)
├── ~model/keys.ts                     # + PendingEmailChange, gsi2.purgePending, registry `files`, − LegalDocumentVersion
├── ~api/me.ts                         # SessionResponse + staffRoles, pendingAcceptances, exportReady, mfaResetPending
├── +api/account.ts                    # Preferences*, NotifyPreferences, EmailChange*, Export*, Deletion*, Acceptances*
├── +api/admin.ts                      # StaffRole, StaffReason, UserMetadata, actions, Roles, AuditQuery, AuditPage
├── +account/audit-actions.ts  +account/limits.ts  +account/export-archive.ts
├── ~identity/audit-actions.ts         # union with the 002 actions
├── +legal/manifest.ts  +legal/resolve.ts  +legal/content/{fr,en}/*.v1.md
├── +reference/countries.ts
└── ~i18n/{fr,en}/{account,legal,admin}.json (+), ~{email,errors,settings,common}.json
services/api/src/
├── platform/
│   ├── +cursor.ts                     # signed cursors (global model §10)
│   ├── middleware/~session-guard.ts   # acceptance gate, consents projection
│   ├── middleware/+staff-guard.ts     # D8
│   ├── middleware/~index.ts           # route(): allowPendingAcceptances, staff option
│   └── ~errors.ts
├── identity/
│   ├── ~legal-versions.ts             # manifest source (D1)
│   ├── ~session.ts                    # extended response
│   ├── ~mfa.ts                        # staff refusal on disable; enable clears mfaResetAt
│   ├── ~profile.ts                    # ACTIVITY in createProfileWithConsents; shared setters
│   ├── mail/~templates.ts             # 7 new templates
│   └── triggers/~post-auth.ts ~post-confirmation.ts
├── account/
│   ├── +handler.ts                    # http-router of api-account
│   ├── +preferences.ts +email-change.ts +exports.ts +deletion-route.ts +acceptances.ts
│   ├── +registry.ts                   # export/purge plan from DATA_REGISTRY, hooks
│   ├── +deletion.ts                   # startAccountDeletion (D6)
│   ├── +export-worker.ts  +purge-worker.ts  +jobs.ts
│   └── +evidence.ts                   # deletion-evidence HMAC (HKDF label)
└── admin/
    ├── +handler.ts  +users.ts  +user-metadata.ts  +roles.ts  +audit-log.ts
infra/
├── lib/constructs/+account.ts          # workers, state machine, schedule, failure queue
├── lib/stacks/~workflows-stack.ts      # uses the account construct; depends on Auth, Messaging
├── lib/stacks/~api-stack.ts            # api-account, api-admin, routes, throttles, grants
├── lib/stacks/~observability-stack.ts  # account-errors alarm, widgets
├── lib/~app-builder.ts                 # Workflows after Auth
├── config/~{dev,prod,schema}.ts        # allowClockOverride (dev only)
├── lib/~nag-suppressions.ts
└── test/stacks/~{workflows,api,observability}-stack.test.ts, test/~invariants.test.ts
apps/web/src/
├── app/~routes.tsx ~Layout.tsx +Footer.tsx
├── account/+{useUserFormat.ts, AcceptanceGate.tsx, Disc1Gate.tsx, LimitedMode.tsx, ExportReadyBanner.tsx, MfaResetBanner.tsx}
├── pages/settings/+{SettingsHub,ProfileSettings,NotificationSettings,PrivacySettings,ExportSection,DeleteAccount,ChangeEmail}.tsx  ~SecuritySettings.tsx
├── pages/legal/+LegalPage.tsx (− LegalPlaceholder.tsx)
├── pages/AccountDeleted.tsx (+)
├── admin/+{AdminGuard,AdminLayout,MfaRequired,UserSearch,UserDetail,ActionDialog,RolesEditor,AuditLog}.tsx (− AdminPlaceholder.tsx)
├── components/ui/+{Dialog,Select,Switch,TimeField,DataTable,DescriptionList,Disc1Footer}.tsx
├── platform/+storage-inventory.ts      # FR-030 list, mirrored in the Privacy Policy
└── api/~queries.ts +account.ts +admin.ts
tests/
├── contract/+openapi-002.test.ts
├── e2e/+{settings,privacy,legal,gates,backoffice,privacy-by-default}.spec.ts
├── acceptance/account/+{account,export,deletion}.acceptance.test.ts
├── acceptance/admin/+admin.acceptance.test.ts
├── acceptance/cross-account/~registry.ts
└── smoke/~platform.smoke.test.ts
iam/~cdk/app-permissions-boundary-{dev,prod}.json, (~cdk/cfn-execution-policy-*-4-*.json if PassRole missing), ~maintainers/*, ~README.md
docs/architecture/~architecture.md ~data-model.md · docs/runbooks/~platform-foundation.md · docs/quality/002-account-privacy-backoffice/ · docs/quality/~traceability-matrix.md
```

**Structure Decision**: same monorepo; new contexts `services/api/src/account/` and `services/api/src/admin/` (architecture §5), infrastructure in a new `account` construct (architecture §15.1 "constructs per context").

### Configuration (`infra/config`)

New key `allowClockOverride: boolean` (dev `true`, prod `false`; `bin/app.ts`/schema refuse `true` for prod). Constants (not config) in `packages/shared/src/account/limits.ts`: rate limits (spec CL-23), export availability 7 days, export gate 24 h, inactivity 36 months + 30 days, notice retries 7, campaign batch 2,000 at 10/s, staff cache 60 s, audit range 31 days.

### Stack outputs

New: `AccountPurgeStateMachineArn` (Workflows, used by the acceptance suite to poll executions), `ExportWorkerFunctionName` (Workflows → Api cross-stack reference). Runtime `config.json`: unchanged.

## Changes to slices 000 and 001 (all additive, recorded for the reviewers)

| Area | Change | Why |
|---|---|---|
| `legal-versions.ts` (001 D11) | source = manifest instead of DynamoDB; interface unchanged | ADR-0018 |
| session guard (001 D6) | projection adds `consents`; acceptance gate; route option `allowPendingAcceptances` | CL-02 |
| `GET /v1/me/session` | 4 new fields | CL-02, CL-09, CL-16, CL-18 |
| `POST /v1/me/mfa/disable` | 409 `STAFF_MFA_REQUIRED` for staff | CL-16 |
| post-confirmation trigger, `POST /v1/me/consents` | `ACTIVITY` `if_not_exists` upsert (Update, no existence condition) in the transaction (6 / 5 items); deployed 001 code writes no `ACTIVITY` there yet | CL-13, F-01 |
| post-auth trigger | removes inactivity fields, audits cancellation; `ACTIVITY` update conditional on `attribute_not_exists(PK) OR attribute_exists(GSI2PK)` (skip for deleting accounts) | CL-13, F-04 |
| `profile.ts#setMfaEnabled(true)` | removes `mfaResetAt` | CL-18 |
| `keys.ts`, global data model | − `LegalDocumentVersion`; + 002 entities | data-model.md |
| `app-builder.ts` | Workflows depends on Auth and Messaging | Cognito pool ARN and sender params for the workers |
| Web `LegalPlaceholder`, `AdminPlaceholder` | replaced | FR-028, F-041 |
| `ErrorCode` | 5 new codes | contract |

## Complexity Tracking

No constitution violation. Nothing to justify.

## Open questions for the owner (also in the return message)

None blocks implementation. Items marked "QA" block only the manual sign-off of email scenarios.

- **OQ-1** (carried from 001, **QA**) Dev SES app sender: set `fallbackFromEmail` (an address you control, one-click SES verification) and verify the QA recipients in the SES sandbox. Until then the 002 emails (old-address notices, export ready, deletion confirmation, inactivity warning, material terms update, MFA reset) are skipped in dev with a logged `SecurityEmailSkipped`; the flows still work. Recommended: your own mailbox now.
- **OQ-2** (carried, **QA**) QA mailbox to read the email-change code (Cognito default email) and the app emails. Recommended: one mailbox you own; budget ≤ 6 Cognito emails per acceptance run.
- **OQ-3** (carried) Support contact shown in the Privacy Policy (privacy contact, NFR-019), the Legal Notice and the "lost authenticator" text. Recommended: a mailbox you own now, `support@<domain>` later (catalogue/manifest content, no code change).
- **OQ-4** (001, unchanged) "Sign out other devices on password change": stays recommended for 011.
- **OQ-5** Publisher identity for the Legal Notice (LCEN: publisher name, address, director of publication, contact; host = Amazon Web Services EMEA SARL) — product open question 1. Seq 1 ships with clearly marked placeholders; the final text is a new version in 011 (before public launch).
- **OQ-6** Legal review of the Terms, Privacy Policy and DISC wording, including the sentence on audit-log retention of deleted accounts (≤ 1 year, legitimate interest, spec CL-12) — product open question 2; needed before launch (011).
- **OQ-7** First administrator: confirm that your own account is the first `admin` (you add it once with the AWS CLI after enabling TOTP on it, runbook step in T060). Needed for the back-office part of the dev verification (T062).
- **OQ-8** Default lead times for new reminders: the spec uses `[7, 0]` (7 days before and on the due day, as in the global data model). Change only if you prefer another default; 004 consumes it.
