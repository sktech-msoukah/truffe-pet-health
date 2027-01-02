# Architecture: Truffe

> Version 1.2 · 2026-11-28 · Author: se-architect (1.2: dev fixed capacity, Web stack order, scanner concurrency via SQS maxConcurrency, per spec 000 plan) · Status: baseline for the SDD features, updated after the owner decisions of 2026-11-28 (Bedrock only, ClamAV scanner, 30-day logs, no WAF, one shared AWS account, Route 53 domain, owner-only prod deploys)
> Inputs: `docs/product/01-idea-assessment.md`, `docs/product/02-product-definition.md` (v1.0, 46 F, 213 FR, 72 US, 35 NFR), `.specify/memory/constitution.md` (v3.1.0), `aws-stack-standards`.
> Region `eu-west-1` (Ireland), **one AWS account shared by `dev` and `prod`** (ADR-0016). Resource prefix `truffe-pet-health-<env>-`. CDK stacks `TruffePetHealth-<Env>-<Stack>`. Repository `sktech-msoukah/truffe-pet-health`.
> Prices are estimates from public list prices as of late 2026. Check current AWS and Bedrock pricing before quoting them to anyone.

---

## 1. Summary

Truffe is a bilingual (FR/EN) installable web app (PWA) for dog, cat and ferret health records, reminders, AI import of EU passports and vet documents, and a versioned EU travel-rules checker. It runs on the factory's default serverless stack:

- **Front end**: React + Vite + TypeScript SPA with PWA support, served from a private S3 bucket through CloudFront (OAC). Store apps come in v2-mobile, as a Capacitor wrapper of the same `apps/web` build (ADR-0008).
- **Identity**: an Amazon Cognito User Pool (Essentials tier, needed for the access-token scope-down, ADR-0010 amendment 2). The custom FR/EN UI uses Amplify Auth v6 (SRP, TOTP MFA). Cognito Lambda triggers handle the lockout, the access-token scope-down, bilingual emails, security notifications and the "last sign-in" timestamp. Staff roles are Cognito groups (ADR-0010).
- **API**: API Gateway HTTP API with a Cognito JWT authorizer, versioned under `/v1`. There is one Lambda per bounded context (Node 22, TypeScript, arm64, Powertools, middy), and authorisation and Zod validation are repeated inside each handler.
- **Data**: DynamoDB. There is one main single table, `truffe-pet-health-<env>-main`, plus one append-only audit table, `truffe-pet-health-<env>-audit` (ADR-0002). Documents live in S3 under per-user prefixes, encrypted with a project KMS key (ADR-0013). Every user upload is scanned by a **ClamAV container-image Lambda** and becomes readable only once tagged `scan-status=clean` (ADR-0009).
- **Async**: Step Functions Standard runs the multi-step workflows (AI import, account purge). SQS plus a Lambda worker runs the single-step jobs (data export, PDF summary, email sending, fan-outs). EventBridge Scheduler fires the cron jobs, including the 5-minute notification sweep (ADR-0003, ADR-0006). DynamoDB Streams drive the reactions to data changes (travel re-evaluation, metrics).
- **AI**: **Amazon Bedrock only**, through the EU geographic cross-region inference profiles (`eu.`) and the `Converse` API. The **model** is chosen by an admin from a pinned, benchmarked list in the runtime configuration (F-042), and each import records the model it used (ADR-0004; Gemini rejected, ADR-0005). Model output is restricted to a JSON schema, and nothing is saved before the user confirms it.
- **Rules**: a pure TypeScript rules engine (`packages/rules-engine`) evaluates **data-driven, immutable, versioned rule sets** that carry their legal basis, effective date and last-verified date (ADR-0007).
- **Domain and email**: a Route 53 hosted zone in the same account. CDK manages the records, the ACM certificates (us-east-1 for CloudFront), the CloudFront and API aliases (`app.<domain>` / `dev.<domain>`, `api.<domain>` / `api.dev.<domain>`), and the SES domain identity (DKIM, custom MAIL FROM, DMARC) with a configuration set whose bounce and complaint events feed the suppression logic. Cognito sends its email through SES. Without a configured domain, the stacks fall back to the `*.cloudfront.net` and `execute-api` URLs and SES sandbox mode (ADR-0014).
- **Delivery**: CDK v2 (TypeScript) with cdk-nag, and GitHub Actions with OIDC. `main` deploys dev; **prod deploys only from a manual `workflow_dispatch` started by the owner `sktech-msoukah`**, checked in the workflow and in the prod role's trust policy; `v*` tags only mark releases (ADR-0015). dev and prod share one account, isolated by name prefix, stack names, per-env CDK bootstrap qualifiers and IAM scoping (ADR-0016). Application logs are kept 30 days in both envs (ADR-0011). No AWS WAF in the MVP (ADR-0012). IAM is delivered as JSON in `iam/`.

Expected run cost of the shared account: about **$2.5-3.5/month for dev**, about **$4.5-6/month for prod at month 1**, and about **$18-27/month for prod at month 12** with a "lite" AI model, plus $0.50/month for the shared hosted zone: about **$22-32/month for the whole account at month 12** (section 14). That is within NFR-031.

---

## 2. Context diagram

```mermaid
flowchart LR
  owner([Pet owner<br/>browser / installed PWA<br/>v2: Capacitor app])
  staff([Staff: support, rules editor, admin<br/>MFA mandatory])
  visitor([Visitor<br/>legal pages, public rules])
  subgraph AWS["AWS eu-west-1 (Truffe)"]
    truffe[Truffe platform]
  end
  bedrock[(Amazon Bedrock<br/>EU cross-region inference<br/>EU regions only)]
  mail[(Recipients' mailboxes)]
  dns[(Route 53 hosted zone<br/>same account, records managed by CDK<br/>DKIM / MAIL FROM / DMARC)]
  clamav[(ClamAV signature mirror<br/>freshclam every 6 h)]
  eu[(Official sources<br/>EUR-Lex, EC DG SANTE,<br/>Service-Public)]

  owner -- HTTPS --> truffe
  staff -- HTTPS --> truffe
  visitor -- HTTPS --> truffe
  truffe -- Converse API, IAM auth --> bedrock
  truffe -- SES --> mail
  truffe -- CDK-managed records --> dns
  truffe -- HTTPS --> clamav
  staff -. reads, then encodes as rules versions .-> eu
```

## 3. Container diagram

```mermaid
flowchart TB
  subgraph Client
    web["apps/web<br/>React + Vite SPA, PWA (Workbox)<br/>Amplify Auth v6 (SRP, TOTP)"]
  end

  subgraph Edge
    cf["CloudFront (OAC, HTTPS only,<br/>security headers + CSP)"]
    webBucket[("S3 web bucket<br/>private")]
  end

  subgraph Identity
    cognito["Cognito User Pool (Essentials)<br/>groups: admin, support, rules-editor<br/>app client web (v2: mobile)"]
    triggers["Trigger Lambdas<br/>pre sign-up, pre/post auth,<br/>custom message, post confirmation,<br/>pre token generation (V2)"]
  end

  subgraph API
    apigw["API Gateway HTTP API /v1<br/>JWT authorizer (Cognito)<br/>route throttling"]
    ctx["Context Lambdas<br/>identity · account · pets · health · reminders<br/>documents · imports · rules · travel · contacts<br/>reports · feedback · admin · public · platform"]
  end

  subgraph Async
    sfnImport["Step Functions: import-pipeline"]
    sfnPurge["Step Functions: account-purge"]
    sqs["SQS queues + DLQs<br/>export · summary-pdf · email-send ·<br/>trip-reevaluation · doc-processing"]
    workers["Worker Lambdas<br/>export · pdf · email-sender · doc-processor ·<br/>extract-page · aggregate · reevaluator · metrics"]
    sched["EventBridge Scheduler<br/>sweep every 5 min, daily and weekly jobs"]
    streams["DynamoDB Streams<br/>(main table)"]
  end

  subgraph Data
    main[("DynamoDB main<br/>single table + GSIs<br/>PITR 35 d in prod")]
    audit[("DynamoDB audit<br/>append-only, TTL 1 y")]
    docs[("S3 documents<br/>uploads/ vault/ photos/<br/>SSE-KMS CMK, versioned")]
    exports[("S3 exports<br/>exports/ summaries/<br/>lifecycle 1-7 d")]
    avq["SQS av-scan + DLQ"]
    av["ClamAV scanner<br/>container-image Lambda (arm64)<br/>+ definitions updater (every 6 h)"]
    defs[("S3 av-definitions<br/>ClamAV databases")]
    ssm["SSM parameters"]
  end

  subgraph External
    ses["Amazon SES<br/>configuration set events"]
    bedrock["Bedrock (eu. inference profiles,<br/>EU regions only)"]
    r53["Route 53 zone + ACM certificates"]
  end

  subgraph Ops
    cw["CloudWatch Logs, metrics, alarms,<br/>dashboards, X-Ray"]
    budgets["AWS Budgets 50/80/100%"]
    sns["SNS alarm topic → maintainers"]
  end

  web --> cf --> webBucket
  web -- SRP / refresh --> cognito
  cognito --> triggers
  web -- "Bearer access token" --> apigw --> ctx
  web -- "presigned POST / GET" --> docs
  web -- "presigned GET" --> exports
  ctx --> main
  ctx --> audit
  ctx --> sqs
  ctx --> sfnImport
  ctx --> sfnPurge
  ctx --> cognito
  docs -- "ObjectCreated uploads/ vault/" --> avq --> av
  av -- "tag scan-status + ScanCompleted event" --> workers
  defs --> av
  sched --> av
  cf -.-> r53
  sfnImport --> workers
  sfnPurge --> workers
  sqs --> workers
  sched --> workers
  streams --> workers
  main --> streams
  workers --> main
  workers --> docs
  workers --> exports
  workers --> ses
  workers --> bedrock
  ses -- "bounce / complaint" --> workers
  ctx --> ssm
  workers --> ssm
  ctx --> cw
  workers --> cw
  cw --> sns
  budgets --> sns
```

---

## 4. Repository layout

```
apps/web/                      React + Vite + TS SPA (PWA). Routes /app/* (owner), /admin/* (back office, lazy chunk), public pages
services/api/src/
  platform/                    /health, middy middleware (auth context, ownership, Zod, errors, idempotency, rate limit, correlation id)
  identity/                    sign-up endpoint, resend code, Cognito triggers, security notifications, session epoch
  account/                     profile, preferences, consents, legal versions, export, deletion, purge, inactivity
  pets/                        pets, identification, passport, weight, photos
  health/                      vaccinations, antiparasitics, medication courses and doses, visits/appointments, conditions, timeline
  reminders/                   reminders, occurrences, calendar projection, notification centre, sweep, digest
  notifications/               email rendering (FR/EN), SES sender, bounce/complaint handling, unsubscribe
  documents/                   vault, upload presign, scan result handler, doc processor (sanitise, renditions), quota
  imports/                     import jobs, state machine tasks, Bedrock extractor (ai/), review, confirmation, proposals
  rules/                       rules catalogue, rabies status, reference cases, publication
  travel/                      travel plans, checks, re-evaluation
  contacts/                    vet contacts
  reports/                     health summary PDF
  feedback/                    feedback and extraction-problem reports
  admin/                       user support, roles, audit log, AI configuration, metrics
services/av-scanner/           ClamAV container image (Dockerfile on clamav/clamav-debian + Node 22 + Lambda RIC), scan handler, freshclam updater
packages/shared/src/           Zod schemas + types (API contracts), enums, error codes, i18n catalogues fr/en, date/time helpers
packages/rules-engine/src/     pure, deterministic rules engine + reference-case runner (no AWS dependency)
infra/                         CDK app: bin/app.ts, lib/stacks/*, lib/constructs/*, config/{dev,prod}.ts
iam/                           IAM JSON + apply-iam.sh (updated per feature)
tests/acceptance/              API acceptance tests per US (Vitest + real dev stack or local)
tests/e2e/                     Playwright (FR/EN, a11y with axe)
tests/smoke/                   post-deploy smoke tests
```

`packages/rules-engine` and `services/av-scanner` are the two additions to the standard layout. The scanner is its own package because it ships as a container image (ADR-0009). The rules engine keeps the regulatory logic pure, versioned and testable on its own (NFR-028). It imports its types from `packages/shared` (Principle II).

---

## 5. Bounded contexts and Lambda mapping

One **HTTP Lambda per context** (a small router inside, for example `@middy/http-router`) keeps the number of cold starts low (NFR-001) and still gives one IAM role per function (least privilege). Async work runs in dedicated worker functions, each with its own role.

| Context | Product features | HTTP Lambda `truffe-pet-health-<env>-…` | Workers / triggers | Main data |
|---|---|---|---|---|
| platform | NFR-005, NFR-012, NFR-029 | `api-platform` (`GET /v1/health`) | `av-scanner` (container image, SQS), `av-definitions-updater` (schedule) | documents (tags only), av-definitions |
| identity | F-001, F-002, F-003 | `api-identity` (public sign-up, resend code, sign-out-all, security events) | `cognito-pre-signup`, `cognito-pre-auth`, `cognito-post-auth`, `cognito-custom-message`, `cognito-post-confirmation` | Cognito, main (USER, LOCKOUT, RATE) |
| account | F-004, F-005, F-006, F-007 (002: FR-016 to FR-027, FR-215) | `api-account` (002: preferences, email change, exports, deletion, acceptances) | `export-worker` (async invoke from `api-account`), `purge-worker` (tasks of the `account-purge` state machine), `account-jobs` (daily 03:00 Paris: inactivity and reconciliation) | main, documents, exports |
| pets | F-011, F-012 (003: FR-048 to FR-061, US-020 to US-023) | `api-pets` (003: pet profiles, identification, passport, photo upload and crop, weight log; 19 routes) | `doc-processor` (003: photo branch of `ScanCompleted`, crop), `pet-purge-worker` (003: tasks of the `pet-purge` state machine) | main, documents |
| health | F-013 to F-018 | `api-health` | none | main |
| reminders | F-010, F-019, F-020, F-021 | `api-reminders` (dashboard, calendar, reminders, notification centre) | `notification-sweep`, `digest-job`, `email-sender` | main |
| notifications | F-021 (FR-103, FR-105, FR-106) | `api-public` (unsubscribe) | `email-sender`, `ses-events` | main |
| documents | F-025 | `api-documents` | `scan-result`, `doc-processor` | main, documents |
| imports | F-026 to F-029 | `api-imports` | `import-pipeline` state machine: `import-prepare`, `import-extract-page`, `import-aggregate`, `import-finalize` | main, documents, Bedrock |
| rules | F-030, F-032, F-043 | `api-rules` (public rules route and back office); rabies status in `api-records` and `api-reminders` | `rules-staleness-job` | main |
| travel | F-031, F-033 | `api-travel` (010: 9 operations, see the 010 as-built note below) | `trip-reevaluator` (010: stream mapping and self-invoked publication fan-out; no SQS consumer) | main |
| contacts | F-035 | `api-contacts` | none | main |
| reports | F-036 | `api-reports` | `summary-pdf-worker` | main, documents, exports |
| feedback | F-046 | `api-feedback` | none | main |
| admin | F-041, F-042, F-044 (002: back office, FR-190 to FR-195) | `api-admin` (002: user search, support actions, roles, audit log; no pet, document or KMS access, partitions limited by `dynamodb:LeadingKeys`) | `metrics-aggregator` (stream), `metrics-rollup-job` | main (limited partitions), audit, Cognito |

Default Lambda settings: Node.js 22.x, arm64, 512 MB for API handlers (1,024 MB for PDF, export and doc processing), API timeout 10 s (the HTTP API integration limit is 30 s), Powertools Logger/Tracer/Metrics, and `NODE_OPTIONS=--enable-source-maps`. Bundled with esbuild, AWS SDK v3 excluded, explicit function names, log groups created by CDK with explicit retention. Lambdas stay out of any VPC. Exception to the zip packaging: the two ClamAV functions are `DockerImageFunction`s (arm64, ADR-0009).

**Shared middleware (platform)**, applied to every authenticated route:
1. Correlation id (API request id, or `x-correlation-id`), Powertools logger context, no PII in logs.
2. Auth context from the JWT claims (`sub`, `cognito:groups`, `auth_time`, `iat`, `client_id`).
3. **Session epoch check**: the user item holds `status` and `tokensValidAfter`. A token issued before `tokensValidAfter`, or an account whose status is not `active`, gets a 401. API Gateway does not check Cognito token revocation, so this check is what closes the gap between a global sign-out or an account deletion and the 1-hour access token expiry (FR-010, FR-024, NFR-015). The item is cached in memory for 30 s.
4. Terms gate: if a material Terms version is pending acceptance (FR-029), only the account, export, deletion and legal routes are allowed (409 `TERMS_ACCEPTANCE_REQUIRED`).
5. Zod validation of path, query and body against the `packages/shared` schemas.
6. Ownership: every pet-scoped route loads the pet item and checks `ownerId === sub` (v1.1: or an active grant). On any mismatch it returns **404 `NOT_FOUND`** (NFR-010).
7. Rate limits per account and per source IP for the sensitive routes (DynamoDB fixed-window counters with TTL, ADR-0012).
8. Idempotency (Powertools Idempotency with a DynamoDB persistence layer) for non-idempotent POSTs that carry an `Idempotency-Key` header, and optimistic concurrency (`If-Match` / `version`) on updates (NFR-034).
9. Error model `{ code, message, details? }`. Messages are i18n keys resolved on the client. No stack traces.

**Amendment (2026-12-24, spec 004, owner decision CD-1 A).** The reminders and notifications rows above change as follows:
- `email-sender` is no longer a Lambda function. The sender is the module `notifications/sender.ts`, called in-process by `notification-sweep` (ADR-0006 amendment).
- Spec 004 adds these runtime pieces: `api-reminders` (18 routes, one of them the public unsubscribe route, `POST /v1/email/unsubscribe`), `notification-sweep` (scheduled, with the in-process sender) and `ses-events` (EventBridge, SES event destination).
- The unsubscribe route is in `api-reminders` for now (spec 004 D1), not in `api-public`.
- No separate `digest-job` Lambda is part of spec 004. The weekly digest is a `DIGEST` entry sent by the in-process sender.

**Amendment (2026-12-25, spec 005, task T009).** The health and reminders rows above change as follows:
- The health context's HTTP Lambda is **`truffe-pet-health-<env>-api-records`**, not `api-health` as the table says. The name `api-health` is already taken in the vocabulary by the platform probe (`GET /v1/health`) and by `packages/shared/src/api/health.ts`. The function serves the 10 record routes (`/v1/pets/{petId}/records*`, `/v1/pets/{petId}/health-status`) with `@middy/http-router`, 512 MB, 10 s, and no S3, KMS, SES or Cognito grant.
- The dashboard is not a separate Lambda. `GET /v1/dashboard` is one route of `api-reminders` (11 routes on the JWT authorizer in total with the 10 record routes above; `api-reminders` gets no new grant).
- No new Lambda, worker, schedule or state machine comes from spec 005. The `appointment-followup` schedule named in §11.2 is not created by 005 (see §8.2, FR-077).

