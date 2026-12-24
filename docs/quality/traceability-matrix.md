# Traceability matrix

Requirement IDs to tasks, tests and status. One section per slice. Product FR and US rows start with slice 001: slice 000 owns no product FR and no product US (feature map, allocation rule 6), so its rows are the baseline NFRs and the platform requirements `PFR-xxx`.

Last updated: 2026-12-20 (001 section added by T063; 000 section as of 2026-12-02, T081; corrected by spec-compliance-reviewer iter 1, see section 5). Source: `specs/000-platform-foundation/{spec,tasks}.md`, `checklists/requirements.md`, `docs/quality/000-platform-foundation/acceptance-local.md`, `spec-analysis.md`. Test names were extracted from the test files (`it`/`test` titles that carry the requirement ID), they are not retyped from memory.

Status vocabulary:

- **IMPLEMENTED+TESTED**: implemented, and at least one automated test whose name carries the ID passes (last full run: `npm test` 1273 passed, 0 failed; Playwright 60 + 15 passed).
- **IMPLEMENTED (verified by review)**: implemented, no automated test by design; evidence is a review or documentation deliverable.
- **PENDING DEPLOY**: the offline part is implemented and tested, but the requirement is not verifiable until a dev deploy (T082/T083, owner bootstrap needed). Rows that only have a deployed remainder keep IMPLEMENTED+TESTED and name the remainder in the Notes column.

## 000-platform-foundation

### Summary

| Level | Items | IMPLEMENTED+TESTED | IMPLEMENTED (verified by review) | PENDING DEPLOY |
|---|---|---|---|---|
| NFR baseline (11) | 11 | 8 | 0 | 3 |
| PFR-001 to PFR-026 | 26 | 23 | 3 | 0 |
| SC-001 to SC-009 | 9 | 8 met (SC-001 to SC-005, SC-008 local; SC-006, SC-007 on dev) | 0 | 1 (SC-009) |

Platform stories PLT-01 to PLT-10: see the story table. Requirements checklist (CHK001 to CHK067): 57 ticked by T080 plus CHK067 by T081 = 58 ticked, 9 open (CHK040, 043, 044, 045, 054, 055, 057 pending deploy; CHK062, 064 for spec-compliance-reviewer). Spec review iter 1 ticked CHK062 and CHK064 with git-diff evidence: 60 ticked, 7 open (all pending deploy).

Product FR/US rows start with slice 001. Slice 000 does not own any: every row below is an NFR, a platform requirement (`PFR`), a platform story (`PLT`) or a success criterion (`SC`). NFR-010 (zero cross-account) is owned by every slice from 001; 000 delivers only the harness (PFR-026) and does not claim it as verified. NFR-021 and NFR-022 are cited by PFR-017 and PFR-020 but are not in the 000 baseline.

### 1. NFR to PFR to tasks to tests

| NFR | Part verified in 000 (spec.md) | PFRs | Tasks (from tasks.md) | Tests that carry the NFR ID (max 3 + count) | Status | Notes |
|---|---|---|---|---|---|---|
| NFR-005 | managed multi-AZ services only, `/v1/health` + post-deploy smoke test, API 5xx alarm | PFR-013, PFR-014, PFR-019, PFR-023 | impl: T050, T067, T071; tests: T052, T053, T074 | `tests/acceptance/platform/api.acceptance.test.ts`: [NFR-005] echoes a valid incoming x-correlation-id<br>`infra/test/stacks/api-stack.test.ts`: [PFR-013] [NFR-005] throttles the default stage per env and the health route at 5/10<br>`tests/smoke/platform.smoke.test.ts`: [PLT-04] [PFR-013] [NFR-005] GET /v1/health returns 200, a valid HealthResponse and a correlation id<br>**3 tests in 3 files** | **PENDING DEPLOY** | Design part (shallow public `/v1/health`, 5xx alarm, managed multi-AZ services) is tested. The post-deploy smoke test (T082, SC-007) has not run; availability report is slice 011. |
| NFR-007 | PITR 35 days on prod tables, deletion protection, RETAIN, S3 versioning of documents | PFR-006, PFR-007 | impl: T021, T022; tests: T023, T025 | `infra/test/stacks/data-stack.test.ts`: [NFR-007] PITR off, no deletion protection, DESTROY<br>`infra/test/constructs/buckets.test.ts`: [PFR-007] [NFR-007] prod: RETAIN and no autoDeleteObjects<br>`infra/test/constructs/malware-scan.test.ts`: [PFR-009] [NFR-007] queues and buckets follow the env removal policy; prod has no autoDeleteObjects<br>**5 tests in 4 files** | **IMPLEMENTED+TESTED** | Prod PITR/deletion protection/RETAIN and documents versioning tested. Restore drill is slice 011. |
| NFR-009 | TLS 1.2+ (with a domain), HSTS, strict CSP, encryption at rest everywhere, `enforceSSL`, JWT authorizer by default, Zod at the handler boundary, Cognito password policy settings | PFR-007, PFR-008, PFR-013, PFR-014, PFR-015, PFR-016, PFR-017, PFR-019 | impl: T014, T020, T022, T045, T049, T050, T054; tests: T024, T025, T051, T052, T055, T074 | `tests/acceptance/platform/api.acceptance.test.ts`: [NFR-009] returns 401 without a token, with a gateway error body<br>`infra/test/constructs/api-routes.test.ts`: [PLT-04] [PFR-013] [NFR-009] adds a listed public route without an authorizer<br>`infra/test/constructs/buckets.test.ts`: [PFR-007] [NFR-009] every bucket blocks public access and enforces BucketOwnerEnforced<br>**66 tests in 15 files** | **IMPLEMENTED+TESTED** | Live HSTS/CSP headers and TLS in domain mode re-checked by smoke after deploy. ASVS review is slices 001, 006, 011. |
| NFR-012 | ClamAV engine, S3 → SQS trigger, `scan-status` tags, `ScanCompleted` event, scan-gate bucket policy, EICAR self-test, AV alarms | PFR-003, PFR-009, PFR-010, PFR-011, PFR-012 | impl: T028 to T032, T036, T038; tests: T033, T034, T035, T040, T041, T079 | `infra/test/buckets-scan-gate.test.ts`: [NFR-012] every exemption is a plain literal string of this env (no Ref/GetAtt/Join/import)<br>`services/av-scanner/src/eicar-repo-scan.test.ts`: [NFR-012] the runtime needles are the real EICAR string (SHA-256 sanity check)<br>`services/av-scanner/src/selftest-handler.test.ts`: [NFR-012] assembles the standard EICAR string at runtime (checked by SHA-256 only)<br>**34 tests in 7 files** | **PENDING DEPLOY** | Engine, trigger, tags, event, scan gate and alarms are tested offline. The EICAR self-test (SC-006) and the first ClamAV image build need a deploy/CI (T082/T083). |
| NFR-013 | runtime config with public ids only, permissions boundary on every role, one role per function, `grant*`, no Scan, cdk-nag, per-env isolation | PFR-002, PFR-005, PFR-008, PFR-012, PFR-019, PFR-020, PFR-021, PFR-023, PFR-024 | impl: T004, T012, T020, T057, T061, T070; tests: T007, T026 | `infra/test/app-builder.test.ts`: [NFR-013] AwsSolutionsChecks runs and an unacknowledged finding fails the synth<br>`infra/test/invariants.test.ts`: [NFR-013] [PFR-002] every AWS::IAM::Role (incl. CDK custom-resource provider roles) has the env permissions boundary<br>`packages/shared/src/config/runtime-config.test.ts`: [NFR-013] rejects any unknown key such as clientSecret (top level and cognito)<br>`infra/test/invariants.test.ts`: [NFR-013] [SC-002] no IAM or resource-policy statement allows dynamodb:Scan, PartiQL, dynamodb:* or Action "*"<br>**34 tests in 10 files** | **IMPLEMENTED+TESTED** | Per-env isolation of IAM and the real prod trust policy not simulated (no AWS). |
| NFR-017 | every regional resource in eu-west-1, us-east-1 holds only the CloudFront certificate, Bedrock boundary statements unchanged | PFR-002, PFR-005 | impl: T012, T064; tests: T026, T066 | <br>`infra/test/app-builder.test.ts`: [PFR-005] [NFR-017] EdgeCert exists only in domain mode, in us-east-1<br>`infra/test/stacks/edge-cert-stack.test.ts`: [PFR-005] [NFR-017] is TruffePetHealth-<Env>-EdgeCert in us-east-1, same account<br>**7 tests in 2 files** | **IMPLEMENTED+TESTED** |  |
| NFR-020 | every log group 30 days, bucket lifecycles (uploads 31 d + `uploads/` noncurrent 1 d + expired delete markers removed, about 32 d in total; exports 7 d, summaries 1 d, noncurrent 30 d), PITR 35 d | PFR-007, PFR-012, PFR-014 | impl: T013, T022, T039; tests: T025, T026, T042 | `infra/test/constructs/app-function.test.ts`: [NFR-020] log group follows the env removal policy (dev Delete, prod Retain)<br>`infra/test/constructs/buckets.test.ts`: [PFR-007] [NFR-020] documents lifecycle: uploads/ 31 d + noncurrent 1 d, vault/ Standard-IA 30 d, noncurrent 30 d, delete-marker cleanup, multipart 1 d<br>`infra/test/invariants.test.ts`: [NFR-020] [PFR-014] [SC-004] every AWS::Logs::LogGroup keeps 30 days and no Custom::LogRetention exists<br>**11 tests in 4 files** | **IMPLEMENTED+TESTED** | Remaining registry-driven retention is per slice. |
| NFR-024 | browserslist + Vite build target, Playwright projects Chromium/Firefox/WebKit and a 320 px viewport on the shell | PFR-020 | impl: T056, T059, T060; tests: T062, T063 | `apps/web/src/pwa/manifest.test.ts`: [PLT-03] [PFR-020] [NFR-024] icon files exist as PNGs with the declared sizes (incl. apple-touch 180)<br>`tests/e2e/shell.a11y.spec.ts` (Playwright): PFR-020 keyboard navigation moves focus to the page heading (describe `NFR-024 PFR-020 keyboard-only flow`)<br>**2 tests in 2 files** | **IMPLEMENTED+TESTED** | Playwright 3 browsers + 320 px: 60 + 15 passed, 5 WebKit Tab-order tests skipped by design (acceptance-local.md). Only 1 vitest carries the NFR tag; the rest is Playwright/PFR-020 evidence. |
| NFR-029 | Powertools structured logs with correlation id, error-rate alarm, AV alarms, budget alerts, operator dashboard | PFR-009, PFR-010, PFR-012, PFR-014, PFR-015, PFR-019 | impl: T013, T029, T037, T044, T045, T067; tests: T040, T047, T068 | `services/av-scanner/src/scan-handler.test.ts`: [NFR-029] logs only the key hash, with the S3 request id as correlation id<br>`infra/test/constructs/app-function.test.ts`: [PFR-014] [NFR-029] environment: APP_ENV, APP_VERSION, POWERTOOLS_*, NODE_OPTIONS<br>`infra/test/constructs/malware-scan-alarms.test.ts`: [PFR-019] [NFR-029] scanner errors: Lambda Errors Sum over 15 min > 0<br>**43 tests in 12 files** | **IMPLEMENTED+TESTED** | Dashboard and budget publishing not individually re-read by T080 (CHK009). |
| NFR-030 | SES domain identity with Easy DKIM, custom MAIL FROM (SPF), DMARC record, configuration set (domain mode) | PFR-018 | impl: T065; tests: T066 | `infra/test/messaging-domain.test.ts`: [PLT-09] [PFR-018] [NFR-030] Cognito sends through the Messaging identity and configuration set (DEVELOPER)<br>`infra/test/stacks/messaging-stack.test.ts`: [PLT-09] [PFR-018] [NFR-030] has the configuration set truffe-pet-health-dev-default with its settings<br>`infra/test/stacks/messaging-stack.test.ts`: [PLT-09] [PFR-018] [NFR-030] has the configuration set with its settings<br>**10 tests in 2 files** | **IMPLEMENTED+TESTED** | Bounce/complaint rates are operational and measured live; DKIM/MAIL FROM verification is deployed-only (runbook 13.4). |
| NFR-031 | serverless only (no VPC/NAT/EC2), dev DynamoDB inside the free tier, per-env and account budgets at 50/80/100% | PFR-002, PFR-004, PFR-006, PFR-019 | impl: T011, T021, T067; tests: T023, T026, T068 | `infra/test/config.test.ts`: [NFR-031] dev provisioned DynamoDB capacity totals exactly the 25/25 free tier<br>`infra/test/stacks/data-stack.test.ts`: [NFR-031] total provisioned capacity computed from the template is <= 25 RCU / 25 WCU<br>`infra/test/invariants.test.ts`: [NFR-031] no VPC/NAT/EC2 resource (AWS::EC2::*): serverless only, no fixed cost<br>**16 tests in 6 files** | **PENDING DEPLOY** | Design part (no VPC/NAT/EC2, dev DynamoDB at most 25/25, budgets 50/80/100%) is tested. Actual dev cost (SC-009) needs 7 days of a deployed dev (T083). |

### 2. PFR to NFR to tasks to tests

