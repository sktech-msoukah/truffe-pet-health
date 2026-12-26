# Feature Specification: Platform foundation

**Feature Branch**: `000-platform-foundation`
**Created**: 2026-11-28
**Status**: Ready for implementation
**Input**: Feature map row 0 (`docs/architecture/feature-map.md` v1.1), architecture v1.1 (eu-west-1), ADR-0002 to ADR-0017, `iam/README.md` ("What the infra code must respect"), orchestrator brief of 2026-11-28.

## Scope and traceability notes

- Slice 000 owns **no product FR and no product US** (feature map, allocation rule 6). It owns the **NFR baseline** listed in the feature map: NFR-005, NFR-007, NFR-009, NFR-012, NFR-013, NFR-017, NFR-020, NFR-024, NFR-029, NFR-030, NFR-031. Their text is copied verbatim below with the original IDs.
- Because there are no product stories, this spec uses **platform stories `PLT-xx`** and **platform requirements `PFR-xxx`**. They are local to slice 000, derived only from the NFRs and the accepted ADRs, and never replace a product ID. Every PFR cites the NFR(s) and ADR(s) it implements. Tasks and test names cite `PLT`, `PFR` and `NFR` IDs.
- NFR-010 (zero cross-account) is owned by every slice from 001. 000 only delivers the **test harness** for it (PFR-026); it is not claimed as verified here.
- Product behaviour of Cognito (sign-up, sign-in, lockout, MFA: FR-001 to FR-015) belongs to 001. 000 creates the **user pool skeleton** with the settings those FRs need (PFR-016), and tests the settings, not the behaviour.

### NFRs in scope (copied from `docs/product/02-product-definition.md`)

- **NFR-005** User-facing availability MUST be ≥ 99.5% per month (MVP); planned maintenance MUST happen outside 07:00-23:00 Europe/Paris and be announced in-app 24 h ahead.
- **NFR-007** Recovery point objective ≤ 24 h (target ≤ 5 min for records) and recovery time objective ≤ 8 h; documents MUST be stored with high durability; a restore test MUST be performed before public launch and every 6 months.
- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-012** Uploaded files MUST be checked for malware before they are displayed, downloaded or sent to AI processing; infected files MUST be rejected and the user informed.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-017** All personal data, documents, backups, logs and AI processing MUST stay in the EU/EEA (France preferred); no transfer outside the EEA; AI processing MUST use only the single EU-hosted AI processor, in an EU region; every processor MUST be bound by a data processing agreement and MUST NOT use the data for training or product improvement.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-029** The system MUST produce structured logs with a correlation identifier per request and per background job, metrics and alerts for: error rate > 1% over 5 minutes, failed or late reminder sending, AI import failure rate > 10% over 1 hour, email bounce rate > 2% or complaint rate > 0.1%, AI spend at 80% of cap, and cost budget thresholds; dashboards MUST be available to operators.
- **NFR-030** Email deliverability: sending domain authenticated (sender policy, domain signature, domain policy aligned); bounce rate < 2% and complaint rate < 0.1%.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).

What 000 verifies of each NFR (the rest is verified by the slices named in architecture §16):

| NFR | Part verified in 000 | Verified later |
|---|---|---|
| NFR-005 | managed multi-AZ services only, `/v1/health` + post-deploy smoke test, API 5xx alarm | 011 (availability report) |
| NFR-007 | PITR 35 days on prod tables, deletion protection, RETAIN, S3 versioning of documents | 011 (restore drill) |
| NFR-009 | TLS 1.2+ (with a domain), HSTS, strict CSP, encryption at rest everywhere, `enforceSSL`, JWT authorizer by default, Zod at the handler boundary, Cognito password policy settings | 001, 006, 011 (ASVS review) |
| NFR-012 | ClamAV engine, S3 → SQS trigger, `scan-status` tags, `ScanCompleted` event, scan-gate bucket policy, EICAR self-test, AV alarms | 003, 006, 007 (consumers) |
| NFR-013 | runtime config with public ids only, permissions boundary on every role, one role per function, `grant*`, no Scan, cdk-nag, per-env isolation | 002, 007 |
| NFR-017 | every regional resource in eu-west-1, us-east-1 holds only the CloudFront certificate, Bedrock boundary statements unchanged | 007, 008 |
| NFR-020 | every log group 30 days, bucket lifecycles (uploads 31 d; `uploads/` noncurrent versions 1 d, expired delete markers removed, so an upload is fully gone within about 32 d; exports 7 d, summaries 1 d, noncurrent 30 d), PITR 35 d | every slice (registry) |
| NFR-024 | browserslist + Vite build target, Playwright projects Chromium/Firefox/WebKit and a 320 px viewport on the shell | 001, 011 |
| NFR-029 | Powertools structured logs with correlation id, error-rate alarm, AV alarms, budget alerts, operator dashboard | 004, 007, 008 |
| NFR-030 | SES domain identity with Easy DKIM, custom MAIL FROM (SPF), DMARC record, configuration set (domain mode) | 004, 011 |
| NFR-031 | serverless only (no VPC/NAT/EC2), dev DynamoDB inside the free tier, per-env and account budgets at 50/80/100% | 008, 011 |

### Carry-forward items (orchestrator brief) and where they land

| # | Item | Lands in |
|---|---|---|
| CF-1 | The default EventBridge bus is shared by dev and prod: every rule filters on env | PFR-012, invariant test in T026 |
| CF-2 | Tag conditions in the CFN execution policies are unconfirmed for some actions: runbook procedure to relax only the failing statement after an AccessDenied | PFR-025, T077 |
| CF-3 | The permissions boundaries are near their size limit: the IAM review reports the remaining budget | PFR-024, T070 |
| CF-4 | The project `CLAUDE.md` deploy line is already updated | T001 (done) |