**Amendment (2026-12-26, spec 006, task T008).** The documents and contacts rows of the table above change as follows (plan D1, D2):
- The documents context's HTTP Lambda is **`truffe-pet-health-<env>-api-documents`** with 10 routes: `GET /v1/documents`, `POST /v1/documents/uploads`, `GET /v1/documents/usage`, `GET`/`PATCH`/`DELETE /v1/documents/{docId}`, `GET /v1/documents/{docId}/view`, `GET /v1/documents/{docId}/download`, and `PUT`/`DELETE /v1/pets/{petId}/records/{recordId}/documents/{docId}`. The record-link routes sit in this function, not in `api-records`, because the documents context owns the links.
- The `scan-result` function of the table is **not created**. Its work is the vault branch of `doc-processor` (`doc-processor/vault.ts`), dispatched by key family like the photo branch (D2). The reserved role stays `doc-processor-role`. The only new EventBridge rule is `scan-completed-documents`.
- The contacts context's HTTP Lambda is **`truffe-pet-health-<env>-api-contacts`** with 6 routes: `GET`/`POST /v1/contacts`, `GET`/`PATCH`/`DELETE /v1/contacts/{contactId}`, and `PUT /v1/pets/{petId}/primary-vet`. It has no worker and no S3, KMS, SES or Cognito grant.
- `api-records` (005) gains the vet contact picker, the documents in the record view and the link removal on record delete. `api-pets` gains `primaryVetContactId` in the pet view. Neither gets a new function.

---

**Amendment (2026-12-26, spec 007, plan).** The imports row of the table above changes as follows (ADR-0019, plan "Lambda functions"):
- **`api-imports`** (new, 1,024 MB / 15 s): 14 routes under `/v1/imports` (create, list, get, patch, discard, submit, retry, review, page URLs, proposal patch, accept-remaining, confirm, reminder proposals list and decision). `GET /v1/dashboard` (`api-reminders`) gains `pendingImports` (FR-047); `POST /v1/me/acceptances` (`api-account`) accepts `disc2` (FR-124).
- **`import-worker`** (new, 512 MB / 900 s, asynchronous invoke only): replaces the planned `import-prepare`, `extract-page`, `import-aggregate` and `import-finalize` functions and the `import-pipeline` state machine. It is the only Bedrock caller.
- **`doc-processor`** gains the **imports** branch (scan reaction on `uploads/*/imports/*`, page rendering under `imports/`) and the **import-originals** branch (kept originals into the vault at confirm).

**Amendment (2026-12-29, spec 009, plan "Lambda functions").** The rules row of the table above changes as follows: **`api-rules`** (new, 512 MB / 10 s) serves the public `GET /v1/public/rules` (no authorizer, route throttle rate 5 / burst 10) **and** the 8 back office routes `/v1/admin/rules*` (staff guard roles `rules-editor`, `admin`); there is no `api-public` function (the 004 unsubscribe already lives in `api-reminders`). **`rules-staleness-job`** (new, 256 MB / 60 s) runs daily at 06:00 Europe/Paris through EventBridge Scheduler, behind the deploy flag `rules.stalenessSchedule.enabled` (owner cost decision CD-1 of spec 009, pay-per-use, default on). The rabies status is served by **`api-records`** (`GET /v1/pets/{petId}/rabies-status`, health status) and **`api-reminders`** (dashboard slot) through the shared module `services/api/src/rules/` and the pure package `packages/rules-engine`.

**As built (2026-12-30, spec 009, T051, dev main `188d943`).**

| Function | Memory / timeout | 009 routes or trigger | 009 environment names | `index.mjs` (esbuild, unminified size) |
|---|---|---|---|---|
| `api-rules` | 512 MB / 10 s | 9 routes: `GET /v1/public/rules` (no authorizer, route throttle 5 / burst 10) and 8 back office routes: `GET /v1/admin/rules`, `GET /v1/admin/rules/versions/{version}`, `POST /v1/admin/rules/versions/{version}/verifications`, `POST /v1/admin/rules/drafts`, `PUT` and `DELETE /v1/admin/rules/drafts/{version}`, `POST /v1/admin/rules/drafts/{version}/runs`, `POST /v1/admin/rules/drafts/{version}/publish` | `MAIN_TABLE_NAME`, `AUDIT_TABLE_NAME`, `USER_POOL_ID`, `RULES_PACK_ID` (`eu-internal`) | 1.17 MB (1,167,576 bytes) |
| `rules-staleness-job` | 256 MB / 60 s | one EventBridge Scheduler schedule `truffe-pet-health-<env>-rules-staleness`, `cron(0 6 * * ? *)` in `Europe/Paris` (06:00), behind `rules.stalenessSchedule.enabled` (true in dev and prod) | `MAIN_TABLE_NAME`, `USER_POOL_ID`, `RULES_EDITOR_GROUP`, `RULES_PACK_ID`, and **`ALLOW_CLOCK_OVERRIDE=true` on dev only** (the config schema refuses it for prod; the key is absent, never `false`, elsewhere) | 0.72 MB (716,894 bytes) |
| `api-records` (009 change) | 512 MB / 10 s | adds `GET /v1/pets/{petId}/rabies-status`; the health status and the record classification now call the engine (`records/view.ts`) | adds `RULES_PACK_ID` | 1.19 MB (1,192,788 bytes) |
| `api-reminders` (009 change) | 512 MB / 10 s | the dashboard pet card slot is filled by the engine (additive field change) | adds `RULES_PACK_ID` | 1.19 MB (1,192,610 bytes) |
| `api-documents` (bundle only) | 512 MB / 10 s | no route change; `documents/view.ts` imports `records/view.ts`, so it now bundles the engine | none added | 1.00 MB (996,921 bytes) |

The sizes come from `cdk synth -c env=dev` run on 2026-12-30 (assets of the Api stack, `index.mjs` only, without the `.map` files). The five bundles are 0.72 to 1.19 MB: four are above the "esbuild bundles < 1 MB" wording of the NFR-001 row in section 16, with no measured effect (dev warm p95 of the rabies status 107 ms, one cold start of 1,682 ms, see "Measured on dev" below). `RULES_PACK_ID` has a code default (`shared/rules/limits`), so the variable only documents the pack. The 009 amendments to the cost (section 14) and IAM (section 17) hold as built: no new alarm, queue, table or bucket; dev shows exactly one new schedule and 0 Bedrock and 0 SES calls (SC-009-006).

**Measured on dev (T048, 2026-12-30, 12:51 to 13:00 UTC, `docs/quality/009-rabies-rules-engine/dev-verification.md`).** `GET /v1/pets/{petId}/rabies-status` 200, n 29: median 70 ms, p95 303 ms, max 1,682 ms (the first call, catalogue miss and cold start). Warm requests (27): p95 107 ms, max 107 ms. Budgets: warm p95 up to 300 ms and p95 with the miss up to 1 s (SC-009-002): both met. Other routes (n, median, max): `GET /v1/public/rules` 11, 24, 80 ms; `GET /v1/admin/rules` 18, 85, 720 ms (cold); `versions/{v}` 25, 122, 251 ms; `POST drafts` 3, 162, 467 ms; `POST runs` 3, 651, 743 ms; publish 2, 122, 164 ms; `POST verifications` 3, 170, 228 ms; `PUT draft` 7, 173, 238 ms.

**Amendment (2027-01-01, spec 011, task T009, ADR-0003 amendment of the same date).** The reports and admin rows above change as follows:
- **reports**: `summary-pdf-worker` is not built. `api-reports` renders the health summary synchronously (1,024 MB, 15 s, binary response, nothing stored; no `summaries/` object, no job item, no presigned download). The row has no worker.
- **admin**: `metrics-aggregator` is the second consumer of the main table stream, beside `trip-reevaluator` (the maximum of 2 for that stream). Its failure destination is the SQS queue `metrics-aggregation-failed` with no consumer. `metrics-rollup-job` is not built: the aggregator writes the `METRICS#` counters as events arrive, and `api-admin` reads them on request.

**As built (2027-01-02, spec 011, T060, dev verified on build `86545cf`; sources `docs/quality/011-launch-readiness/{dev-verification,load-test,bundles}.md`, `infra/config/dev.ts`, `infra/lib/constructs/reports.ts`).** The reports and admin rows above are as built as follows:
- **`api-reports`** (1,024 MB, 15 s, no reserved concurrency) serves `POST /v1/pets/{petId}/summary`: a synchronous tagged PDF, nothing stored. The app-level limit is 20 per hour per account. The gateway route throttle comes from config `reports.routeThrottle`: rate 0.25, burst 2, so one request per 4 s shared by all callers of the route. This is the S-1 value accepted in the 011 review (0.25 × 15 s + 2 stays within the account concurrency of 10; schema-bounded 0.1 to 0.5 and burst 1 to 5).
- **`metrics-aggregator`** (DynamoDB stream consumer of the main table, batch 100, window 60 s, no reserved concurrency) writes the `METRICS#` counters. Its failure destination is the SQS queue `metrics-aggregation-failed`, which has no consumer. `GET /v1/admin/metrics` is served by `api-admin`.
- No 011 function has reserved concurrency. The 12 alarms and 4 schedules are unchanged from 010, and the CD-6 launch alarms stay OFF.
- **Bundles** (Lambda package sizes, dev): 14 to 23 % smaller than 010, for example `api-travel` 626,123 B to 527,382 B. The web `index.js` went from 898,382 B to 695,101 B raw (216,508 B gzip).
- **Measured on dev** (2027-01-02): the summary PDF has warm p95 1,153 ms (n 18) and cold max 2,882 ms, where the cold Init is 650 to 922 ms (budgets warm p95 3 s and cold p95 6 s, both met). LA-08 at 4 req/s on the month-12 peak profile, excluding cold starts: reads p95 169 ms, writes p95 238 ms. Three concurrent imports: submit-to-terminal p95 21.7 s. Fifty imports queue for about 5.6 min at concurrency 10, and nothing is lost. Document upload to `available` has p95 168 ms (FU6-11 closed). The dev DynamoDB table (provisioned 11 RCU / 8 WCU) was exhausted about 10 min into a 4 req/s run; prod is on-demand, so this limit is dev only.

**As built (2027-01-01, spec 010, T047, from the dev verification T044 in `docs/quality/010-travel-readiness/dev-verification.md`).** The travel row above is as built as follows:
- **`api-travel`** (512 MB, 10 s, Powertools, no reserved concurrency) serves 9 operations on the JWT authorizer: `GET /v1/travel/coverage`; `POST /v1/travel-checks` (quick check, stores nothing, FR-165); `GET` and `POST /v1/travel-plans`; `GET`, `PUT` and `DELETE /v1/travel-plans/{tripId}`; `GET /v1/travel-plans/{tripId}/results`; `POST /v1/travel-plans/{tripId}/deadline-reminders` (`Idempotency-Key`, CL-21). Its IAM grant covers the `USER#`, `PET#` and `RATE#` partitions of the main table, `LSI1` and `LSI2`, and the `RULES#` read of the catalogue. The route list is `TRAVEL_ROUTES` in `infra/lib/constructs/travel.ts`, and the contract is `specs/010-travel-readiness/contracts/openapi.yaml`.
- **`trip-reevaluator`** (512 MB, 300 s, arm64) has two triggers and no SQS consumer:
  - **Stream mapping (CD-1, one mapping)** on the main table stream, `LATEST` start, batch size 50, batch window 5 s, `ParallelizationFactor` 1, `MaximumRetryAttempts` 5, `maxRecordAge` 24 h, `BisectBatchOnFunctionError` and `ReportBatchItemFailures`. Four filters: (1) INSERT or MODIFY of `Pet`, `PetIdentification` or `Passport`; (2) INSERT or MODIFY of `HealthRecord` with category `vaccination` or `antiparasitic`; (3) REMOVE without `userIdentity.principalId` (TTL removals by the service, excluded here and again in code) on `PetIdentification`, `Passport` or `HealthRecord`; (4) MODIFY of `RulesCatalog` (publication signal).
  - **Publication fan-out by self-invocation (CL-18, CD-2 OFF, `travel.fanout.mode = 'self-invoke'`)**: the stream handler only detects that the published version grew and starts one chain. Each run waits until the catalogue shows the version, reads the `TRIPMONTH#` buckets of GSI2 (39 months around the anchor), re-evaluates at most 100 trips or 240 s, and then invokes itself asynchronously with the cursor (`{ versionId, anchorMonth, monthIndex, lastEvaluatedKey }`). Chains run one at a time per publication. The chain is idempotent: a stored hash makes a repeat write nothing. Async retries: 2, `maxEventAge` 6 h.
  - **Failure destination**: the SQS queue `truffe-pet-health-<env>-trip-reevaluation-failed`, shared by the stream and the fan-out. It has no event source mapping and no alarm (CD-3 OFF), so messages wait for an operator.
- **Bundles** (Lambda `CodeSize` of the deployed package, dev, 2027-01-01): `api-travel` 626,123 B; `trip-reevaluator` 538,477 B.
- **Measured on dev** (server-side API access log, 21 requests, nothing stored): `POST /v1/travel-checks` warm (20 requests) p50 109 ms, p95 163 ms, max 204 ms (SC-010-002 warm budget 400 ms p95 met). With one catalogue miss and cold start, the first request took about 2.0 s (p95 over all 21: 204 ms). Trip view `GET /v1/travel-plans/{tripId}` warm p95 about 219 ms. The re-evaluation triggered by a record write is stored 2.5 to 3.9 s after the record write (`trigger: pet_change`, `outcome: stored`). The notification itself (SC-010-003) was not observed in that run, see the dev verification report.
- **Stream shards**: one open shard on the main table stream, consistent with `ParallelizationFactor` 1.
- **Trip reminder series** (010 CL-20, CL-21, fix `df49060`): the 004 series of kind `trip` and `trip_deadline` keep their kind in the views (`kind`) and expose `sourceTripId` in the series view and the calendar items. They stay editable with the 004 edit, split, cancel and delete routes. Only the `dose` and `appointment` series are managed by records.

## 6. Identity, roles and authorisation

### 6.1 Cognito configuration (ADR-0010)