| PFR | NFR cited | Tasks (from tasks.md) | Tests that carry the PFR ID (max 3 + count) | Status | Notes |
|---|---|---|---|---|---|
| PFR-001 (Monorepo, constitution V/VII) | none | impl: T002, T003, T010, T028, T044, T056, T078; tests: T080 | (none) | **IMPLEMENTED (verified by review)** | No named test. Verified by the T080 full local gate run (acceptance-local.md section 2: `npm ci`, lint, typecheck, test, synth, exit 0 in 6 workspaces); spec-analysis.md accepts this. |
| PFR-002 (CDK app, ADR-0016, NFR-013) | NFR-013 | impl: T010, T011, T012; tests: T016, T026 | `infra/test/app-builder.test.ts`: [PFR-002] fails without -c env (one env per synth, plan D3)<br>`infra/test/config.test.ts`: [PFR-002] requires -c env=dev\|prod (one env per synth)<br>`infra/test/invariants.test.ts`: [PFR-002] [NFR-013] the 4 mandatory tags on every taggable resource and every stack<br>**33 tests in 4 files** | **IMPLEMENTED+TESTED** |  |
| PFR-003 (Credential-free synth, skill §7) | none | impl: T010, T028, T036; tests: T016, T026, T043, T069 (CI synth) | `infra/test/config.test.ts`: [PFR-003] builds the context: env, bundling disabled, domain and allowNoDomain, extra context last<br>**3 tests in 1 file** | **IMPLEMENTED+TESTED** |  |
| PFR-004 (Domain fallback, ADR-0014) | none | impl: T011; tests: T016, T066 | `infra/test/app-builder.test.ts`: [PFR-004] prod without a domain warns about allowNoDomain<br>`infra/test/config.test.ts`: [PFR-004] context domain overrides the shared.ts domain<br>`infra/test/messaging-domain.test.ts`: [PLT-09] [PFR-004] [PFR-005] no stack has a certificate, a Route 53 record/zone or an API domain<br>**16 tests in 3 files** | **IMPLEMENTED+TESTED** |  |
| PFR-005 (EdgeCert, ADR-0014, NFR-017) | NFR-017 | impl: T012, T064; tests: T026, T066 | `infra/test/app-builder.test.ts`: [PFR-005] [NFR-017] EdgeCert exists only in domain mode, in us-east-1<br>`infra/test/stacks/edge-cert-stack.test.ts`: [PFR-005] [NFR-017] is TruffePetHealth-<Env>-EdgeCert in us-east-1, same account<br>`infra/test/messaging-domain.test.ts`: [PLT-09] [PFR-005] has no EdgeCert stack and no custom host in the config<br>`infra/test/invariants.test.ts`: [PFR-005] [NFR-017] all stacks are in eu-west-1, except EdgeCert (us-east-1)<br>**24 tests in 4 files** | **IMPLEMENTED+TESTED** |  |
| PFR-006 (Tables, ADR-0002, data-model §2/§3/§13/§15, NFR-007, NFR-031) | NFR-007, NFR-031 | impl: T021, T017; tests: T023, T027 | `infra/test/stacks/data-stack.test.ts`: [PFR-006] main table: PK/SK, LSI1/LSI2 ALL, GSI1 ALL, GSI2 KEYS_ONLY, TTL, stream<br>`infra/test/tables.test.ts`: [PFR-006] prod main: PK/SK, GSI1 ALL, GSI2 KEYS_ONLY, LSI1/LSI2 ALL, TTL<br>`infra/test/tables.test.ts`: [PFR-006] [NFR-007] key schema, indexes, TTL and stream are identical in dev and prod<br>**12 tests in 2 files** | **IMPLEMENTED+TESTED** | Deployed outputs/SSM parameters pending T082. |
| PFR-007 (Buckets, architecture §8.3, NFR-009, NFR-020) | NFR-009, NFR-020 | impl: T022; tests: T025 | `infra/test/constructs/buckets.test.ts`: [PFR-007] [NFR-009] every bucket blocks public access and enforces BucketOwnerEnforced<br>`infra/test/constructs/buckets.test.ts`: [PFR-007] [NFR-009] every bucket policy denies non-TLS and TLS < 1.2 requests (enforceSSL)<br>`infra/test/constructs/buckets.test.ts`: [PFR-007] [PFR-008] [NFR-009] documents and exports use the user-content CMK with an S3 Bucket Key<br>`infra/test/invariants.test.ts`: [PFR-007] [NFR-009] no public S3: every bucket blocks public access, enforces TLS and never grants "*" Allow<br>**18 tests in 2 files** | **IMPLEMENTED+TESTED** |  |
| PFR-008 (KMS, ADR-0013, NFR-009, NFR-013) | NFR-009, NFR-013 | impl: T020; tests: T024, T070 | `infra/test/stacks/foundation-stack.test.ts`: [PFR-008] [NFR-013] key policy keeps the account-root delegation<br>`infra/test/constructs/buckets.test.ts`: [PFR-007] [PFR-008] [NFR-009] documents and exports use the user-content CMK with an S3 Bucket Key<br>`infra/test/stacks/foundation-stack.test.ts`: [PLT-06] [PFR-008] [NFR-009] creates one rotating CMK with the ${env} alias<br>**8 tests in 2 files** | **IMPLEMENTED+TESTED** |  |
| PFR-009 (Malware scan engine, ADR-0009, NFR-012) | NFR-012 | impl: T028, T029, T030, T036; tests: T033, T034, T040 | `infra/test/constructs/malware-scan.test.ts`: [PFR-009] [NFR-012] creates the av-scan queue and its DLQ (SSE-SQS, SSL, redrive 3, visibility 720 s)<br>`services/av-scanner/src/clamd-client.test.ts`: [PFR-009] maps `stream: OK` to clean<br>`services/av-scanner/src/definitions.test.ts`: [PFR-009] throws DefinitionsMissingError when manifest.json is absent<br>**82 tests in 7 files** | **IMPLEMENTED+TESTED** | Runtime part (S3 to SQS to scanner on a real object, ClamAV image build under QEMU) PENDING DEPLOY T082/T083. |
| PFR-010 (Definitions updater, ADR-0009, NFR-012, NFR-029) | NFR-012, NFR-029 | impl: T031, T036; tests: T035, T040 | `infra/test/constructs/malware-scan.test.ts`: [PFR-010] updater role grants are exact: definitions bucket only<br>`services/av-scanner/src/clamd-client.test.ts`: [PFR-010] rejects a refused RELOAD<br>`services/av-scanner/src/definitions.test.ts`: [PFR-010] downloads manifest.json and the db/*.cvd\|cld files to the db dir<br>**47 tests in 6 files** | **IMPLEMENTED+TESTED** | Runtime part (freshclam run, post-deploy trigger) PENDING DEPLOY T082/T083. |
| PFR-011 (Scan gate, ADR-0009 §6, architecture §9) | none | impl: T032, T036, T038; tests: T035, T041, T079 | `infra/test/buckets-scan-gate.test.ts`: [PFR-011] each gate statement exists exactly once, on one and the same bucket policy<br>`infra/test/constructs/malware-scan.test.ts`: [PFR-011] [NFR-012] the documents bucket policy carries the exact scan-gate statements with literal role ARNs<br>`services/av-scanner/src/eicar-repo-scan.test.ts`: [PFR-011] [NFR-012] no tracked text file contains the EICAR string or its signature parts<br>**19 tests in 5 files** | **IMPLEMENTED+TESTED** | Runtime gate on a real bucket (tag forgery, GetObject deny) PENDING DEPLOY T082/T083. |
| PFR-012 (ScanCompleted contract and env-filtered rules, ADR-0009 §5, CF-1) | none | impl: T004, T015, T029, T039; tests: T007, T018, T026, T042 | `infra/test/constructs/env-scoped-rule.test.ts`: [PFR-012] names the rule truffe-pet-health-<env>-<name> (dev and prod)<br>`services/av-scanner/src/events.test.ts`: [PFR-012] publishes source truffe.av, detail-type ScanCompleted, the detail with env<br>`infra/test/stacks/workflows-stack.test.ts`: [PLT-05] [PFR-012] targets the log group only, without a role, and logs no object key (CR-05)<br>**55 tests in 7 files** | **IMPLEMENTED+TESTED** | Restored by spec review iter 3: the scan-completed-log target template is exactly `{"timestamp": <time>, "message": "id=... env=... bucket=... status=... signature=... engine=... dbVersion=... scannedAt=..."}` with no `key`/`versionId` (synth checked, dev and prod; asserted by the workflows-stack test). Live delivery to the log group is checked in T083. |
| PFR-013 (HTTP API, architecture §7, NFR-009, NFR-005) | NFR-009, NFR-005 | impl: T014, T046, T050; tests: T009, T018, T048, T052, T053 | `infra/test/constructs/api-routes.test.ts`: [PFR-013] rejects duplicate route keys and paths without a leading slash<br>`infra/test/stacks/api-stack.test.ts`: [PFR-013] names the API truffe-pet-health-<env>-api (HTTP)<br>`services/api/src/platform/http.test.ts`: [PFR-013] [PFR-015] returns the parsed body when it matches the shared schema<br>**46 tests in 9 files** | **IMPLEMENTED+TESTED** | Live CORS and whoami with a real JWT pending T082/T083. |
| PFR-014 (Lambda baseline, architecture §5) | none | impl: T013; tests: T018, T026 | `infra/test/constructs/app-function.test.ts`: [PFR-014] defaults: nodejs22.x, arm64, 512 MB, 10 s, JSON logs, active tracing, no VPC<br>`infra/test/stacks/api-stack.test.ts`: [PFR-014] [PLT-04] runs api-platform on Node 22, arm64, traced, 30-day log group, Powertools env<br>`infra/test/invariants.test.ts`: [PFR-014] every Lambda is arm64<br>**12 tests in 3 files** | **IMPLEMENTED+TESTED** |  |
| PFR-015 (API platform middleware, architecture §5, NFR-029, NFR-009) | NFR-029, NFR-009 | impl: T044, T045; tests: T047 | `services/api/src/platform/errors.test.ts`: [PFR-015] maps every ErrorCode to an HTTP error status and an errors.* message key<br>`services/api/src/platform/handler.test.ts`: [PFR-015] an unknown route gives 404 NOT_FOUND in the error model<br>`services/api/src/platform/http.test.ts`: [PFR-015] [NFR-029] sets content-type JSON, cache-control no-store and the correlation id<br>**92 tests in 14 files** | **IMPLEMENTED+TESTED** |  |
| PFR-016 (Cognito skeleton, ADR-0010, architecture §6.1) | none | impl: T049; tests: T051 | `infra/test/stacks/auth-stack.test.ts`: [PFR-016] [NFR-009] names the pool truffe-pet-health-<env>-users on the Essentials plan<br>`infra/test/stacks/auth-stack.test.ts`: [PFR-016] [NFR-009] has the password policy: min 12, digits required, nothing else<br>`infra/test/stacks/auth-stack.test.ts`: [PFR-016] signs in with the email as a case-insensitive username<br>**30 tests in 1 files** | **IMPLEMENTED+TESTED** |  |
| PFR-017 (Web hosting, architecture §15.1, NFR-009, NFR-021) | NFR-009, NFR-021 | impl: T054; tests: T055, T074 | `infra/test/stacks/web-stack.test.ts`: [PFR-017] is a plain script for cloudfront-js-2.0: no import/export, under 10 KB<br>`tests/smoke/platform.smoke.test.ts`: [PLT-03] [PFR-017] GET %s returns the shell as 200 HTML<br>**14 tests in 2 files** | **IMPLEMENTED+TESTED** | Live security headers and `config.json` are checked by the smoke suite after deploy (T082, SC-007). |
| PFR-018 (Messaging, ADR-0014, NFR-030) | NFR-030 | impl: T065; tests: T066 | `infra/test/messaging-domain.test.ts`: [PFR-018] [NFR-030] %s: exactly one _dmarc TXT, without rua= while no report address is configured<br>`infra/test/stacks/messaging-stack.test.ts`: [PFR-018] [NFR-030] DMARC value adds rua=mailto: when a report address is set<br>`infra/test/stacks/messaging-stack.test.ts`: [PFR-018] sender names follow ADR-0014<br>**23 tests in 2 files** | **IMPLEMENTED+TESTED** | DKIM / MAIL FROM verification is deployed-only (runbook 13.4). |
| PFR-019 (Observability, NFR-029, NFR-031) | NFR-029, NFR-031 | impl: T020, T037, T067; tests: T024, T040, T068 | `infra/test/constructs/malware-scan-alarms.test.ts`: [PFR-019] creates exactly the six av-* alarms, no others<br>`infra/test/stacks/foundation-stack.test.ts`: [PFR-019] [NFR-009] topic policy enforces SSL<br>`infra/test/stacks/observability-stack.test.ts`: [PFR-019] creates the dashboard truffe-pet-health-<env>-platform with the PFR-019 widgets<br>**21 tests in 3 files** | **IMPLEMENTED+TESTED** | Alarm email subscription is manual after deploy (runbook 10.2); Budgets to SNS publishing unverified until deploy (runbook 13.5). |
| PFR-020 (Web shell, ADR-0008, NFR-024, NFR-022 baseline) | NFR-024, NFR-022 | impl: T005, T056, T057, T058, T059, T060; tests: T062, T063 | `packages/shared/src/i18n/check.test.ts`: [PFR-020] [PLT-03] exposes fr (default) and en with the common namespace<br>`tests/contract/openapi-000.test.ts`: [PFR-020] additionalProperties is false at the root and in cognito (no secret can slip in)<br>`apps/web/src/app/App.test.tsx`: [PLT-03] [PFR-020] $path renders its page inside the shell<br>`tests/e2e/shell.a11y.spec.ts` (Playwright): PFR-020 deep link /app/dashboard is served with the shell landmarks<br>`tests/e2e/shell.a11y.spec.ts` (Playwright): PFR-020 tab order reaches the brand, the navigation links and the language buttons<br>**74 tests in 13 files** | **IMPLEMENTED+TESTED** |  |
| PFR-021 (Shared package, constitution II) | none | impl: T003, T004, T005; tests: T006, T007, T009 | `packages/shared/src/api/health.test.ts`: [PFR-021] mirrors components.schemas.HealthResponse (required, enums, additionalProperties)<br>`packages/shared/src/api/whoami.test.ts`: [PFR-021] mirrors components.schemas.WhoAmIResponse (required, enums, additionalProperties)<br>`packages/shared/src/config/runtime-config.test.ts`: [PFR-021] [NFR-013] accepts a valid config (domain and fallback origins)<br>**89 tests in 8 files** | **IMPLEMENTED+TESTED** |  |
| PFR-022 (CI, skill §7) | none | impl: T019, T069, T072; tests: T073 | `infra/test/nag-suppressions.test.ts`: [PFR-022] [NFR-013] every entry has a reason of >= 20 characters and an ADR/NFR reference<br>`tests/contract/workflows.test.ts`: [PFR-022] runs on pull requests and on pushes except main<br>`tests/contract/workflows.test.ts`: [PFR-022] has no AWS credentials, no id-token and read-only permissions<br>**22 tests in 2 files** | **IMPLEMENTED+TESTED** |  |
| PFR-023 (Deploy, ADR-0015, ADR-0016, skill §7) | none | impl: T061, T071; tests: T073, T082 | `apps/web/scripts/write-runtime-config.test.ts`: [PFR-023] rejects a malformed outputs file<br>`tests/contract/workflows.test.ts`: [PFR-023] triggers are exactly push and workflow_dispatch<br>`tests/contract/workflows.test.ts`: [PFR-023] workflow_dispatch has the environment choice dev\|prod<br>**23 tests in 2 files** | **IMPLEMENTED+TESTED** | Workflow contract tested offline. The real OIDC prod trust conditions and a full dev deploy are PENDING DEPLOY T082/T083 (CHK040). |
| PFR-024 (IAM reconciliation, constitution XI, CF-3) | none | impl: T070; tests: T080 | (none) | **IMPLEMENTED (verified by review)** | Review deliverable, no test by design (spec-analysis.md). Evidence: `docs/quality/000-platform-foundation/iam-reconciliation.md` (T070). CHK036. Confirmed by spec review iter 1: report present, changelog rows dated 2026-12-02 in iam/README.md, same branch as the infra (CHK064). |
| PFR-025 (Runbook, ADR-0014/0015/0016, CF-2) | none | impl: T076, T077; tests: T080 | (none) | **IMPLEMENTED (verified by review)** | Documentation deliverable, no test by design. Evidence: `docs/runbooks/platform-foundation.md` reviewed in acceptance-local.md section 5 (all 16 topics present). Runbook gaps G1 to G4 from acceptance-local.md were fixed on 2026-12-02 (re-checked by spec review iter 1: commands use `-w infra`, `--envs` documented, cross-references corrected). |
| PFR-026 (Test harness, NFR-010 harness, constitution IX) | NFR-010 | impl: T008, T063, T074, T075; tests: T080 | `tests/acceptance/cross-account/cross-account.test.ts`: [PFR-026] registry is valid<br>`tests/contract/cross-account-registry.test.ts`: [PFR-026] routeKey must be "METHOD /path"<br>`tests/contract/smoke-http.test.ts`: [PFR-026] retries 5xx responses until accepted<br>**10 tests in 5 files** | **IMPLEMENTED+TESTED** | Smoke and acceptance suites run only against a deployed dev (T082/T083); their contract tests pass offline. Cross-account suite is a skeleton, NFR-010 is not claimed. |

### 3. Platform stories (PLT)

| Story | Tasks that cite it | Tests (max 3 + count) | Status | Notes |
|---|---|---|---|---|
| PLT-01 | T002, T003, T006, T008, T010, T011, T012, T016, T019, T026, T043, T069, T078, T080 | `infra/test/config.test.ts`: [PLT-01] [PFR-002] a -c qualifier mismatch fails the whole synth<br>`infra/test/invariants.test.ts`: [PLT-01] [NFR-013] cdk-nag: no unsuppressed error annotation on any stack<br>`infra/test/config.test.ts`: [PFR-003] [PLT-01] %o synthesises with no context lookup left to resolve<br>**3 tests in 2 files** | **IMPLEMENTED+TESTED** | Scenarios 1 to 4 met (CHK039); most evidence is the gate run (SC-001) and PFR-002/003/004 tests. |
| PLT-02 | T061, T069, T070, T071, T072, T073, T074, T082, T083 | `apps/web/scripts/write-runtime-config.test.ts`: [PLT-02] [PFR-023] [NFR-013] maps sample outputs from several stacks to a valid config.json<br>`tests/contract/workflows.test.ts`: [PLT-02] id-token: write only on oidc-claims and deploy<br>`tests/contract/workflows.test.ts`: [PLT-02] workflow-level permissions are empty (least privilege)<br>**18 tests in 2 files** | **PENDING DEPLOY** | Scenarios 1 and 3 covered by `tests/contract/workflows.test.ts`; scenario 2 (full dev deploy) pending T082/T083 (CHK040). |
| PLT-03 | T005, T054, T055, T056, T057, T058, T059, T060, T061, T062, T063, T074, T080, T083 | `infra/test/stacks/web-stack.test.ts`: [PLT-03] [PFR-017] rewrites the extension-less path %s to %s<br>`apps/web/scripts/write-runtime-config.test.ts`: [PLT-03] [PFR-023] strips trailing slashes from the API and web URLs<br>`apps/web/src/app/App.test.tsx`: [PLT-03] [PFR-020] $path renders its page inside the shell<br>**89 tests in 15 files** | **IMPLEMENTED+TESTED** | Met locally (e2e 60 + 15 passed, 0 axe violations); live headers and `config.json` pending T082 (CHK041). |
| PLT-04 | T004, T007, T009, T013, T014, T018, T044, T045, T046, T047, T048, T049, T050, T051, T052, T053, T074, T083 | `infra/test/constructs/api-routes.test.ts`: [PLT-04] [PFR-013] PUBLIC_ROUTES lists only GET /v1/health<br>`services/api/src/platform/handler.test.ts`: [PLT-04] [PFR-013] declares exactly the two contract routes<br>`services/api/src/platform/health.test.ts`: [PLT-04] [PFR-013] builds a schema-valid document for APP_ENV=%s<br>**56 tests in 13 files** | **IMPLEMENTED+TESTED** | Live CORS and whoami pending T082/T083 (CHK042). |
| PLT-05 | T004, T007, T015, T018, T028, T029, T030, T031, T032, T033, T034, T035, T036, T037, T038, T039, T040, T041, T042, T079, T082, T083 | `infra/test/stacks/workflows-stack.test.ts`: [PLT-05] [PFR-012] creates exactly one rule, ${ruleName}, on the default bus<br>`packages/shared/src/events/scan-completed.test.ts`: [PLT-05] [PFR-012] fixes the event source and detail-type<br>`tests/acceptance/platform/av-scan-gate.acceptance.test.ts`: [PLT-05][PFR-011][NFR-012] self-test reports PASS and every check ok<br>**16 tests in 3 files** | **PENDING DEPLOY** | Unit/infra coverage is complete; EICAR, tag forgery and updater at runtime pending T082/T083 (CHK043). |
| PLT-06 | T017, T020, T021, T022, T023, T024, T025, T026, T027 | `infra/test/constructs/buckets.test.ts`: [PLT-06] [PFR-007] creates exactly the documents, exports and av-definitions buckets with the account suffix<br>`infra/test/stacks/data-stack.test.ts`: [PLT-06] [PFR-006] creates exactly the main and audit tables with explicit names<br>`infra/test/stacks/foundation-stack.test.ts`: [PLT-06] [PFR-008] [NFR-009] creates one rotating CMK with the ${env} alias<br>**6 tests in 3 files** | **IMPLEMENTED+TESTED** | Partial: KMS/bucket runtime pending T082 (CHK044, open). |
| PLT-07 | T020, T024, T037, T067, T068 | `infra/test/stacks/foundation-stack.test.ts`: [PLT-07] [PFR-019] creates the topic truffe-pet-health-${env}-alarms<br>`infra/test/stacks/observability-stack.test.ts`: [PLT-07] [NFR-031] the per-env budget has the tag filter, the limit and 50/80/100% ACTUAL notifications to the topic<br>`infra/test/stacks/observability-stack.test.ts`: [PLT-07] budgets have an EMAIL subscriber only when alarmEmail is set<br>**9 tests in 2 files** | **IMPLEMENTED+TESTED** | Topic and budgets tested; the email subscription is a manual step after deploy (CHK045, open). |
| PLT-08 | T001, T071, T073, T080 | `tests/contract/workflows.test.ts`: [PLT-08] push deploys main only and never tags<br>`tests/contract/workflows.test.ts`: [PLT-08] guard-prod has no permissions and no AWS credential step<br>`tests/contract/workflows.test.ts`: [PLT-08] the guard step runs only for prod<br>**9 tests in 1 files** | **IMPLEMENTED+TESTED** | Scenarios 1 to 3 met (CHK046); prod trust policy not simulated against a real token. |
| PLT-09 | T011, T049, T050, T054, T064, T065, T066 | `infra/test/config.test.ts`: [PLT-09] [PFR-004] dev domain mode: dev.<d>, api.dev.<d>, dev.<d><br>`infra/test/messaging-domain.test.ts`: [PLT-09] [PFR-005] has no EdgeCert stack and no custom host in the config<br>`infra/test/stacks/edge-cert-stack.test.ts`: [PLT-09] [PFR-005] [NFR-009] has one ACM certificate for webHost, DNS-validated in the imported zone<br>**49 tests in 7 files** | **IMPLEMENTED+TESTED** | Fallback and domain modes (CHK047); the domain itself is an owner input. |
| PLT-10 | T076, T077, T078, T080 | (none) | **IMPLEMENTED (verified by review)** | Runbook reviewed in acceptance-local.md section 5 (CHK048); gaps G1 to G4 fixed on 2026-12-02 (re-checked by spec review iter 1). |

### 4. Success criteria (SC)

| SC | Status | Evidence |
|---|---|---|
| SC-001 | IMPLEMENTED+TESTED (met locally) | `npm ci` + lint + typecheck + test + synth in 442 s without credentials or Docker (acceptance-local.md section 2) |
| SC-002 | IMPLEMENTED+TESTED | `infra/test/invariants.test.ts` boundary and no-Scan invariants (CHK050) |
| SC-003 | IMPLEMENTED+TESTED | `infra/test/stacks/api-stack.test.ts`, `infra/test/constructs/api-routes.test.ts` (CHK051) |
| SC-004 | IMPLEMENTED+TESTED | `infra/test/invariants.test.ts` log retention invariant (CHK052) |
| SC-005 | IMPLEMENTED+TESTED | `infra/test/invariants.test.ts` DynamoDB capacity invariant (CHK053) |
| SC-006 | MET | dev deploy run 49784734517 (2026-12-16): "AV self-test PASS" (EICAR detected, clean file passed) |
| SC-007 | MET | dev deploy run 49784734517 (2026-12-16): `tests/smoke/platform.smoke.test.ts` 11/11 against ApiUrl and WebUrl |
| SC-008 | IMPLEMENTED+TESTED (met locally) | `tests/e2e/shell.a11y.spec.ts`: 0 axe violations, chromium/firefox/mobile-320 60 passed, webkit 15 passed (CHK056); CI re-runs 4 projects |
| SC-009 | PENDING DEPLOY | needs 7 days of a deployed dev and Cost Explorer data (T083, CHK057); first dev deploy 2026-12-16, check on 2026-12-23 |

### 5. Gaps and caveats

- Requirements with no test evidence and no review evidence: none. PFR-001, PFR-024 and PFR-025 have no test whose name carries the ID, by design (spec-analysis.md); their evidence is review/gate-run evidence cited above.
- Counts of "tests" are the number of `it`/`test` titles that contain the ID tag in brackets (`[PFR-0xx]`); parameterised `it.each` titles count once. A test carrying several IDs is counted under each. Test names listed are exact titles from the test files.
- Not verified in 000 (by design or pending): all of T082/T083 (deploy, EICAR, smoke, cost), the ClamAV image build (CI first), the prod OIDC trust conditions. CHK062 (`keys.ts`/`DATA_REGISTRY` unchanged) and CHK064 (`iam/` changelog in the same PR) were verified with a git diff by spec review iter 1.
- Runbook gaps G1 to G4 (acceptance-local.md section 5.2) were fixed on 2026-12-02 (synth scripts now `-w infra`, iam/README.md cross-references corrected, `--envs` documented).
- Spec review iter 3 (2026-12-02): PFR-012 back to IMPLEMENTED+TESTED (CloudWatch Logs target format fixed in `infra/lib/stacks/workflows-stack.ts`). Full `npm test` at iter 3 was red on a test-isolation race (`data-stack.test.ts` vs `docker-free.test.ts` sharing `services/av-scanner/dist`), not on a requirement regression; see spec-review-iter-3.md.

## 001-identity-access-i18n-pwa

Last updated: 2026-12-22 (T062 QA results, T064 checklist ticks). Sources: `specs/001-identity-access-i18n-pwa/{spec,tasks}.md` (traceability table), `docs/quality/001-identity-access-i18n-pwa/{traceability-matrix,spec-compliance-1,code-review-1,code-review-2,asvs-l2,dev-verification,acceptance-dev,qa-acceptance}.md`. Test names are the `it`/`test` titles from the files (full list and code paths per row in `001-identity-access-i18n-pwa/traceability-matrix.md`). Unit and component run: 2,018 passed. Branch merged by PR #15.

Naming notes: FR-014 belongs to slice 002 (commit 9b1256e mis-cited it) and is not listed here. Bare `[SC-xxx]` tags in `infra/test/invariants.test.ts` are slice 000's. 001's success criteria are cited here as `SC-001-xxx`. Test-naming findings still open: FR-035 tests carry the ID without brackets (m1), two `pwa.spec.ts` titles carry a wrong US tag (m2), the T053 fixture form is missing (m3).

Evidence status for this section:

- **verified on dev**: IMPLEMENTED+TESTED offline, and the dev acceptance run (2026-12-20, after PR #19) passed it: scope-down 6/6, consent-recovery 2/2, identity 18/18 non-latency, smoke 13/13.
- **covered, pending T062 manual**: offline part verified; the remainder is a manual QA step (real mailbox, real devices, moderated timing).
- **QA 2026-12-22 (T062)**: PASS on dev for every user story, with manual-owner items open (section 6).
- **latency: verified by design + unit tests, production metric SignUpWorkMs; dev rerun skipped by owner 2026-12-22.**

### 1. FR to spec to tasks to tests to status

| FR | Spec / clarification | Tasks | Main tests | Evidence status |
|---|---|---|---|---|
| FR-001 | US-001, F-001 | T004, T023, T024 | `SignUp.test.tsx`, `sign-up.test.ts`, `openapi-001.test.ts`, acceptance sign-up | verified on dev |
| FR-002 | US-001, CL-05 | T004, T008, T023, T024, T028, T030 | `auth.test.ts`, `SignUp.test.tsx`, `ResetPassword.test.tsx` | verified on dev (residual CL-05 accepted in asvs-l2.md) |
| FR-003 | US-001, CL-01, CL-02, CL-19 | T002-T004, T015, T020, T021, T023, T024, T041, T071, T076, T077, T080 | `pre-signup.test.ts`, `post-confirmation.test.ts`, `consents.test.ts`, `session-guard.test.ts`, `ConsentRecovery.test.tsx`, `consent-recovery.acceptance.test.ts` | verified on dev (2/2) |
| FR-004 | US-002, CL-06 | T012, T022, T023, T024, T027 | `custom-message.test.ts`, `VerifyEmail.test.tsx`, `SignIn.test.tsx`, acceptance unconfirmed sign-in | QA PASS 2026-12-22 (UI); manual-owner: valid code, 24 h expiry, real mailbox; CL-06 6th-resend block not run on dev |
| FR-005 | US-001, CL-03, CL-04 | T014, T023, T087 | `sign-up.test.ts` (identical body, floor), `mailer.test.ts`, acceptance existing email | identical status and body verified on dev (QA 2026-12-22); 1.5 s floor verified by design + unit tests, production metric SignUpWorkMs; dev rerun skipped by owner 2026-12-22 |
| FR-006 | US-001 | T021, T023, T024 | `SignUp.test.tsx` locale, `post-confirmation.test.ts` | verified on dev |
| FR-007 | US-003 | T016, T026, T027, T029 | `SignIn.test.tsx`, `session.test.ts`, `post-auth.test.ts` | verified on dev (reduced: lands on `/app` until 005) |
| FR-008 | US-003, CL-07 | T003, T025, T026, T027 | `lockout.test.ts`, `pre-auth.test.ts`, `SignIn.test.tsx` | verified on dev |
| FR-009 | US-004 | T021, T022, T028 | `ForgotPassword.test.tsx`, `ResetPassword.test.tsx`, `post-confirmation.test.ts` | QA PASS (partial) 2026-12-22 (neutral response); manual-owner: reset with a real code, expiry, security email |
| FR-010 | US-005, CL-08, CL-17 | T013, T016, T030, T032 | `sign-out-all.test.ts`, `session-guard.test.ts`, `SecuritySettings.test.tsx` | verified on dev |
| FR-011 | US-003, CL-18 | T016, T041 | `AuthProvider.test.tsx`, `auth-stack.test.ts` | IMPLEMENTED+TESTED (token validity asserted in infra tests) |
| FR-012 | US-005, CL-09 | T030, T032, T074, T079 | `password.test.ts`, `reauth.test.ts`, `scope-down.acceptance.test.ts` | verified on dev |
| FR-013 | US-006, CL-09, CL-20 | T027, T031, T032, T041, T073, T075, T079, T082 | `mfa.test.ts`, `pre-token.test.ts`, `MfaSetup.test.tsx`, `SignInMfa.test.tsx` | verified on dev |
| FR-015 | US-006, CL-09 | T031, T032, T073, T075 | `mfa.test.ts`, `MfaDisable.test.tsx` | verified on dev (support recovery belongs to 002, FR-192) |
| FR-032 | US-015 | T006, T009, T022 | `check.test.ts`, `custom-message.test.ts`, `npm run i18n:check` | IMPLEMENTED+TESTED (PDFs and rules texts in later slices) |
| FR-033 | US-015, CL-11 | T006, T016, T029, T044 | `AuthProvider.test.tsx`, `LanguageSwitcher.test.tsx`, `i18n.spec.ts` | verified on dev (language route) |
| FR-034 | US-015, CL-10, CL-11 | T014, T015, T022, T029 | `custom-message.test.ts`, `mailer.test.ts`, `language.test.ts` | IMPLEMENTED+TESTED |
| FR-035 | US-015, CL-12 | T005 | `format.test.ts` (IDs without brackets, m1) | IMPLEMENTED+TESTED (reduced: real records in 003/005) |
| FR-036 | US-015, CL-13 | T006, T018 | `UserText.test.tsx`, `check.test.ts` | IMPLEMENTED+TESTED (reduced: real notes in 003) |
| FR-037 | US-016 | T008, T018, T044 | `ui.test.tsx`, `App.test.tsx`, `auth.spec.ts` 320/360 px | IMPLEMENTED+TESTED (reduced: later screens re-run) |
| FR-038 | US-016, CL-15 | T017, T032, T045 | `manifest.test.ts`, `install.test.ts`, `pwa.spec.ts`, Lighthouse `installable-manifest` | manifest verified on dev 2026-12-22; manual-owner: real Android and iOS install |
| FR-039 | US-017, CL-14 | T017, T024, T044 | `useOfflineAwareSubmit.test.tsx`, `useFormDraft.test.ts`, `pwa.spec.ts` | IMPLEMENTED+TESTED (fixture form missing, m3) |
| FR-040 | US-016, CL-16 | T009, T018 | `FilePicker.test.tsx`, lint rule | IMPLEMENTED+TESTED (reduced: real uploads in 003/007) |
| FR-041 | US-017, CL-14 | T017, T044 | `UpdatePrompt.test.tsx`, `pwa.spec.ts` | IMPLEMENTED+TESTED |

### 2. US to tasks to status

| US | Tasks | Evidence status |
|---|---|---|
| US-001 | T023, T024 | QA PASS 2026-12-22 (UI); FR-005 timing by design + unit tests (dev rerun skipped); manual-owner: 'someone tried to sign up' email |
| US-002 | T021-T024 | QA PASS (partial) 2026-12-22; manual-owner: valid code, expired code, 6th resend; reduced: DISC-1 gate in 002 |
| US-003 | T025-T027 | verified on dev; QA PASS 2026-12-22 |
| US-004 | T021, T028 | QA PASS (partial) 2026-12-22; manual-owner: reset with a real code, expiry, sessions ended, security email |
| US-005 | T013, T030, T032 | verified on dev; QA PASS 2026-12-22 (security emails manual-owner) |
| US-006 | T031, T032 | verified on dev; QA PASS 2026-12-22 (MFA-disabled email and real authenticator manual-owner) |
| US-015 | T005, T006, T016, T018, T029, T044 | QA PASS (partial) 2026-12-22 (FR/EN, account language wins); locale formats unit/CI only; email language manual-owner |
| US-016 | T017, T018, T032 | QA PASS (partial) 2026-12-22 (320 px, manifest); manual-owner: device install, camera capture; reduced: later screens |
| US-017 | T017, T024, T044 | QA PASS (partial) 2026-12-22 (offline, input kept); FR-041 prompt component test only; reduced: vaccination form in 005 |

### 3. NFR rows of the 001 table

| NFR | Tasks | Tests | Evidence status |
|---|---|---|---|
| NFR-001 | T061, T062 | acceptance "[NFR-001] [SC-009] p95" (2 tests) | verified by design + unit tests, production metric SignUpWorkMs; dev rerun skipped by owner 2026-12-22 |
| NFR-002 | T044, T045 | `workflows.test.ts` (3), Lighthouse CI job | IMPLEMENTED+TESTED (CI) |
| NFR-009 | T013, T031, T040, T041, T073-T075, T082 | 96 tests, `invariants.test.ts`, `scope-down.acceptance.test.ts`, `asvs-l2.md` | verified on dev (scope-down 6/6); F-2 formal closure waits for T086 |
| NFR-010 | T040 | `cross-account-registry.test.ts`, acceptance self-only | verified on dev (cross-account suite skipped, registry empty) |
| NFR-011 | T012, T020, T023, T025, T042 | `rate-limit.test.ts`, `consents.test.ts`, `mfa.test.ts` | verified on dev (429 on sign-up observed at 10 per IP per hour) |
| NFR-014 | T011, T021, T025, T026, T030, T031, T071, T075, T076, T083 | `audit.test.ts`, handler tests | IMPLEMENTED+TESTED |
| NFR-015 | T013, T030, T041 | `session-guard.test.ts` (19), `auth-stack.test.ts` | verified on dev |
| NFR-021 | T032, T045 | `MfaSetup.test.tsx` local QR, 000 CSP smoke | IMPLEMENTED+TESTED (browser CSP check on dev not run) |
| NFR-022 | T008, T018, T024, T027, T028, T032 | axe in component tests (28), `auth.spec.ts` | IMPLEMENTED+TESTED; keyboard and screen-reader spot check manual-owner (T062) |
| NFR-023 | T005, T006, T009 | `check.test.ts`, `format.test.ts`, lint | IMPLEMENTED+TESTED |
| NFR-024 | T044 | `auth.spec.ts`, `pwa.spec.ts`, `manifest.test.ts` | IMPLEMENTED+TESTED |

### 4. Success criteria (001 scope, cited `SC-001-xxx`)

| SC | Evidence | Status |
|---|---|---|
| SC-001-001 | FR/US to task to test, 24/24 FR and 9/9 US (FR-035 bracket naming finding m1) | MET, with a naming finding |
| SC-001-002 | T062 moderated try, 360 px phone | manual-owner (not run in QA 2026-12-22) |
| SC-001-003 | acceptance "[FR-008] [SC-003]" 6th attempt, known and unknown email | verified on dev (identity suite) |
| SC-001-004 | acceptance sign-out-all within 30 s | verified on dev (identity suite) |
| SC-001-005 | axe matrix 3 browsers, 320 and 1280 px, keyboard | IMPLEMENTED+TESTED |
| SC-001-006 | `check.test.ts`, `i18n:check`, lint | IMPLEMENTED+TESTED |
| SC-001-007 | `lighthouserc.json`, `workflows.test.ts` | IMPLEMENTED+TESTED (CI job) |
| SC-001-008 | plan.md "Cost impact", `invariants.test.ts` (ESSENTIALS, no add-ons, no WAF, no SMS) | IMPLEMENTED (verified by review); pool tier ESSENTIALS confirmed on dev |
| SC-001-009 | acceptance "[NFR-001] [SC-009]" p95 reads 400 ms, writes 800 ms | verified by design + unit tests, production metric SignUpWorkMs; dev rerun skipped by owner 2026-12-22 |

### 5. Dev findings (T061/T085, 2026-12-20)

| Finding | Effect | Fix |
|---|---|---|
| Cognito app clients lost write access to the required `email` attribute, so triggers and sign-up failed | blocked sign-up on dev | PR #18, commit 74d46e3 (`fix(auth): app clients keep write access to the required email attribute`) [NFR-009, FR-003] |
| `z.uuid()` (zod 4) enforces the RFC variant nibble, real Cognito subs (`...-d53c-...`) fail, so every authenticated route returned 401. Unit tests used RFC-valid UUIDs | blocked all JWT routes (FR-007, FR-010, FR-012, FR-013, FR-015, FR-033) | PR #19, commit 9cb55ef: `z.guid()` in `auth-context.ts`, `api/me.ts`, `api/whoami.ts`. Re-run: scope-down 6/6, consent-recovery 2/2 |
| Sign-up responses took 1,052-1,265 ms against a 1,000 ms floor; the unconfirmed-replay path exceeded 1,200 ms, so timing differed per path (CL-04, FR-005) | enumeration side channel risk | PR #20, commit 60a57cc: 1.5 s neutral-response floor and `SignUpWorkMs` metric per path [FR-005, NFR-009, T087]. Not measured on dev: dev rerun skipped by owner 2026-12-22; verified by design + unit tests, production metric SignUpWorkMs |
| Harness: `AdminConfirmSignUp` leaves `email_verified=false`, so `POST /v1/me/consents` correctly answers 401 | test-only | `tests/acceptance/identity/helpers.ts` sets `email_verified=true` after admin confirm |

### 6. Open items for this section

- Latency (FR-005, NFR-001, SC-001-009): verified by design + unit tests, production metric SignUpWorkMs; dev rerun skipped by owner 2026-12-22.
- Manual-owner (T062, QA 2026-12-22): FR-004 (valid code, 24 h expiry), FR-009 (reset with a real code, expiry, security email), FR-038 (Android Chrome and iOS 16.4+ install), FR-040 (camera capture, no import screen in 001), SC-001-002 (360 px timing), US-002 6th resend, NFR-022 keyboard and screen-reader spot check, email language (US-015, FR-034).
- Not run on dev: CL-06 6th-resend block, browser sign-in with CSP, cross-account suite (registry empty), `av-scan-gate` (missing `AV_SELFTEST_FUNCTION_NAME`, slice 000). Firefox and WebKit not run on dev in QA.
- One unexplained flake: identity suite run 1 had 6 failures (sign-out-all cascade) that did not reproduce.
- T086 (ASVS F-2 formal closure) still open.

## 002-account-privacy-backoffice

Last updated: 2026-12-22 by spec-compliance-reviewer, iteration 3, verdict APPROVED (`docs/quality/002-account-privacy-backoffice/spec-compliance-3.md`; earlier: `spec-compliance-1.md`, `spec-compliance-2.md`). Final for the review loop. T063 (technical-writer, 2026-12-23) added the tagged-test counts, the `SC-002-xxx` rows and the dev evidence (T061 `dev-verification.md`, T062 `qa-acceptance.md`). Sources: `specs/002-account-privacy-backoffice/{spec,tasks}.md`, `checklists/requirements.md`, the code on branch `002-account-privacy-backoffice` (HEAD `96bb408` plus the review round 2 fixes). Paths are relative to the repository root; `api/` = `services/api/src/`, `web/` = `apps/web/src/`.

Status vocabulary: IMPLEMENTED+TESTED (unit, component, CDK or contract test passing; the dev acceptance suites T053/T054 are written and run in T061), DEVIATES (built differently from spec), and "deferred part → NNN" for the scenarios the spec scope notes assign to a later slice.

| Req ID | Description | Feature | Code location | Test(s) | Status |
|---|---|---|---|---|---|
| FR-014 | Staff need MFA; guidance; no self MFA disable | F-003 | `api/platform/middleware/staff-guard.ts`, `api/identity/mfa.ts`, `api/admin/me.ts`, `web/admin/AdminGuard.tsx` | `staff-guard.test.ts`, `mfa.test.ts:341` (409 `STAFF_MFA_REQUIRED`), `AdminGuard.test.tsx`, `admin.acceptance.test.ts` | IMPLEMENTED+TESTED |
| FR-016 | Display name, language, time zone, home country | F-004 | `api/account/preferences.ts`, `web/pages/settings/ProfileSettings.tsx` | `preferences.test.ts`, `ProfileSettings.test.tsx` | IMPLEMENTED+TESTED |
| FR-017 | Notification preferences (defaults true/09:00/[7,0]/false/true) | F-004 | `packages/shared/src/api/account.ts`, `api/account/preferences.ts`, `web/pages/settings/NotificationSettings.tsx` | `preferences.test.ts:169`, `account.test.ts` (25:00 `time_format`), `NotificationSettings.test.tsx:63` | IMPLEMENTED+TESTED (FR-106: `deletion.test.ts:239`, `export-worker.test.ts:192`; sending → 004) |
| FR-018 | Email change after re-authentication, verify, notify old address | F-004 | `api/account/email-change.ts`, `web/pages/settings/ChangeEmail.tsx` | `email-change.test.ts`, `ChangeEmail.test.tsx`, account acceptance | IMPLEMENTED+TESTED (code reading manual, OQ-2) |
| FR-019 | Dates and times in the user's zone and locale | F-004 | `web/account/useUserFormat.ts`, ESLint ban; emails `api/account/email-date.ts` (`emailDateTime`), `export-worker.ts:500`, `jobs.ts:750` (legal), `jobs.ts:256` (inactivity); deletion email carries no date | `useUserFormat.test.tsx`, `email-date.test.ts:7,12`, `jobs.test.ts:515` (legal, Auckland), `jobs.test.ts:136` (inactivity, Auckland), `jobs.test.ts:143` (invalid zone → Europe/Paris) | IMPLEMENTED+TESTED |
| FR-020 | Export of all personal data, ZIP with JSON and files | F-005 | `api/account/export-worker.ts`, `api/account/registry.ts`, `packages/shared/src/account/export-archive.ts` | `export-worker.test.ts:157,256`, `export-archive.test.ts`, `export.acceptance.suite.ts` | IMPLEMENTED+TESTED (12 documents → 006) |
| FR-021 | Async, ≤ 24 h, email + in-app, signed-in download, 7-day expiry | F-005 | `api/account/exports.ts`, `api/account/export-worker.ts`, `web/pages/settings/ExportSection.tsx` | `exports.test.ts:265` (410), `export-worker.test.ts:192`, `ExportSection.test.tsx`, `workflows-stack.test.ts:243` | IMPLEMENTED+TESTED |
| FR-022 | One export per 24 h | F-005 | `api/account/exports.ts` (EXPORTGATE) | `exports.test.ts:122`, `export.acceptance.suite.ts:40` | IMPLEMENTED+TESTED |
| FR-023 | Delete after password (+ MFA) and explicit confirmation | F-006 | `api/account/deletion-route.ts`, `web/pages/settings/DeleteAccount.tsx` | `deletion-route.test.ts`, `DeleteAccount.test.tsx` | IMPLEMENTED+TESTED |
| FR-024 | Disable, revoke sessions, cancel reminders/exports, purge ≤ 30 days | F-006 | `api/account/deletion.ts`, `api/account/purge-worker.ts`, `infra/lib/constructs/account.ts` | `deletion.test.ts:67,194`, `purge-worker.test.ts`, `workflows-stack.test.ts:334`, `templates.test.ts` [FR-025] (30 d / 35 d, no cancel), `DeleteAccount.test.tsx` | IMPLEMENTED+TESTED ("No more emails" → 004; UI warning `account.json deletion.warning`: immediate, cannot be cancelled) |
| FR-025 | Confirmation email; same email reusable | F-006 | `api/account/deletion.ts` (step 6), purge `identity` unit | `deletion.test.ts:229,252`, account acceptance (re-sign-up) | IMPLEMENTED+TESTED (copy: account deleted now, 30 d / 35 d, cannot be undone, `templates.test.ts` [FR-025]) |
| FR-026 | Revoke grants on deletion (v1.1) | F-006 | `api/account/purge-worker.ts` (`grants` unit) | `purge-worker.test.ts:391` | IMPLEMENTED+TESTED (no-op; → 014) |
| FR-027 | Minimal evidence, ≤ 3 years | F-006 | `api/account/evidence.ts`, `purge-worker.ts` (`complete`) | `evidence.test.ts:20`, `purge-worker.test.ts:502` | IMPLEMENTED+TESTED |
| FR-215 | Inactivity: email at 36 months, delete 30 days later unless sign-in | F-006 | `api/account/jobs.ts` (`ACCOUNT_CONSTANTS`), `api/identity/post-auth.ts`, scheduler in `infra/lib/constructs/account.ts` | `jobs.test.ts:103,149,155,187,206`, `post-auth.test.ts:87,101` | IMPLEMENTED+TESTED (`skipped` send → retry, no advance: `jobs.test.ts:176`) |
| FR-028 | Five legal pages FR/EN, footer links, signed out | F-007 | `packages/shared/src/legal/{manifest.ts,content/}`, `web/pages/legal/LegalPage.tsx`, footer | `manifest.test.ts`, `LegalPage.test.tsx`, `Footer.test.tsx`, `legal.spec.ts` (T052) | IMPLEMENTED+TESTED |
| FR-029 | Versioning; material update gate; campaign email; acceptance recorded | F-007 | `api/platform/middleware/session-guard.ts`, `api/account/acceptances.ts`, `api/account/jobs.ts`, `web/account/AcceptanceGate.tsx` | `session-guard.test.ts`, `acceptances.test.ts:74,124,141` (missing profile → 409 `consents_missing`), `jobs.test.ts:482,498` (campaign marker), `keys.test.ts:351`, `purge-worker.test.ts:500`, `gates.test.tsx:64` | IMPLEMENTED+TESTED |
| FR-030 | Only necessary storage, no trackers, listed in the Privacy Policy | F-007 | `web/platform/storage-inventory.ts`, `privacy.v1.md` | `storage-inventory.test.ts:21,37,50`, `privacy-by-default.spec.ts` (T052) | IMPLEMENTED+TESTED |
| FR-031 | DISC-1 acknowledged at first sign-in; footer | F-007 | `web/account/Disc1Gate.tsx`, `web/components/ui/Disc1Footer.tsx`, `api/account/acceptances.ts` | `resolve.test.ts:34`, `acceptances.test.ts:98`, `gates.test.tsx` (DISC-1), `ui-002.test.tsx` | IMPLEMENTED+TESTED (footer placement → 005/007/010) |
| FR-190 | Back office only for staff with MFA, else 404 | F-041 | `api/platform/middleware/staff-guard.ts`, `api/admin/handler.ts`, `web/admin/AdminGuard.tsx` | `admin/handler.test.ts`, `users.test.ts:92,98`, `AdminGuard.test.tsx` | IMPLEMENTED+TESTED |
| FR-191 | Exact-email search, metadata only | F-041 | `api/admin/users.ts`, `api/admin/user-metadata.ts`, `web/admin/UserSearch.tsx` | `users.test.ts:144,162`, `user-metadata.test.ts`, `api-stack.test.ts:364` | IMPLEMENTED+TESTED |
| FR-192 | Disable/enable, resend, quota reset, suppression clear, MFA reset | F-041 | `api/admin/users.ts`, `web/admin/{UserDetail,ActionDialog}.tsx` | `users.test.ts:107-315`, `ActionDialog.test.tsx` | IMPLEMENTED+TESTED |
| FR-193 | Admin assigns roles; never one's own | F-041 | `api/admin/roles.ts`, `web/admin/RolesEditor.tsx` | `roles.test.ts:64,100,116`, `RolesEditor.test.tsx` | IMPLEMENTED+TESTED |
| FR-194 | Immutable audit log, filters, 1 year | F-041 | `api/admin/audit-log.ts`, `api/platform/{audit,cursor}.ts`, `web/admin/AuditLog.tsx` | `audit-log.test.ts`, `cursor.test.ts`, `AuditLog.test.tsx`, `api-stack.test.ts:391` | IMPLEMENTED+TESTED |
| FR-195 | Support triggers the standard deletion | F-041 | `api/admin/users.ts` (deletion), `api/account/deletion.ts` | `users.test.ts:332,359` | IMPLEMENTED+TESTED |
| US-007 | Staff accounts require MFA | F-003, F-041 | as FR-014, FR-190 | as FR-014, FR-190 | IMPLEMENTED+TESTED (T062 pending) |
| US-008 | Language, zone, country, notifications | F-004 | as FR-016, FR-017, FR-019 | as FR-016, FR-017, FR-019 | IMPLEMENTED+TESTED (sending and 07:30 scenario → 004) |
| US-009 | Change email | F-004 | as FR-018 | as FR-018 | IMPLEMENTED+TESTED (manual code, OQ-2) |
| US-010 | Download all data | F-005 | as FR-020 to FR-022 | as FR-020 to FR-022 | IMPLEMENTED+TESTED (12 documents → 006) |
| US-011 | Delete account and data | F-006 | as FR-023 to FR-027, FR-215 | as FR-023 to FR-027, FR-215 | IMPLEMENTED+TESTED (→ 004, 014) |
| US-012 | Legal pages before sign-up | F-007 | as FR-028, FR-030 | as FR-028, FR-030 | IMPLEMENTED+TESTED (e2e at T052/T058) |
| US-013 | Accept updated terms; inactivity warning (FR-215) | F-007 | as FR-029, FR-215 | as FR-029, FR-215; acceptance "[US-013] warn phase writes inactivityWarnedAt" | IMPLEMENTED+TESTED; dev: terms gate pass, **warn phase ENVIRONMENT-BLOCKED** (OQ-1: no SES sender, SSM `from-email` absent, mail 'skipped', job retries by design); purge phase and schedule verified on dev |
| US-014 | Not a vet (DISC-1) | F-007 | as FR-031 | as FR-031 | IMPLEMENTED+TESTED (→ 005/007/010) |
| US-065 | Support without pet data | F-041 | as FR-191 to FR-193, FR-195 | as FR-191 to FR-193, FR-195 | IMPLEMENTED+TESTED |
| US-066 | Immutable audit log | F-041 | as FR-194 | as FR-194 | IMPLEMENTED+TESTED |
| NFR-001 | p95 of 002 routes (SC-002-009) | — | — | acceptance `[NFR-001] latency (SC-002-009)` in `account.acceptance.test.ts:205`, `export.acceptance.suite.ts` | pending: the dev run (20/21, only the US-013 warn phase failed) did not record p95 figures in `dev-verification.md` |
| NFR-009 | Re-authentication, staff gate, Zod, signed cursors | — | `api/account/{email-change,deletion-route}.ts`, staff guard, `api/platform/cursor.ts` | `email-change.test.ts`, `deletion-route.test.ts`, `cursor.test.ts`; `asvs-l2.md` PASS | IMPLEMENTED+TESTED |
| NFR-010 | Foreign export id 404; admin 404 for non-staff | — | `api/account/exports.ts`, staff guard | `exports.test.ts` (404), `tests/acceptance/cross-account/registry.ts` (22 routes), `admin/handler.test.ts` | IMPLEMENTED+TESTED |
| NFR-011 | Rate limits of 002 (CL-23) | — | `packages/shared/src/account/limits.ts`, route options | `users.test.ts:179`, handler tests | IMPLEMENTED+TESTED |
| NFR-013 | Staff MFA, least privilege | — | `infra/lib/stacks/{api,workflows}-stack.ts`, `iam/cdk/*boundary*.json` | `api-stack.test.ts:337,364`, `workflows-stack.test.ts:334`; `iam-reconciliation.md` PASS | IMPLEMENTED+TESTED |
| NFR-014 | Audit of every 002 action, identifiers only | — | `packages/shared/src/account/audit-actions.ts`, `api/platform/audit.ts` | `deletion.test.ts:262`, `users.test.ts:144,187` | IMPLEMENTED+TESTED |
| NFR-019 | Export, erasure, rectification, privacy contact | — | as FR-018, FR-020, FR-023 | `export-worker.test.ts:157,359` | IMPLEMENTED+TESTED (contact placeholder OQ-3) |
| NFR-020 | TTLs: export 7 d, gate 25 h, evidence 3 y, audit 1 y, email change 24 h | — | `packages/shared/src/model/keys.ts`, `api/account/*` | `purge-worker.test.ts:539`, `audit.test.ts` | IMPLEMENTED+TESTED |
| NFR-021 | No third party, no cookie | — | web app | `storage-inventory.test.ts`, `privacy-by-default.spec.ts` (T052) | IMPLEMENTED+TESTED (e2e at T058) |
| NFR-022 | WCAG 2.1 AA on 002 screens | — | `web/components/ui/*`, settings, admin, legal | `ui-002.test.tsx` and component axe tests; Playwright axe (T052) | IMPLEMENTED+TESTED (Playwright at T058) |
| NFR-023 | i18n parity, legal FR/EN | — | `packages/shared/src/i18n/{fr,en}/*`, legal content | `check.test.ts`, `manifest.test.ts` | IMPLEMENTED+TESTED |
| NFR-024 | Browser matrix | — | — | `tests/e2e/*.spec.ts` (T052, committed) | PENDING (Playwright run at T058) |
| NFR-029 | Correlation ids, purge/export alarms | — | `infra/lib/stacks/observability-stack.ts`, `infra/lib/constructs/account.ts` | `observability-stack.test.ts:120` | IMPLEMENTED+TESTED |
| NFR-031 | ≤ USD 1/month, no ESM, no fixed-price resource | — | `infra/lib/constructs/account.ts` | `workflows-stack.test.ts:254`, `config.test.ts:82` | IMPLEMENTED+TESTED |
| NFR-033 | Legal documents versioned FR/EN | — | `packages/shared/src/legal/*` | `manifest.test.ts` | IMPLEMENTED+TESTED (final wording 011, OQ-5/OQ-6) |
| (data) | `LegalNoticeMarker` `USER#<sub>` / `LEGALNOTICE#<type>#<seq>` (FR-029 campaign idempotency) | F-007 | `packages/shared/src/model/keys.ts` (`keys.legalNotice`, `ENTITY_TYPES`, `DATA_REGISTRY` user-partition, `exported: false`), `api/account/jobs.ts:725`; spec data-model §2.14, global data-model §4.1/§8/§11; no TTL (data-model-review Arbitration) | `keys.test.ts:351`, `purge-worker.test.ts:500`, `jobs.test.ts:482,498` | IMPLEMENTED+TESTED |

Summary (iteration 3): FR 24/24, US 10/10 IMPLEMENTED+TESTED; NFR 13/15 IMPLEMENTED+TESTED, NFR-001 PENDING DEPLOY (T061), NFR-024 mocked Playwright green (287 passed / 3 skipped, chromium + mobile-320), full matrix re-run at T058. Follow-ups for T064: n1 (deletion email wording for inactivity/support triggers), n3 (`docs/architecture/data-model.md:88` should name `keys.legalNotice`).

### 002 evidence summary (T063, 2026-12-23)

Evidence on dev (main 4e16f2e, deploy run 51297190497): `docs/quality/002-account-privacy-backoffice/dev-verification.md` (T061) and `qa-acceptance.md` (T062).

- Smoke 35/35. Account plus deletion acceptance 20/21 (only the US-013 warn phase, environment-blocked by OQ-1). Admin acceptance (T054) 11/11. QA T062: pass for US-007 to US-012, US-014, US-065, US-066; US-013 ENVIRONMENT-BLOCKED (warn phase).
- Defects found on dev and fixed by PR #29: export 429 wire format (FR-022), double version bump on preferences (US-008). api-5xx-rate alarm back to OK.
- Open notes: guard caches (30 s session, 60 s staff, negative results included) are by design but user-visible; US-013 warn phase needs a sender (OQ-1); NFR-001 p95 figures not recorded.

Tagged tests per ID (grep of `[ID]` in `services/api/src`, `apps/web/src`, `packages/shared/src`, `tests`, `infra/test`; counts are tag occurrences, so they include file headers and describe blocks):

| ID | Tags | ID | Tags | ID | Tags |
|---|---|---|---|---|---|
| FR-014 | 25 | FR-023 | 27 | FR-193 | 23 |
| FR-015 (001, shared) | 60 | FR-024 | 46 | FR-194 | 37 |
| FR-016 | 38 | FR-025 | 19 | FR-195 | 11 |
| FR-017 | 32 | FR-026 | 3 | FR-215 | 39 |
| FR-018 | 44 | FR-027 | 10 | US-007 | 30 |
| FR-019 | 18 | FR-028 | 15 | US-008 | 42 |
| FR-020 | 36 | FR-029 | 68 | US-009 | 25 |
| FR-021 | 49 | FR-030 | 9 | US-010 | 38 |
| FR-022 | 18 | FR-031 | 30 | US-011 | 32 |
| FR-190 | 46 | FR-191 | 34 | US-012 | 9 |
| FR-192 | 42 | US-013 | 32 | US-014 | 20 |
| US-065 | 42 | US-066 | 22 | NFR-001 | 8 |

Every FR and US of the slice has at least one tagged test (SC-002-001 met).

### 002 success criteria (cited `SC-002-xxx`)

| SC | Evidence | Status |
|---|---|---|
| SC-002-001 | FR/US to task to tagged test, 24/24 FR and 10/10 US (counts above) | MET |
| SC-002-002 | export ready within 5 min and `data.json` valid: `export.acceptance.suite.ts` ([FR-020] [FR-021]), `export-archive.test.ts` | verified on dev (account acceptance, export passes after PR #29) |
| SC-002-003 | deletion: old token 401, re-sign-up, purge SUCCEEDED: `deletion.acceptance` | verified on dev (8/8; state machine SUCCEEDED) |
| SC-002-004 | staff without MFA, non-staff, role removed give 404: `admin.acceptance.test.ts`, `staff-guard.test.ts` | verified on dev (11/11, with 60 s cache waits) |
| SC-002-005 | axe on 002 screens: component axe tests, Playwright (T052) | IMPLEMENTED+TESTED (mocked Playwright 287 passed / 3 skipped, chromium + mobile-320; full matrix at T058) |
| SC-002-006 | `privacy-by-default.spec.ts`, `storage-inventory.test.ts` | IMPLEMENTED+TESTED (e2e at T058) |
| SC-002-007 | `check.test.ts`, `manifest.test.ts`, `npm run i18n:check` | IMPLEMENTED+TESTED |
| SC-002-008 | `workflows-stack.test.ts:254`, `config.test.ts:82`, `invariants.test.ts` ([NFR-013] [SC-002]) | IMPLEMENTED+TESTED |
| SC-002-009 | acceptance `[NFR-001] latency (SC-002-009)` | pending (p95 figures not recorded in dev-verification.md) |

## 003-pet-profiles-weight

Last updated: 2026-12-24 by technical-writer (T045), after the dev acceptance run T043 (run 3, main `d169459`). Final for the review loop: spec-compliance-reviewer iteration 2, verdict APPROVED (`docs/quality/003-pet-profiles-weight/spec-compliance-2.md`; earlier: `spec-compliance-1.md`); code-review-3 APPROVED (`code-review-3.md`). T044 QA is in progress and T046 (verify-and-mark) is not started. Sources: `specs/003-pet-profiles-weight/{spec,tasks}.md`, `docs/quality/003-pet-profiles-weight/*.md`. Paths are relative to the repository root. Shorthand: `api/` = `services/api/src/`, `web/` = `apps/web/src/`, `shared/` = `packages/shared/src/`, `tests/` and `infra/` at the root.

Status vocabulary: IMPLEMENTED+TESTED (unit, component, CDK, contract or e2e test passing; the dev acceptance run T043 confirms it where noted as "dev T043 run 3"), DEVIATES (built differently from spec), PARTIAL (dev evidence missing for part of the requirement, stated in the row), and "deferred part → NNN" for the scenarios the spec scope notes assign to a later slice.

| Req ID | Description | Feature | Code location | Test(s) | Status |
|---|---|---|---|---|---|
| FR-048 | Create a pet: name and species, optional profile fields, exact or approximate birth date; no duplicate on retry | F-011 | `api/pets/pets.ts`, `shared/api/pets.ts`, `web/pets/PetFormPage.tsx`, `web/pets/PetProfilePage.tsx` | `api/pets/pets.test.ts`, `shared/api/pets.test.ts`, `web/pets/PetFormPage.test.tsx`, `web/pets/PetProfilePage.test.tsx` (approximate date FR/EN), `tests/e2e/pets.spec.ts`; dev T043 run 3 `tests/acceptance/pets/us-020.acceptance.test.ts` | IMPLEMENTED+TESTED |
| FR-049 | Identification: microchip or tattoo, non-ISO microchip warning, tattoo EU status (provisional) | F-011 | `api/pets/identification.ts`, `shared/pets/identification.ts`, `shared/pets/rule-params.ts` | `shared/pets/identification.test.ts`, `api/pets/identification.test.ts`, `api/pets/view.test.ts`, `tests/e2e/pets.spec.ts` (tattoo) | IMPLEMENTED+TESTED (rule source → 009) |
| FR-050 | Passport: number, issue date, vet, country; model derived from the issue date, with override | F-011 | `api/pets/passport.ts`, `shared/pets/passport.ts`, `web/pets/PetProfilePage.tsx` | `shared/pets/passport.test.ts`, `api/pets/passport.test.ts`, `web/pets/PetProfilePage.test.tsx` (older/unknown), `tests/e2e/pets.spec.ts`; dev T043 run 3 `us-021` | IMPLEMENTED+TESTED (rule source → 009/010) |
| FR-051 | French category for dogs of FR owners, with the Service-Public link | F-011 | `api/pets/pets.ts`, `api/pets/view.ts`, `shared/pets/species.ts`, `web/pets/PetFormPage.tsx` | `api/pets/pets.test.ts` (cat, BE), `shared/pets/species.test.ts`, `web/pets/PetFormPage.test.tsx`, `tests/e2e/pets.spec.ts` | IMPLEMENTED+TESTED (URL verified at T041) |
| FR-052 | Duplicate identification number warning, naming the other pet | F-011 | `api/pets/identification.ts` (CL-06) | `api/pets/identification.test.ts`, `web/pets/PetFormPage.test.tsx`, `tests/e2e/pets.spec.ts` | IMPLEMENTED+TESTED |
| FR-053 | View and edit, last modification date, `If-Match`, other user gets 404 | F-011 | `api/platform/ownership.ts`, `api/pets/pets.ts` (`patchPet`), `api/pets/status.ts` | `api/platform/ownership.test.ts`, `api/pets/pets.test.ts`, `api/pets/status.test.ts`, `web/pets/PetProfilePage.test.tsx`, `tests/contract/openapi-003.test.ts`, `tests/contract/cross-account-registry.test.ts`, `tests/e2e/pets.spec.ts`; dev T043 run 3 cross-account | IMPLEMENTED+TESTED |
| FR-054 | Status active, deceased or rehomed; archived view; read-only; reactivation | F-011 | `api/pets/status.ts`, `api/pets/hooks.ts`, `web/pets/PetListPage.tsx` | `api/pets/status.test.ts`, read-only cases in the weight, identification, passport and photo route tests, `web/pets/PetListPage.test.tsx`, `tests/e2e/pets.spec.ts`, `tests/e2e/pets-weight.spec.ts` | IMPLEMENTED+TESTED; deferred part → 004 (reminders, calendar), 005 (dashboard) |
| FR-055 | Delete after typing the name; pet purge of records and photo | F-011 | `api/pets/deletion.ts`, `api/pets/pet-purge-worker.ts`, `api/account/jobs.ts`, `infra/lib/constructs/pets.ts`, `web/components/ui/ConfirmByTyping.tsx` | `api/pets/deletion.test.ts`, `api/pets/pet-purge-worker.test.ts`, `api/account/jobs.test.ts`, `infra/test/constructs/pets.test.ts`, `web/components/ui/ui-003.test.tsx`, `tests/e2e/pets.spec.ts`; dev T043 run 3 `us-022` (delete, then purge with photo) | IMPLEMENTED+TESTED; deferred part → 006 (documents, "kept for Max"), 010 (trips) |
| FR-056 | Photo JPEG, PNG, HEIC or WebP up to 10 MB; square crop; location metadata removed | F-011 | `api/pets/photo-routes.ts`, `api/doc-processor/{handler,photo,image}.ts`, `web/pets/components/PhotoField.tsx`, `.github/workflows/ci.yml` (HEIC fixture) | `api/pets/photo-routes.test.ts`, `api/doc-processor/photo.test.ts`, `api/doc-processor/image.test.ts` (HEIC required in CI), `services/api/test-fixtures/photos/fixtures.test.ts`, `web/components/ui/ui-003.test.tsx`; dev T043 run 3 `us-021`: GPS stripped, PDF renamed `.jpg` rejected, EICAR rejected. HEIC case skipped on dev (gps.heic not generable on Windows; CI only) | IMPLEMENTED+TESTED (PARTIAL on dev: HEIC; manual camera on iPhone and Android at T044) |
| FR-057 | 20 active pets (configurable), limit explained | F-011 | `api/platform/app-config.ts`, `api/pets/pets.ts`, `api/pets/status.ts`, `web/pets/PetListPage.tsx` | `api/platform/app-config.test.ts`, `api/pets/pets.test.ts`, `api/pets/status.test.ts`, `web/pets/PetListPage.test.tsx`, `web/pets/limits-refetch.test.tsx`, `tests/e2e/pets.spec.ts`; dev T043 run 3 (limit case) | IMPLEMENTED+TESTED |
| FR-058 | Species-specific fields (French category, echinococcus, valences) | F-011 | `shared/pets/species.ts` | `shared/pets/species.test.ts`, `api/pets/pets.test.ts`, `web/pets/PetFormPage.test.tsx`, `tests/e2e/pets.spec.ts` | IMPLEMENTED+TESTED; record screens → 005 |
| FR-059 | Weight add, edit, delete; date not in the future; 0.1 to 150 kg, one decimal | F-012 | `api/pets/weights.ts`, `web/pets/components/WeightForm.tsx` | `api/pets/weights.test.ts`, `web/pets/WeightPage.test.tsx`, `tests/contract/openapi-003.test.ts`, `tests/e2e/pets-weight.spec.ts`; dev T043 run 3 `us-023` (`one_decimal_max`) | IMPLEMENTED+TESTED |
| FR-060 | Chart over 3 months, 1 year, all; accessible table | F-012 | `api/pets/weights.ts`, `web/pets/components/WeightChart.tsx`, `web/pets/components/WeightTable.tsx` | `api/pets/weights.test.ts`, `web/pets/WeightPage.test.tsx`, `tests/e2e/pets-weight.spec.ts` | IMPLEMENTED+TESTED |
| FR-061 | No interpretation of weights | F-012 | `i18n/{fr,en}/pets.json`, `web/pets/WeightPage.tsx` | `shared/i18n/pets-no-interpretation.test.ts`, `web/pets/WeightPage.test.tsx`, `tests/e2e/pets-weight.spec.ts`, `tests/acceptance/pets/us-023.acceptance.test.ts` | IMPLEMENTED+TESTED |
| US-020 | Create a profile with identification | F-011 | as FR-048, FR-049, FR-052, FR-056, FR-057, FR-058 | unit, component and e2e tests above; dev T043 run 3 `tests/acceptance/pets/us-020.acceptance.test.ts` | IMPLEMENTED+TESTED |
| US-021 | Record passport details | F-011 | as FR-050, FR-051 | `web/pets/PetProfilePage.test.tsx`, `tests/e2e/pets.spec.ts`; dev T043 run 3 `us-021.acceptance.test.ts` | IMPLEMENTED+TESTED (legacy-model rule source → 009/010) |
| US-022 | Edit, archive or delete a pet | F-011 | as FR-053, FR-054, FR-055 | `tests/e2e/pets.spec.ts`; dev T043 run 3 `us-022.acceptance.test.ts` | IMPLEMENTED+TESTED; deferred parts → 004, 005, 006 |
| US-023 | Log the weight and see its evolution | F-012 | as FR-059, FR-060, FR-061 | `tests/e2e/pets-weight.spec.ts`; dev T043 run 3 `us-023.acceptance.test.ts` | IMPLEMENTED+TESTED |
| NFR-001 | Pet routes p95 (≤ 400 ms reads, ≤ 800 ms writes) | n/a | `infra/lib/stacks/api-stack.ts` (`api-pets`) | `infra/test/stacks/api-stack.test.ts`; per-request latency assertions in `tests/acceptance/pets/us-020..023.acceptance.test.ts`; dev T043 run 3 (latency budgets passed) | IMPLEMENTED+TESTED (dev T043 run 3; p95 figures not recorded in `dev-verification.md`) |
| NFR-002 | Lazy chunks, Lighthouse on `/app/pets`, CLS | n/a | `web/pets/routes.ts`, `lighthouserc.json` | `web/app/routes.test.tsx`, `web/components/ui/ui-003.test.tsx`, `tests/e2e/pets.spec.ts` (chunks, CLS < 0.1); Lighthouse CI on the PR | IMPLEMENTED+TESTED |
| NFR-009 | File handling and access control (ASVS L2) | n/a | `api/doc-processor/{image,photo}.ts`, `api/pets/photo-routes.ts`, `api/pets/handler.ts` | `api/doc-processor/image.test.ts`, `api/pets/photo-routes.test.ts`, `api/pets/handler.test.ts`; `asvs-l2.md` (APPROVED, 0 Critical/High/Medium) | IMPLEMENTED+TESTED |
| NFR-010 | Zero cross-account access, 404 | n/a | `api/platform/ownership.ts`, the 19 pet routes | "another owner" cases in every handler test, `tests/contract/openapi-003.test.ts`, `tests/contract/cross-account-registry.test.ts` (19 entries), `tests/acceptance/cross-account/registry.ts`; dev T043 run 3: 19/19 with real ids | IMPLEMENTED+TESTED (dev T043 run 3) |
| NFR-011 | Rate limits for photos, creation, weights; upload throttle | n/a | `shared/pets/limits.ts`, `api/pets/photo-routes.ts`, `infra/lib/stacks/api-stack.ts` | `shared/pets/limits.test.ts`, `api/pets/photo-routes.test.ts` (crop limit), `infra/test/stacks/api-stack.test.ts`; dev T043 run 3: rate-limit IAM fix confirmed, 0 "Rate limit check failed" | IMPLEMENTED+TESTED |
| NFR-012 | Photos scanned before use | n/a | `api/doc-processor/photo.ts`, `infra/lib/constructs/{pets,malware-scan}.ts` | `api/doc-processor/photo.test.ts`, `api/doc-processor/handler.test.ts`, `infra/test/constructs/pets.test.ts`, `infra/test/buckets-scan-gate.test.ts`; dev T043 run 3: EICAR rejected and deleted | IMPLEMENTED+TESTED |
| NFR-013 | Least privilege of the 003 roles | n/a | `infra/lib/stacks/api-stack.ts`, `infra/lib/constructs/pets.ts`, `iam/maintainers/*` | `infra/test/stacks/api-stack.test.ts`, `infra/test/constructs/pets.test.ts`; `iam-reconciliation.md` (PASS, no policy change) | IMPLEMENTED+TESTED (Access Analyzer m-6 deferred to the owner, SSO) |
| NFR-014 | Deletion audited, ids-only logs | n/a | `api/pets/deletion.ts`, `api/pets/pet-purge-worker.ts`, `api/platform/logger.ts` | `api/pets/deletion.test.ts`, `api/pets/pet-purge-worker.test.ts`, `api/platform/logger.test.ts`, `api/platform/middleware/error-handler.test.ts` | IMPLEMENTED+TESTED |
| NFR-020 | Registry, staging and replaced-photo retention | n/a | `shared/model/keys.ts`, `api/account/export-worker.ts`, `api/doc-processor/photo.ts` | `shared/model/keys.test.ts`, `api/account/registry.test.ts`, `api/account/purge-worker.test.ts`, `api/account/export-worker.test.ts`, `api/doc-processor/photo.test.ts` | IMPLEMENTED+TESTED |
| NFR-021 | No location metadata, no new browser storage | n/a | `api/doc-processor/image.ts` | `api/doc-processor/image.test.ts` (JPEG, PNG, WebP, HEIC in CI), `web/pets/PetFormPage.test.tsx`, `web/platform/storage-inventory.test.ts` (unchanged) | IMPLEMENTED+TESTED (HEIC on dev → PARTIAL, see FR-056) |
| NFR-022 | WCAG 2.1 AA on the pet screens | n/a | `web/components/ui/{ImageCropper,PetAvatar,SegmentedControl,ConfirmByTyping}.tsx`, pet pages, `web/styles/pets.css` | `web/components/ui/ui-003.test.tsx`, axe cases in the page tests, `tests/e2e/pets.spec.ts` | IMPLEMENTED+TESTED (manual VoiceOver/TalkBack and 320 px pass: T044 pending) |
| NFR-023 | FR/EN, time-zone-safe today, leap years | n/a | `shared/pets/dates.ts`, `shared/i18n/{fr,en}/pets.json` | `shared/i18n/check.test.ts`, `shared/pets/dates.test.ts`, `api/pets/weights.test.ts`, `tests/e2e/pets.spec.ts` (French flows) | IMPLEMENTED+TESTED |
| NFR-024 | 320 px, browser projects | n/a | `web/styles/pets.css` | Playwright projects chromium, firefox, webkit, mobile-320 (CI) | IMPLEMENTED+TESTED (CI green confirmed at T042; not run on dev) |
| NFR-029 | Logs, `pets-failed` alarm, dashboard | n/a | `infra/lib/stacks/observability-stack.ts`, `infra/lib/constructs/pets.ts` | `infra/test/stacks/observability-stack.test.ts`, `infra/test/constructs/pets.test.ts`; dev T043 run 3: `pets-failed` depth 0, alarm OK | IMPLEMENTED+TESTED |
| NFR-031 | Cost: no event source mapping, no always-on resource | n/a | `infra/lib/constructs/pets.ts` | `infra/test/constructs/pets.test.ts`, `infra/test/stacks/observability-stack.test.ts` | IMPLEMENTED+TESTED |
| NFR-032 | Traceability F → FR → US → test | n/a | this section, `tests/contract/openapi-003.test.ts` | `tests/contract/openapi-003.test.ts` (contract, Zod, router, stack) | IMPLEMENTED+TESTED (this matrix, T045) |
| NFR-034 | Deterministic ids, `If-Match`, wire-format conflicts | n/a | `api/platform/{deterministic-id,ddb-errors}.ts`, `api/pets/common.ts`, `api/pets/deletion.ts` | `api/platform/ddb-errors.test.ts`, `api/platform/deterministic-id.test.ts`, replay and conflict cases in `api/pets/*.test.ts`, `api/pets/deletion.test.ts`, `api/pets/status.test.ts`; dev T043 run 3 idempotent create | IMPLEMENTED+TESTED |
| NFR-035 | Staging objects deleted, lifecycle for abandoned ones | n/a | `api/doc-processor/photo.ts` (scanned `VersionId`) | `api/doc-processor/photo.test.ts` (staging deleted on replay, CR2-04), `infra/test/constructs/buckets.test.ts` (uploads/ lifecycle 31 d) | IMPLEMENTED+TESTED |
| FR-039 (001, applied by CL-22) | Offline writes disabled on the new screens | F-009 | `web/pets/PetFormPage.tsx`, `web/pets/components/WeightForm.tsx`, `web/pets/WeightPage.tsx`, `web/pets/PetProfilePage.tsx`, `web/pets/components/DeletePetDialog.tsx`, `web/pets/components/OfflineNote.tsx` | `web/pets/PetFormPage.test.tsx`, `web/pets/PetProfilePage.test.tsx`, `web/pets/WeightPage.test.tsx`, `tests/e2e/pets.spec.ts`, `tests/e2e/pets-weight.spec.ts` | IMPLEMENTED+TESTED |

Coverage: 14/14 FR (FR-048 to FR-061) and 4/4 US (US-020 to US-023) IMPLEMENTED+TESTED; 18/18 NFR of the slice IMPLEMENTED+TESTED. FR-039 IMPLEMENTED+TESTED as well. Two rows carry a PARTIAL note on dev evidence (FR-056 HEIC on dev, NFR-022 manual pass at T044). No row is MISSING, PARTIAL in code, or DEVIATES.

### 003 evidence summary (T045, 2026-12-24)

Dev evidence: T043 `docs/quality/003-pet-profiles-weight/dev-verification.md`, run 3 (main `d169459`, deploy run 51543316622), verdict PASS.

- The T043 dev acceptance passed on run 3: smoke 35/35; pets acceptance 42/42 with the HEIC case skipped (covered in CI, `gps.heic` cannot be generated on Windows); cross-account 19/19 with real ids (user A had a real pet, weight and photo upload slot; user B got 404 on all 19 routes).
- Runs 1 and 2 found 4 product bugs, fixed in PR #38 and PR #39: the owner-context reserved word `timeZone` in the `ProjectionExpression` (`api/platform/owner-context.ts`), the missing `email-hmac-key` grant for `api-pets` (rate limit silently disabled), the doc-processor `__dirname` ESM init failure (every upload failed), and the `refine` `params.code` sent on the wire (`custom` instead of `one_decimal_max`).
- T044 QA: pending (`docs/quality/003-pet-profiles-weight/qa-acceptance.md` not yet written). No QA result is recorded here.

### 003 tagged tests per ID (grep of `[ID]` in `services/api/src`, `packages/shared/src`, `apps/web/src`, `tests`, `infra/test`; tag occurrences)

| ID | Tags | ID | Tags | ID | Tags |
|---|---|---|---|---|---|
| FR-048 | 35 | FR-055 | 54 | US-020 | 79 |
| FR-049 | 31 | FR-056 | 84 | US-021 | 34 |
| FR-050 | 40 | FR-057 | 42 | US-022 | 46 |
| FR-051 | 22 | FR-058 | 18 | US-023 | 41 |
| FR-052 | 19 | FR-059 | 45 | NFR-001 | 16 |
| FR-053 | 35 | FR-060 | 22 | NFR-010 | 65 |
| FR-054 | 33 | FR-061 | 11 | NFR-032 | 19 |

Every FR and US of the slice has at least one tagged test.

### 003 success criteria (cited `SC-003-xxx`)

| SC | Evidence | Status |
|---|---|---|
| SC-003-001 | Every US-020 to US-023 scenario as an automated acceptance test on dev: pets 42/42 (run 3), HEIC skipped | PARTIAL (HEIC on dev; French and English text checks in e2e) |
| SC-003-002 | Cross-account suite, 19 pet routes, user B 404: `tests/acceptance/cross-account/registry.ts`, `tests/contract/cross-account-registry.test.ts`; dev run 3 19/19 with real ids | MET |
| SC-003-003 | JPEG with GPS: stripped and staging gone (dev run 3). EICAR rejected and deleted (dev run 3). HEIC with GPS to WebP: CI only | PARTIAL (HEIC on dev) |
| SC-003-004 | Photo visible ≤ 60 s after upload: the suite polls ≤ 180 s and passed on dev run 3; the 60 s figure is not recorded | PARTIAL (timing not recorded) |
| SC-003-005 | Delete with photo, then purge: no item and no object within the bound (dev run 3, pet-purge SUCCEEDED); the 200-entry weight count is not recorded | VERIFIED on dev (count not recorded) |
| SC-003-006 | Pet routes p95 budgets: per-request latency assertions passed on dev run 3; p95 figures not recorded | VERIFIED on dev (figures not recorded) |
| SC-003-007 | Lighthouse CI and Playwright CLS on the PR (T042); axe in component tests; manual 320 px and screen-reader pass at T044 | PARTIAL (T044 pending) |
| SC-003-008 | Cost stays within plan.md "Cost impact": `infra/test` cost assertions (NFR-031); real spend not recorded in dev-verification.md | IMPLEMENTED+TESTED (spend not measured) |

### 003 open items (for this section)

- T044 QA: pending. Manual checks: camera capture from an iPhone and an Android phone (FR-056, FR-040), VoiceOver and TalkBack on the form (NFR-022), crop and weight table at 320 px (NFR-024, SC-003-007).
- HEIC on dev: the case is skipped by the acceptance suite on Windows and runs only in CI (FR-056, SC-003-003). Run it from a machine that can generate `gps.heic`, or accept the CI evidence.
- Latency p95 figures and the 60 s photo-visibility figure are not recorded in `dev-verification.md` (NFR-001, SC-003-004, SC-003-006).
- Later-slice re-runs (from tasks.md T045): 004 (FR-099 on `onPetStatusChanged`, reminders and calendar parts of US-022), 005 (dashboard part of US-022, FR-058 record screens), 006 (`documents` purge unit, "kept for Max" part of US-022), 009 and 010 (`shared/pets/rule-params.ts` replaced by the published rules, US-021 re-run), 010 (`trips` purge unit).
- Owner: Access Analyzer validation (m-6, NFR-013), deferred (SSO).
- T046 (verify-and-mark tasks and checklist) not started.

### Gaps found while mapping tests (T045)

- NFR-035: tagged since T045 in `api/doc-processor/photo.test.ts` (2 tests) and `infra/test/constructs/buckets.test.ts` (lifecycle). Closed.
- No requirement ID without a test was found.

## 004-reminders-calendar-email

Provisional rows written by the spec-compliance-reviewer (T039, iteration 1, 2026-12-24). T045 finalises them after the dev run (T043) and QA (T044). The full per-checklist matrix and the findings are in `docs/quality/004-reminders-calendar-email/spec-compliance.md`. "ENV-BLOCKED ok" means the part up to the SES boundary is tested, and only inbox receipt is blocked by OQ-1. Paths: `api` = `services/api/src`, `shared` = `packages/shared/src`, `web` = `apps/web/src`.

| Req ID | Description | Feature | Code location | Test(s) | Status |
|---|---|---|---|---|---|
| FR-083 | Month, week, agenda; default by width | F-019 | web `calendar/CalendarPage.tsx`, `components/{MonthGrid,WeekGrid,AgendaList}.tsx`; api `reminders/calendar.ts` | `calendar.test.ts`, `CalendarPage.test.tsx`, `AgendaList.test.tsx`, `e2e/calendar.spec.ts`, `acceptance/reminders/us-031` | IMPLEMENTED+TESTED (M-1 fixed: `materialisedSeqs`, `calendar.test.ts` [CR-01]) |
| FR-084 | Pet colour + category icon + label | F-019 | web `components/ui/{CategoryIcon,PetColourDot,DayCell}.tsx`, `calendar/components/CalendarItem.tsx`; api `reminders/view.ts` | `CategoryIcon/PetColourDot/DayCell/MonthGrid.test.tsx`, `calendar.test.ts`, `us-031` | IMPLEMENTED+TESTED (004 scope; 005/010 add kinds) |
| FR-085 | Persistent filter (server `CALFILTER`, OQ-3) | F-019 | api `reminders/calendar.ts`; web `calendar/components/FilterBar.tsx` | `calendar.test.ts`, `FilterBar.test.tsx`, `e2e/calendar.spec.ts` (reload), `us-031` | IMPLEMENTED+TESTED |
| FR-086 | Detail panel actions | F-019 | web `calendar/components/DetailPanel.tsx`; api `reminders/routes/occurrence-routes.ts` | `DetailPanel.test.tsx`, `e2e/calendar-actions.spec.ts`, `us-032` | IMPLEMENTED+TESTED (Open record re-run in 005) |
| FR-087 | Quick add from a day | F-019 | web `calendar/components/QuickAddDialog.tsx` | `QuickAddDialog.test.tsx`, `e2e/calendar-actions.spec.ts`, `us-032` | IMPLEMENTED+TESTED |
| FR-088 | Drag and drop + keyboard reschedule | F-019 | web `calendar/useDragReschedule.ts`, `RescheduleDialog.tsx`; api `reminders/occurrences.ts` | `useDragReschedule.test.tsx`, `RescheduleDialog.test.tsx`, `occurrence-actions.test.ts`, `e2e/calendar-actions.spec.ts`, `us-032` | IMPLEMENTED+TESTED (M-1 fixed in round 2: no ghost at the original date, `calendar.test.ts` [CR-01]) |
| FR-089 | Today, previous, next, jump | F-019 | web `calendar/CalendarPage.tsx` | `CalendarPage.test.tsx`, `e2e/calendar.spec.ts`, `us-031` | IMPLEMENTED+TESTED |
| FR-090 | Reminder fields | F-020 | shared `api/reminders.ts`; api `reminders/series.ts`; web `reminders/ReminderFormPage.tsx` | `reminders.test.ts`, `refine-codes.test.ts`, `series.test.ts`, `ReminderFormPage.test.tsx`, `us-033` | IMPLEMENTED+TESTED |
| FR-091 | Recurrence, end rules, month-end | F-020 | shared `time/recurrence.ts` | `recurrence.test.ts`, `scenarios/month-end.test.ts`, `us-033` | IMPLEMENTED+TESTED |
| FR-092 | States in the user's zone | F-020 | shared `time/state.ts`, `time/zone.ts` | `state.test.ts`, `zone.test.ts`, `view.test.ts`, `us-034` | IMPLEMENTED+TESTED |
| FR-093 | Done, prefill, repeat-from | F-020 | api `reminders/occurrences.ts`; web `DetailPanel.tsx` | `occurrences.test.ts`, `scenarios/idempotency.test.ts`, `DetailPanel.test.tsx`, `us-034` | IMPLEMENTED+TESTED (005 saves the record) |
| FR-094 | Snooze keeps due date and state | F-020 | api `reminders/occurrences.ts`; shared `time/planning.ts` | `occurrence-actions.test.ts`, `planning.test.ts`, `SnoozeMenu.test.tsx`, `us-034` | IMPLEMENTED+TESTED |
| FR-095 | Skip with reason | F-020 | api `reminders/occurrences.ts` | `occurrences.test.ts`, `SkipDialog.test.tsx`, `us-034` | IMPLEMENTED+TESTED |
| FR-096 | Edit this / this and following | F-020 | api `reminders/occurrences.ts` | `occurrences.test.ts`, `ScopeDialog.test.tsx`, `us-035` | IMPLEMENTED+TESTED (M-1 fixed: `materialisedSeqs` cap and split, `occurrences.test.ts`, `occurrence-actions.test.ts` [CR-01]) |
| FR-097 | Cancel or delete | F-020 | api `reminders/series.ts`, `notifications/materialise.ts` | `series.test.ts`, `series-routes.test.ts`, `us-035` | IMPLEMENTED+TESTED |
| FR-098 | Follow-ups +1/+7, can be disabled | F-020 | shared `time/planning.ts`; api `notifications/sender.ts` | `planning.test.ts`, `sender.test.ts`, `NotificationSettings.test.tsx`, `us-035` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| FR-099 | Inactive or deleted pet cancels reminders | F-020 | api `reminders/listeners/pet-status.ts`, `pets/pet-purge-worker.ts` | `pet-status.test.ts`, `pet-purge-worker.test.ts`, `acceptance/reminders/reruns` | IMPLEMENTED+TESTED |
| FR-100 | Notification centre | F-020 | api `notifications/{centre,write,security}.ts`; web `notifications/*` | `centre.test.ts`, `write.test.ts`, `NotificationBell.test.tsx`, `e2e/notifications.spec.ts`, `us-036` | IMPLEMENTED+TESTED |
| FR-101 | Emails at local send time; timed lead 0 | F-021 | shared `time/planning.ts`; api `notifications/{materialise,sweep,sender}.ts` | `planning.test.ts`, `scenarios/dst.test.ts`, `sweep.test.ts`, `sender.test.ts`, `us-037` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| FR-102 | One grouped email per user and slot | F-021 | api `notifications/{sweep,sender}.ts` | `sender.test.ts`, `sender-idempotency.test.ts`, `us-037`, `us-038` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| FR-103 | Content, preferences link, one-click unsubscribe | F-021 | api `notifications/{templates,unsubscribe-token,unsubscribe}.ts`; web `pages/UnsubscribePage.tsx` | `templates.test.ts`, `unsubscribe.test.ts`, `UnsubscribePage.test.tsx`, `e2e/unsubscribe.spec.ts`, `us-037` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| FR-104 | Monday digest; none when empty | F-021 | api `notifications/digest.ts` | `digest.test.ts`, `us-038` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| FR-105 | Bounce or complaint: stop and banner | F-021 | api `notifications/ses-events.ts`, `identity/session.ts`; web `notifications/EmailDeliveryBanner.tsx` | `ses-events.test.ts`, `session.test.ts`, `EmailDeliveryBanner.test.tsx`, `us-039` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| FR-106 | Transactional emails ignore reminder preferences | F-021 | api `identity/mail/mailer.ts` | `transactional-independence.test.ts`, `mailer.test.ts`, `us-039` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (Cognito reset checked manually in T044) |
| FR-107 | Catch-up within 24 h | F-021 | api `notifications/sweep.ts` | `sweep.test.ts`, `us-037` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (m-3 fixed: seed persisted by the lease, `sweep.test.ts` [CR-03]) |
| US-031..US-039 | Slice stories | F-019..F-021 | see FR rows | `tests/acceptance/reminders/us-031..us-039`, `tests/e2e/{calendar,calendar-actions,notifications,unsubscribe}.spec.ts` | IMPLEMENTED+TESTED; dev run in T043, Playwright run in T035 |
| Re-runs US-022, US-011, US-008 | Earlier-slice scenarios | F-012, F-007, F-004 | api `reminders/listeners/*`, `pets/pet-purge-worker.ts`, `account/deletion.ts` | `acceptance/reminders/reruns`, `pet-purge-worker.test.ts`, `scenarios/replan.test.ts` | IMPLEMENTED+TESTED (dev run pending) |
| NFR-001 | p95 400/800 ms | all | `api-reminders` 512 MB | `us-031` latency case | PARTIAL: measured in T043 |
| NFR-006 | Within 15 min, never twice | F-021 | api `notifications/{sweep,sender}.ts` | `sender-idempotency.test.ts`, `scenarios/idempotency.test.ts` | IMPLEMENTED+TESTED |
| NFR-010 | Cross-account 404 (18 routes) | all | `platform/ownership.ts` | `contract/cross-account-registry.test.ts`, `acceptance/cross-account/registry.ts` | IMPLEMENTED+TESTED (m-1 fixed: `GET /v1/reminders?petId` foreign-id entry) |
| NFR-030 | Deliverability | F-021 | runbook `docs/runbooks/notifications.md` | none | ENV-BLOCKED (OQ-1) |
| NFR-031 | Cost within plan | all | plan.md | none yet | PARTIAL: T043 |
| Other NFRs (002, 009, 011, 013, 014, 020-024, 029, 032, 034) | see spec-compliance.md CHK040-CHK056 | all | see report | see report | IMPLEMENTED+TESTED |