## User Scenarios & Testing *(mandatory)*

### PLT-01 - Developer runs every quality gate locally without AWS credentials (Priority: P1)

A developer clones the repository, runs `npm ci`, then `npm run lint`, `npm run typecheck`, `npm test` and `npm run synth` (and the prod synth) with no AWS credentials and no Docker daemon, and all of them pass.

**Why this priority**: every later slice depends on these gates (constitution VII, skill §8). CI runs the same commands without credentials.

**Independent Test**: on a clean checkout with `AWS_*` variables unset and `CDK_DOCKER=false`, run the commands; they exit 0.

**Acceptance Scenarios**:

1. **Given** a clean checkout and no AWS credentials, **When** the developer runs `npm run lint && npm run typecheck && npm test`, **Then** every workspace (`apps/web`, `services/api`, `services/av-scanner`, `packages/shared`, `infra`, `tests`) runs its own script and all pass.
2. **Given** no AWS credentials and `CDK_DOCKER=false`, **When** the developer runs `npx cdk synth -c env=dev` in `infra/`, **Then** the synth succeeds with no context lookup, no Docker call and no cdk-nag error, and every template uses the `tphdev` qualifier.
3. **Given** the same setup, **When** the developer runs `npx cdk synth -c env=prod`, **Then** the synth fails with a message that names ADR-0014 and the `-c allowNoDomain=true` override; **When** the developer runs `npx cdk synth -c env=prod -c allowNoDomain=true`, **Then** it succeeds with the `tphprod` qualifier.
4. **Given** `CDK_QUALIFIER=tphprod` in the environment, **When** the developer synthesises `-c env=dev`, **Then** the synth fails with a qualifier-mismatch error.

---

### PLT-02 - Maintainer deploys dev from `main` through OIDC (Priority: P1)

A merge to `main` runs `deploy.yml`, which authenticates to AWS with OIDC only, deploys every dev stack with the `tphdev` qualifier, builds the arm64 scanner image, publishes the web app with its runtime `config.json`, runs the scanner self-test and the smoke tests. Before the AWS variables exist, the workflow skips the deploy with a notice and still prints the OIDC subject claim.

**Why this priority**: the pipeline is the only way to reach AWS (constitution XI) and must be proven before any product slice.

**Independent Test**: push to `main` with and without the GitHub environment variables; inspect the run.

**Acceptance Scenarios**:

1. **Given** the `dev` environment has no `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION` or `CDK_QUALIFIER`, **When** a commit lands on `main`, **Then** the tests and the OIDC claims job run, the claims job prints the token's `sub`, `aud`, `repository`, `environment`, `actor`, `actor_id`, `ref`, `event_name` and `job_workflow_ref` (never the token), compares `sub` with `iam/github-actions/trust-policy-dev.json`, and the deploy job ends with a "skipping deploy" notice and a green status.
2. **Given** the variables are set and the bootstrap is done, **When** a commit lands on `main`, **Then** `cdk deploy --all -c env=dev` runs with the `tphdev` roles, the web app and `config.json` are published, the CloudFront cache is invalidated, the AV self-test returns `PASS` (or `PENDING_DEFINITIONS` on the very first deploy, reported as a warning), and the smoke tests pass.
3. **Given** any run, **When** the workflow file is inspected, **Then** no AWS access key or secret is referenced, `permissions` grants `id-token: write` only to the jobs that need it, and `concurrency` is per environment without cancel-in-progress for prod.

---

### PLT-03 - Visitor loads the bilingual app shell over HTTPS with security headers (Priority: P1)

A visitor opens the dev web URL (`https://<id>.cloudfront.net` without a domain, `https://dev.<domain>` with one) and sees the Truffe shell in French or English, can switch language, navigate with the keyboard, and install the PWA. The response carries HSTS, a strict CSP and the other security headers. Deep links (for example `/app/anything`) load the shell.

**Why this priority**: the shell is the base for every UI slice and the CSP must be strict from day one (NFR-009, NFR-021).

**Independent Test**: Playwright against `vite preview` locally (a11y, language switch, 320 px) and the smoke test against the deployed URL (headers, `config.json`).

**Acceptance Scenarios**:

1. **Given** the deployed shell, **When** the visitor requests `/`, `/app/dashboard` and `/admin`, **Then** each returns the shell `index.html` with status 200, and `/config.json` returns a document that validates against `RuntimeConfigSchema`.
2. **Given** any response from CloudFront, **Then** it carries `Strict-Transport-Security` (max-age ≥ 31536000, includeSubDomains), `Content-Security-Policy` without `unsafe-inline`/`unsafe-eval` in `script-src`, `X-Content-Type-Options: nosniff`, `frame-ancestors 'none'` and `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and a `Permissions-Policy`.
3. **Given** a browser language of English, **When** the shell loads, **Then** it renders in English; **When** the visitor switches to French, **Then** the shell re-renders in French and the choice persists across reloads.
4. **Given** the Chromium, Firefox and WebKit projects and a 320 px viewport, **When** the axe scan runs on the shell, **Then** it reports no WCAG 2.1 A/AA violation.
5. **Given** `config.json` is missing or invalid, **When** the shell starts, **Then** it shows an accessible, bilingual "configuration unavailable" message instead of a blank page.

---

### PLT-04 - Client calls the API: public health, everything else behind the JWT authorizer (Priority: P1)

A client calls `GET /v1/health` without a token and gets `200` with the health document. Any other route requires a Cognito access token from the web app client: `GET /v1/platform/whoami` without a token returns `401`, with a valid token returns the caller's `sub` and groups. CORS allows only the configured origins.

**Why this priority**: the authorizer-by-default rule must be enforced by construction before any business route exists (NFR-009, skill §5).

**Independent Test**: handler unit tests, CDK assertions on routes, and the smoke/acceptance tests against dev.

**Acceptance Scenarios**:

1. **Given** the deployed API, **When** a client calls `GET /v1/health`, **Then** it gets `200` with `{ status: "ok", service: "truffe-pet-health", env, version, time }` and an `x-correlation-id` header.
2. **Given** no `Authorization` header, **When** a client calls `GET /v1/platform/whoami`, **Then** API Gateway returns `401`.
3. **Given** a valid access token of the web client, **When** a client calls `GET /v1/platform/whoami`, **Then** it gets `200` with `{ sub, groups, tokenUse: "access" }`.
4. **Given** a CORS preflight from an origin not in the allow-list, **Then** the response carries no `Access-Control-Allow-Origin`; from an allowed origin, it echoes that origin.
5. **Given** the synthesised Api stack, **Then** every route except the public allow-list (`GET /v1/health`) has `AuthorizationType: JWT` with the Cognito issuer and the web client id as audience.
6. **Given** a handler error, **Then** the body follows `{ code, message, details? }` with no stack trace, and the log line carries the correlation id.

---

### PLT-05 - Every uploaded object is scanned and gated before anyone can read it (Priority: P1)

When an object lands under `uploads/` or `vault/` of the documents bucket, the ClamAV scanner scans it, tags it `scan-status=clean|infected|error`, and publishes a `ScanCompleted` event on the default bus with the env in the detail. Until the tag is `clean`, nobody except the scanner role can read the object, and nobody except the scanner and `doc-processor` roles can write object tags.

**Why this priority**: slice 003 accepts the first user uploads (feature map rule 6); the gate must exist before it (NFR-012).

**Independent Test**: scanner unit tests with mocked `clamd` and AWS SDK, CDK assertions on the bucket policy, and the dev-only self-test Lambda (EICAR + clean file) run by `deploy.yml` after each dev deploy.

**Acceptance Scenarios**:

1. **Given** the EICAR test file is uploaded to `uploads/selftest/<run>/`, **When** the scan completes, **Then** the object is tagged `scan-status=infected`, a `ScanCompleted` event with `status: "infected"` and the env is published, and a `GetObject` by the self-test role is denied.
2. **Given** a clean text file is uploaded, **When** the scan completes, **Then** it is tagged `scan-status=clean` and a `GetObject` by the self-test role succeeds.
3. **Given** a clean object, **When** the self-test role calls `PutObjectTagging` to change `scan-status`, **Then** the call is denied.
4. **Given** an object that already carries a `scan-status` tag, **When** its `ObjectCreated` event reaches the scanner, **Then** the scanner skips it (no rescan, no event).
5. **Given** the definitions bucket is empty (first deploy), **When** a scan message arrives, **Then** the scanner fails the message (SQS retry, then DLQ) without tagging, and the self-test reports `PENDING_DEFINITIONS`.
6. **Given** the definitions updater runs every 6 hours and once after each deploy, **Then** `manifest.json` is refreshed and the metric `DefinitionsAgeHours` is published; an alarm fires above 48 h or when the metric is missing.

---

### PLT-06 - Data stores are created with production-grade protection and a free dev footprint (Priority: P1)

The main and audit tables exist with the keys, LSIs, GSIs, TTL and stream of `data-model.md`; the documents, exports and AV definitions buckets exist with encryption, lifecycle and versioning; user content is encrypted with the env's KMS CMK. Dev stays inside the DynamoDB always-free tier; prod has PITR 35 days, deletion protection and RETAIN.

**Why this priority**: LSIs cannot be added later (data-model §3), and data protection settings must be right before data exists (NFR-007, NFR-020).

**Independent Test**: CDK assertions on both env templates.

**Acceptance Scenarios**:

1. **Given** the dev templates, **Then** both tables are `PROVISIONED` with fixed capacities summing to ≤ 25 RCU and ≤ 25 WCU (bases plus GSIs), with no `AWS::ApplicationAutoScaling::*` resource, PITR off, deletion protection off, `DeletionPolicy: Delete`.
2. **Given** the prod templates, **Then** both tables are `PAY_PER_REQUEST` with the maximum throughput of data-model §13 on the table and each GSI, PITR on with `RecoveryPeriodInDays: 35`, deletion protection on, `DeletionPolicy: Retain`.
3. **Given** any template, **Then** every bucket has Block Public Access, a `aws:SecureTransport=false` Deny, `BucketOwnerEnforced`, and encryption (KMS CMK with bucket key for documents and exports, SSE-S3 for web and definitions); documents has versioning and the lifecycle of architecture §8.3; prod buckets have no auto-delete custom resource.
4. **Given** the KMS key policy, **Then** key rotation is on and data-plane use (`Decrypt`, `GenerateDataKey*`, `ReEncrypt*`) is denied to every principal that is not a role of the same env (`TruffePetHealth-<Env>-*` or `truffe-pet-health-<env>-*`).
5. **Given** every IAM policy in every template, **Then** none allows `dynamodb:Scan` or `dynamodb:PartiQL*`.

---

### PLT-07 - Operators are alerted on errors, scanner health and cost (Priority: P2)

Operators subscribe to the env's SNS alarm topic. Alarms fire on API 5xx > 1% over 5 minutes and on the AV conditions of ADR-0009. Budgets alert at 50/80/100% (dev $20, prod $60 on the `Environment` tag, and in prod the $80 account budget). A dashboard shows the platform metrics.

**Why this priority**: required by NFR-029/NFR-031 but not blocking the other stories.

**Independent Test**: CDK assertions on alarms, budgets and dashboard.

**Acceptance Scenarios**:

1. **Given** the dev templates, **Then** the alarm topic `truffe-pet-health-dev-alarms` exists, every alarm (`truffe-pet-health-dev-*`) targets it, and the budget `truffe-pet-health-dev-monthly` ($20, tag filter `Environment=dev`) has notifications at 50, 80 and 100% to the topic.
2. **Given** the prod templates, **Then** the budget `truffe-pet-health-prod-monthly` is $60 and `truffe-pet-health-prod-account` is $80 with the same thresholds; dev has no account budget.
3. **Given** `alarmEmail` is configured, **Then** the topic has an email subscription; when it is not, the synth emits a warning and no subscription.

---

### PLT-08 - Only the owner can deploy prod, by manual dispatch (Priority: P2)

Prod deploys only from `workflow_dispatch` with `environment=prod`, started and triggered by `sktech-msoukah`, on `main` or a `v*` tag. Tags never deploy. The prod role's trust policy enforces the same actor (ADR-0015).

**Why this priority**: prod is not deployed in 000, but the gate must exist before the first release.

**Independent Test**: a workflow contract test parses `deploy.yml`; manual review of the trust policy.

**Acceptance Scenarios**:

1. **Given** `deploy.yml`, **Then** its triggers are `push` on `main` and `workflow_dispatch` only (no `tags`).
2. **Given** a dispatch with `environment=prod` by another actor, or a re-run triggered by another actor, **Then** the guard job fails before any AWS credential is requested.
3. **Given** a dispatch with `environment=prod` on a branch other than `main` and not a `v*` tag, **Then** the guard fails.

---

### PLT-09 - Adding the domain later is a configuration change (Priority: P2)

When the owner provides `domain.name` and `domain.hostedZoneId`, a redeploy creates the us-east-1 certificate, the CloudFront and API aliases, the SES domain identity with DKIM, MAIL FROM and DMARC, and switches Cognito email to SES. Without a domain, dev works on the default AWS hostnames.

**Why this priority**: the domain is not known yet; dev must ship without it (ADR-0014).

**Independent Test**: CDK assertions in "domain mode" (synth with `-c domainName=example.org -c hostedZoneId=Z0000000000000000TEST`) and in fallback mode.

**Acceptance Scenarios**:

1. **Given** fallback mode, **Then** no `EdgeCert` stack, no certificate, no alias, no API custom domain and no Route 53 record is synthesised; Cognito uses `COGNITO_DEFAULT` email; the SES email-address identity exists only when `fallbackFromEmail` is set.
2. **Given** domain mode for dev, **Then** `TruffePetHealth-Dev-EdgeCert` (us-east-1) holds only the ACM certificate for `dev.<domain>`, the Web stack uses it with the alias and A/AAAA records, the Api stack has the regional certificate and custom domain `api.dev.<domain>`, Messaging has the SES identity `dev.<domain>` with MAIL FROM `bounce.dev.<domain>` and the TXT record `_dmarc.dev.<domain>`, and Cognito sends from `no-reply@dev.<domain>` through SES with the env's configuration set.
3. **Given** domain mode, **Then** the hosted zone is imported by attributes (no lookup) and no record is written at the apex.

---

### PLT-10 - First-time setup and operations are documented (Priority: P3)

The owner follows one runbook to bootstrap the account, set the GitHub variables, run the first dev deploy, verify the OIDC subject, react to a first-deploy AccessDenied, add the domain, request SES production access, enable Bedrock model access and cost-allocation tags, and dispatch a prod deploy.

**Why this priority**: needed before the first deploy, but it does not block the code.

**Independent Test**: review by qa-acceptance-tester against the checklist of PFR-025.

**Acceptance Scenarios**:

1. **Given** the runbook, **Then** it contains every section listed in PFR-025, with copy-paste commands that use the `tphdev`/`tphprod` qualifiers and the eu-west-1/us-east-1 regions.
2. **Given** a first dev deploy fails with `AccessDenied` on an ABAC-conditioned action, **Then** the runbook tells the owner how to find the action in the CloudFormation events, which statement of which `iam/cdk/cfn-execution-policy-dev-*.json` part to relax (and only that one), how to re-apply with `apply-iam.sh`, and to add a changelog line.

### Edge Cases

- **No domain in prod**: synth fails unless `-c allowNoDomain=true` (non-public smoke deploy only). The error names the flag and ADR-0014.
- **No account id**: synth uses, in order, `-c account=`, `infra/config/shared.ts` `account`, `CDK_DEFAULT_ACCOUNT`, then the dummy `000000000000` with a warning annotation. A deploy with the dummy cannot happen: the CDK CLI refuses an env account that differs from the credentials.
- **Qualifier mismatch**: `CDK_QUALIFIER` or `-c qualifier` different from the env config fails the synth.
- **Docker absent**: synth and unit tests never call Docker. CI sets `CDK_DOCKER=false` so an accidental Docker call (for example a `NodejsFunction` falling back to Docker bundling) fails loudly.
- **Account Lambda concurrency quota of 10** (new accounts): no reserved concurrency is used; the scanner is limited with the SQS event source `maxConcurrency` (dev 2, prod 5). The runbook tells the owner to check `aws lambda get-account-settings` and request a quota increase before launch.
- **First deploy, no definitions yet**: the updater runs once after deploy (asynchronous trigger) and every 6 hours; the scanner never tags without definitions; the `DefinitionsAgeHours` alarm is in ALARM until the first successful update (expected, documented).
- **Object larger than the engine limit** or encrypted archive: tagged `error` (`Heuristics.Limits.Exceeded`) or `infected` (`Heuristics.Encrypted.*`) per ADR-0009; never `clean`. (updated after dev run, 2026-12-26, 006 R-17) Consumers may show an encrypted verdict to the user as "password-protected" (signature prefix `Heuristics.Encrypted.`), never as readable; it emits no scan metric and does not trip the infected alarm.
- **Duplicate S3 events** (SQS at-least-once): rescanning is idempotent; already tagged objects are skipped.
- **Events of the other env on the shared default bus**: every rule pattern matches `detail.env` and the env's bucket name, so dev events never reach prod targets.
- **EICAR string in the repository**: the self-test builds the EICAR string at runtime from fragments so that workstation antivirus (Windows Defender) does not quarantine source files.
- **CloudFront default certificate** (fallback mode): the minimum TLS version cannot be set on `*.cloudfront.net`; TLSv1.2_2021 applies only with the custom certificate. Accepted for dev; prod requires a domain.
- **API Gateway generated errors** (`401` from the authorizer, `404` for unknown routes) have the body `{"message": "..."}`, not the app error model; the contract documents it and clients rely on the status code.
- **Missing `alarmEmail` / `fallbackFromEmail`**: synth succeeds with a warning; alarms and budgets publish to the topic without subscribers; no SES identity in dev fallback mode.

## Requirements *(mandatory)*

### Platform functional requirements

- **PFR-001** (Monorepo, constitution V/VII) The repository MUST be an npm-workspaces monorepo with the workspaces `apps/web`, `services/api`, `services/av-scanner`, `packages/shared`, `infra` and `tests`, TypeScript 5.x `strict` everywhere, ESLint 9 flat config with typescript-eslint (type-checked rules, `no-explicit-any` as error), Prettier and Vitest. Every workspace MUST define `lint`, `typecheck` and `test` scripts (and `build` where it produces an artifact) so that the root scripts run them all.
- **PFR-002** (CDK app, ADR-0016, NFR-013) The CDK app MUST synthesise exactly one env per invocation (`-c env=dev|prod`), name stacks `TruffePetHealth-<Env>-<Stack>`, use `DefaultStackSynthesizer({ qualifier })` with the env's `cdkQualifier` (`tphdev`/`tphprod`, overridable only by an equal `-c qualifier` or `CDK_QUALIFIER`), apply `PermissionsBoundary.of(app)` with `truffe-pet-health-<env>-app-permissions-boundary`, and tag every stack with `Project=truffe-pet-health`, `Environment=<env>`, `ManagedBy=cdk`, `Repository=sktech-msoukah/truffe-pet-health`.
- **PFR-003** (Credential-free synth, skill §7) `cdk synth` and every unit test MUST run without AWS credentials, without context lookups (no `fromLookup`, no `cdk.context.json` dependency) and without Docker. Lambda code is bundled with local esbuild; container images are only built at asset publishing time (`cdk deploy`).
- **PFR-004** (Domain fallback, ADR-0014) `domain` is optional in `infra/config/shared.ts` and may be overridden by `-c domainName= -c hostedZoneId=`. Without it the stacks MUST use the fallback of ADR-0014 §6. Prod config has `requireDomain: true`: the prod synth MUST fail with an explicit error unless `-c allowNoDomain=true`.
- **PFR-005** (EdgeCert, ADR-0014, NFR-017) `TruffePetHealth-<Env>-EdgeCert` MUST exist only in domain mode, in us-east-1, and contain only the DNS-validated ACM certificate for the env's web host (plus the CDK cross-region reference resources). Every other stack MUST be in eu-west-1.
- **PFR-006** (Tables, ADR-0002, data-model §2/§3/§13/§15, NFR-007, NFR-031) The main and audit tables MUST be created with the classic `aws-dynamodb.Table` construct, the keys, LSIs, GSIs, projections, TTL attribute and stream of data-model §15; dev with the fixed provisioned capacities of data-model §13 (total 25/25, no auto scaling); prod on-demand with the maximum throughput of §13/§15, PITR with a 35-day recovery period, deletion protection and RETAIN. Table names, ARNs and the stream ARN are exported as stack outputs and SSM String parameters under `/truffe-pet-health/<env>/data/`.
- **PFR-007** (Buckets, architecture §8.3, NFR-009, NFR-020) The buckets `documents`, `exports` and `av-definitions` (Data stack) and `web` (Web stack) MUST be named `truffe-pet-health-<env>-<name>-<account>`, private (Block Public Access, `BucketOwnerEnforced`), `enforceSSL`, encrypted (documents and exports with the user-content CMK and S3 Bucket Key; web and definitions SSE-S3), with the lifecycle rules of architecture §8.3 (`uploads/` 31 days, `vault/` originals to Standard-IA after 30 days, noncurrent versions 30 days (`uploads/` noncurrent versions 1 day, with expired delete markers removed, so an upload is fully gone within about 32 days, per NFR-020), abort multipart 1 day, `exports/` 7 days, `summaries/` 1 day), versioning on documents only, CORS on documents (`GET`, `POST`, app origins only), and `autoDeleteObjects` in dev only.
- **PFR-008** (KMS, ADR-0013, NFR-009, NFR-013) The Foundation stack MUST create one CMK per env, alias `alias/truffe-pet-health-<env>-user-content`, rotation on, `RETAIN` in prod. The key policy keeps the account-root delegation (IAM decides who may use it) and adds a Deny of `kms:Decrypt`, `kms:GenerateDataKey*` and `kms:ReEncrypt*` for every principal whose `aws:PrincipalArn` is not like `arn:aws:iam::<acct>:role/TruffePetHealth-<Env>-*` or `arn:aws:iam::<acct>:role/truffe-pet-health-<env>-*`. Roles get key access only through `grant*` with `kms:ViaService = s3.eu-west-1.amazonaws.com` where CDK allows.
- **PFR-009** (Malware scan engine, ADR-0009, NFR-012) `ObjectCreated:*` notifications for `uploads/` and `vault/` MUST go to SQS `truffe-pet-health-<env>-av-scan` (DLQ `truffe-pet-health-<env>-av-scan-dlq`, maxReceiveCount 3, visibility 720 s, SSE-SQS, `enforceSSL`), consumed by the `DockerImageFunction` `truffe-pet-health-<env>-av-scanner` (arm64, 3,008 MB, ephemeral 2,048 MB, timeout 120 s, batch size 1, event-source `maxConcurrency` dev 2 / prod 5, role named `truffe-pet-health-<env>-av-scanner-role`). The image is built from `services/av-scanner/Dockerfile` on a digest-pinned `clamav/clamav-debian:<version>_base` with Node.js 22 and the Lambda Runtime Interface Client. The scanner MUST skip objects that already carry `scan-status`, stream the object to `clamd` (`INSTREAM`), write the tags `scan-status`, `scan-engine`, `scan-db`, then publish `ScanCompleted` (PFR-012), and publish `ScanResult` metrics under `Truffe/<env>/AV`. Without definitions it MUST fail the message without tagging.
- **PFR-010** (Definitions updater, ADR-0009, NFR-012, NFR-029) `truffe-pet-health-<env>-av-definitions-updater` (same image, other command, 2,048 MB, ephemeral 2,048 MB, timeout 300 s) MUST run `freshclam` on the definitions kept in `av-definitions`, upload changed `.cvd/.cld/.cdiff` files and `manifest.json` (`{ version, daily, builtAt, updatedAt }`), publish `DefinitionsAgeHours` under `Truffe/<env>/AV`, run every 6 hours (EventBridge Scheduler schedule `truffe-pet-health-<env>-av-definitions-update` in group `truffe-pet-health-<env>-jobs`) and once after each deployment (asynchronous `triggers.Trigger`). The scanner downloads the definitions at cold start and re-checks `manifest.json` at most every 30 minutes.
- **PFR-011** (Scan gate, ADR-0009 §6, architecture §9) The documents bucket policy MUST (a) deny `s3:GetObject` and `s3:GetObjectVersion` on `uploads/*` and `vault/*` unless `s3:ExistingObjectTag/scan-status = clean`, for every principal except the scanner role; (b) deny `s3:PutObjectTagging`, `s3:PutObjectVersionTagging`, `s3:DeleteObjectTagging` and `s3:DeleteObjectVersionTagging` on the bucket objects, and `s3:PutObject` when `s3:RequestObjectTagKeys` is present, for every principal except the scanner role and the reserved `truffe-pet-health-<env>-doc-processor-role` (created in 003). Exemptions use `aws:PrincipalArn` with literal role ARNs (no cross-stack tokens).
- **PFR-012** (ScanCompleted contract and env-filtered rules, ADR-0009 §5, CF-1) The event MUST be `source = truffe.av`, `detail-type = ScanCompleted`, `detail` validated by `ScanCompletedDetailSchema` (`packages/shared`, mirrored by `contracts/events/scan-completed.schema.json`) and MUST include `env`. Every EventBridge rule of every stack MUST be created through the `EnvScopedRule` construct, which requires a pattern on `detail.env` (or, for AWS-sourced events, on an env-specific field such as the configuration set name), and an invariant test MUST fail the build for any `AWS::Events::Rule` without one. 000 ships one rule: `truffe-pet-health-<env>-scan-completed-log` (`detail.env = <env>` and `detail.bucket = <documents bucket>`) to the log group `/truffe-pet-health/<env>/events/scan-completed` (30 days).
- **PFR-013** (HTTP API, architecture §7, NFR-009, NFR-005) The Api stack MUST create the HTTP API `truffe-pet-health-<env>-api` with a JWT authorizer (issuer = the user pool, audience = the web client id), a route construct that attaches the authorizer by default and allows no authorizer only for routes listed in `PUBLIC_ROUTES` (000: `GET /v1/health`), the routes `GET /v1/health` and `GET /v1/platform/whoami` on `truffe-pet-health-<env>-api-platform`, the default stage with throttling (dev rate 10 / burst 20, prod 50 / 100; `GET /v1/health` rate 5 / burst 10), JSON access logs without IP address or user agent to `/truffe-pet-health/<env>/api-access` (30 days), CORS with explicit origins (dev: the web origin and `http://localhost:5173`; prod: the web origin), allowed headers `authorization`, `content-type`, `idempotency-key`, `if-match`, `x-correlation-id`, exposed `etag`, `x-correlation-id`, and in domain mode the regional certificate, custom domain (TLS 1.2), mapping and alias record. Output `ApiUrl` (with a trailing slash).
- **PFR-014** (Lambda baseline, architecture §5) Every zip function MUST be created through the `AppFunction` construct: `NodejsFunction`, Node.js 22.x, arm64, ESM bundle (esbuild, minified, source maps, AWS SDK v3 external), explicit name `truffe-pet-health-<env>-<name>`, an explicit `LogGroup` `/aws/lambda/<name>` with 30-day retention (no `logRetention` property, no `Custom::LogRetention`), JSON log format, active tracing, `NODE_OPTIONS=--enable-source-maps`, no VPC, 512 MB and 10 s by default, environment `APP_ENV`, `APP_VERSION`, `POWERTOOLS_SERVICE_NAME`, `POWERTOOLS_METRICS_NAMESPACE=Truffe/<env>/<context>`. Image functions follow the same naming, log group, tracing and arm64 rules.
- **PFR-015** (API platform middleware, architecture §5, NFR-029, NFR-009) `services/api/src/platform/` MUST provide the middy middleware used by every later context: correlation id (API request id or a valid incoming `x-correlation-id`, echoed in the response), Powertools Logger/Tracer/Metrics with the correlation id and no PII, the error handler mapping typed errors to `{ code, message, details? }` with no stack trace, a Zod validation helper for path, query and body, and the auth-context reader of the JWT claims (`sub`, `cognito:groups`, `auth_time`, `iat`, `client_id`, `token_use`). Session-epoch, terms gate, ownership, rate limit and idempotency middleware are delivered by 001/002/004.
- **PFR-016** (Cognito skeleton, ADR-0010, architecture §6.1) The Auth stack MUST create `truffe-pet-health-<env>-users` (Essentials plan; email as case-insensitive username; self sign-up enabled; email verified by code; password minimum 12 with digits; `PreventUserExistenceErrors` on; MFA OPTIONAL with TOTP only; keep original email until verified; account recovery by email only; deletion protection in prod; RETAIN in prod), the groups `admin`, `support`, `rules-editor`, and the public client `truffe-pet-health-<env>-web` (no secret; SRP and refresh-token auth flows; access/ID tokens 60 min, refresh 30 days; token revocation on; OAuth code grant with PKCE, scopes `openid email profile`, callback and logout URLs `<web origin>/auth/callback` and `<web origin>/` plus `http://localhost:5173/...` in dev only). Email: `withSES` from `no-reply@<mail domain>` with the env's configuration set in domain mode, `COGNITO_DEFAULT` otherwise. No trigger in 000. Outputs `UserPoolId`, `UserPoolClientId`.
- **PFR-017** (Web hosting, architecture §15.1, NFR-009, NFR-021) The Web stack MUST create the private web bucket, a CloudFront distribution with OAC, `REDIRECT_TO_HTTPS`, HTTP/2 and HTTP/3, price class 100, default root `index.html`, a viewer-request CloudFront Function `truffe-pet-health-<env>-spa-rewrite` that rewrites extension-less paths to `/index.html`, and a response headers policy `truffe-pet-health-<env>-security-headers` with HSTS (2 years, includeSubDomains; `preload` only in prod domain mode), CSP (see plan.md), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(self), geolocation=(), microphone=(), payment=()`. Domain mode: alias, `TLSv1.2_2021`, certificate from EdgeCert, A/AAAA alias records. Outputs `WebBucketName`, `DistributionId`, `DistributionDomainName`, `WebUrl`.
- **PFR-018** (Messaging, ADR-0014, NFR-030) The Messaging stack MUST create the configuration set `truffe-pet-health-<env>-default` (reputation metrics on, suppression for BOUNCE and COMPLAINT, TLS required) and, in domain mode, the domain identity for the env's mail domain with Easy DKIM 2048-bit, custom MAIL FROM `bounce.<mail domain>` (`USE_DEFAULT_VALUE` on MX failure) and the TXT record `_dmarc.<mail domain>` = `v=DMARC1; p=quarantine; rua=mailto:<dmarcReportAddress>; adkim=s; aspf=s` (`rua` omitted when no report address); in fallback mode, an email-address identity for `fallbackFromEmail` when it is set. Event destinations are added by 004.
- **PFR-019** (Observability, NFR-029, NFR-031) The Foundation stack MUST create the SNS topic `truffe-pet-health-<env>-alarms` (`enforceSSL`, topic policy allowing `cloudwatch.amazonaws.com` and `budgets.amazonaws.com` with `aws:SourceAccount`), with an email subscription when `alarmEmail` is configured. The Observability stack MUST create the dashboard `truffe-pet-health-<env>-platform` (API requests, 4xx, 5xx, latency p95/p99, api-platform errors and duration, AV scans by result, AV queue depth and age, definitions age), the alarm `truffe-pet-health-<env>-api-5xx-rate` (5xx / requests > 1% over 5 minutes, at least 20 requests), and the budgets of PLT-07 with notifications at 50, 80 and 100% (actual) to the topic. The AV alarms (PFR-009/PFR-010) are created in the malware-scan construct: scanner errors > 0 over 15 min, DLQ depth > 0, oldest message age > 10 min, `DefinitionsAgeHours` > 48 (missing data breaching), updater errors ≥ 1 in 2 consecutive 6-hour periods, `ScanResult=infected` ≥ 1 (informational).
- **PFR-020** (Web shell, ADR-0008, NFR-024, NFR-022 baseline) `apps/web` MUST be a React + Vite + TypeScript SPA with: runtime configuration loaded from `/config.json` and validated by `RuntimeConfigSchema` before render; Amplify Auth v6 configured from it (no auth screens yet); routes `/` (public home), `/app/*` (owner area placeholder), `/admin/*` (lazy-loaded placeholder chunk), `/auth/callback` (placeholder) and a 404 page; i18next with FR/EN catalogues from `packages/shared/src/i18n`, language detection (stored choice, then browser, then `fr`) and a language switcher; accessible layout (landmarks, skip link, focus on route change, visible focus, light/dark from `prefers-color-scheme`, reduced motion); PWA manifest and a Workbox service worker (`vite-plugin-pwa`, `registerType: 'prompt'`, the update UX itself is in 001); no inline script or style (CSP); browserslist matching NFR-024; platform adapters folder `src/platform/` (architecture §18).
- **PFR-021** (Shared package, constitution II) `packages/shared` MUST export `keys.ts` (unchanged formats), the error model (`ErrorCode`, `ApiErrorSchema`), `HealthResponseSchema`, `WhoAmIResponseSchema`, `RuntimeConfigSchema` (strict, public ids only), `ScanCompletedDetailSchema` with the constants `AV_EVENT_SOURCE`, `SCAN_COMPLETED_DETAIL_TYPE`, `SCAN_TAG`, `ScanStatus`, and the FR/EN i18n catalogues with a completeness check script. The Zod schemas mirror `contracts/openapi.yaml` and the JSON schemas of `contracts/`.
- **PFR-022** (CI, skill §7) `ci.yml` MUST run on pull requests and pushes (except `main`, which runs `deploy.yml`): `npm ci`, `format:check`, lint, typecheck, tests with coverage, the i18n completeness check, `cdk synth` for dev, prod (`allowNoDomain`) and dev in domain mode, all with `CDK_DOCKER=false` and cdk-nag, `npm audit --audit-level=high --omit=dev`, the Playwright axe test of the shell, and a path-filtered `av-scanner-image` job that builds the arm64 image with QEMU/buildx (no push, no AWS credentials) and runs its image smoke test.
- **PFR-023** (Deploy, ADR-0015, ADR-0016, skill §7) `deploy.yml` MUST: trigger on `push` to `main` (dev) and `workflow_dispatch` (input `environment: dev|prod`) only; guard prod (`event_name == workflow_dispatch`, `github.actor == 'sktech-msoukah'`, `github.triggering_actor == 'sktech-msoukah'`, ref `refs/heads/main` or `refs/tags/v*`) before any credential; run lint/typecheck/test; run an `oidc-claims` job in the target environment that prints the decoded claims (never the token) and compares `sub` with the trust policy file; keep the guard that skips the deploy until `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION` and `CDK_QUALIFIER` exist; set up QEMU and buildx; run `cdk deploy --all -c env=<env> -c qualifier=$CDK_QUALIFIER -c appVersion=$GITHUB_SHA` with OIDC credentials; write `config.json` from the stack outputs; sync the web build and invalidate CloudFront; in dev, invoke the AV self-test; run the smoke tests against `ApiUrl` and `WebUrl`; `concurrency` per env, no cancel-in-progress for prod.
- **PFR-024** (IAM reconciliation, constitution XI, CF-3) After the CDK code exists, the IAM JSON in `iam/` MUST be reconciled with what the synthesised templates use (resource types and actions for the CFN execution policies, app role statements against the boundary, deploy-role needs such as the dev self-test invoke), the rendered size and remaining budget of every policy MUST be reported, and `iam/README.md` changelog updated for every change.
- **PFR-025** (Runbook, ADR-0014/0015/0016, CF-2) `docs/runbooks/platform-foundation.md` MUST cover: prerequisites; `apply-iam.sh` (with and without `--hosted-zone-id`); bootstrap per qualifier in eu-west-1 and us-east-1; GitHub environments and variables; first dev deploy; OIDC `sub` verification against the trust policies; the first-deploy AccessDenied procedure (relax only the failing statement, re-apply, changelog); Lambda concurrency quota check; providing the domain name and zone id; SES production access and the dev recipient allow-list; DMARC report mailbox; Bedrock model access in eu-west-1; activating the `Project`/`Environment` cost-allocation tags; confirming the alarm email subscription and the SES fallback identity; prod dispatch procedure; monthly `cdk gc`; AV definitions troubleshooting.
- **PFR-026** (Test harness, NFR-010 harness, constitution IX) The `tests` workspace MUST provide `tests/smoke` (post-deploy), `tests/acceptance` (deployed dev, opt-in with `RUN_ACCEPTANCE=1`), `tests/contract` (OpenAPI/Zod mirror, workflow contract), `tests/e2e` (Playwright) and the cross-account suite skeleton (`tests/acceptance/cross-account/`) with a route registry that later slices extend. `npm test` at the root runs only credential-free suites.

### Key Entities *(platform resources, no business entity is written by 000)*

- **Main table / audit table**: created empty, keys and indexes per `data-model.md` (see this folder's data-model.md).
- **Scanned object**: an S3 object under `uploads/` or `vault/` with the tags `scan-status`, `scan-engine`, `scan-db`.
- **ScanCompleted event**: the scan result contract consumed by 003, 006 and 007.
- **AV definitions**: ClamAV databases plus `manifest.json` in the definitions bucket.
- **Runtime config**: the public `config.json` of the web app.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a clean machine without AWS credentials or Docker, `npm ci && npm run lint && npm run typecheck && npm test && npm run synth` completes successfully in under 10 minutes.
- **SC-002**: 100% of IAM roles in every synthesised template carry the env's permissions boundary, and 0 IAM statements allow `dynamodb:Scan` or PartiQL.
- **SC-003**: 100% of non-public API routes use the JWT authorizer; the public allow-list has exactly one route.
- **SC-004**: 100% of log groups have a 30-day retention; 0 `Custom::LogRetention` resources.
- **SC-005**: Dev DynamoDB provisioned capacity totals ≤ 25 RCU and ≤ 25 WCU, with 0 auto-scaling resources.
- **SC-006**: After a dev deploy with definitions present, the EICAR self-test reports `PASS` within 5 minutes.
- **SC-007**: The smoke suite passes against dev: health 200, whoami 401 without token, all security headers present, valid `config.json`.
- **SC-008**: The shell has 0 axe violations (WCAG 2.1 A/AA) in Chromium, Firefox and WebKit at 320 px and 1280 px.
- **SC-009**: Estimated platform run cost of dev ≤ USD 3/month (NFR-031 budget USD 20).