| Setting | Value | Requirement |
|---|---|---|
| Sign-in | email as username, case-insensitive | FR-001, FR-007 |
| Feature plan | **Essentials** (ADR-0010 amendment 2, 2026-12-20, owner decision on ASVS F-2; reverses the 2026-12-19 Lite amendment). Needed only for the pre-token-generation **V2** event that removes `aws.cognito.signin.user.admin` from web/mobile access tokens. 10,000 MAU always free per account (dev + prod), USD 0.015/MAU above (+USD 0.0095/MAU vs Lite, +USD 95/month at 20k MAU) | ASVS 2.2.3/2.5.5/3.7.1, FR-012, FR-015, NFR-031 |
| Access-token scope | pre-token trigger V2: `scopesToSuppress: ['aws.cognito.signin.user.admin']` for every client except `server` (allow-list read from SSM `/truffe-pet-health/<env>/auth/server-client-id`, fail-closed), on sign-in **and** refresh. Users cannot call Cognito self-service APIs with their token; all factor changes go through the API | ASVS F-2, CL-09 |
| Password policy | min length 12, require digits. The "at least one letter" part is enforced by the sign-up Lambda and the client, because Cognito can only require lowercase or uppercase separately | FR-002 |
| Self sign-up | enabled, but the pre sign-up trigger rejects any `SignUp` call that lacks an HMAC token minted by `POST /v1/auth/sign-up`, which records consents and age first | FR-003, FR-005 |
| Email verification | code, valid 24 h (Cognito default) | FR-004 |
| User existence errors | `PreventUserExistenceErrors = ENABLED` | FR-005, FR-008, FR-009 |
| MFA | OPTIONAL, TOTP (software token) only | FR-013, FR-015 |
| Tokens | access and ID 60 min, refresh 30 days, token revocation on | FR-011, NFR-015 |
| Emails | sent through SES (`UserPoolEmail.withSES`, From `no-reply@<mail domain>`, the env's configuration set) once `domain` is configured (ADR-0014). The custom message trigger renders FR/EN templates from the `locale` attribute. Without a domain, Cognito's default email is used (about 50 per day) | FR-032, FR-034, NFR-030 |
| Groups | `admin`, `support`, `rules-editor` (users can be in several) | roles matrix |
| Advanced security (Plus tier) | not used (about $0.02/MAU). The lockout is implemented with the triggers instead | NFR-031 |
| App clients | `web` (public, no secret, SRP + refresh). OAuth code + PKCE is enabled too, with callback URLs `https://<web-domain>/auth/callback` (`app.<domain>` in prod, `dev.<domain>` in dev, the CloudFront domain without a domain) and `http://localhost:5173/auth/callback` (dev only), so a managed-login or social flow can be added later. **v2-mobile adds a separate public `mobile` client** with the custom-scheme or universal-link callbacks (`truffe://auth/callback`, `https://<web-domain>/app-link/auth/callback`). The JWT authorizer accepts both client ids | FR-210, ADR-0008 |
| Deletion protection | on in prod | NFR-007 |

**Triggers**
- `pre-signup`: checks the HMAC sign-up token (minted after consent, age and the "one letter + one digit" rule are validated), and blocks direct calls to the Cognito API.
- `pre-auth`: atomic counter of authentication attempts since the last success (`LOCKOUT#<sub>`). If the counter is at 5 or more and the last attempt is less than 15 minutes old, it denies with a generic "too many attempts". It also writes the attempt to the audit table (FR-008, NFR-014).
- `post-auth`: resets the counter, updates `lastSignInAt` and the inactivity bucket, and cancels any pending inactivity purge (FR-215). Audit: sign-in success.
- `post-confirmation` (`ConfirmSignUp`): creates the USER item, the preferences with defaults (language, time zone) and the consent records passed through client metadata (FR-003, FR-006). (`ConfirmForgotPassword`): `AdminUserGlobalSignOut`, bumps `tokensValidAfter`, sends the security email, writes the audit record (FR-009).
- `custom-message`: FR/EN verification, reset and email-change messages, no tracking pixels.
- `pre-token` (V2, spec 001, ADR-0010 amendment 2): suppresses `aws.cognito.signin.user.admin` in access tokens of every client except `server`; no table access; never throws (fail-closed = suppress).

Resolved in spec 001 (ADR-0010 amendment §3): with `PreventUserExistenceErrors = ENABLED`, Cognito invokes the pre-auth trigger for unknown usernames with `userNotFound = true`; the trigger keeps a counter keyed by the email HMAC (`LOCKOUT#<emailHmac>`), so the "too many attempts" message appears for unknown emails too. The sign-up gate is a one-time nonce stored with the pending consents (amendment §2) rather than an HMAC token.

Security actions are server-authoritative (spec 001, ADR-0010 amendment 2, superseding amendment §4): every change to an authentication factor re-authenticates the user through the `server` app client (`AdminInitiateAuth` `ADMIN_USER_PASSWORD_AUTH`). `POST /v1/me/password` (proof of the current password, then `AdminSetUserPassword`), `POST /v1/me/sign-out-all` (`AdminUserGlobalSignOut` + session epoch), `POST /v1/me/mfa/setup` (`AssociateSoftwareToken` with the server-client access token) and `POST /v1/me/mfa/enable` (`VerifySoftwareToken` + `AdminSetUserMFAPreference`), `POST /v1/me/mfa/disable` (password + code, `AdminSetUserMFAPreference`). `POST /v1/me/mfa/sync` is removed. The server sends every security email and writes every audit record. A user who is confirmed in Cognito but has no PROFILE (consents lost) gets `409 TERMS_ACCEPTANCE_REQUIRED` and records consents with `POST /v1/me/consents` (FR-003). The email change (FR-018, slice 002) is server-side: `AdminUpdateUserAttributes` with "keep original attribute value until verified", the code verified with `VerifyUserAttribute` on a server-client token after re-authentication, plus a notification to the old address (the web token cannot call `UpdateUserAttributes`, and the web client may write only `locale`, ASVS F-1). Account deletion (FR-023) uses `AdminDeleteUser`.

### 6.2 Role mapping

| Product role | Mechanism | Enforcement |
|---|---|---|
| Visitor | no token | public routes only: `/v1/health`, `/v1/auth/*`, `/v1/public/*` (legal documents, rules and sources, countries), `/v1/email/unsubscribe` (signed token) |
| Owner (user) | any verified Cognito user | JWT authorizer, then the ownership check in the handler. Cross-user access returns 404 |
| Viewer (v1.1, per pet) | resource grant item `PET#<id> / GRANT#<viewerSub>` | middleware ownership-or-grant check, with read-only routes allowed |
| Co-owner (later) | resource grant with `role=co-owner` | same, with write routes allowed except delete, share and transfer |
| Support | Cognito group `support` | `/v1/admin/*` staff guard: the `cognito:groups` claim **and** a live Cognito check (`AdminGetUser` for TOTP MFA, `AdminListGroupsForUser` for the role), cached 60 s per user, otherwise 404 (FR-014, FR-190; 002 plan D8). Per-route allow-lists by group |
| Rules editor | group `rules-editor` | same middleware, `/v1/admin/rules/*` |
| Admin | group `admin` | same middleware. Role management: `AdminAddUserToGroup` and `AdminRemoveUserFromGroup`, refused when the target is the caller (FR-193). Every change is audited |

Staff never get access to pet data. The admin routes are written against metadata projections only (FR-191), and the documents KMS key is not granted to the `api-admin` role. The only exception is FR-212 (a page the user explicitly allowed for a feedback report). Implemented by spec 008 in `api-feedback` (`GET /v1/admin/feedback/{userId}/{feedbackId}/page`) for the **support role only**: an admin without the support role, and a rules-editor, get 404. It issues one presigned GET (60 s, `Cache-Control: no-store`) for one page rendition, only while the report is open and the page permission has not ended (30 days after the report, or resolution, whichever comes first). Every issue is audited before the response.

**As built (2026-12-28, spec 008, T042).** The role check runs in code (`staff: { roles }` in `infra/lib/constructs/feedback.ts`). The dev acceptance run (`us-072`, 7 of 7 passed) covers the support page route and its 404 refusals.

---

## 7. API design

- Base path `/v1`. JSON only. Bearer access token (no cookies), so the same API serves the web app, the PWA and the future Capacitor app.
- Base URL: `https://api.<domain>/v1` (prod) and `https://api.dev.<domain>/v1` (dev), or the `execute-api` URL when no domain is configured (ADR-0014).
- CORS: explicit origins. Dev: `https://dev.<domain>` (or the CloudFront domain) and `http://localhost:5173`. Prod: `https://app.<domain>` only. v2-mobile adds `capacitor://localhost` and `https://localhost` (the Capacitor default origins).
- Pagination: `limit` + opaque `cursor` (an encoded `LastEvaluatedKey`).
- Concurrency: every mutable resource exposes `version`. Updates require `If-Match: <version>`. A conflict returns 409 `VERSION_CONFLICT` with the current resource (FR-213).
- Idempotency: `Idempotency-Key` on `POST` creates, reminder "done", import submit and confirm (FR-093, FR-214).
- Dates: ISO 8601. Local dates are `YYYY-MM-DD`, instants are UTC `Z`, and the time zone is an explicit IANA name. The server formats nothing for display; i18n formatting happens on the client, or in the email/PDF renderer with the user's locale (FR-019, FR-035).
- Throttling: a default HTTP API stage throttle (prod: rate 50 rps, burst 100) and lower per-route throttles on the public routes. Per-account and per-IP limits live in the app (ADR-0012).
- Every feature writes its contract in `specs/<NNN>/contracts/openapi.yaml`. The Zod schemas in `packages/shared` mirror it.

Indicative route families (detailed per feature): `/v1/me`, `/v1/me/preferences`, `/v1/me/consents`, `/v1/me/export(s)`, `/v1/me/deletion`, `/v1/pets`, `/v1/pets/{petId}/{identification|passport|weights|records|vaccinations|treatments|courses|visits|conditions|timeline|rabies-status|documents}`, `/v1/reminders`, `/v1/occurrences/{id}/{done|snooze|skip}`, `/v1/calendar?from&to&pets&categories`, `/v1/dashboard`, `/v1/notifications`, `/v1/documents`, `/v1/uploads`, `/v1/imports`, `/v1/imports/{id}/{files|submit|review|confirm|discard}`, `/v1/travel-plans`, `/v1/travel-checks` (quick check), `/v1/contacts`, `/v1/pets/{id}/summaries`, `/v1/feedback`, `/v1/public/{rules|legal|countries}`, `/v1/admin/{users|roles|audit|ai-config|rules|metrics|feedback}`.

**Amendment (2026-12-28, spec 008, routes).** New routes, all JWT plus session guard (`/v1/admin/*` also the staff guard, 404 to non-staff, to staff without the route's role and to staff without MFA):
- `GET /v1/me/import-allowance` (`api-imports`, user, `Cache-Control: no-store`).
- `POST /v1/feedback` (`api-feedback`, any signed-in user, `Idempotency-Key`).
- `GET /v1/admin/ai-config` and `PUT /v1/admin/ai-config` (`api-admin`, admin only, `ETag` and `If-Match`).
- `GET /v1/admin/feedback` and `GET /v1/admin/feedback/{userId}/{feedbackId}` (`api-feedback`, support and admin; rules-editor sees `rule_error` only).
- `GET /v1/admin/feedback/{userId}/{feedbackId}/page` (support only) and `POST /v1/admin/feedback/{userId}/{feedbackId}/resolve` (support and admin, `If-Match`).
- Changed without a new path: `POST /v1/imports`, `POST /v1/imports/{importId}/submit` and `POST /v1/imports/{importId}/retry` (configured quota and limits, pause check, pins; additive 409 and 400 details).

**As built (2026-12-28, spec 008, T042).**
- `api-feedback`: 512 MB, 10 s, 30-day log group, no reserved concurrency, 5 routes on the JWT authorizer. The four `/v1/admin/feedback*` routes check the role in code.
- `api-admin`: 14 routes (the 12 from 002 plus the 2 `ai-config` routes).
- Env names: `AI_DEFAULTS` and `AI_ALLOWED_MODELS` on `api-imports`, `import-worker` and `api-admin`. `APP_ENV` is set by `AppFunction` on every function. `api-feedback` sets none of the AI variables.
- Dev timings (API access log, fake extractor, medians; `docs/quality/008-ai-governance-feedback/dev-verification.md`): `POST /v1/feedback` 205 ms (cold start 1.4 s), inbox 338 ms, detail 69 ms, page 226 ms, resolve about 80 ms.

---

## 8. Data architecture

### 8.1 Table strategy (ADR-0002)

| Table | Purpose | Keys (high level, detailed by dynamodb-data-modeler) | Capacity |
|---|---|---|---|
| `truffe-pet-health-<env>-main` | every application entity (single-table, access-pattern driven) | `PK`, `SK`, GSI1 to GSI4 (indicative), TTL attribute `expiresAt`, Streams `NEW_AND_OLD_IMAGES` | dev: **fixed** provisioned capacity (no auto scaling, classic `Table` construct), account total at or below 25 RCU/WCU (ADR-0002 note); prod: **on-demand** (spiky import and sweep traffic, about $1-4/month at month-12 volume) |
| `truffe-pet-health-<env>-audit` | immutable audit log (FR-194, NFR-014) | `PK = AUDIT#<yyyy-mm-dd>#<shard>`, `SK = <ts>#<id>`, GSIs by actor and by target, TTL 1 year | dev: provisioned 1/1; prod: on-demand |

Why a separate audit table: IAM can grant the app roles only `PutItem` (with `attribute_not_exists`) and `Query` on it, never `UpdateItem` or `DeleteItem`, which proves immutability (FR-194). Its retention and TTL also differ from the main table. Everything else goes in the main table, with **pet-scoped partitions** (`PK = PET#<petId>`) for pet data. Read-only sharing in v1.1 then needs no re-keying: grants are items in the pet partition, and the authorisation check stays at one pet-item read.

Prod: PITR on with **35-day** recovery (RPO about 5 min, NFR-007; deleted data leaves backups within 35 days, FR-024, NFR-020), deletion protection, `RemovalPolicy.RETAIN`. Dev: PITR off, `DESTROY`.

### 8.2 Access patterns (input for dynamodb-data-modeler)

IDs are used in the specs. "Hot" marks the paths that NFR-001 budgets cover. No `Scan` is allowed on a request path.

| AP | Access pattern | Feature / FR | Notes |
|---|---|---|---|
| AP-01 | Get user account + preferences + status + `tokensValidAfter` by `sub` | all (middleware) | hot, cached 30 s |
| AP-02 | Find user by exact email for support search | FR-191 | Cognito `AdminGetUser(email)` (002 plan D9), not a GSI. Exact match only, no prefix search, no `ListUsers` |
| AP-03 | List consent records of a user; get the latest version per document type | FR-003, FR-029, FR-031, FR-124 | |
| AP-04 | Get the current legal document version per type and language, from the repository manifest (ADR-0018; no DynamoDB item, no version list in the table) | FR-028, FR-029 | public, cacheable |
| AP-05 | Increment and read rate-limit / lockout counters per key and window | FR-004, FR-008, FR-022, NFR-011 | TTL |
| AP-06 | List users whose last sign-in falls in month M (inactivity purge) | FR-215 | GSI, sparse, bucketed by month |
| AP-07 | List the active pets of an owner (dashboard, pickers), count active pets | FR-042, FR-057 | hot |
| AP-08 | Get pet by id (with `ownerId` for authorisation) | all pet routes | hot |
| AP-09 | Find the owner's pets by identification number (duplicate warning, import matching) | FR-052, FR-142 | GSI `OWNER#<sub>#CHIP#<n>` |
| AP-10 | List weight entries of a pet by date range | FR-059, FR-060 | |
| AP-11 | List all health records of a pet by date (timeline), filter by category and date range | FR-080 | text search filtered in memory (at most a few hundred items per pet) |
| AP-12 | List the records of a pet by category (for example all rabies vaccinations in date order) | FR-063, FR-066, FR-152 | hot for rabies status |
| AP-13 | Get / update / delete a record with an optimistic version | FR-082, FR-213 | |
| AP-14 | Find a possible duplicate record (pet + category + date, then product/batch) | FR-141 | key on pet + category + date |
| AP-15 | List medication courses of a pet and their dose occurrences in a range | FR-070, FR-071 | |
| AP-16 | List the reminders (series) of a pet / of a user | FR-090, FR-099 | |
| AP-17 | Calendar: all items of a user (selected pets) in [from, to] | FR-083, FR-084 | hot. Materialised occurrences plus series expanded on read |
| AP-18 | Dashboard: overdue, due-today and next-30-day items of a user across pets | FR-043, FR-044 | hot. GSI by user and due date |
| AP-19 | Get an occurrence and transition its state conditionally (done, skip, snooze), creating the next occurrence in a transaction | FR-093 to FR-095, NFR-034 | idempotent |
| AP-20 | Notification sweep: list pending notification entries whose send slot is at or before T (UTC, 5-min slots), sharded | FR-101, FR-102, FR-107, NFR-006 | GSI `SLOT#<yyyy-mm-ddTHH:MM>#<shard>` |
| AP-21 | List a user's pending notification entries (re-materialise when the time zone, send time or preferences change; cancel on pet archive or account deletion) | FR-017, FR-024, FR-099 | |
| AP-22 | Weekly digest: users with the digest enabled, by Monday send slot | FR-104 | entries of type `DIGEST` in the AP-20 index |
| AP-23 | Notification centre: list a user's notifications newest first; unread counter | FR-100 | TTL 13 months |
| AP-24 | Email suppression state per user / address | FR-105 | |
| AP-25 | List documents of a user, of a pet; get document; usage bytes per user | FR-114 to FR-120 | atomic usage counter |
| AP-26 | Document-record links in both directions | FR-117, FR-118 | adjacency items |
| AP-27 | Get import with its files and per-file status; list a user's imports (pending review first, with expiry dates) | FR-126, FR-047, FR-134 | |
| AP-28 | List the proposals of an import, grouped by pet group and record type; update decision state | FR-136 to FR-144 | review progress saved (FR-144) |
| AP-29 | Quota usage for a user for month M; global AI spend for month M | FR-148, FR-149 | atomic counters |
| AP-30 | Expire unconfirmed imports older than 30 days | FR-134 | TTL on the import plus S3 lifecycle on `uploads/` |
| AP-31 | Get the AI configuration (allowed Bedrock models, active model id, limits, spend cap) and its change history | FR-196 to FR-198 | cached 60 s |
| AP-32 | List vet contacts of a user; find a contact by normalised clinic name | FR-174, FR-176 | |
| AP-33 | List travel plans of a user (upcoming / past by entry date); get a plan with its latest results | FR-164 | |
| AP-34 | List the upcoming travel plans that include pet P (re-evaluation on data change) | FR-164 | GSI |
| AP-35 | List all upcoming travel plans (re-evaluation on rules publication) | FR-204 | GSI by entry month, fan-out by a self-invoking Lambda chain (010 CL-18, no SQS) |
| AP-36 | Get the rules version effective at date D for pack P; list versions; get a draft | FR-169, FR-200, FR-202 | cached, immutable once published |
| AP-37 | List reference test cases; store the run results per draft | FR-201 | |
| AP-38 | Rules last-verified state per rule (staleness check) | FR-170, FR-203, FR-205 | |
| AP-39 | Export jobs of a user (last request time, status) | FR-020 to FR-022 | TTL 7 days |
| AP-40 | Summary PDF jobs of a user | FR-177 to FR-180 | TTL 1 day |
| AP-41 | Deletion evidence by pseudonymised id | FR-027 | TTL 3 years, survives purge |
| AP-42 | Feedback reports by status (support inbox), by user | FR-211, FR-212 | TTL 12 months after resolution |
| AP-43 | Monthly metric aggregates by month and metric | FR-206 | counters, no PII |
| AP-44 | Audit entries by day (newest first), by actor, by target, by action | FR-194 | audit table |
| AP-45 | Purge: enumerate every item of a user (user partition plus each pet partition) | FR-024, FR-055 | Query only |
| AP-46 | Idempotency records | NFR-034 | TTL 24 h |
| AP-47 | (v1.1) Grants by pet and by viewer; ICS feed token lookup; push devices by user | F-037, F-023, F-022 | reserved |

**Amendment (2026-12-25, spec 005, task T009).**
- **FR-077 (appointment follow-up) does not use a GSI2 `APPT#<date>` bucket.** No such item is written. The question "did it take place?" is driven by the appointment series' pending occurrence with a past due date, which the dashboard and the calendar read through GSI1 `AGD#P#` (spec 005 plan D8, data-model v1.8). `gsi2.appointmentDue` stays in the key definitions, marked unused.
- AP-11, AP-12, AP-13, AP-15 and AP-18 are refined by spec 005 (data-model §3, AP-49 to AP-52 added there). No new access pattern changes the table key design.
- The GSI2 job buckets list in the data model loses `APPT#<date>`.

### 8.3 Files (S3)

| Bucket | Prefixes | Encryption | Lifecycle |
|---|---|---|---|
| `truffe-pet-health-<env>-documents-<acct>` | `uploads/<sub>/<importId>/<fileId>` (import staging), `uploads/<sub>/photos/<petId>/<photoId>` (pet photo staging, 003), `vault/<sub>/<docId>/original`, `vault/<sub>/<docId>/pages/<n>.webp` (renditions and thumbnails), `photos/<sub>/<petId>/<photoId>/source.webp`, `photos/<sub>/<petId>/<photoId>/display-<rev>.webp` (640×640), `photos/<sub>/<petId>/<photoId>/thumb-<rev>.webp` (192×192) (pet photos, 003) | SSE-KMS with the env's `user-content` CMK, S3 Bucket Key on | `uploads/`: expire after 31 days (FR-134). `vault/` originals: Standard, then Standard-IA after 30 days (NFR-035). Versioning on, noncurrent versions expire after 30 days (accidental-delete safety net, erasure within 35 days). Abort incomplete multipart uploads after 1 day |
| `truffe-pet-health-<env>-exports-<acct>` | `exports/<sub>/<exportId>.zip`, `summaries/<sub>/<jobId>.pdf` | same CMK | `exports/`: 7 days (FR-021). `summaries/`: 1 day. No versioning |
| `truffe-pet-health-<env>-web-<acct>` | SPA assets | SSE-S3 | versioning off. Hashed assets are immutable |
| `truffe-pet-health-<env>-av-definitions-<acct>` | `db/*.cvd`, `db/*.cld`, `manifest.json` (ClamAV databases, no user data) | SSE-S3 | versioning off. Written only by the updater role, read only by the scanner role |
| `truffe-pet-health-<env>-logs-<acct>` (prod only, optional) | CloudFront and S3 access logs | SSE-S3 | 30 days |

All buckets: Block Public Access, `enforceSSL`, `BucketOwnerEnforced`. CORS on the documents bucket allows only the app origins with `POST`/`GET`. The documents bucket policy also carries the scan gate (section 9).

**Amendment (2026-12-26, spec 006, task T008, D3 and D24).** The documents bucket rows above change as follows:
- **Document staging**: `uploads/<sub>/docs/<docId>`. The browser uploads here with an exact-size presigned POST (D5). The processor deletes this object once the vault copy is written.
- **Document vault**: `vault/<sub>/<docId>/original` (the sanitised file; for PDFs, the file as uploaded), `vault/<sub>/<docId>/pages/<n>.webp` (page renditions, D4) and `vault/<sub>/<docId>/thumb.webp` (256 px thumbnail). The vault branch of `doc-processor` is the only writer (D3).
- **Import staging (007)**: `uploads/<sub>/imports/<importId>/<fileId>`, not `uploads/<sub>/<importId>/<fileId>` as the first row of the table reads (D24). The three staging families `uploads/*/docs/*`, `uploads/*/photos/*` and `uploads/*/imports/*` are disjoint, so each `ScanCompleted` rule matches exactly one of them.

---

**Amendment (2026-12-26, spec 007, plan).** New key family on the documents bucket: **`imports/<sub>/<importId>/<fileId>/{original, pages/<n>.webp}`** (written only by `doc-processor` from clean, sanitised sources with `scan-status=clean`; not in the scanner notification filter; lifecycle rule `imports-expire`: 30 days, noncurrent 1 day, abort multipart 1 day). Staging stays `uploads/<sub>/imports/<importId>/<fileId>` (006 D24), deleted at preparation. The account purge prefix list gains `imports/<sub>/`.

## 9. Document vault security (F-025, NFR-009, NFR-012, NFR-021)

1. **Upload**: `POST /v1/uploads` takes the file manifest (name, declared type, size). The server checks the count (≤ 10), the size (≤ 10 MB each), the remaining storage quota (FR-120, reserved atomically) and the declared MIME allow-list. It returns an **S3 presigned POST** per file with `content-length-range` 1..10,485,760, an exact key, `Content-Type` pinned and a 10-minute expiry. Keys are generated by the server (`<prefix>/<sub>/<uuid>`), so a user can never write outside their own prefix.
2. **Malware scan** (ADR-0009, ClamAV container-image Lambda, built in slice 000):
   - **Trigger**: S3 `ObjectCreated:*` notifications for the `uploads/` and `vault/` prefixes → SQS `truffe-pet-health-<env>-av-scan` (DLQ after 3 receives) → `truffe-pet-health-<env>-av-scanner` (batch size 1, max concurrency dev 2 / prod 5). Objects that the platform writes itself from clean sources (`vault/*/pages/*` renditions, `photos/*`) are written by `doc-processor` with `scan-status=clean` already set, and the scanner skips objects that already carry a `scan-status` tag.
   - **Engine**: `DockerImageFunction` built from `services/av-scanner/Dockerfile` on the official multi-arch `clamav/clamav-debian:<pinned>` image + Node.js 22 + the Lambda Runtime Interface Client, **arm64** (the image publishes `linux/arm64`; fallback `x86_64` is a one-line change if the arm64 build proves unreliable). On the first invocation the handler starts `clamd` on a local socket in `/tmp` and keeps it warm; each object is streamed from S3 to `clamd` (`INSTREAM`).
   - **Signatures**: `av-definitions-updater` (same image) runs `freshclam` **every 6 hours** (EventBridge Scheduler) against the definitions kept in the private bucket `truffe-pet-health-<env>-av-definitions-<acct>`, uploads the changed `.cvd/.cld` files and a `manifest.json`. The scanner downloads them at cold start and re-checks the manifest every 30 minutes when warm. Chosen over "definitions baked into the image, rebuilt weekly by CI" because it keeps signatures at most about 6 hours old with no deploy and no CI dependency; the image is rebuilt only for ClamAV/OS patches (Dependabot on the base image tag + a monthly CI rebuild).
   - **Sizing vs the 10 MB file limit**: memory 3,008 MB (`clamd` with the full database ≈ 1.2-1.6 GB RSS), ephemeral storage 2,048 MB (databases ≈ 350 MB + extraction temp + the object), timeout 120 s (cold ≈ 20-40 s, warm 10 MB scan ≈ 1-3 s), SQS visibility timeout 720 s. ClamAV limits `MaxFileSize 25M`, `MaxScanSize 100M` (above the 10 MB product limit), `AlertEncrypted` and `AlertExceedsMax` on.
   - **Result**: object tags `scan-status=clean|infected|error`, `scan-engine`, `scan-db`, then an EventBridge event `source=truffe.av`, `detail-type=ScanCompleted` `{ bucket, key, status, signature?, scannedAt }`. Consumers: the pets photo pipeline (003), the documents `scan-result` handler (006: moves the document to `processing` when clean, or `rejected`; deletes infected objects; notifies the user), and the import pipeline `Prepare` step, which reads the tag (section 10). `error` is never served; the user is asked to retry.
   - **Gate**: the documents bucket policy **denies `s3:GetObject` on `uploads/*` and `vault/*` unless `s3:ExistingObjectTag/scan-status` is `clean`, for every principal except the scanner role** (presigned GETs are signed by app roles, so they are covered too). `doc-processor` and `import-prepare` are intentionally not exempt: they only act on clean objects. The policy also **denies `s3:PutObjectTagging`, `s3:DeleteObjectTagging` and tagged `s3:PutObject` (`s3:RequestObjectTagKeys`) to every principal except the scanner and `doc-processor` roles**, so a `clean` tag cannot be forged; presigned POST policies never allow a `tagging` field.
   - **Alarms** (NFR-029): scanner errors > 0 / 15 min, `av-scan` DLQ depth > 0, oldest message age > 10 min, `DefinitionsAgeHours` > 48 (missing data = breaching), two consecutive updater failures, infected-file count (informational).
3. **Content validation** (`doc-processor`, FR-119): magic-byte detection (`file-type`), so a `.docx` renamed `.pdf` is rejected. PDF parse, page count ≤ 20 for the vault (the import counts pages against its 30-page limit), and rejection of encrypted, password-protected or corrupted PDFs (updated after dev run, 2026-12-26, 006 R-17: an encrypted PDF is already flagged by ClamAV, `Heuristics.Encrypted.PDF`, and the vault branch maps that verdict to `password_protected`; the pdf.js check remains as defence in depth). Image decode (HEIC through `heic-decode`/libheif-js, then `sharp`). Rejection of empty files.
4. **Sanitising**: images are re-encoded without metadata (GPS and EXIF stripped, orientation applied), which satisfies FR-056 and FR-119. The sanitised file replaces the original. For PDFs, the original is kept, and the renditions (WebP pages for the viewer and the AI) carry no metadata.
5. **Access**: downloads only through `GET /v1/documents/{id}/download`, after the ownership check, as a presigned GET valid **5 minutes** with `response-content-disposition` (FR-121). No public URL and no CloudFront path for user content.
6. **KMS** (ADR-0013): one customer-managed key per env for user content. The key policy grants `Decrypt` only to the roles that need it: documents, imports, reports, the export worker, the purge tasks, `doc-processor`, and the ClamAV scanner role, all of the same env (ADR-0016). Maintainer read-only and operator roles do not get it, so console access to the bucket does not reveal documents (staff "Never" rule).
7. **Retention**: unconfirmed import uploads expire after 30 days (FR-134). Vault documents are deleted with their pet (FR-055, when linked only to that pet), on user request (FR-118), or by the account purge (FR-024).
8. **Pet photos as built (003, FR-056, NFR-012, NFR-021)**: the browser sends the photo to `uploads/<sub>/photos/<petId>/<photoId>` with a presigned POST. The `ScanCompleted` rule matches only the key wildcard `uploads/*/photos/*` on the env's documents bucket, and `doc-processor` rejects any other key. Its handler re-checks the owner from the key against the pet item, then writes the renditions into `photos/<sub>/<petId>/<photoId>/` with `scan-status=clean` already set (so the scanner skips them): `source.webp` (metadata stripped, NFR-021), `display-<rev>.webp` (640×640) and `thumb-<rev>.webp` (192×192). The crop is either sent by the client as `{ left, top, size }` fractions or centred by the processor. A crop change increments `photoRev` and deletes the previous revision's renditions. The staging object is deleted after processing, or expires after 31 days. Photo URLs are presigned GETs valid 15 minutes, with the signing time rounded to the quarter hour (D11). The photo prefixes are deleted with the pet by the `pet-purge` `s3` unit.

**Amendment (2026-12-26, spec 006, task T008, D3 to D7).** The vault flow above is built as follows. Where it differs from the text above, this note applies:
- **Upload (items 1 and 8)**: the presigned POST is exact-size (D5). `content-length-range` is pinned to the declared size (not 1 to 10,485,760 bytes), `Content-Type` is pinned, the key is exact and no tag or ACL field is allowed. Expiry is 10 minutes. Uploads are requested with `POST /v1/documents/uploads` (route throttle rate 2, burst 5).
- **Quota (item 1)**: the remaining quota is checked at the request for a fast refusal (`LIMIT_REACHED`). It is **committed at availability**, not reserved (D6). The availability transaction adds `storageBytesUsed` atomically with the condition `≤ quota − size`. An abandoned upload holds no quota.
- **Statuses**: `pending_upload` → `processing` → `available`, or `rejected` with a `reason`; `deleting` is used by the resumable delete. `processing_failed` is derived for display when a `processing` item is older than 15 minutes; it is never stored (D7). Pending and processing items carry a 1-day TTL, rejected items a 7-day TTL.
- **Scan and processing (item 2)**: the rule `scan-completed-documents` sends `ScanCompleted` to `doc-processor` (vault branch, D2). Infected or errored files are rejected and their staging object is deleted. The scan gate's doc-processor exemption is widened from `photos/*` to `photos/*` **and** `vault/*` (D3). It stays clean-tag only, with no tag delete. No other app role may write under `vault/`.
- **Validation and renditions (items 3 and 4, D4)**: `pdfjs-dist` (legacy build, `isEvalSupported: false`, no scripting) and `@napi-rs/canvas` render each PDF page at a maximum edge of 1,600 px, and `sharp` writes WebP at quality 80. Images are re-encoded without metadata at 2,048 px, and the thumbnail is 256 px. The browser never parses user-content PDFs.
- **Addresses (item 5)**: the view and download GET expires after **5 minutes** with `ResponseContentDisposition` and `ResponseContentType`. Thumbnail URLs expire after 15 minutes, signed on a quarter-hour boundary so the browser cache stays stable.

---

**Amendment (2026-12-26, spec 007, plan).** `DOC_PROCESSOR_WRITE_PREFIXES` = `photos/`, `vault/`, `imports/`. The clean-only read gate on `uploads/*` and `vault/*` and the tag-forgery guard are unchanged. Files reach the AI only after a clean `ScanCompleted` verdict and the 006 validation and sanitising (NFR-012).

## 10. AI import pipeline (F-026 to F-029, F-042, NFR-003, NFR-012, NFR-016, NFR-017, NFR-026, NFR-027)

### 10.1 Flow

```mermaid
sequenceDiagram
  autonumber
  participant W as Web app
  participant A as api-imports
  participant S3 as S3 documents
  participant AV as ClamAV scanner
  participant SF as Step Functions import-pipeline
  participant X as extract-page Lambda
  participant P as Bedrock (eu. inference profile)
  participant D as DynamoDB main
  W->>A: POST /v1/imports {targetPet|newPet, files[] manifest, vaultDocIds[]}
  A->>D: check DISC-2 ack (FR-124/199), quota (FR-148), spend cap (FR-149), limits
  A->>D: put IMPORT (status=draft, expiresAt=+30d) + FILE items
  A-->>W: importId + presigned POST per file
  W->>S3: upload files (uploads/<sub>/<importId>/<fileId>)
  S3->>AV: ObjectCreated → SQS av-scan → scan, tag scan-status (async)
  W->>A: POST /v1/imports/{id}/submit (Idempotency-Key)
  A->>D: reserve quota (conditional ADD), status=queued, pin processor + activeModelId + configVersion (FR-196/198)
  A->>SF: StartExecution(name=importId)  // duplicate submit rejected by SFN
  SF->>X: Prepare: wait for scan-status=clean, validate, split PDF pages, render page images
  loop Map over pages (MaxConcurrency 5), Retry x3 with backoff (FR-133)
    SF->>X: ExtractPage(pageRef, modelId)
    X->>P: Converse, one call per page, forced tool = extraction schema
    P-->>X: {docType, section, fields[{value, confidence, bbox}]}
    X->>D: put PAGE_RESULT (idempotent key importId#page), add token cost to AI spend
  end
  SF->>X: Aggregate: group by pet, normalise dates (FR-135), duplicate/pet/vet matching (FR-141, FR-142, FR-176)
  X->>D: put PROPOSAL items (status=proposed), status=ready_for_review | partially_completed | failed
  SF->>X: Finalize: commit or release quota, in-app notification + email (FR-126)
  W->>A: GET /v1/imports/{id} (poll: 3 s, then 10 s backoff)
  W->>A: PATCH /v1/imports/{id}/review (decisions, acks; autosave FR-144)
  W->>A: POST /v1/imports/{id}/confirm {DISC-3 ticked} (Idempotency-Key)
  A->>D: TransactWrite records (deterministic ids from the proposal ids, FR-214), links, origin=ai-import
  A-->>W: reminder proposals derived from confirmed data only (FR-146/147)
```

### 10.2 Design decisions

- **Orchestration: Step Functions Standard** (ADR-0003). Multi-step flow, per-page fan-out and fan-in, declarative retry with backoff (FR-133: 3 retries), catch into a `failed` state that releases the quota, a 10-minute total timeout, and exactly-once start through the execution name `importId`. Express workflows were rejected because of their 5-minute hard limit, which the NFR-003 p95 for 30 pages leaves no margin under. Each Lambda task stays far below 15 minutes: `extract-page` has a 90 s timeout and handles one page per call (typically 3-15 s); `prepare` has 120 s for up to 10 files and 30 pages.
- **Wait for the malware scan**: `prepare` reads the `scan-status` tag through a Wait (5 s) and Choice loop, up to **3 minutes** (covers a scanner cold start of about 40 s plus queueing). `infected` or `error` marks the file failed (`MALWARE_DETECTED` / `SCAN_FAILED`); a file still unscanned after 3 minutes is marked `SCAN_TIMEOUT` and goes through the retry path.
- **PDF and image handling**: all inputs are normalised to **one image per page** (PDF pages rendered at about 150-200 DPI with `pdfjs-dist` + `@napi-rs/canvas`, HEIC decoded, all re-encoded as JPEG/WebP). The longest edge is capped at 1,568 px and the size at 3.75 MB. That satisfies the Bedrock Converse image limits (≤ 3.75 MB, ≤ 8,000 px per side) with margin for every candidate model. One page per model call keeps the bounding boxes page-relative (FR-130), bounds the tokens per call, makes retries granular (partial completion, FR-126) and makes Bedrock models interchangeable (NFR-027). Page renditions are stored and reused for the review screen.
- **Structured output and safety** (NFR-016): `Converse` with a single forced tool (`toolChoice: { tool }`) whose input schema is the extraction JSON schema. The output is validated again with Zod. Unknown fields are dropped, and free-text values have length caps and a character allow-list. The system prompt is fixed, treats all document content as data, defines the owner-section exclusion (FR-129) and "leave empty if not visible" (FR-131), and grants no tools other than the schema. AI output is only ever shown as proposals in typed fields, never as prose advice.
- **Owner data exclusion** (FR-129): the schema has no field for owner data, and the prompt tells the model to skip the owner section. The aggregator also drops any value whose page was classified as the owner section. NFR-026 measures the result (0 extractions).
- **Model selection, not provider selection** (ADR-0004): one `BedrockExtractor` behind a thin `PageExtractor` interface (`extractPage(input, { modelId, timeoutMs, correlationId }) → { extraction, usage }`), used for unit-test fakes and fixture-based contract tests. No provider registry, no other AI vendor, no external credentials. The processor (constant `amazon-bedrock`, EU) and the model are **recorded and pinned on the import at submit time** (`processor`, `modelId`, `configVersion`), so a config change never affects a running import (FR-196, FR-198).
- **Model IDs pinned in config** (FR-197): the runtime config item `CONFIG#ai` (DynamoDB, versioned, audited) holds `allowedModels[]` (`modelId` = exact `eu.` inference-profile id, label, per-token prices, benchmark id and pass date), `activeModelId`, the reserved `escalationModelId` (off), the file/page limits and the monthly spend cap. The admin picks the active model in the back office (008); only models with a recorded NFR-026 pass can be activated. Deploy-time seeds live in `infra/config/<env>.ts` (`ai.allowedModels`, `ai.defaultModelId`). Aliases and non-`eu.` ids are refused by the validator and by IAM.
- **No AI secrets**: Bedrock is called with the Lambda role (SigV4). Nothing AI-related is stored in Secrets Manager (NFR-013).
- **Throughput**: reserved concurrency on `extract-page` (dev 2, prod 10) plus Map `MaxConcurrency` 5 protect the Bedrock quotas (tokens and requests per minute), which dev and prod **share** because they run in the same account (ADR-0016). Throttling exceptions are retried by Step Functions with jitter. For the peak of 50 concurrent imports (NFR-008), the import queue grows and the throughput is about 10 pages in flight × ~6 s ≈ 100 pages per minute. Request a Bedrock quota increase before launch if the benchmark model's default quota is lower.
- **Quota and spend cap** (F-029): the user quota is **reserved** at submit (conditional `ADD` under the limit), **committed** at ready, and **released** on failure (FR-133). The global AI spend is a monthly counter incremented with the cost computed from the token usage that Bedrock returns. The submit route refuses new imports when spend ≥ cap, and in-progress imports finish (FR-149). The cost uses the per-token prices of the pinned model from `allowedModels`. A custom metric drives the 80% alarm (NFR-029).
- **Status**: the client **polls** `GET /v1/imports/{id}` (3 s for the first minute, then 10 s) while the review screen is open, and the user also gets an in-app notification plus an email. WebSockets and AppSync were rejected: polling costs about $0.06/month at month-12 volume and works unchanged in a native app.
- **Idempotency**: SFN execution name = `importId`; page results keyed `importId#page`; proposal ids are deterministic; records created at confirm use ids derived from the proposal id with `attribute_not_exists`, so a double confirm creates each record once (FR-214).
- **Retention**: unconfirmed imports and their files are deleted after 30 days (TTL plus lifecycle, FR-134). Proposals are deleted 30 days after confirmation, with the decisions aggregated into metrics first (field edit rate, G3).

---

**Amendment (2026-12-26, spec 007, plan, ADR-0019).** The flow of §10.1 and the orchestration decisions of §10.2 are replaced by an **event-driven asynchronous Lambda chain** (no Step Functions, no SQS poller, no reserved concurrency; account Lambda concurrency limit 10):
1. `POST /v1/imports` → `draft` + presigned POSTs; `POST /submit` → `queued`, monthly counter reserved, processor/model/config pinned.
2. Scanner `ScanCompleted` → rule `scan-completed-imports` → `doc-processor` imports branch (validate, sanitise, pages at 1,568 px under `imports/`, `filesPending - 1`).
3. The write that sees `queued` and `filesPending = 0` invokes `import-worker` (`Event`). The worker claims the import (lease), extracts pages **in process** (3 concurrent Bedrock calls, 3 retries with backoff and jitter, `PAGE#` checkpoints, bounded self-continuation), aggregates, writes proposals, finalises (status, quota commit or release, `AISPEND`, in-app notification, email when a sender exists).
4. Asynchronous targets, as built (T046): `import-worker` has `retryAttempts` 2, `maxEventAge` 6 h and on-failure → `imports-failed` (SQS, no consumer). `doc-processor` keeps its single function-level on-failure destination `pets-failed` (R-22), for both the rule invocation and the confirm-time originals invoke. The rule `scan-completed-imports` targets `doc-processor` with `retryAttempts` 2, `maxEventAge` 1 h and DLQ `imports-failed`. Stale imports (20 min without progress) are shown failed and can be retried.
5. The extractor is the `PageExtractor` interface: `BedrockExtractor` (Converse, forced tool, `temperature 0`, `eu.` profile only) or `FakePageExtractor` (deterministic, default for unit, e2e, CI and dev). Dev uses Bedrock only inside an owner-opened window (SSM `/truffe-pet-health/dev/imports/extractor-mode`), and the engineering spend guard `ai.spendGuardMicroUsd` (owner decision 2026-12-26, CD-3) is USD 0.25/month on dev and USD 10/month on prod: the worker fails a page `ai_unavailable` above it (the FR-149 cap enforcement and alarm are 008). The `CONFIG#ai` item of §10.2 is not read in 007: the allowed models and the active model are deploy config (`ai.allowedModels`, `ai.defaultModelId`) until 008 adds the admin selection. Reserved concurrency on `extract-page` (dev 2, prod 10) is dropped.

**As-built check (2026-12-27, spec 007, T046).** Names and sizes as in `infra/lib/constructs/imports.ts` and `infra/config/{shared,dev,prod}.ts`: `api-imports` 1,024 MB / 15 s; `import-worker` 512 MB (`config.imports.workerMemoryMb`, dev and prod) / 900 s, asynchronous invoke only. Continuation threshold 270 s (`CONTINUATION_THRESHOLD_MS`; worst page 255 s), Bedrock SDK `maxAttempts: 1` (R-30). Bedrock foundation-model ARNs are generated from `ai.eeaRegions` (R-29): eu-west-1, eu-west-3, eu-central-1, eu-north-1, eu-south-1, eu-south-2. Measured in 007: dev with the fake extractor, 3.2 to 9.5 s end to end per import (`docs/quality/007-ai-import-review/dev-verification.md`, final verdict PASSED WITH FOLLOW-UPS); real Nova Lite run, 11 pages in 18.6 s, 90,244 input and 3,964 output tokens, USD 0.0073 (`bedrock-run.md`); 0 Lambda throttles and 0 Step Functions executions from 007 in the dev window.

**Amendment (2026-12-28, spec 008, CL-05, CL-10, CL-14).** Four rules of §10.2 are made precise:
- **Approval is deploy config, not a runtime control.** A model is approved when its entry in `ai.allowedModels` (deploy config, `eu.` profile, IAM-allowed) carries a `benchmark` record `{ reportRef, passedOn, synthetic? }`. Adding it is a reviewed repository change plus a deploy; the same change regenerates the IAM statements. `synthetic: true` is accepted in dev only and refused by the prod validator. The back office has no approve control. The allowed-model list, prices and benchmark records are therefore **not** stored in `CONFIG#ai`.
- **Activation is a runtime admin action.** `CONFIG#ai/CURRENT` holds `activeModelId`, `modelSettings` (per model: `maxOutputTokens`, `temperature`, `timeoutSeconds`), `monthlyImportQuota`, `spendCapMicroUsd`, `fileLimits`, `version`, `updatedAt`, `updatedBy`. A PUT may keep the current active model even when it is not approved, but may not switch to a non-approved model (`VALIDATION_FAILED`, issue `model_not_approved`). Until `CONFIG#ai` is first saved, `ai.defaultModelId` is active without a record (labelled "Not benchmarked yet").
- **Cap versus guard.** `spendCapMicroUsd` (deploy default `ai.spendCapDefaultMicroUsd`: prod USD 10; maximum `ai.spendCapMaxMicroUsd`: prod USD 20) pauses new imports (FR-149). It is checked with strongly consistent reads at create, submit and retry. `ai.spendGuardMicroUsd` (007) stays an engineering hard stop above which a page fails `ai_unavailable`; prod raised from USD 10 to USD 25 (CD-3). The synth-time validator requires `spendCapDefault ≤ spendCapMax` and `spendGuard ≥ 1.25 × spendCapMax`, so imports in progress at the cap complete.
- **Pins.** Create pins `META.limits` (`maxFiles`, `maxPages`). Submit, and retry from `failed`, pin `processor`, `modelId`, `modelSettings` and `configVersion` (`cfg-v<n>`) from one strongly consistent read of `CONFIG#ai`, so a save racing a submit is never mixed. The worker uses only the pins. If the active model is removed from `ai.allowedModels` by a later deploy, new imports fall back to `ai.defaultModelId` and an `AiConfigActiveModelInvalid` log event is written.

**As built (2026-12-28, spec 008, T042).** Dev timings (API access log, fake extractor, `dev-verification.md`), medians: `GET /v1/me/import-allowance` 55 ms; `GET /v1/admin/ai-config` 91 ms (cold start 1.7 s); `PUT /v1/admin/ai-config` 99 ms.

## 11. Reminders, scheduling and email (F-019 to F-021, NFR-006)

### 11.1 Model

- **Reminder series** (the rule: pet, category, due date/time, recurrence, "repeat from", lead times, channels) plus **occurrences**. Only the **next pending occurrence** of a series is materialised (along with the past ones, which hold the done, skipped and cancelled history). Later occurrences are **expanded on read** for the calendar (AP-17). "This and following" edits split the series (FR-096). The month-end rule uses Luxon's clamping `plus({ months })` arithmetic (FR-091). Medication doses are occurrences of a course-series with times of day (FR-071).
- **Notification entries**: for every pending occurrence × lead time × channel, one item with `sendAtUtc` computed from the **user's local send time and IANA time zone** (Luxon, DST-safe), quantised to 5-minute slots. Due-time items (appointments, doses) use the due time for lead time 0 (FR-101). Overdue follow-ups at +1 day and +7 days are entries too (FR-098). When the time zone, send time, email preference, a pet's status or the account status changes, the handler re-materialises the user's pending entries (AP-21). There are a few dozen per user.

### 11.2 Scheduling decision (ADR-0006): periodic sweep

An EventBridge Scheduler schedule (`rate(5 minutes)`) invokes `notification-sweep`, which:
1. Reads its watermark and queries the slot index (AP-20) for every slot from the watermark to now, **capped at 24 hours back**. That is the FR-107 catch-up: anything older is skipped and stays visible in-app only.
2. Groups the entries by user and send slot, and enqueues **one message per user and slot** to SQS `email-send` (FR-102 grouping).
3. `email-sender` (SQS, batch 10, max concurrency sized to the SES send rate) re-checks the state at send time: the occurrence is not done, skipped, cancelled or snoozed, the user is active, the email is not suppressed, preferences are on. It then renders the FR/EN template with List-Unsubscribe and List-Unsubscribe-Post (FR-103), sends through SES, and marks the entries `sent` with a conditional update. The dedupe key `userId#slot` is used with `attribute_not_exists`, so an occurrence/lead time is never sent twice (NFR-006).
4. Writes the in-app notification items (FR-100) and the metrics (lag, sent, skipped). An alarm fires if lag > 15 min or if DLQ depth > 0 (NFR-029).

**Amendment (2026-12-24, spec 004, owner decision CD-1 A, ADR-0006 amendment).** Steps 2 and 3 above are replaced for spec 004:
- There is no `email-send` SQS queue and no `email-sender` consumer. `notification-sweep` calls `notifications/sender.ts` itself, one user group at a time, paced by a token bucket at `SES_SEND_RATE` (dev 1/s, prod 10/s). The run budget is 240 s (function timeout 290 s). Groups not sent in a run stay pending for the next run.
- The per-group checks, the grouped send with List-Unsubscribe headers, the in-app writes and the conditional `sent` markers (dedupe key `userId#slot`) are unchanged.
- A failed group stays pending and is retried by the next run, at most 3 attempts within 24 h.
- The alarm for failed or late sending is the CD-2 A alarm on the `Errors` metric of `notification-sweep` (Sum ≥ 1 over 3 × 5 min, missing data counts as breaching). The `notifications-failed` SQS queue has no consumer.
- Why: an SQS event source mapping would long-poll all month and bill about 0.5-0.7 M `ReceiveMessage` requests, while the in-process sender costs about USD 0 and gives exact SES pacing. At the month-12 peak (about 1,000 emails at 09:00) the send takes about 100 s at 10/s, within the 15-minute NFR-006 target.

Why not one EventBridge Scheduler schedule per reminder:
- Changing the time zone or send time would require rewriting every schedule of the user.
- The FR-102 grouping needs a per-user batching step anyway.
- Snooze, skip, done and cancel would each need schedule API calls (at month 12, about 60,000 schedule mutations a month and up to about 1M live schedules at 10x, against the 1M-per-account default quota).
- The FR-107 24-hour catch-up and the "send nothing for deleted accounts" rule are simpler as one query.

The sweep costs about 8,640 invocations and about 9,000 small queries a month (≈ $0). Its delivery lag is at most 5 minutes plus send time, within the 15-minute NFR-006 target. The slot index partition is sharded (`#0..#3`) so that a 09:00 Paris peak at 10x scale (about 10,000 entries) stays well within partition limits.

**Weekly digest** (FR-104): a `DIGEST` entry per opted-in user at their Monday send slot. The sender computes the content at send time and sends nothing when there is nothing to report.

**Other schedules** (EventBridge Scheduler, cron in `Europe/Paris`): daily 03:00 `import-expiry` (safety net next to the TTL), `inactivity-job` (FR-215), `rules-staleness-job` (FR-205, FR-170 flags), `appointment-followup` (FR-077 prompts; superseded by 005, not created: see §8.2), `metrics-rollup-job` (FR-206), and a nightly `restore-drill-check`. Monthly: AI spend counter rollover (the counters are keyed by month, so the new month starts at 0 automatically).

### 11.3 Email (SES)

- Domain identity per env (prod `<domain>`, dev `dev.<domain>`, ADR-0014), created by CDK in the Route 53 zone: Easy DKIM (2048-bit, CNAMEs written by CDK), a custom MAIL FROM `bounce.<mail domain>` (MX + SPF TXT written by CDK) for SPF alignment, and a DMARC record `_dmarc.<mail domain>` with `p=quarantine`, then `p=reject` after 4 clean weeks (NFR-030). Configuration set `truffe-pet-health-<env>-default` with event destinations (bounce, complaint, delivery, reject) → EventBridge → `ses-events` Lambda. That Lambda sets the user's `emailDeliveryStatus=suppressed` and raises the banner flag (FR-105), and updates the metrics (G8, NFR-029). The account-level suppression list is on.
- Transactional emails (FR-106) use a separate template category and ignore the reminder preferences, but they still respect hard suppression. Support clears a suppression on request (FR-192).
- **Manual steps** (runbook, slices 000 and 004): provide `domain.name` and `domain.hostedZoneId` in `infra/config/shared.ts`; **request SES production access** once for the account in eu-west-1 (the sandbox limits sending to verified addresses, 1 email per second, 200 per day); set up a DMARC report mailbox. Because the account is shared, production access also applies to dev, so dev's `email-sender` enforces a recipient allow-list (`emailAllowList`) to protect the shared sender reputation (ADR-0016).
- **Without a domain** (fallback): an SES email-address identity (`fallbackFromEmail`, verified by a click) in sandbox mode for app emails, and Cognito's default sender for auth emails.
- Throughput: prod production quota (typically 14/s or more) against the month-12 peak of about 1,000 emails at 09:00, which takes about 1-2 minutes.

### 11.4 Time zones

The user's IANA time zone is stored on the profile (default from the device, fallback `Europe/Paris`, FR-016). All instants are stored in UTC, and local dates are stored as `YYYY-MM-DD` together with the zone used to compute them. The state computation (scheduled, due soon, due today, overdue) runs in the user's zone at read time (FR-092). Travel entry times are interpreted in the destination's zone (country → default IANA zone, with an override for countries that have several zones), and hour windows are computed on instants, so they are real elapsed hours across DST changes (FR-167). Luxon on the server and the client, with shared helpers in `packages/shared/src/time/`. Tests cover the 2027-03-28 and 2027-10-31 DST transitions and 29 February (NFR-023).

---

## 12. Async jobs: export, health summary PDF, account deletion and purge

| Job | Trigger | Orchestration | Output | Requirements |
|---|---|---|---|---|
| **GDPR export** | `POST /v1/me/exports` (limited to 1 per 24 h through a conditional put, FR-022) | Async Lambda invoke from `api-account` to `export-worker` (1,024 MB, 10-min timeout; `retryAttempts: 2`, `maxEventAge: 6 h`, failure destination SQS `export-failed` with no consumer, ADR-0003 amendment). It streams a ZIP (`archiver`) straight to S3 through multipart `Upload` (`@aws-sdk/lib-storage`): `data.json` (account, preferences, consents, pets, records, weights, reminders and history, travel plans and results, contacts, import history, notifications) plus every vault original. The 500 MB quota keeps the worst case at about 1-2 minutes | `exports/<sub>/<id>.zip`. The email and the in-app notification link to the **app page** (sign-in required). `GET /v1/me/exports/{id}/download` returns a 5-minute presigned URL. The object and the job expire after 7 days | FR-020, FR-021, FR-022, NFR-019 |
| **Health summary PDF** | `POST /v1/pets/{id}/summaries` {sections, language, includeOwner} | SQS `summary-pdf` → `summary-pdf-worker` (1,024 MB, 60 s). **PDFKit** produces a **tagged PDF** (structure tree, language, reading order, alt text) for WCAG/PDF-UA (NFR-022), with fonts embedded, the FR/EN labels from the shared catalogue, confirmed data only, the generation date and DISC-6 | `summaries/<sub>/<id>.pdf` (1 day). Presigned download. On mobile, the client uses the Web Share API with the file (v2: the Capacitor Share plugin) | FR-177 to FR-180 |
| **Account deletion** | `POST /v1/me/deletion` with a fresh token (`auth_time` ≤ 5 min; the client re-authenticates with password and MFA, FR-023) | API (`startAccountDeletion`, shared with the support action and the inactivity job): sets `status=deleting` and `tokensValidAfter=now`, cancels the pending notification entries and exports, calls `AdminUserGlobalSignOut`, writes the deletion evidence (`DELETION#<hmac(sub)>`, request timestamp, `pendingSub` and `PURGEPENDING` until the purge completes, TTL 3 years, FR-027), sends the confirmation email, writes the audit record, and starts `account-purge`. The Cognito delete (**`AdminDeleteUser`**) is the purge's first state (`identity` unit), so the email is freed within seconds of the start (FR-025) | n/a | FR-023 to FR-027 |
| **Account purge** | started by the deletion handler, the support action (FR-195) or the inactivity job (FR-215) | **Step Functions Standard** `account-purge` (spec 002 plan): first state `Identity` deletes the Cognito user (AdminDeleteUser exists only on `purge-worker`, hard rule, data-model F-04), then `Parallel/Map` over units {pets, imports, grants, lookups, s3} (max concurrency 2), each task looping on a continuation token (Query, BatchWrite deletes; S3 list and delete of the user's `vault/`, `uploads/`, `photos/`, `exports/`, `summaries/` prefixes), then `UserPartition` and `Complete` (minimal deletion evidence kept). Retries on throttling; a reconciler index catches purges that failed to start; v1.1 grants (FR-026) revoked and viewers notified in feature 014. Allow 3 min or more for a large dev account (data-model F-07) | n/a | FR-024, FR-026, FR-027, NFR-020 |
| **Pet deletion** (003) | `POST /v1/pets/{petId}/deletion` after the owner types the pet's name (FR-055) | Step Functions Standard `pet-purge` (same shape as `account-purge`, 003 plan D9): one task per unit {`notifications`, `documents`, `trips`, `s3`, `partition`, `complete`} in sequence, each looping on a continuation token. The `s3` unit deletes the pet's photo prefixes (`photos/<sub>/<petId>/`, `uploads/<sub>/photos/<petId>/`). `Retry` on throttling; `Catch` sends `{ kind: 'pet-purge', petId }` to the SQS queue `pets-failed` (no personal data). The daily `account-jobs` reconciler restarts `PETPURGE` pets older than 1 h. The `documents` (006) and `trips` (010) units are no-ops until those slices register their data | n/a | FR-055, NFR-020 |

Backups: PITR (35 days) and S3 noncurrent versions (30 days) age out on their own, so deleted data leaves the backups within 35 days (FR-024, NFR-020). Every slice that adds an entity registers it in the **export and purge registry** (`services/api/src/account/registry.ts`), and the spec-compliance review of each slice checks it.

**Amendment (2027-01-01, spec 011, task T009, ADR-0003 amendment of the same date, plan D1).** The health summary PDF row above changes as follows: the request is synchronous. `POST /v1/pets/{petId}/summary` is served by `api-reports` (1,024 MB, 15 s), which renders the tagged PDF with PDFKit inside the request and returns the binary PDF (`isBase64Encoded`, 4 MB raw guard). There is no SQS `summary-pdf`, no `summary-pdf-worker`, no `summaries/<sub>/` S3 object, no job item and no presigned download. Nothing is stored. Requirements: FR-177 to FR-180, NFR-022.

**As built (2027-01-02, spec 011, T058 and T060).** The summary PDF is produced by `api-reports` only. Measured on dev (`docs/quality/011-launch-readiness/dev-verification.md`, n 20): warm p95 1,153 ms, cold max 2,882 ms, with cold Init of 650 to 922 ms. A cold summary request costs 2.0 to 2.9 s end to end.

---

## 13. Rules engine (F-030 to F-033, F-043) (ADR-0007)

- **Rule types are code, rule values are data.** `packages/rules-engine` implements the rule types RULE-ID-1, RULE-RAB-1 to RULE-RAB-5, RULE-TRV-1, RULE-TRV-2, RULE-PSP-1, RULE-ECH-1, RULE-NB-1, RULE-YNG-1 and RULE-NAT-x as pure functions `(facts, params, context) → ItemResult`, with explanations as i18n keys plus parameters (dates, hours). It has no AWS dependency and is deterministic (the clock is injected).
- A **rules version** is a JSON document validated by `RulesVersionSchema` (in `packages/shared`). It contains: `packId` (`eu-internal`), `version` (`2026.1`), `engineCompat` (semver range), `effectiveFrom`, the parameters (waiting days 21, minimum age 84 days, echinococcus window 24-120 h, territories FI/IE/MT/NO/GB-NIR, tattoo cut-off 2011-07-03, transition date 2026-04-22, legacy passport end 2028-01-01, max animals 5), the covered destinations, the country-zone map, the legal-basis citations and official links per rule, the FR/EN texts, the national notes, and `lastVerified` per rule (date, editor, source). It is stored in DynamoDB. **Published versions are immutable**: a conditional write refuses any update when `status=published`, and the version can only be superseded (FR-202).
- **Selection** (FR-169): the latest published version with `effectiveFrom` ≤ the evaluated date (the entry date for trips, the chosen date for the rabies status). If none applies, the current version is used and labelled. The version used is stored with each saved result.
- **Reference cases** (FR-201, NFR-028): at least 40 cases are versioned in the repo (`packages/rules-engine/fixtures/reference-cases/*.json`, 69 at 009) and are repository fixtures only in the MVP (see the 009 amendment below). `POST /v1/admin/rules/drafts/{version}/runs` runs them synchronously (milliseconds) and returns passed, failed and "differs from previous". Publishing with failures requires a justification, which is audited. CI runs the same cases against every engine change. Publication also checks `engineCompat` against the deployed engine version: a new rule **type** needs a code release, a new **value** does not.
- **Re-evaluation**: rabies status is computed on read (≤ 1 s, NFR-004: one Query of the pet's rabies records plus an in-memory engine call, with the published versions cached in memory because they are immutable). Travel plans are re-evaluated on view, on pet data change (DynamoDB Streams → `trip-reevaluator`, filtered to identification, passport, rabies and echinococcus record changes, AP-34) and on publication (fan-out of AP-35 by a self-invoking `trip-reevaluator` chain, 010 CL-18, FR-204). A change in the overall result notifies the user (FR-164).
- **Staleness**: results show the warning when a rule used was last verified more than 12 months ago (FR-170). A daily job notifies the rules editors at 6 months (FR-205).
- **Initial content**: version `2026.1` is seeded as a **draft** from the values in the product definition. A rules editor must verify them against EUR-Lex and publish them (A-05) before the public launch. The 011 launch-readiness slice checks this.

**Amendment (2026-12-29, spec 009, plan D2, D3, ADR-0007 amendment).** (1) The rabies status is **computed on read** and never stored (no `Pet.rabiesSnapshot`), so FR-157 and the rabies half of FR-204 need no fan-out: a publication reaches every read within the 10 s catalogue cache. (2) The "effective at D" lookup reads one `RULES#<pack>/CATALOG` read-model item (published versions with checksums, open draft, verification overlay), not an LSI1 query; content is cached per container by checksum. (3) Engine compatibility is an integer `engineMajor`. (4) Reference cases are repository fixtures only in the MVP (69 at 009), run synchronously by `POST /v1/admin/rules/drafts/{version}/runs`. (5) The travel rule kinds are implemented in the engine by 009 (cases and editor need them); travel plans, checks and their API stay 010, whose `trip-reevaluator` consumes the `RulesCatalog` stream change as the publication signal. (6) The initial `2026.1` is the bundled seed, created as a draft by the first `POST /v1/admin/rules/drafts`; it cannot be published until every rule has a verification date and source (A-05, spec 009 OQ-2); prod shows "Rules being verified" until then.

---

## 14. Cost estimate (monthly, USD, eu-west-1 list prices, to verify)

Assumptions: **one AWS account for dev and prod** (ADR-0016), so there is **one set of free tiers for both envs**. DynamoDB: dev runs on **fixed provisioned capacity inside the always-free 25 RCU / 25 WCU** (no auto scaling, total of all dev tables and GSIs ≤ 25/25), prod runs **on-demand** (not covered by the free tier, billed per request). The Lambda free tier (1M requests, 400,000 GB-s) is shared; the ClamAV scanner is the largest GB-s consumer. Volumes per NFR-008. AI is estimated per page at about 2,500-4,000 input tokens (image + prompt + schema) and about 800 output tokens.

| Item | dev | prod month 1 | prod month 12 | Notes |
|---|---|---|---|---|
| Cognito Essentials (ADR-0010 amendment 2) | 0 | 0 | 0 | 2,000 MAU < 10,000 always-free MAU (one allowance per account, Lite and Essentials alike; dev users are a handful). Above 10k: USD 0.015/MAU (Lite would be 0.0055): +USD 95/month at 20k MAU, owner-accepted 2026-12-20. Pre-token trigger Lambda inside the free tier |
| API Gateway HTTP API | 0.05 | 0.10 | 1.00 | about $1.1/M requests. Month 12 ≈ 0.8-1M requests |
| Lambda (all functions, incl. ClamAV) | 0 | 0 | 0-2 | shared free tier. Month 12: scanner ≈ 13,000 scans × ~4 s × 3 GB ≈ 160k GB-s, other functions ≈ 100-200k GB-s, updaters ≈ 30k GB-s for both envs. Beyond 400k GB-s: arm64 ≈ $0.0000133/GB-s |
| DynamoDB | 0 (provisioned within the free tier) | 0.30 | 2-4 | prod on-demand + PITR (about $0.24/GB-month). Storage: 25 GB free for the account |
| S3 (documents, exports, web, av-definitions) | 0.10 | 0.20 | 1.20 | 50 GB, Standard to IA after 30 days. Definitions ≈ 350 MB per env |
| ECR (CDK container assets, scanner image) | 0.05-0.10 | 0.05-0.10 | 0.10 | ≈ 400-500 MB per retained image at $0.10/GB-month; monthly `cdk gc` |
| KMS CMK (user content) | 1.00 | 1.00 | 1.10 | $1/key per env + requests (bucket keys) |
| CloudFront | 0 | 0 | 0 | always-free 1 TB / 10M requests (per account) |
| SES | 0.05 | 0.25 | 3.20 | $0.10/1,000. Month 12 ≈ 30,000 reminders + transactional |
| Step Functions Standard | 0 | 0 | 1.20 | 4,000 transitions free per account. About 50,000 transitions at month 12 |
| SQS, EventBridge, Scheduler, Streams | 0 | 0 | 0 | free tiers |
| CloudWatch (logs 30 days, about 20 alarms, about 12 custom metrics, 3 dashboards) | 1-2 | 2-3 | 4-6 | keep EMF dimensions low-cardinality; 10 alarms free per account |
| X-Ray | 0 | 0 | 0-0.50 | 5% sampling in prod |
| ACM certificates | 0 | 0 | 0 | public certificates are free |
| **AI (default lite Bedrock model)** | 0.10 | 0.40-0.70 | 4-6 | see below |
| **Per-env total** | **≈ $2.5-3.5** | **≈ $4.5-6** | **≈ $18-27** | NFR-031: ≤ $20 at month 1, ≤ $60 at month 12 ✔ |
| Shared: Route 53 hosted zone + domain | 0.50 + domain registration (≈ $10-20/year by TLD, to verify) | | | one zone for both envs |
| **Account total** | | **≈ $8-11** (dev + prod month 1 + shared) | **≈ $22-32** (dev + prod month 12 + shared) | account budget $80 |

Removed compared with version 1.0: GuardDuty Malware Protection (≈ $3-5 at month 12, replaced by ClamAV ≈ $0-1), Secrets Manager for a Gemini key, the optional AWS WAF ($8-9).

**AI cost per import** (average 4 pages; 30 pages max). Bedrock list prices through the `eu.` profiles, to verify:

| Bedrock model (EU cross-region inference) | Input / output per 1M tokens | ≈ per page | ≈ per 4-page import | Month 12 (8,000 pages) | Fits the $10 default cap at month 12? |
|---|---|---|---|---|---|
| Amazon Nova Lite / Nova 2 Lite (`eu.` profile; check that the destinations are EU-only) | ~$0.08 / ~$0.32 (Nova Lite) | $0.0005 | $0.002 | ≈ $4 | yes |
| Anthropic Claude Haiku 4.5 (`eu.anthropic.claude-haiku-4-5-20251001-v1:0`) | ~$1.10 / ~$5.50 | $0.0085 | $0.034 | ≈ $68 | **no** (the cap would stop imports after about 1,150 pages; raising the cap breaks NFR-031) |

**Consequence for the design:** NFR-031 ($60 for prod at month 12) and the default $10 cap (FR-149) only allow a **lite-class model as the default**. A stronger Bedrock model is affordable only if it wins the NFR-026 benchmark by a margin that justifies raising the cap, which is the owner's call. The reserved `escalationModelId` (re-run only the pages whose key fields come back low-confidence) is off by default and costed in spec 008.

**Amendment (2026-12-24, spec 004, owner decision CD-1 A).** Costs added by spec 004 (full table in `specs/004-reminders-calendar-email/plan.md`, "Cost impact"; SES sending excluded until OQ-1 is answered):
- No `email-send` SQS queue and no idle SQS poller for reminder email, so no SQS cost for this item.
- Added by 004 at month 12: `notification-sweep` Lambda ≈ USD 0.03-0.05, DynamoDB sweep and reminder items ≈ USD 0.30-0.60, API Gateway ≈ USD 0.20-0.35, EventBridge Scheduler and SES event rule free, CloudWatch alarm for the sweep USD 0.10 per env per month (CD-2 A), X-Ray ≈ 0 (CD-4 A, pass-through on the sweep).
- Total added by 004: ≈ USD 0.12-0.15 per month for dev, ≈ USD 0.15-0.20 for prod at month 1, ≈ USD 0.65-1.15 for prod at month 12, plus SES ≈ USD 3.20 once enabled (already in the table above).

---

**Amendment (2026-12-26, spec 007, plan "Cost impact").** Bedrock EU prices (eu-west-1, `eu.` profiles, USD per 1M input/output tokens, aggregator data to verify by 007 T006): Nova Lite 0.069/0.276, Nova 2 Lite 0.374/3.157 (cached read 0.093), Claude Haiku 4.5 1.10/5.50. Per page (≈ 2,200-2,700 image tokens + 300 prompt + 2,000 cached system/tool + 500 output): Nova Lite ≈ USD 0.0005, Nova 2 Lite ≈ 0.0027, Haiku 4.5 ≈ 0.0059. Prod month 12 (8,000 pages): ≈ USD 4 / 22 / 47. Default model `eu.amazon.nova-lite-v1:0` (owner decision 2026-12-26, CD-1: the cheapest model that works; it is the deploy-config parameter `ai.defaultModelId`, changeable without a code change; `eu.amazon.nova-2-lite-v1:0` is the alternative at ≈ 7 times the price, above the USD 10 cap at month 12). The dev engineering spend guard is USD 0.25/month (owner decision 2026-12-26, CD-3; prod USD 10/month). The Step Functions Standard line above is removed for imports (ADR-0019: ≈ USD 3-5 at month 12 avoided). Added by 007 besides AI (plan "Cost impact", Nova Lite): dev idle USD 0.00; prod ≈ USD 0.55-0.65 at month 1 and ≈ USD 6-8 at month 12, of which Bedrock ≈ USD 0.40 and ≈ USD 4 (Lambda GB-s beyond the shared free tier, DynamoDB on-demand, S3, logs). No new alarm or custom metric (NFR-029 import alarms deferred, FU7-01/FU7-02).

**Amendment (2026-12-28, spec 008, plan "Cost impact").** Spec 008 adds no standing cost to the table above. It adds the Lambda `api-feedback` (no reserved concurrency, 30-day log group), a few DynamoDB items (`CONFIG#ai`, `AISPEND#` markers, feedback items) and no alarm, custom metric or metric filter. Owner cost decisions, all default OFF:
- **CD-1**: AI spend alarm at 80 % of the cap (custom metric, alarm, SNS). About USD 0.40 per env per month. Free substitute: the once-per-month threshold marker and `AiSpendThresholdCrossed`, the back office gauge, a Logs Insights widget.
- **CD-2**: AI import failure-rate alarm above 10 % over 1 h (two metric filters, metric-math alarm). About USD 0.80-0.90 per env per month. Free substitute: the Logs Insights widget of `ImportFinished` outcomes.
- **CD-3**: prod AI limits (quota 20, cap default USD 10, cap maximum USD 20, engineering guard USD 25). No standing cost. Worst-case prod Bedrock spend: the admin-set cap (at most USD 20) plus the in-flight overshoot (at most USD 5).
- **CD-4**: one owner-gated real-Bedrock dev run after a model switch. About USD 0.015 per run. Not run.

**As built (2026-12-28, spec 008, T042).** No standing cost was added. The resource types of the dev stacks are identical before and after the T038 run, and no 008 alarm, schedule, state machine or metric filter is deployed. The one 008 dashboard item is a Logs Insights widget (query charges only). CD-1 and CD-2 are off.

**Amendment (2026-12-29, spec 009, plan "Cost impact").** Spec 009 adds no standing cost: `api-rules` and `rules-staleness-job` (no reserved concurrency, 30-day log groups), 10 routes, a few rules items, and one daily schedule (CD-1, < USD 0.001/month per env). No alarm, custom metric or metric filter (CD-2, a job-failure alarm at ≈ USD 0.10/month, default OFF). Prod month 12 + ≈ USD 0.09.

**Amendment (2027-01-02, spec 011, T060, as built).** Spec 011 adds no standing alarm, schedule or reserved concurrency. The 12 alarms and 4 schedules are those of 010, and the CD-6 launch alarms stay OFF. `api-reports`, `metrics-aggregator` and the `metrics-aggregation-failed` queue (no consumer) are pay-per-use or inside the free tiers. The 14 to 23 % smaller Lambda packages (section 5) lower GB-s per cold start, but no new cost figure is estimated here. The dev DynamoDB exhaustion seen in the load test (section 5) is consistent with dev on fixed capacity and prod on-demand, so the prod DynamoDB line above stands.

## 15. CDK stacks, environments and configuration

### 15.1 Stacks

Stacks are named `TruffePetHealth-<Env>-<Stack>` (`TruffePetHealth-Dev-*`, `TruffePetHealth-Prod-*`) and synthesised with the env's **CDK bootstrap qualifier** (`tphdev` / `tphprod`, ADR-0016).

| Stack | Region | Contents | Depends on |
|---|---|---|---|
| `Foundation` | eu-west-1 | KMS CMK `user-content`, SNS alarm topic, SSM parameters (deploy-time config), permissions boundary reference (`PermissionsBoundary.of(app)` = `truffe-pet-health-<env>-app-permissions-boundary`) | none |
| `EdgeCert` | **us-east-1** | ACM certificate for the CloudFront alias (`app.<domain>` / `dev.<domain>`), DNS-validated in the Route 53 zone. **Only synthesised when `domain` is set** | none |
| `Data` | eu-west-1 | DynamoDB `main` (+ GSIs, stream, TTL) and `audit`; S3 `documents` (lifecycle, CORS, versioning, scan-gate bucket policy), `exports`, `av-definitions`; **malware-scan construct**: `av-scan` SQS + DLQ, S3 event notifications, `av-scanner` and `av-definitions-updater` `DockerImageFunction`s, the 6-hour schedule, scanner alarms. The scanner sits in this stack because the bucket notification and the queue policy reference each other (separate stacks would create a dependency cycle) | Foundation |
| `Messaging` | eu-west-1 | SES domain identity (DKIM, MAIL FROM, DMARC records in the zone) or the fallback email-address identity, configuration set, SES event rule, SQS queues + DLQs, `email-sender`, `ses-events` | Data |
| `Auth` | eu-west-1 | Cognito User Pool, groups, app client(s), trigger Lambdas, `UserPoolEmail.withSES` bound to the Messaging identity (or Cognito default email without a domain) | Data, Messaging |
| `Workflows` | eu-west-1 | Step Functions `import-pipeline`, `account-purge`, worker Lambdas (`export-worker`, `purge-worker`, `account-jobs`; the `account` construct of 002), EventBridge Scheduler schedules, stream consumers, `ScanCompleted` rules | Data, Auth, Messaging |
| `Api` | eu-west-1 | HTTP API, JWT authorizer, context Lambdas, routes, throttling, access logs; when `domain` is set: regional ACM certificate, API custom domain `api.<domain>` / `api.dev.<domain>`, API mapping, Route 53 alias | Data, Auth, Messaging, Workflows |
| `Web` | eu-west-1 | S3 web bucket, CloudFront (OAC), response headers policy (HSTS, CSP, X-Content-Type-Options, frame-ancestors 'none', Referrer-Policy, Permissions-Policy), SPA fallback; the runtime `config.json` (API URL, Cognito ids) is written by `deploy.yml` from the stack outputs; when `domain` is set: the alias, the certificate from `EdgeCert` (`crossRegionReferences: true`) and the Route 53 A/AAAA alias records | EdgeCert (Foundation). Deployed **before** Data, Auth and Api, which read its CloudFront domain for CORS and callback URLs in fallback mode (spec 000 plan D7) |
| `Observability` | eu-west-1 | CloudWatch dashboards, alarms (NFR-029), AWS Budgets: per-env budget filtered on the `Environment` cost-allocation tag ($20 dev, $60 prod) and, in prod only, the **account** budget ($80); alerts at 50/80/100% | all |

The 000 slice creates every stack (with the malware-scan construct complete, see the feature map). Later slices add resources inside their context's construct (`infra/lib/constructs/<context>.ts`), so ownership stays clear and parallel PRs merge cleanly.

### 15.2 Configuration

`infra/config/shared.ts` (both envs): `account`, `region: 'eu-west-1'`, `domain?: { name: string; hostedZoneId: string }` (**placeholder until the owner provides the name**), `dmarcReportAddress?`, `githubOwner: 'sktech-msoukah'`, `repo: 'truffe-pet-health'`.

`infra/config/dev.ts` and `prod.ts` (typed `EnvConfig`):

| Key | dev | prod |
|---|---|---|
| `envName`, `cdkQualifier` | `dev`, `tphdev` | `prod`, `tphprod` |
| `webHost`, `apiHost`, `mailDomain` (derived from `domain`, `undefined` without it) | `dev.<domain>`, `api.dev.<domain>`, `dev.<domain>` | `app.<domain>`, `api.<domain>`, `<domain>` |
| `fallbackFromEmail` (used only without a domain) | a verified test address | none (prod requires a domain) |
| `sesSandbox` | `true` | `false` after production access (account-wide) |
| `emailAllowList` | test addresses / `@<domain>` only | none |
| `removalPolicy`, `pitr`, `deletionProtection` | `DESTROY`, off, off | `RETAIN`, on (35 days), on |
| `dynamoCapacity` | `provisioned` (all tables and GSIs ≤ 25 RCU / 25 WCU in total) | `onDemand` |
| `logRetentionDays` | 30 | **30** (ADR-0011) |
| `xraySampling` | 100% | 5% |
| `alarmEmail`, `budgetUsd`, `accountBudgetUsd` | maintainers, 20, none | maintainers, 60, 80 |
| `allowedOrigins` | `https://<webHost or CloudFront domain>`, `http://localhost:5173` | `https://<webHost>` |
| `apiThrottle` | rate 10, burst 20 | rate 50, burst 100 |
| `ai` | `{ defaultModelId, allowedModels[], extractConcurrency: 2 }` | `{ defaultModelId, allowedModels[], extractConcurrency: 10 }` |
| `requireDomain` | `false` | `true` (prod synth fails without `domain`) |
| `malwareScan` | `{ arch: 'arm64', memoryMb: 3008, ephemeralMb: 2048, maxConcurrency: 2, updateRate: 'rate(6 hours)' }` | same, `maxConcurrency: 5` |

There is **no WAF setting** (ADR-0012) and **no AI provider setting** (ADR-0004). Runtime-tunable values (quotas, spend cap, active Bedrock model, file limits, pet limit, storage quota) live in the `CONFIG#*` items, which the admin edits with an audit record (FR-057, FR-120, FR-148, FR-197).

**Domain fallback**: when `domain` is unset, `EdgeCert` is not synthesised, the Web and Api stacks skip aliases and custom domains, CloudFront serves `https://<id>.cloudfront.net`, the API is called on its `execute-api` URL, Cognito uses its default email, and app emails use the sandboxed `fallbackFromEmail` identity. Prod config sets `requireDomain: true`, so `bin/app.ts` fails the prod synth without a domain (prod then always has DKIM-signed mail and its own hostnames). The owner can set it to `false` for an early, non-public prod smoke deploy.

### 15.3 Environments, isolation and deployment

- **One AWS account, two envs** (ADR-0016). Isolation: name prefixes `truffe-pet-health-dev-*` / `truffe-pet-health-prod-*` on every resource, separate stacks `TruffePetHealth-Dev-*` / `TruffePetHealth-Prod-*`, a **separate CDK bootstrap per env** (qualifiers `tphdev` / `tphprod`, each with its own CloudFormation execution policy scoped to its prefix), a per-env permissions boundary, per-env KMS keys, per-env GitHub deploy roles (`truffe-pet-health-github-deploy-dev` / `-prod`) that can only assume their env's CDK roles. **Blast-radius trade-off**: account-wide quotas (Lambda concurrency, Bedrock TPM/RPM, SES sending quota and reputation, API Gateway), the free tiers, CloudTrail and the Route 53 zone are shared, and a principal with account-wide rights reaches both envs. Mitigations: low dev reserved concurrency, the dev recipient allow-list, the maintainer admin policy's deny on prod deletions, and two accounts remain a mechanical later move.
- **dev**: auto-deploys on every push to `main`, synthetic data only (NFR-013).
- **prod**: deploys **only** through `workflow_dispatch` of `deploy.yml` with `environment=prod`, and the job fails unless `github.actor == 'sktech-msoukah'` (and `github.triggering_actor` is the same). The prod role's OIDC trust policy enforces the same actor and `event_name` through a customised subject claim, so editing the workflow cannot bypass the gate (ADR-0015; the exact `sub` string is verified in 000). `v*` tags **only mark releases** (GitHub Releases) and never deploy. Recommended practice: tag `vX.Y.Z` on `main`, then dispatch the prod deploy on that tag.
- **CI needs Docker for deploys**: `cdk deploy` builds the ClamAV image asset (arm64 on x86 runners via QEMU + buildx, with layer caching). GitHub-hosted Ubuntu runners have Docker. `cdk synth` in `ci.yml` does not build images, so CI stays credential-free. The deploy role assumes the env's CDK image-publishing role (`cdk-tph<env>-image-publishing-role-<acct>-eu-west-1`).
- **us-east-1**: both bootstraps also run in us-east-1 (for `EdgeCert` and the cross-region reference resources). No data lives there.

---

## 16. NFR mapping (all 35)

| NFR | How it is met | Verified in |
|---|---|---|
| NFR-001 response times | HTTP API + per-context Lambdas (fewer cold starts), arm64 at 512 MB, esbuild bundles about 1 MB (0.72 to 1.19 MB at 009, see section 5), SDK clients at module scope, keyed DynamoDB queries only (no Scan), in-memory caches (user 30 s, config 60 s, rules immutable). Cold start p99 < 2 s. CloudWatch p95/p99 latency alarms per route group | 000 (baseline), every slice (perf assertions in acceptance), 011 (load test at month-12 volume) |
| NFR-002 web vitals | Vite code splitting (owner, admin and review chunks), route preloading, responsive images (WebP renditions), skeletons with reserved space (CLS), virtualised calendar lists, a Lighthouse CI budget on dashboard and calendar | 001 (budget in CI), 004, 005, 011 |
| NFR-003 import time | in-process page concurrency 3 in one `import-worker` (ADR-0019, no Map, no Step Functions), lite model 3-6 s per page, page rendering in the `doc-processor` imports branch, timings from `ImportPageExtracted` log events, p95 > 2 min (10 pages) alarm deferred with the other import alarms (CD-4) | 007, 011; ADR-0019 |
| NFR-004 rules ≤ 1 s | pure in-memory engine, rules versions cached (immutable, catalogue 10 s), one Query of the pet's records. Measured on dev at 009: warm p95 107 ms, p95 with the cold miss 303 ms (SC-009-002) | 009, 010 |
| NFR-005 99.5% | fully managed multi-AZ services, no single instance, health endpoint + smoke test, alarms on 5xx. Maintenance windows are mostly unneeded (deploys are rolling Lambda updates); an in-app announcement banner config item covers the rest | 000, 011 |
| NFR-006 reminder delivery | 5-minute sweep + SQS + conditional "sent" marks + dedupe key; lag metric and alarm | 004 |
| NFR-007 RPO/RTO | DynamoDB PITR 35 days (RPO ≈ 5 min), S3 versioning + 11-nines durability, IaC re-deploy (RTO < 8 h), restore runbook, **restore drill** before launch and every 6 months | 000 (PITR), 011 (drill) |
| NFR-008 volumes, 5x | serverless auto scaling, prod on-demand DynamoDB, sharded slot index, one `import-worker` per import with Lambda asynchronous retries (up to 6 h) absorbing throttling under the account concurrency limit of 10 (ADR-0019; the 50-concurrent-import peak needs the quota increase FU6-05), Bedrock quota check, import concurrency limits | 004, 007, 011 (load test); ADR-0019 |
| NFR-009 ASVS L2, TLS, CSP | Cognito (password policy, lockout, MFA), short tokens, session epoch, HSTS + strict CSP on CloudFront (no inline scripts), TLS 1.2+ (CloudFront security policy `TLSv1.2_2021`, API GW TLS 1.2), SSE everywhere, file-handling controls (section 9), ASVS checklist per slice | 000, 001, 006, 011 (ASVS review) |
| NFR-010 zero cross-account | ownership middleware + 404, server-generated S3 keys, presigned per-object URLs, a **cross-account test suite** (user B tries every route on user A's ids) that every slice extends | every slice from 001 |
| NFR-011 rate limits | API GW route throttles + app-level per-account and per-IP counters (sign-up, resend, uploads, imports, exports, feedback), Cognito lockout via triggers, sign-up HMAC gate. No AWS WAF in the MVP (owner decision, ADR-0012) | 001, 002, 006, 007, 008 |
| NFR-012 malware | ClamAV container-image Lambda on every upload (S3 event → SQS), signatures refreshed every 6 h, `scan-status` tag-gated bucket policy, pipeline wait, alarms on errors and definitions older than 48 h (ADR-0009) | 000 (scanner + gate, EICAR test), 003 (photos), 006, 007 |
| NFR-013 secrets and least privilege | no secrets in the client (only public ids), no AI credentials at all (Bedrock via IAM), SSM SecureString for the few app secrets (sign-up HMAC key, unsubscribe signing key), per-env permissions boundary in the shared account (ADR-0016), one role per Lambda with the permissions boundary, CDK `grant*`, cdk-nag, staff MFA, prod data never copied to dev | 000, 002, 007 |
| NFR-014 security logging | audit table (sign-in success/failure via triggers, MFA, password and email changes, exports, deletions, staff actions, config changes), 1-year TTL, no content or tokens (Powertools log redaction + a lint rule) | 001, 002, 008 |
| NFR-015 sessions | 60-min access tokens, 30-day refresh, revocation, session epoch | 001 |
| NFR-016 AI safety | schema-constrained output (one forced tool, the CL-09 schema, `toolChoice` per model; not "no tools"), fixed system prompt, Zod re-validation, length caps, prompt-injection test documents in the benchmark set | 007, 011; ADR-0019 (worker) |
| NFR-017 EU-only | eu-west-1 for all data, Amazon Bedrock as the single AI processor with `eu.` profiles only (IAM restricted to EU regions, non-EU and `global.` profiles denied), logs in eu-west-1, one DPA (AWS GDPR DPA). The us-east-1 stack holds only the CloudFront certificate, no data | 000, 007, 008 |
| NFR-018 lawful basis, DPIA | documentation deliverables (record of processing, DPIA screening) by technical-writer | 011 |
| NFR-019 data subject rights | export (F-005), deletion (F-006), in-app editing, privacy contact in the Privacy Policy | 002, 011 |
| NFR-020 retention | TTLs per entity (notifications 13 months, feedback 12 months after resolution, evidence 3 years, exports 7 days, imports 30 days, audit 1 year), application log retention 30 days in dev **and prod** (ADR-0011, accepted), backups ≤ 35 days | 000, every slice (registry check) |
| NFR-021 privacy by default | no third-party scripts (CSP enforces it), server-side metrics only, owner-data exclusion, metadata stripping | 001, 006, 007, 011 |
| NFR-022 WCAG 2.1 AA | accessible component primitives (React Aria), keyboard alternatives (calendar reschedule date picker, review acknowledgements), axe in Playwright CI, accessible tables for charts, tagged PDFs, accessible email templates, audit before launch | every UI slice, 011 (audit) |
| NFR-023 i18n | i18next with catalogues in `packages/shared/src/i18n/{fr,en}`, shared by web, emails and PDFs, a CI completeness check, locale-agnostic logic (a third language is just a catalogue), Luxon time handling with DST and leap-year tests | 001 (framework + check), every slice |
| NFR-024 browsers | browserslist (last 2 versions + Safari/iOS 16.4+, Samsung Internet), Playwright projects (Chromium, Firefox, WebKit), mobile viewports from 320 px | 001, 011 |
| NFR-025 usability test | moderated test protocol and report (5 users) | 011 |
| NFR-026 AI benchmark | `tools/ai-benchmark` harness (30+ synthetic or anonymised documents, ground truth, per-model scores, owner-data leak = 0). Required before activating a Bedrock model (FR-196) | 007 (harness), 011 (run + report) |
| NFR-027 model portability | model-agnostic `Converse` call behind the `PageExtractor` interface, model pinned per import, config-only switch between benchmarked Bedrock models (`ai.defaultModelId`, CD-1), IAM statements generated from `ai.allowedModels`, contract tests on sample pages per allowed model | 007, 008; ADR-0019 |
| NFR-028 rules correctness | ≥ 40 reference cases in CI, legal basis per rule, staleness job, 6-month re-verification | 009, 010, 011 |
| NFR-029 observability | Powertools structured logs with correlation ids (API request id, importId propagated through log events; ADR-0019 replaces the SFN/SQS propagation), alarms (5xx > 1%/5 min, sweep lag or DLQ, import failure > 10%/1 h, SES bounce > 2% or complaint > 0.1%, AI spend ≥ 80% cap, malware scanner errors/DLQ and definitions > 48 h old, budgets; 007 creates no import alarm, it adds a free Logs Insights widget and the import alarms are FU7-01/FU7-02, CD-4), CloudWatch dashboards for operators | 000 (framework), 004, 007, 008; ADR-0019 |
| NFR-030 deliverability | CDK-managed Route 53 records: SES DKIM + custom MAIL FROM (SPF) + DMARC (ADR-0014), bounce and complaint handling, reputation alarms, dev recipient allow-list in the shared account | 000 (records), 004, 011 |
| NFR-031 cost | serverless pay-per-use, no NAT/VPC/instances, no WAF, ClamAV Lambda instead of a paid scanner, lite AI default + spend cap, one account budget ($80) + per-env tag budgets ($20 dev / $60 prod) at 50/80/100%, cost section of every plan | 000, 008, 011 |
| NFR-032 traceability | IDs in specs, tasks and test names, `docs/quality/traceability-matrix.md` updated per slice | every slice |
| NFR-033 legal | legal pages content (F-007), DISC texts, AI Act transparency (DISC-2, FR-150), LCEN notice. The final wording needs the owner's input (open questions) | 002, 011 |
| NFR-034 concurrency | optimistic versions + `If-Match`, conditional state transitions, idempotency keys, deterministic ids on confirm | 004, 005, 007 |
| NFR-035 storage frugality | Standard-IA after 30 days for vault originals, WebP renditions, lifecycle on uploads, exports and summaries, abort incomplete multipart | 006, 007 |

**Amendment (2026-12-25, spec 005, task T009).** The NFR-002 and NFR-034 rows above already cite 005. What 005 delivers for them:
- **NFR-002 web vitals**: the dashboard (`/app`) and the record pages are lazy routes with reserved skeleton sizes (CLS ≤ 0.1), and the Lighthouse CI budget covers `/app` and `/app/pets/<fixture-id>/records` (spec 005 plan, LCP ≤ 2.5 s).
- **NFR-034 concurrency**: optimistic `version` with `If-Match` on record updates (409 with `details.current`), `Idempotency-Key` once per submission, and conditional state transitions for dose and appointment actions.

**Amendment (2026-12-30, spec 009, T051).** Performance budgets as built for 009:
- **NFR-004** (rules evaluation up to 1 s, rabies status): measured on dev, warm p95 107 ms against a 300 ms budget, p95 with the cold miss 303 ms against 1 s (SC-009-002, `docs/quality/009-rabies-rules-engine/dev-verification.md`).
- **NFR-002 web vitals, `/rules` (FU9-06, owner decision 2026-12-30)**: the Lighthouse CI budget for the public page `/rules` is **LCP up to 4,000 ms** (`lighthouserc.json`, `assertMatrix`), not 2,500 ms. Measured LCP is 3.4 s. The root cause is older than 009: the main `index.js` is 890 KB because all FR and EN catalogues (about 330 KB raw) load up front. Other pages pass only because the boot splash is their LCP element (their real content is also about 3.4 s). CLS (0.1) and total blocking time (200 ms) keep their budgets on `/rules`. **011 launch readiness**: load the i18n namespaces per route, shrink the main bundle, then restore 2,500 ms on `/rules`.

**Amendment (2026-12-26, spec 006, task T008).** The NFR-012 and NFR-035 rows above already cite 006. What 006 delivers for them:
- **NFR-012**: every document upload goes through the ClamAV scan (`scan-completed-documents`). The vault is written only from scanned, validated and sanitised staging objects (D3), and the scan gate covers `vault/*`. Pages are rendered server-side (D4), so no user-content PDF is parsed in the browser.
- **NFR-035**: vault originals follow the existing Standard-IA lifecycle, renditions are WebP at quality 80, abandoned staging objects expire with the existing `uploads/` lifecycle, and pending and processing items expire through their 1-day TTL (no quota is held by abandoned uploads, D6).

---

**Amendment (2026-12-26, spec 007, plan).** NFR-003: in-process page concurrency 3 in one `import-worker` (no Map, no Step Functions metrics; timings from log events). NFR-008: one worker per import and Lambda asynchronous retries (up to 6 h) absorb throttling under the account limit of 10; the concurrency quota increase (FU6-05) is needed for the 50-concurrent-import peak. NFR-016: one **forced** tool (the schema), not "no tools". NFR-029: correlation by `importId` in log events; the import failure-rate and AI spend alarms are cost-gated follow-ups. NFR-027: the allowed models list drives the IAM statements (config only).

**Amendment (2026-12-28, spec 008, plan "Cost impact" and "Security").** Per NFR row, as built by the 008 plan and tasks:
- **NFR-011**: the feedback create route uses app-level rate scopes (CL-17, `initRateLimitDeps()`), and the admin AI-config save uses the scope `admin-ai-config-sub`.
- **NFR-014**: configuration changes are audited with the CL-11 history and audit entry (reason in the audit table only). Staff feedback actions are audited as `feedback.viewed`, `feedback.page_viewed` and `feedback.resolved` (target type `feedback`, id `<userId>/<feedbackId>`, details without text, CL-23).
- **NFR-027**: a model switch is a `CONFIG#ai` write, applied to the next import request. The approved list and benchmark records are deploy config (§10.2 amendment, ADR-0004 amendment).
- **NFR-029**: free signals only (threshold marker, `AiSpendThresholdCrossed`, `AiConfigActiveModelInvalid`, a Logs Insights widget). The 80 % spend alarm and the failure-rate alarm are CD-1 and CD-2, default OFF.
- **NFR-031**: the default global spend cap is USD 10 per month (configurable, FR-149). Costs are in §14.

**As built (2026-12-28, spec 008, T042).** NFR-011: the feedback create route uses the app-level rate scope (`initRateLimitDeps()`). NFR-029: the one widget is a Logs Insights query on `AiSpendThresholdCrossed` and `AiConfigActiveModelInvalid`, over the import worker, `api-imports` and `api-admin` log groups, on the existing dashboard. No alarm, metric or metric filter.

**As built (2027-01-02, spec 011, T060; measurements in `docs/quality/011-launch-readiness/{dev-verification,load-test}.md`).**
- **NFR-001**: summary PDF warm p95 1,153 ms (budget 3 s), cold max 2,882 ms. LA-08 at 4 req/s: reads p95 169 ms (budget 400 ms), writes p95 238 ms (budget 800 ms), excluding cold starts. Lambda packages 14 to 23 % smaller than 010 (section 5).
- **NFR-008**: three concurrent imports reach a terminal status with p95 21.7 s. Fifty imports queue for about 5.6 min at concurrency 10, and nothing is lost. The FU6-05 quota increase is still the lever that shortens this. The 10x case is shown by analysis (`load-test.md`, section 5).
- **NFR-011**: the summary route has a gateway throttle of rate 0.25, burst 2 (config `reports.routeThrottle`) and an app limit of 20 per hour per account. The gateway throttle is shared by all callers (S-1, accepted in the 011 review: it keeps the PDF route from starving the account concurrency).

## 17. Security and IAM overview (input for aws-iam-security-engineer)

**Same-account scoping (ADR-0016)** applies to every file in `iam/`: each policy that touches app resources is rendered **per env** (`<env>` ∈ `dev`, `prod`) and scoped to the ARN prefixes `truffe-pet-health-<env>-*` (resources), `TruffePetHealth-<Env>-*` (stacks, and the CDK-generated names that start with the stack name, for example custom-resource handler roles and functions), `/truffe-pet-health/<env>/*` (SSM), `alias/truffe-pet-health-<env>-*` (KMS) and `cdk-tph<env>-*` (CDK bootstrap roles, assets bucket, ECR repository). A dev principal must never match a prod ARN. Where a resource name is random (KMS key ids, CloudFront distribution ids, the hosted zone), use the `aws:ResourceTag/Environment` condition where the service supports it, or the id from the stack outputs.

**App roles** (one per Lambda, all carrying the env's `truffe-pet-health-<env>-app-permissions-boundary`):
- API context roles: `dynamodb:*Item/Query/TransactWrite` on `main` (and its indexes), `PutItem` + `Query` on `audit`; S3 presign actions on their own prefixes only (`documents` role: `PutObject`/`GetObject` on `vault/*`, `uploads/*`; `pets` role: `uploads/*/photos/*` put, `photos/*` get; `imports` role: `uploads/*` put, `vault/*` read); `kms:GenerateDataKey`/`Decrypt` through S3 (`kms:ViaService = s3.eu-west-1.amazonaws.com`) for the roles that touch user content; `states:StartExecution` (imports, account); `sqs:SendMessage` on their queues; Cognito admin APIs for `identity`, `account` and `admin` only. No app role gets `s3:PutObjectTagging` except `doc-processor` (renditions) and the scanner.
- **`extract-page` (Bedrock only)**: `bedrock:InvokeModel` (and `bedrock:Converse`, which is authorised as `InvokeModel`) on:
  1. the system-defined EU inference profiles: `arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.*`;
  2. the underlying foundation models **in EU regions only**: `arn:aws:bedrock:eu-*::foundation-model/*`, with the condition `ArnLike bedrock:InferenceProfileArn = arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.*` (an ARN-typed key, so `Arn*` operators, not `String*`; the models are reachable only through an EU profile, never directly or through another profile).
  Plus an explicit **Deny** of `bedrock:InvokeModel*` on `NotResource` [the two ARN patterns above], which blocks `global.`, `us.`, `apac.` and any other geography, and a **Deny** on `foundation-model/*` with `ArnNotLike bedrock:InferenceProfileArn` = the EU profile ARN (a negated operator also matches when the key is absent, so direct model calls are denied). Resource lists may be narrowed to the exact `allowedModels` ids by the 007/008 specs. `s3:GetObject` on `uploads/*` and `vault/*/pages/*`; no Secrets Manager, no `sts:*`.
- **`av-scanner`** (ClamAV, ADR-0009): `s3:GetObject`, `s3:GetObjectTagging`, `s3:PutObjectTagging`, `s3:GetObjectVersion` (if versioned reads are needed) on `documents` `uploads/*` and `vault/*`; `s3:GetObject` + `s3:ListBucket` on `av-definitions`; `kms:Decrypt` via S3 on the user-content key; `sqs:ReceiveMessage/DeleteMessage/GetQueueAttributes` on `av-scan` (granted by the event source mapping); `events:PutEvents` on the default bus with `events:source = truffe.av`; `cloudwatch:PutMetricData` with `cloudwatch:namespace = Truffe/<env>/AV`.
- **`av-definitions-updater`**: `s3:GetObject`, `s3:PutObject`, `s3:ListBucket` on `av-definitions` only; `cloudwatch:PutMetricData` (same namespace). Outbound HTTPS to the ClamAV mirror (no VPC, no NAT).
- **`doc-processor`**: as before, plus `s3:PutObject` + `s3:PutObjectTagging` limited to the tag key `scan-status` (`s3:RequestObjectTagKeys`) on `vault/*/pages/*` and `photos/*`.
- **`email-sender`, Cognito**: `ses:SendEmail`/`SendRawEmail` on the env's identity ARN (`identity/<mail domain>` or the fallback address) and `configuration-set/truffe-pet-health-<env>-default`, with `ses:FromAddress` = the env's From address.

**Documents bucket policy** (resource policy, per env): the scan gate (Deny `s3:GetObject` on `uploads/*`, `vault/*` unless `s3:ExistingObjectTag/scan-status = clean`, except the scanner role via `aws:PrincipalArn`), the tag-forgery guard (Deny `s3:PutObjectTagging`, `s3:DeleteObjectTagging`, and `s3:PutObject` with `s3:RequestObjectTagKeys` present, except the scanner and `doc-processor` roles), `enforceSSL`, and the SSE-KMS requirement.

**Boundary updates needed** (`iam/cdk/app-permissions-boundary.json`, now per env):
- `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream`, restricted as above (EU profiles + EU foundation models), with the explicit Deny on everything else. **Remove** anything added for Vertex WIF or Secrets Manager AI keys.
- `s3:GetObjectTagging`, `s3:PutObjectTagging` (scan status), `events:PutEvents` (default bus), `cloudwatch:PutMetricData`.
- `ses:SendEmail`, `ses:SendRawEmail` on the env's identities and configuration set.
- `cognito-idp:AdminUserGlobalSignOut`, `AdminSetUserMFAPreference` (MFA reset, FR-192), `AdminListUserAuthEvents` (optional), `AdminUpdateUserAttributes` (already present).
- `states:DescribeExecution` (status display, optional).
- `scheduler:*` not needed (static schedules via CDK); the Scheduler execution role only needs `lambda:InvokeFunction` on the env's functions.
- Explicit **Deny** of `dynamodb:UpdateItem`, `DeleteItem` and `BatchWriteItem` on `table/truffe-pet-health-<env>-audit` for all app roles (immutability, FR-194).
- Explicit **Deny** on the other env's prefix (`*truffe-pet-health-<other-env>-*`) as a guard against a mis-rendered template.

**CFN execution policy updates** (`iam/cdk/cfn-execution-policy.json`, one per env, attached through `cdk bootstrap --qualifier tph<env> --cloudformation-execution-policies`):
- Step Functions state machines, EventBridge rules, Scheduler schedules and groups, SQS, SNS, KMS key creation and key policy, Budgets, CloudWatch dashboards and alarms, Cognito, DynamoDB, S3 (including `s3:PutBucketNotification`, `PutBucketPolicy`, `PutBucketTagging`), Lambda, IAM roles and policies (`iam:CreateRole` etc. only with the permissions boundary condition `iam:PermissionsBoundary` = the env's boundary ARN).
- **Container-image Lambda**: `ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `ecr:GetRepositoryPolicy`, `ecr:SetRepositoryPolicy` on `arn:aws:ecr:eu-west-1:<acct>:repository/cdk-tph<env>-container-assets-<acct>-eu-west-1`.
- **Route 53** on the project zone only (`arn:aws:route53:::hostedzone/<zoneId>`): `ChangeResourceRecordSets` (optionally with `route53:ChangeResourceRecordSetsNormalizedRecordNames` limited to the env's names: `dev.<domain>`, `*.dev.<domain>`, `_dmarc.dev.<domain>`, ... for dev; `app.`, `api.`, `bounce.`, `_dmarc.`, the DKIM `*._domainkey.<domain>` and the ACM validation `_*.<domain>` names for prod), `ListResourceRecordSets`, `GetHostedZone`; `route53:GetChange` on `change/*`.
- **ACM** in eu-west-1 and us-east-1: `RequestCertificate`, `DescribeCertificate`, `DeleteCertificate`, `AddTagsToCertificate`, `ListTagsForCertificate` (condition `aws:RequestTag/Environment = <env>` where supported).
- **SES (v2)**: `CreateEmailIdentity`, `DeleteEmailIdentity`, `GetEmailIdentity`, `PutEmailIdentityMailFromAttributes`, `PutEmailIdentityDkimSigningAttributes`, `PutEmailIdentityConfigurationSetAttributes`, `CreateConfigurationSet`, `DeleteConfigurationSet`, `CreateConfigurationSetEventDestination`, `UpdateConfigurationSetEventDestination`, `DeleteConfigurationSetEventDestination`, `TagResource`, on the env's identity and configuration-set ARNs.
- **API Gateway** custom domains: `apigateway:POST/GET/PATCH/DELETE` on `/domainnames/<apiHost>*` and `/apis/*/mappings*`.
- **CloudFront**: distributions, OAC, response headers policies, with aliases (`cloudfront:*` limited to tagged resources where possible), plus `acm:DescribeCertificate` cross-region use.
- `iam:CreateServiceLinkedRole` limited by `iam:AWSServiceName` to `cognito-idp.amazonaws.com`, `ses.amazonaws.com` and `ops.apigateway.amazonaws.com` (API custom domains).
- SSM parameters and the CDK cross-region-reference custom resources (`/cdk/exports/TruffePetHealth-<Env>-*` in both regions).
- **Removed**: GuardDuty (`CreateMalwareProtectionPlan`, `iam:PassRole` for its role), Secrets Manager for AI keys, WAF.

**Deploy policy** (`iam/github-actions/deploy-policy.json`, per env): `sts:AssumeRole` on `cdk-tph<env>-deploy-role-*`, `-file-publishing-role-*`, `-image-publishing-role-*` (eu-west-1) and `-lookup-role-*` (eu-west-1), plus the deploy and file-publishing roles in us-east-1 (EdgeCert); `s3:PutObject/DeleteObject/ListBucket` on the env's web bucket; `cloudfront:CreateInvalidation` on the env's distribution; `cloudformation:DescribeStacks` on `TruffePetHealth-<Env>-*`. Replaces the `hnb659fds` qualifier references.

**Trust policies** (`iam/github-actions/trust-policy-dev.json`, `trust-policy-prod.json`): the repo's OIDC subject claim is customised to `repo`, `context`, `actor`, `event_name` (ADR-0015). prod: `sub = repo:sktech-msoukah/truffe-pet-health:environment:prod:actor:sktech-msoukah:event_name:workflow_dispatch` (StringEquals). dev: StringLike on `...:environment:dev:actor:*:event_name:push` and `...:event_name:workflow_dispatch`. **Verify the observed `sub` in a dev run before applying** (the repo was created after 2026-07-15 and may also use GitHub's immutable subject format with owner and repo ids). `apply-iam.sh` gains the `gh api -X PUT repos/sktech-msoukah/truffe-pet-health/actions/oidc/customization/sub` step.

**Maintainer policies** (same account, so every statement is env-aware):
- Read-only: both envs; no `kms:Decrypt` on either user-content key, so documents stay unreadable. DynamoDB `GetItem`/`Query` on prod tables denied (the operator uses the back office); allowed on dev.
- Operator: SFN redrive of failed purges, DLQ redrive (including `av-scan`), SES suppression management, Cognito user support, cache invalidation; data fixes on **dev** tables only. Can trigger the `av-definitions-updater` manually.
- Admin: break-glass on both envs, with explicit denies on deleting prod tables, the prod and dev audit tables' items, the prod KMS key (schedule deletion) and the Route 53 zone.

**Other controls**: cdk-nag AwsSolutions in CI (documented suppressions only, for example the container-image Lambda's managed policy for ECR pull if any), `npm audit` high+, Dependabot (npm + the ClamAV base image + GitHub Actions), secret scanning, CSP report-only first in dev and then enforced, security headers tests in the smoke suite.

**Amendment (2026-12-26, spec 006, task T008, D1, D2 and D21).** The role rows above change as follows. Every grant listed here is asserted by a CDK test (D21):
- **`api-documents`**: DynamoDB item actions on `main` and `index/LSI1`; S3 `PutObject` on `uploads/*/docs/*` (presigned POST signer), `GetObject` on `vault/*` (presigned GETs), `DeleteObject` on `vault/*` and `uploads/*/docs/*`; KMS user-content key `GenerateDataKey` and `Decrypt` with `kms:ViaService = s3.eu-west-1.amazonaws.com`; SSM `GetParameter` on `api/cursor-hmac-key` and `api/email-hmac-key`. No `PutObjectTagging`, no SES, no Cognito.
- **`api-contacts`**: DynamoDB item actions on `main`, `index/LSI1` and `index/GSI1`; SSM `GetParameter` on `api/email-hmac-key`. No S3, KMS, SES or Cognito.
- **`doc-processor`** (vault branch, in addition to the photo branch): main table `PutItem`, `DeleteItem` and `ConditionCheckItem` (the documents commit transaction and notifications); S3 `GetObject`, `GetObjectVersion`, `DeleteObject` and `DeleteObjectVersion` on `uploads/*/docs/*`; `PutObject`, `PutObjectTagging` (tag key `scan-status` only) and `DeleteObject` on `vault/*`. The KMS grant is unchanged.
- **Scan gate**: the documents bucket policy exemption for `doc-processor` is widened from `photos/*` to `photos/*` and `vault/*` (D3). The clean-only read gate and the tag-forgery guard are unchanged.

---

**Amendment (2026-12-26, spec 007, plan "IAM impact").** The `extract-page` row is replaced by **`import-worker`**: `bedrock:InvokeModel` on exactly the inference profiles of `ai.allowedModels` (`eu.amazon.nova-lite-v1:0`, `eu.amazon.nova-2-lite-v1:0`, `eu.anthropic.claude-haiku-4-5-20251001-v1:0`) and on the matching `arn:aws:bedrock:eu-*::foundation-model/<id>` with `ArnLike bedrock:InferenceProfileArn` = those profiles; no `InvokeModelWithResponseStream`; S3 `GetObject` on `imports/*` and `vault/*/pages/*`; DynamoDB item actions and `Query`; self-invoke. **`api-imports`**: presign `PutObject` on `uploads/*/imports/*`, `GetObject` on `imports/*` and `vault/*`, deletes on `imports/*` and `uploads/*/imports/*`, SSM `imports/extractor-mode` (dev), `lambda:InvokeFunction` on `import-worker` and `doc-processor`; no Bedrock, no `states:StartExecution`. **`doc-processor`**: imports staging reads and deletes, `PutObject`/`PutObjectTagging` (`scan-status`) on `imports/*`, invoke `import-worker`. The boundary is unchanged (its EU-only Bedrock statements already cover the narrowed role). Operator maintainer policy: `ssm:PutParameter`/`GetParameter` on the dev `extractor-mode` parameter, read on `imports-failed`.

**Amendment (2026-12-28, spec 008, plan "IAM impact").** New role **`api-feedback`** (`AppFunction`, env permissions boundary; the boundary is expected unchanged, T006 verifies): DynamoDB `GetItem`, `PutItem`, `UpdateItem`, `Query` and `BatchGetItem` on `main`, and `Query` on `index/GSI2`. No `LeadingKeys` restriction is possible, because the function reads `IMPORT#*` and `USER#*`; no `DeleteItem`, no `Scan`. `PutItem` on the audit table, also inside the resolve transaction. S3 `GetObject` on `imports/*/pages/*` and `vault/*/pages/*` only (presign and `HeadObject`). KMS user-content key `Decrypt` through S3 (`kms:ViaService = s3.eu-west-1.amazonaws.com`). SSM `GetParameter` on the cursor HMAC key and the rate-limit key. Cognito `AdminGetUser` and `AdminListGroupsForUser` for the staff guard. No S3 write, no tagging, no Bedrock, no SES. It is the only staff path to a document page (FR-212, §6.2).

**`api-admin`** gains the `AISPEND#*` key prefix in `ADMIN_LEADING_KEYS` (read for the spend gauge; `CONFIG#*` was already allowed), and one transaction across `main` (`CONFIG#ai`) and the audit table. The audit-table explicit deny of `UpdateItem`, `DeleteItem` and `BatchWriteItem` is unchanged. The CFN execution policy and the maintainer policies are expected unchanged.

**As built (2026-12-28, spec 008, T042).** The sentence "No `LeadingKeys` restriction is possible" above is superseded. `api-feedback` has a `dynamodb:LeadingKeys` allow-list on `main` (`infra/lib/constructs/feedback.ts`, with a `Null` guard): reads (`GetItem`, `BatchGetItem`, `Query`) on `USER#*`, `IMPORT#*` and `RATE#*`; writes (`PutItem`, `UpdateItem`) on `USER#*` and `RATE#*` only. The table ARN is the resource, plus `index/GSI2` for `Query`. `api-admin` reads `AISPEND#*`. `SYS#*` is deliberately absent from its allow-list (DM-8).

**Amendment (2026-12-29, spec 009, plan "IAM impact").** New role **`api-rules`**: DynamoDB item actions (`GetItem`, `PutItem`, `UpdateItem`, `DeleteItem` for draft discard) and `Query` on `main` with `LeadingKeys` `RULES#*`, `RATE#*`, plus `GetItem` only with `LeadingKeys` `USER#*` (the editor's display name); audit `PutItem` (also in transactions); Cognito staff-guard reads; SSM rate-limit key; no index, S3, KMS, Bedrock or SES. New role **`rules-staleness-job`**: `GetItem`/`Query` on `RULES#*`, `PutItem`/`UpdateItem` on `USER#*` (in-app notifications), **`cognito-idp:ListUsersInGroup`** on the user pool (new to the app roles: the boundary may need it, spec 009 T008). `api-records` and `api-reminders` read `RULES#*` with their existing table statements. One Scheduler execution role (CD-1).

## 18. Native mobile readiness (v2-mobile, ADR-0008)

The MVP keeps these properties so that the Capacitor wrap needs no API redesign:
1. **Bearer-token API, no cookies, no CloudFront-only behaviour.** The API is on its own domain (`api.<domain>` in prod, ADR-0014, or the execute-api URL without a domain), with CORS ready for `capacitor://localhost` and `https://localhost`.
2. **Auth**: Amplify Auth v6 SRP works inside Capacitor WebViews. A separate public `mobile` app client and deep-link callbacks are added in v2 without touching the web client. Token storage moves to secure storage (Keychain/Keystore) through a Capacitor plugin.
3. **Uploads** use presigned POST from `fetch`/`FormData`, which works with native camera output (Capacitor Camera/File Picker, FR-209).
4. **Notification channels are generic** (`email | webpush | native`), and the device-registration contract is platform-tagged (`/v1/devices {platform: web|ios|android, token}`). v1.1 web push and v2 native push (FCM/APNs through Amazon SNS mobile push, or direct) plug into the same sweep.
5. **Links in emails** are `https://<web-domain>/...` paths that can later be associated with the apps (App Links / Universal Links).
6. **No browser-only assumptions** in shared code. Web APIs (Share, Notifications, Service Worker) sit behind small adapters in `apps/web/src/platform/`, so v2 swaps in Capacitor implementations.
7. The PWA service worker is disabled inside the native shell (Capacitor serves the bundled assets).

---

## 19. Risks and open technical points

| Risk | Mitigation |
|---|---|
| Lite models may fail the NFR-026 accuracy bar on handwriting and stamps | Benchmark harness early (slice 007) against every candidate in `allowedModels`. The `escalationModelId` option exists. The owner decides whether to raise the cap |
| Bedrock model availability or quota in the `eu.` profiles (shared by dev and prod in one account) | Pin the model ids. Check `get-inference-profile` destinations at benchmark time. Keep dev concurrency at 2. Request a quota increase before launch |
| ClamAV: lower detection rate than commercial engines; cold starts of 20-40 s; arm64 image build under QEMU | Defence in depth (magic-byte validation, re-encoding, no executable types, short presigned URLs). The import `Prepare` waits up to 3 minutes. x86_64 fallback is a one-line change. Definitions-age and error alarms |
| ClamAV CDN rate limiting of `freshclam` | 6-hour schedule with incremental CDIFF updates, one updater per env; alarm on 2 consecutive failures; stale > 48 h alarm |
| One shared account: account-wide quotas, SES reputation and a broad principal reach both envs (ADR-0016) | Per-env bootstrap qualifiers, boundaries, KMS keys and deploy roles; dev recipient allow-list; low dev concurrency; denies on prod deletions |
| Domain not provided yet (state.json known issue) | Fallback to `*.cloudfront.net`, `execute-api`, Cognito default email and the SES sandbox for dev. Prod synth requires the domain (`requireDomain`) |
| SES production access not yet granted | Request it once the domain identity is verified (runbook, 000/004). Prod launch is blocked until granted (011) |
| GitHub OIDC subject format (immutable format for new repos; `actor` in the custom template not documented with an example) | Verify the observed `sub` in 000 before applying the trust policies. Fallback: workflow guard only, residual risk accepted while the owner is the only collaborator (ADR-0015) |
| Cognito trigger-based lockout semantics (abandoned attempts count as failures) | Accepted. Documented in spec 001 |
| No AWS WAF (ADR-0012) | App-level rate limits and Cognito protections; revisit if abuse shows in the audit metrics |
| Legal wording and publisher identity (open questions 1, 2) | Content is externalised (legal documents versioned in DynamoDB/markdown), so no code change is needed when the wording arrives |

---

## 20. ADR index

| ADR | Title | Status |
|---|---|---|
| [0001](../adr/0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](../adr/0002-dynamodb-table-strategy.md) | DynamoDB: main single table + append-only audit table; dev provisioned, prod on-demand | Accepted |
| [0003](../adr/0003-async-job-orchestration.md) | Step Functions for multi-step jobs, SQS + Lambda for single-step (`import-pipeline` part superseded by 0019) | Accepted (amended 2026-12-26) |
| [0004](../adr/0004-ai-provider-abstraction-bedrock-eu-default.md) | AI extraction on Bedrock EU only, admin-selectable pinned model ids, lite model default | Accepted |
| [0005](../adr/0005-gemini-alternative-provider.md) | Gemini alternative provider | **Rejected** (owner, 2026-11-28) |
| [0006](../adr/0006-reminder-scheduling-periodic-sweep.md) | Reminder scheduling: notification entries + 5-minute sweep | Accepted |
| [0007](../adr/0007-versioned-data-driven-rules-engine.md) | Rules engine: rule types in code, values in immutable versioned data | Accepted |
| [0008](../adr/0008-pwa-first-then-capacitor.md) | PWA first, Capacitor wrapper in v2-mobile | Accepted |
| [0009](../adr/0009-malware-scanning-guardduty-s3.md) | Malware scanning with a ClamAV container-image Lambda (GuardDuty rejected) | Accepted (option B) |
| [0010](../adr/0010-authentication-flows-cognito.md) | Cognito flows: custom UI, server-gated sign-up, trigger lockout | Accepted |
| [0011](../adr/0011-application-log-retention-30-days.md) | Application log retention 30 days in prod (NFR-020 vs skill baseline) | Accepted (owner) |
| [0012](../adr/0012-rate-limiting-without-waf.md) | Rate limiting in the app; no AWS WAF in the MVP | Accepted / WAF Rejected |
| [0013](../adr/0013-user-content-encryption-kms-cmk.md) | User content encrypted with a customer-managed KMS key | Accepted |
| [0014](../adr/0014-domain-dns-certificates-email.md) | Route 53 domain in the same account: CDK-managed DNS, ACM, aliases, SES identity, Cognito email through SES, fallback without a domain | Accepted (owner) |
| [0015](../adr/0015-prod-deployment-gate-free-github-plan.md) | Prod deployment gate on the free GitHub plan: owner-only `workflow_dispatch`, enforced in the workflow and the OIDC trust policy | Accepted (owner) |
| [0016](../adr/0016-single-shared-aws-account-dev-prod.md) | One shared AWS account for dev and prod, isolated by prefix, stacks, bootstrap qualifier and IAM | Accepted (owner) |
| [0017](../adr/0017-primary-region-eu-west-1.md) | Primary AWS region: eu-west-1 (Ireland) | Accepted (owner) |
| [0018](../adr/0018-legal-documents-as-versioned-repository-content.md) | Legal documents as versioned repository content (no `LegalDocumentVersion` items) | Accepted (owner, 2026-12-22, spec 002) |
| [0019](../adr/0019-import-pipeline-async-lambda-chain.md) | AI import pipeline: event-driven asynchronous Lambda chain instead of a Step Functions state machine (amends ADR-0003) | Accepted (spec 007, 2026-12-26) |
| [0020](../adr/0020-doc-processor-parser-isolation.md) | Doc-processor parser isolation: shared process with compensating controls for the MVP, renderer with no data rights in v1.1 (006 M-1, FU7-10) | Proposed (owner sign-off pending, OA-10) |
