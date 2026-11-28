---
description: "Tasks for 000-platform-foundation"
---

# Tasks: Platform foundation

**Input**: `specs/000-platform-foundation/` (spec.md, plan.md, data-model.md, contracts/)
**Prerequisites**: plan.md decisions D1 to D20, `iam/README.md` "What the infra code must respect", `docs/architecture/data-model.md` §13/§15, `packages/shared/src/model/keys.ts`

## Format

`- [ ] Tnnn [P?] [PLT-xx] [PFR-xxx] [NFR-xxx] Description (files) (deps) → executor: <agent>`

- `[P]`: can run in parallel with the other `[P]` tasks of the same wave (different files, deps met).
- Every task cites the platform story (`PLT`), platform requirement (`PFR`) and NFR it satisfies (spec.md). Test names MUST start with those IDs, for example `it('[PFR-011] [NFR-012] denies GetObject without scan-status=clean', ...)`.
- One task = one agent call (constitution VI). Executors read the files named in the task, plan.md and the spec sections of the cited IDs; library APIs are checked with Context7 first.
- Unit tests never need AWS credentials or Docker. Infra unit tests use `infra/test/helpers/synth.ts` (bundling disabled), except T043.

## Global rules for every infra task

Names `truffe-pet-health-<env>-<name>` (buckets `...-<account>`, DLQs end with `-dlq`), log groups `/aws/lambda/truffe-pet-health-<env>-*` or `/truffe-pet-health/<env>/*` with 30-day retention, metrics namespace `Truffe/<env>/*`, event sources `truffe.*`, inline policies through `grant*` only (no `iam.ManagedPolicy`, no users/keys), no `logRetention` prop, no `fromLookup`, no VPC, prod without `autoDeleteObjects`, import attribute/index names from `keys.ts`.

---

## Phase 1: Setup (monorepo and shared package)

- [x] T001 [PLT-08] [PFR-023] Update the deploy line of the project `CLAUDE.md` to "prod deploys only via a manual `workflow_dispatch` started by the owner; tags only mark releases" (ADR-0015, CF-4). **Already done by the orchestrator.** → executor: MAIN
- [X] T002 [PLT-01] [PFR-001] Root tooling: update `package.json` (add workspace `tests`; scripts `lint`, `typecheck`, `test`, `build`, `synth` = `npm run synth -w infra`, `synth:all` = dev + prod(`allowNoDomain`) + dev domain mode, `format`, `format:check`; root devDependencies typescript 5.x, eslint 9, typescript-eslint, eslint-plugin-react-hooks, eslint-plugin-jsx-a11y, eslint-config-prettier, globals, prettier, vitest, @vitest/coverage-v8, tsx), `tsconfig.base.json` (plan D1), `eslint.config.mjs` (flat, type-checked, `no-explicit-any: error`, `explicit-module-boundary-types`, React/a11y rules scoped to `apps/web/**`, ignores `**/dist`, `**/cdk.out`, `**/coverage`), `.prettierrc.json`, `.prettierignore`, `.editorconfig`, `.nvmrc` (`22`), `.gitignore` (+ `cdk.out/`, `dist/`, `coverage/`, `cdk-outputs.json`, `playwright-report/`, `test-results/`, `services/av-scanner/dist/`) (deps: none) → executor: aws-infrastructure-engineer → Artifacts: [package.json](../../package.json), [tsconfig.base.json](../../tsconfig.base.json), [eslint.config.mjs](../../eslint.config.mjs), [.prettierrc.json](../../.prettierrc.json), [.prettierignore](../../.prettierignore), [.editorconfig](../../.editorconfig), [.nvmrc](../../.nvmrc), [.gitignore](../../.gitignore), [package-lock.json](../../package-lock.json)
- [ ] T003 [P] [PLT-01] [PFR-021] [PFR-015] `packages/shared` scaffold and error model: `package.json` (`type: module`, `exports` `.` → `./src/index.ts` and subpaths `./model/keys`, `./errors`, `./api/*`, `./config/*`, `./events/*`, `./i18n`; scripts `lint`, `typecheck` = `tsc --noEmit`, `test` = `vitest run`; dependency `zod`), `tsconfig.json`, `vitest.config.ts`, `src/errors.ts` (`ErrorCode` const + type mirroring `contracts/openapi.yaml`, `ApiErrorSchema`, `ApiError` type), `src/index.ts` re-exporting `model/keys.ts` (unchanged) and `errors.ts` (deps: T002) → executor: backend-developer
- [ ] T004 [PLT-04] [PLT-05] [PFR-021] [PFR-012] [NFR-013] Shared contract schemas: `src/api/health.ts` (`HealthResponseSchema`), `src/api/whoami.ts` (`WhoAmIResponseSchema`), `src/config/runtime-config.ts` (`RuntimeConfigSchema`, `.strict()`, mirrors `contracts/runtime-config.schema.json`), `src/events/scan-completed.ts` (`AV_EVENT_SOURCE = 'truffe.av'`, `SCAN_COMPLETED_DETAIL_TYPE = 'ScanCompleted'`, `SCAN_TAG`, `ScanStatus`, `ScanCompletedDetailSchema` mirroring `contracts/events/scan-completed.schema.json`), exports in `src/index.ts` (deps: T003) → executor: backend-developer
- [ ] T005 [P] [PLT-03] [PFR-020] [PFR-021] FR/EN catalogues and completeness check: `packages/shared/src/i18n/fr/common.json`, `en/common.json` (shell keys: app name, navigation, language switcher, skip link, 404, config error, placeholders), `src/i18n/index.ts` (typed resource export, namespaces, `SUPPORTED_LANGS`), `scripts/check-i18n.ts` (same key sets, no empty value, ICU placeholders identical; exit 1 on drift), script `i18n:check` in `packages/shared/package.json` (deps: T003) → executor: frontend-developer
- [ ] T006 [P] [PLT-01] [PFR-021] Unit tests for `keys.ts`: `packages/shared/src/model/keys.test.ts` (segment validation and `KeyFormatError`, date/month/slot helpers incl. DST-neutral UTC slots, `padSeq`, `slotShard` determinism, `ttlFrom`/`isExpired`, every `ENTITY_TYPES` entry present in `DATA_REGISTRY`, sample builders produce the formats of data-model §4) (deps: T003) → executor: test-writer
- [ ] T007 [P] [PLT-04] [PLT-05] [PFR-021] [NFR-013] Unit tests for shared schemas: `packages/shared/src/schemas.test.ts` (health/whoami/error/runtime-config accept the contract examples and reject extra keys; `RuntimeConfigSchema` rejects any unknown key such as `clientSecret`; `ScanCompletedDetailSchema` rejects `signature` on `clean`, foreign bucket names and keys outside `uploads/`/`vault/`) (deps: T004) → executor: test-writer
- [ ] T008 [P] [PLT-01] [PFR-026] `tests` workspace scaffold: `tests/package.json` (`test` = contract suite only, `test:smoke`, `test:acceptance` (requires `RUN_ACCEPTANCE=1`), `test:e2e`), `tests/tsconfig.json`, `tests/vitest.contract.config.ts`, `tests/vitest.smoke.config.ts`, `tests/vitest.acceptance.config.ts`, `tests/support/env.ts` (reads `SMOKE_API_URL`, `SMOKE_WEB_URL`, `AWS_REGION`, fails with a clear message when missing) (deps: T002) → executor: test-writer
- [ ] T009 [PLT-04] [PFR-021] [PFR-013] Contract test OpenAPI ↔ Zod: `tests/contract/openapi-000.test.ts` (parse `specs/000-platform-foundation/contracts/openapi.yaml`; every example validates with the matching Zod schema; `ErrorCode` enum equals the OpenAPI enum; JSON schemas of `contracts/` and Zod agree on required keys and enums) (deps: T004, T008) → executor: test-writer

---

## Phase 2: Foundational (CDK app, config, base constructs)

**Checkpoint**: after this phase `npx cdk synth -c env=dev` produces every (empty) stack with the right names, qualifier, tags and boundary.

- [ ] T010 [P] [PLT-01] [PFR-002] [PFR-003] `infra` scaffold: `infra/package.json` (dependencies aws-cdk-lib, constructs, cdk-nag, zod, `@truffe-pet-health/shared`; devDependencies aws-cdk (CLI), esbuild, tsx, vitest; scripts `lint`, `typecheck`, `test`, `synth` = `cdk synth -c env=dev --quiet`, `synth:prod` = `cdk synth -c env=prod -c allowNoDomain=true --quiet`, `synth:domain` = `cdk synth -c env=dev -c domainName=example.org -c hostedZoneId=Z0000000000000000TEST --quiet`), `cdk.json` (`app: npx tsx bin/app.ts`, current recommended feature flags, no lookups), `tsconfig.json`, `vitest.config.ts` (timeout 120 s) (deps: T002) → executor: aws-infrastructure-engineer
- [ ] T011 [PLT-01] [PLT-09] [PFR-002] [PFR-004] [NFR-031] Env config: `infra/config/types.ts` (`EnvConfig`, `SharedConfig`), `schema.ts` (Zod), `shared.ts` (`domain` undefined placeholder with a comment pointing to the runbook), `dev.ts`, `prod.ts` (plan "Configuration" table), `index.ts` (`resolveConfig(app)`: context overrides, account resolution D4, qualifier check D5, `requireDomain` error naming ADR-0014 and `-c allowNoDomain=true`, derived `webHost`/`apiHost`/`mailDomain`/`webOrigin`, warnings for missing `alarmEmail`/`fallbackFromEmail`) (deps: T010) → executor: aws-infrastructure-engineer
- [ ] T012 [PLT-01] [PFR-002] [PFR-005] [NFR-013] [NFR-017] App assembly: `infra/lib/naming.ts` (`resourceName`, `bucketName`, `logGroupName`, `ssmPath`, `stackName`, `roleArn` helpers), `infra/lib/app-builder.ts` (`buildApp(app)`: resolve config, `DefaultStackSynthesizer({ qualifier })`, `PermissionsBoundary.of(app).apply(ManagedPolicy.fromManagedPolicyName(app, 'Boundary', 'truffe-pet-health-<env>-app-permissions-boundary'))`, `Tags.of(app)` (4 tags), `Aspects.of(app).add(new AwsSolutionsChecks())`, stacks and dependencies in the order of plan D7, `crossRegionReferences` only in domain mode, EdgeCert only in domain mode), `infra/bin/app.ts`, empty classes `infra/lib/stacks/{edge-cert,foundation,web,data,messaging,auth,workflows,api,observability}-stack.ts` with typed props (deps: T011) → executor: aws-infrastructure-engineer
- [ ] T013 [P] [PLT-04] [PFR-014] [NFR-020] [NFR-029] `AppFunction` construct: `infra/lib/constructs/app-function.ts` (NodejsFunction defaults of PFR-014, explicit `logs.LogGroup` passed as `logGroup`, `loggingFormat: JSON`, `Tracing.ACTIVE`, ESM output with `createRequire` banner, `depsLockFilePath` = root lockfile, `projectRoot` = repo root, env vars `APP_ENV`, `APP_VERSION`, `POWERTOOLS_*`) plus `appImageFunctionDefaults()` for image functions (same name/log-group/tracing/arm64 rules) (deps: T012) → executor: aws-infrastructure-engineer
- [ ] T014 [P] [PLT-04] [PFR-013] [NFR-009] Route construct: `infra/lib/constructs/api-routes.ts` (`PUBLIC_ROUTES = ['GET /v1/health'] as const`; `addRoute({ method, path, integration, public? })` attaches the JWT authorizer unless the route key is in `PUBLIC_ROUTES`, throws when `public: true` is requested for any other route) (deps: T012) → executor: aws-infrastructure-engineer
- [ ] T015 [P] [PLT-05] [PFR-012] `EnvScopedRule` construct: `infra/lib/constructs/env-scoped-rule.ts` (explicit name `truffe-pet-health-<env>-<name>`, default bus, requires `eventPattern.detail.env` to equal `[env]` or an explicit `envField` matcher for AWS-sourced events (for example the SES configuration-set tag); throws otherwise) (deps: T012) → executor: aws-infrastructure-engineer
- [ ] T016 [PLT-01] [PFR-002] [PFR-003] [PFR-004] Infra test helpers and config tests: `infra/test/helpers/synth.ts` (`synth({ env, domain?, allowNoDomain?, context? })` returns templates per stack, context `aws:cdk:bundling-stacks: []`, fixed account `000000000000`), `infra/test/config.test.ts` (prod without domain throws with ADR-0014 + flag message; `allowNoDomain` works; qualifier mismatch via `CDK_QUALIFIER` and `-c qualifier` throws; dummy account warning; derived hosts in domain mode; stack names and regions per mode; synthesizer bootstrap parameter `/cdk-bootstrap/tphdev/version`) (deps: T012) → executor: test-writer
- [X] T017 [P] [PLT-06] [PFR-006] Global data model update: in `docs/architecture/data-model.md` §15 keep only the classic `Table` construct, close open point 5 (fixed provisioned, 0 auto-scaling alarms), move the seeds to the owning slices (plan D14), add a pointer to `specs/000-platform-foundation/data-model.md` for scan tags and `ScanCompleted`; bump the version line (deps: none) → executor: dynamodb-data-modeler → Artifacts: [docs/architecture/data-model.md](../../docs/architecture/data-model.md)
- [ ] T018 [PLT-04] [PLT-05] [PFR-012] [PFR-013] [PFR-014] Construct unit tests: `infra/test/constructs.test.ts` (`AppFunction` produces arm64, nodejs22.x, explicit name, log group 30 d, no `Custom::LogRetention`, tracing active; `addRoute` attaches the authorizer by default and throws on an unlisted public route; `EnvScopedRule` throws without an env matcher) (deps: T013, T014, T015, T016) → executor: test-writer
- [ ] T019 [PLT-01] [PFR-022] cdk-nag suppression registry: `infra/lib/nag-suppressions.ts` (one function per stack applying the suppressions of plan D19 with reason + ADR/NFR, path-scoped, never stack-wide for IAM5), called from `app-builder.ts` (deps: T012) → executor: aws-infrastructure-engineer

---

## Phase 3: PLT-06 - Data stores with prod-grade protection (P1)

**Goal**: tables, buckets, KMS key and alarm topic exist with the protection of the spec.
**Independent Test**: `infra/test/{tables,foundation,buckets}.test.ts`, `infra/test/invariants.test.ts`.

- [ ] T020 [P] [PLT-06] [PLT-07] [PFR-008] [PFR-019] [NFR-009] [NFR-013] Foundation stack: `infra/lib/stacks/foundation-stack.ts` (KMS CMK + alias + rotation + key policy Deny of PFR-008 + removal per env; SNS `truffe-pet-health-<env>-alarms` with `enforceSSL` and topic policy for `cloudwatch.amazonaws.com`/`budgets.amazonaws.com` (`aws:SourceAccount`), email subscription when `alarmEmail`; Scheduler schedule group `truffe-pet-health-<env>-jobs`; outputs `UserContentKeyArn`, `AlarmTopicArn`) (deps: T012) → executor: aws-infrastructure-engineer
- [ ] T021 [P] [PLT-06] [PFR-006] [NFR-007] [NFR-031] Tables: `infra/lib/constructs/tables.ts` (main + audit per data-model.md §1 of this feature, capacities and protection per env, attribute/index names from `keys.ts`), wired in `infra/lib/stacks/data-stack.ts` with the outputs and SSM String parameters of data-model §1.4 (deps: T012) → executor: aws-infrastructure-engineer
- [ ] T022 [PLT-06] [PFR-007] [NFR-009] [NFR-020] Buckets: `infra/lib/constructs/buckets.ts` (documents, exports, av-definitions per PFR-007: names, BPA, `BucketOwnerEnforced`, `enforceSSL`, CMK + bucket key for documents/exports, SSE-S3 for definitions, lifecycle rules, versioning on documents, CORS on documents with the env's web origin (+ `http://localhost:5173` in dev), `autoDeleteObjects`/DESTROY in dev only), wired in `data-stack.ts`, output `DocumentsBucketName` (deps: T020, T021) → executor: aws-infrastructure-engineer
- [ ] T023 [P] [PLT-06] [PFR-006] [NFR-007] [NFR-031] Tables tests: `infra/test/tables.test.ts` (keys, LSI1/LSI2 ALL, GSI1 ALL, GSI2 KEYS_ONLY, TTL, stream; dev PROVISIONED with exact capacities, sum ≤ 25/25 computed from the template, no `AWS::ApplicationAutoScaling::*`, PITR off, DeletionPolicy Delete; prod PAY_PER_REQUEST, `OnDemandThroughput` on table and GSIs, PITR 35 d, deletion protection, Retain; SSM parameters and outputs) (deps: T021, T016) → executor: test-writer
- [ ] T024 [P] [PLT-06] [PLT-07] [PFR-008] [PFR-019] [NFR-009] [NFR-013] Foundation tests: `infra/test/foundation.test.ts` (key rotation, alias, Deny statement with both `aws:PrincipalArn` patterns for dev and prod, root delegation kept, prod `Retain`; topic name, `enforceSSL`, service principals with `aws:SourceAccount`, subscription only with `alarmEmail`; schedule group name) (deps: T020, T016) → executor: test-writer
- [ ] T025 [PLT-06] [PFR-007] [NFR-009] [NFR-020] Buckets tests: `infra/test/buckets.test.ts` (names with account, BPA, ownership, SecureTransport Deny, encryption per bucket incl. `BucketKeyEnabled`, lifecycle rules exact days and prefixes, versioning only on documents, CORS origins and methods, auto-delete custom resource present in dev and absent in prod) (deps: T022, T016) → executor: test-writer
- [ ] T026 [PLT-01] [PLT-06] [PFR-002] [PFR-003] [PFR-012] [PFR-014] [NFR-013] [NFR-017] [NFR-020] [NFR-031] Cross-cutting invariant tests over every stack of dev, prod and dev-domain synths: `infra/test/invariants.test.ts` (every `AWS::IAM::Role` (incl. custom-resource provider roles) has the env boundary; 4 tags on taggable resources; all stacks eu-west-1 except EdgeCert; no `AWS::EC2::*`; every `AWS::Logs::LogGroup` RetentionInDays 30; no `Custom::LogRetention`; every Lambda arm64 and named `truffe-pet-health-<env>-*` or stack-prefixed; no IAM statement allows `dynamodb:Scan`/`PartiQL*`/`*`; **every `AWS::Events::Rule` pattern matches `detail.env` or the env field (CF-1)**; every Scheduler schedule/alarm/budget/queue/topic name has the env prefix; no other-env string in any template; cdk-nag: no unsuppressed error annotation) (deps: T016, T019) → executor: test-writer
- [ ] T027 [PLT-06] [PFR-006] Review the tables construct against `docs/architecture/data-model.md` §2, §3, §13, §15 and `keys.ts`; record findings in `docs/quality/000-platform-foundation/data-model-review.md` (APPROVED or the list of changes for the owner agent) (deps: T021, T017) → executor: dynamodb-data-modeler

**Checkpoint**: PLT-06 verifiable by `npm test -w infra`.

---

## Phase 4: PLT-05 - Uploaded files scanned and gated (P1)

**Goal**: ClamAV engine, updater, scan gate, `ScanCompleted`, alarms, dev self-test.
**Independent Test**: scanner unit tests, `infra/test/{malware-scan,buckets-scan-gate,workflows}.test.ts`, `infra/test/docker-free.test.ts`, then the self-test in dev (T079).

- [ ] T028 [P] [PLT-05] [PFR-009] [PFR-010] [PFR-003] `services/av-scanner` package and image: `package.json` (scripts `lint`, `typecheck`, `test`, `build` = `tsx scripts/bundle.ts`, `test:image` = `bash test/image-smoke.sh`), `tsconfig.json`, `vitest.config.ts`, `scripts/bundle.ts` (exports `bundleAvScanner(outDir)`: esbuild ESM bundles `scan-handler`, `update-handler` into `dist/`, used by the npm script and by the CDK construct), `Dockerfile` (multi-stage: build stage compiles `aws-lambda-ric` for arm64 with its native build tools; runtime `clamav/clamav-debian:<version>_base@sha256:<digest>` pinned, Node.js 22 copied from the official `node:22-bookworm-slim` image, RIC, `dist/`, `config/`; entrypoint RIC, default command the scan handler), `.dockerignore`, `config/clamd.conf` (LocalSocket `/tmp/clamd.sock`, DatabaseDirectory `/tmp/clamav`, TemporaryDirectory `/tmp`, MaxFileSize 25M, MaxScanSize 100M, MaxRecursion 10, AlertExceedsMax yes, AlertEncrypted yes, Foreground yes), `config/freshclam.conf` (DatabaseDirectory `/tmp/clamav`, ScriptedUpdates yes, no `NotifyClamd`), `test/image-smoke.sh` (runs the image: `clamd --version`, `node --version` = 22, RIC present, handlers importable) (deps: T002, T004) → executor: aws-infrastructure-engineer
- [ ] T029 [PLT-05] [PFR-009] [PFR-010] [PFR-012] Scanner support modules in `services/av-scanner/src/`: `clamd-client.ts` (start `clamd` once per container, wait for the socket, `INSTREAM` of a stream with chunking, parse `OK`/`FOUND`/`ERROR`; first evaluate the maintained npm `clamscan` package and use it if it covers INSTREAM over a local socket, else ≤ 100 lines of own code), `definitions.ts` (download from the definitions bucket to `/tmp/clamav` at cold start, ETag check of `manifest.json` at most every 30 min, `DefinitionsMissingError`), `tags.ts` (read/write the three tags with `SCAN_TAG`), `events.ts` (`PutEvents` with `AV_EVENT_SOURCE`, validated by `ScanCompletedDetailSchema`), `metrics.ts` (Powertools Metrics `Truffe/<env>/AV`: `ScanResult` by status, `ScanDurationMs`, `DefinitionsAgeHours`), Powertools Logger with the S3 key hashed in logs (deps: T028) → executor: backend-developer
- [ ] T030 [PLT-05] [PFR-009] [NFR-012] [NFR-029] Scan handler `services/av-scanner/src/scan-handler.ts` (SQS batch 1 with `reportBatchItemFailures`; parse the S3 notification, ignore `s3:TestEvent`; skip objects that have `scan-status`; ensure definitions (throw on missing, no tag); stream `GetObject` to clamd; map results per data-model §2.1; tag; publish `ScanCompleted` with `env`; metrics; correlation id = S3 request id) (deps: T029) → executor: backend-developer
- [ ] T031 [P] [PLT-05] [PFR-010] [NFR-012] [NFR-029] Updater handler `services/av-scanner/src/update-handler.ts` (sync current DBs from S3 to `/tmp/clamav`, run `freshclam` with a timeout, upload changed files, write `manifest.json`, publish `DefinitionsAgeHours` from the daily build time; fail the invocation (error metric) on freshclam failure; never delete the last good set) (deps: T029) → executor: backend-developer
- [ ] T032 [P] [PLT-05] [PFR-011] [NFR-012] Dev self-test handler `services/av-scanner/src/selftest-handler.ts` (zip Lambda, not in the image; plan D13: EICAR string assembled at runtime from fragments, clean file, poll tags ≤ 240 s, expect GetObject denied on infected and allowed on clean, `PutObjectTagging` denied, delete every version, return `{ status, checks[] }`; `PENDING_DEFINITIONS` when `manifest.json` is absent), added to `scripts/bundle.ts` exclusions (deps: T029) → executor: backend-developer
- [ ] T033 [P] [PLT-05] [PFR-009] [PFR-010] Unit tests of the support modules: `services/av-scanner/src/{clamd-client,definitions,tags,events}.test.ts` (clamd response parsing incl. `Heuristics.Limits.Exceeded` and encrypted PDFs, chunk framing, manifest cache window, event schema validation, tag writes) with a fake socket server and `aws-sdk-client-mock` (deps: T029) → executor: test-writer
- [ ] T034 [P] [PLT-05] [PFR-009] [NFR-012] Scan handler tests `services/av-scanner/src/scan-handler.test.ts` (clean, infected, limits exceeded → error, already tagged → skipped with no event, missing definitions → batch item failure and no tag, S3 test event ignored, event contains `env` and the bucket) (deps: T030) → executor: test-writer
- [ ] T035 [P] [PLT-05] [PFR-010] [PFR-011] Updater and self-test tests: `services/av-scanner/src/{update-handler,selftest-handler}.test.ts` (changed-file upload only, manifest content, freshclam failure keeps the previous set and reports an error; self-test PASS/FAIL/PENDING_DEFINITIONS paths, cleanup of every version; no literal EICAR string in the repository: a test greps the source tree) (deps: T031, T032) → executor: test-writer
- [ ] T036 [PLT-05] [PFR-009] [PFR-010] [PFR-011] [NFR-012] Malware-scan construct `infra/lib/constructs/malware-scan.ts` in the Data stack: SQS `av-scan` + `av-scan-dlq` (PFR-009), S3 notifications for `uploads/` and `vault/` → queue; image asset from `services/av-scanner` with `Platform.LINUX_ARM64` (call `bundleAvScanner` only when `Stack.of(this).bundlingRequired`; optional `-c dockerCache=gha` cache options); `DockerImageFunction`s scanner and updater (PFR-009/010 sizes, explicit role `truffe-pet-health-<env>-av-scanner-role`, updater role CDK-named), SQS event source batch 1, `maxConcurrency` from config, `reportBatchItemFailures`; grants (scanner: get/tag on documents `uploads/*` `vault/*`, read definitions, KMS decrypt via S3, `events:PutEvents` default bus; updater: read/write definitions); Scheduler schedule `truffe-pet-health-<env>-av-definitions-update` (`rate(6 hours)`) in group `truffe-pet-health-<env>-jobs`; `triggers.Trigger` (EVENT) for the updater; scan-gate statements of PFR-011 on the documents bucket policy with literal role ARNs (scanner, reserved `truffe-pet-health-<env>-doc-processor-role`) (deps: T022, T013, T028) → executor: aws-infrastructure-engineer
- [ ] T037 [PLT-05] [PLT-07] [PFR-019] [NFR-029] AV alarms `infra/lib/constructs/malware-scan-alarms.ts` (6 alarms of PFR-019 named `truffe-pet-health-<env>-av-*`, `DefinitionsAgeHours` with `TreatMissingData.BREACHING`, all to the alarm topic) wired in the construct (deps: T036, T020) → executor: aws-infrastructure-engineer
- [ ] T038 [PLT-05] [PFR-011] [NFR-012] Dev-only self-test wiring `infra/lib/constructs/av-selftest.ts` (`AppFunction` `truffe-pet-health-dev-av-selftest`, 512 MB, 300 s; grants: put/get/get-tagging/delete(+versions) on `uploads/selftest/*`, KMS via S3; deliberately no exemption in the scan gate; output `AvSelftestFunctionName`; not synthesised in prod) (deps: T036, T032) → executor: aws-infrastructure-engineer
- [ ] T039 [P] [PLT-05] [PFR-012] [NFR-020] Workflows stack `infra/lib/stacks/workflows-stack.ts`: `EnvScopedRule` `truffe-pet-health-<env>-scan-completed-log` (`source: truffe.av`, `detail-type: ScanCompleted`, `detail.env: [env]`, `detail.bucket: [documents bucket]`) → CloudWatch Logs target `/truffe-pet-health/<env>/events/scan-completed` (30 d) (deps: T015, T022) → executor: aws-infrastructure-engineer
- [ ] T040 [PLT-05] [PFR-009] [PFR-010] [PFR-019] Malware-scan tests `infra/test/malware-scan.test.ts` (queue/DLQ names, maxReceiveCount 3, visibility 720, SSE-SQS, SSL; notification filters exactly `uploads/` and `vault/`; scanner `PackageType: Image`, arm64, 3008/2048/120, role name; updater 2048/2048/300; event source batch 1, maxConcurrency 2 dev / 5 prod, no reserved concurrency; schedule rate and group; trigger present; 6 alarms with thresholds and missing-data policy; dev self-test present only in dev) (deps: T036, T037, T038, T016) → executor: test-writer
- [ ] T041 [P] [PLT-05] [PFR-011] [NFR-012] Scan-gate tests `infra/test/buckets-scan-gate.test.ts` (Deny GetObject/GetObjectVersion on `uploads/*` and `vault/*` with `StringNotEquals s3:ExistingObjectTag/scan-status: clean` and `ArnNotEquals aws:PrincipalArn` = scanner role; tagging Deny with scanner + doc-processor exemptions; `s3:PutObject` with `Null s3:RequestObjectTagKeys: false` denied; literal ARNs, no `Fn::GetAtt` to other stacks) (deps: T036, T016) → executor: test-writer
- [ ] T042 [P] [PLT-05] [PFR-012] Workflows test `infra/test/workflows.test.ts` (rule name, exact pattern incl. env and bucket, log target, log group retention) (deps: T039, T016) → executor: test-writer
- [ ] T043 [PLT-01] [PFR-003] Docker-free full synth test `infra/test/docker-free.test.ts` (bundling enabled, `process.env.CDK_DOCKER = 'false'`, synth dev and prod(`allowNoDomain`) in-process: succeeds, `services/av-scanner/dist/` produced by esbuild, the image asset is staged in the cloud assembly and not built) (deps: T036, T050, T054) → executor: test-writer
- [ ] T079 [PLT-05] [PFR-011] [NFR-012] Acceptance test `tests/acceptance/platform/av-scan-gate.acceptance.test.ts` (opt-in `RUN_ACCEPTANCE=1`, credentials of the dev deploy role: invokes `AvSelftestFunctionName`, asserts `PASS` and every check; reports `PENDING_DEFINITIONS` as skipped) (deps: T008, T038) → executor: test-writer

---

## Phase 5: PLT-04 - Public health, JWT on everything else (P1)

**Goal**: HTTP API, authorizer by default, `api-platform` Lambda with the shared middleware, Cognito skeleton.
**Independent Test**: handler tests, `infra/test/{auth,api}.test.ts`, smoke and acceptance against dev.

- [ ] T044 [P] [PLT-04] [PFR-015] [NFR-029] `services/api` scaffold: `package.json` (deps `@middy/core`, `@middy/http-router`, `@aws-lambda-powertools/{logger,tracer,metrics}`, `zod`, `@truffe-pet-health/shared`; devDeps `@types/aws-lambda`, vitest; scripts `lint`, `typecheck`, `test`), `tsconfig.json`, `vitest.config.ts`, `src/platform/logger.ts` (Logger/Tracer/Metrics singletons, PII-free defaults), `src/platform/errors.ts` (`AppError` hierarchy with `ErrorCode`), `src/platform/http.ts` (JSON response helpers, `cache-control: no-store`) (deps: T003) → executor: backend-developer
- [ ] T045 [PLT-04] [PFR-015] [NFR-009] [NFR-029] Middleware `services/api/src/platform/middleware/{correlation-id,error-handler,validate,auth-context}.ts` + `index.ts` (`httpHandler()` composition used by every context): correlation id rules of the OpenAPI header, error mapping to `ApiErrorSchema` (Zod issues → `VALIDATION_FAILED` with `{ path, code }` only), validation of path/query/body, typed auth context from `requestContext.authorizer.jwt.claims` (deps: T044, T004) → executor: backend-developer
- [ ] T046 [PLT-04] [PFR-013] [PFR-015] Platform handler `services/api/src/platform/handler.ts` (`@middy/http-router`: `GET /v1/health` → `health.ts`, `GET /v1/platform/whoami` → `whoami.ts`), responses validated against `HealthResponseSchema`/`WhoAmIResponseSchema` (deps: T045) → executor: backend-developer
- [ ] T047 [P] [PLT-04] [PFR-015] [NFR-029] Middleware tests `services/api/src/platform/middleware/*.test.ts` (correlation id echo/generation and rejection of malformed ids; unknown error → 500 `INTERNAL_ERROR` without stack; Zod failure → 400 without input values; claims parsing incl. `cognito:groups` as string or array; log output contains the correlation id and no `authorization` header) (deps: T045) → executor: test-writer
- [ ] T048 [P] [PLT-04] [PFR-013] Handler tests `services/api/src/platform/{health,whoami,handler}.test.ts` (health body matches the schema with env/version from env vars; whoami returns sub/groups/tokenUse from claims; unknown method/path → 404/405 error model) (deps: T046) → executor: test-writer
- [ ] T049 [PLT-04] [PLT-09] [PFR-016] [NFR-009] Auth stack `infra/lib/stacks/auth-stack.ts` (PFR-016 settings; groups; web client; callback/logout URLs from the web origin (CloudFront domain from the Web stack in fallback, `webHost` in domain mode) and localhost in dev only; email `withSES` (domain mode, Messaging identity + configuration set) or `COGNITO_DEFAULT`; prod deletion protection + RETAIN; outputs `UserPoolId`, `UserPoolClientId`, `UserPoolArn`) (deps: T012, T054, T065) → executor: aws-infrastructure-engineer
- [ ] T050 [PLT-04] [PLT-09] [PFR-013] [PFR-014] [NFR-005] [NFR-009] Api stack `infra/lib/stacks/api-stack.ts` (HTTP API `truffe-pet-health-<env>-api`, JWT authorizer, `api-platform` `AppFunction` from `services/api/src/platform/handler.ts`, routes via `addRoute`, stage throttling + route throttle on health, access log group and format of plan D16, CORS of PFR-013, domain mode: regional certificate, `DomainName` TLS 1.2, mapping, Route 53 alias; output `ApiUrl`) (deps: T013, T014, T049, T046) → executor: aws-infrastructure-engineer
- [ ] T051 [P] [PLT-04] [PFR-016] [NFR-009] Auth tests `infra/test/auth.test.ts` (password policy, username attributes + case insensitivity, MFA OPTIONAL with software token only, `PreventUserExistenceErrors`, keep-original-attributes, recovery email only, Essentials plan, groups, client without secret, auth flows, token validity, revocation, OAuth PKCE code flow, callbacks per env (no localhost in prod), email config per mode, prod deletion protection) (deps: T049, T016) → executor: test-writer
- [ ] T052 [P] [PLT-04] [PFR-013] [NFR-005] [NFR-009] Api tests `infra/test/api.test.ts` (every `AWS::ApiGatewayV2::Route` except `GET /v1/health` has `AuthorizationType: JWT` and the authorizer id; authorizer issuer and audience; throttling per env and on health; access log destination and format without `sourceIp`/`userAgent`; CORS origins per env; domain mode custom domain TLS_1_2 + mapping + record; output `ApiUrl`) (deps: T050, T016) → executor: test-writer
- [ ] T053 [PLT-04] [PFR-013] [NFR-005] [NFR-009] Acceptance test `tests/acceptance/platform/api.acceptance.test.ts` (opt-in: health 200 + schema + correlation header; whoami 401 without token and with a malformed token; CORS preflight allowed/denied origins; whoami 200 with a token when `ACCEPTANCE_ACCESS_TOKEN` is provided, otherwise skipped with a note for 001) (deps: T008, T050) → executor: test-writer

---

## Phase 6: PLT-03 - Bilingual app shell over HTTPS with security headers (P1)

**Goal**: Web stack and the React PWA shell.
**Independent Test**: `infra/test/web.test.ts`, web unit tests, Playwright axe, smoke headers.

- [ ] T054 [PLT-03] [PLT-09] [PFR-017] [NFR-009] Web stack `infra/lib/stacks/web-stack.ts` (web bucket `truffe-pet-health-<env>-web-<acct>` SSE-S3 private; CloudFront per PFR-017 with OAC (`S3BucketOrigin.withOriginAccessControl`), CloudFront Function `truffe-pet-health-<env>-spa-rewrite` (code in `infra/lib/functions/spa-rewrite.js`), response headers policy `truffe-pet-health-<env>-security-headers` with the CSP of plan D8 built from literal strings; domain mode: certificate from EdgeCert, alias, `TLSv1.2_2021`, A/AAAA records; outputs `WebBucketName`, `DistributionId`, `DistributionDomainName`, `WebUrl`) (deps: T012, T064) → executor: aws-infrastructure-engineer
- [ ] T055 [P] [PLT-03] [PFR-017] [NFR-009] Web tests `infra/test/web.test.ts` (OAC, bucket policy only for the distribution, redirect-to-https, HTTP/2+3, function association, headers policy values exact incl. CSP without `unsafe-*` and with `frame-ancestors 'none'`, HSTS preload only prod domain mode, domain mode alias + TLS + records, fallback no alias; unit test of `spa-rewrite.js` paths `/`, `/app/x`, `/assets/a.js`, `/config.json`) (deps: T054, T016) → executor: test-writer
- [ ] T056 [P] [PLT-03] [PFR-020] [NFR-024] `apps/web` scaffold: `package.json` (React 19, react-dom, react-router, i18next, react-i18next, aws-amplify v6, zod, `@truffe-pet-health/shared`; devDeps vite, `@vitejs/plugin-react`, `vite-plugin-pwa`, vitest, jsdom, Testing Library, `vitest-axe`; scripts `dev`, `build`, `preview`, `lint`, `typecheck`, `test`), `.browserslistrc` (NFR-024), `vite.config.ts` (build target from browserslist, PWA plugin `registerType: 'prompt'`, `generateSW` precache, no inline scripts), `index.html` (lang attribute set at runtime, no inline script/style), `tsconfig.json`, `vitest.config.ts`, `public/config.json` excluded from the build (local `public/config.local.json` documented in README) (deps: T002, T003) → executor: frontend-developer
- [ ] T057 [PLT-03] [PFR-020] [NFR-013] Runtime config and Amplify: `apps/web/src/config/runtime-config.ts` (fetch `/config.json` with `cache: 'no-store'`, validate with `RuntimeConfigSchema`, typed result or error), `apps/web/src/auth/amplify.ts` (`Amplify.configure` Auth with user pool id, client id, region from the runtime config; no secret), bootstrap in `src/main.tsx` rendering the bilingual config-error screen on failure (deps: T056, T004) → executor: frontend-developer
- [ ] T058 [PLT-03] [PFR-020] i18n runtime `apps/web/src/i18n/index.ts` (i18next with the shared catalogues, detection order stored choice → `navigator.languages` → `fr`, persistence in `localStorage` key `truffe.lang`, `<html lang>` update) and `src/components/LanguageSwitcher.tsx` (accessible button group/radio, `aria-pressed`, labels in both languages) (deps: T056, T005) → executor: frontend-developer
- [ ] T059 [PLT-03] [PFR-020] [NFR-024] Shell and routing: `apps/web/src/app/{App,Layout,routes,NotFound}.tsx`, `src/pages/{Home,AppPlaceholder,AuthCallback}.tsx`, `src/admin/AdminPlaceholder.tsx` (lazy route), `src/styles/` (CSS files only, tokens for light/dark via `prefers-color-scheme`, reduced motion, focus-visible, min 44×44 px targets, layout from 320 px); landmarks (`header`, `nav`, `main`, `footer`), skip link, focus moved to `main` heading on route change, document title per route (deps: T057, T058) → executor: frontend-developer
- [ ] T060 [P] [PLT-03] [PFR-020] [NFR-024] PWA skeleton: web app manifest in `vite.config.ts` (name Truffe, short name, FR default lang, theme/background colours, `display: standalone`, `start_url: /app/`), icons `apps/web/public/icons/` (192, 512, maskable, apple-touch; simple placeholder artwork), `src/pwa/register-sw.ts` (registration with `onNeedRefresh` hook exported for 001, no UI), `src/platform/README.md` (adapter rule of architecture §18) (deps: T056) → executor: frontend-developer
- [ ] T061 [P] [PLT-02] [PLT-03] [PFR-023] [NFR-013] Runtime config writer `apps/web/scripts/write-runtime-config.ts` (reads `cdk-outputs.json` + `APP_ENV`/`APP_VERSION`, maps `ApiUrl`, `UserPoolId`, `UserPoolClientId`, `WebUrl`, strips trailing slashes, validates with `RuntimeConfigSchema`, writes `apps/web/dist/config.json`; exits 1 with a clear message on a missing output) + `apps/web/scripts/write-runtime-config.test.ts` (sample outputs file → valid `config.json`; missing output → exit 1) (deps: T056, T004) → executor: frontend-developer
- [ ] T062 [PLT-03] [PFR-020] [NFR-024] Web unit tests `apps/web/src/**/*.test.tsx` (config loader valid/invalid/missing → error screen in FR and EN; language detection and persistence, `<html lang>`; routes `/`, `/app/x`, `/admin` (lazy), unknown → 404; skip link and focus on navigation; axe (vitest-axe) on each page with 0 violations) (deps: T059, T060) → executor: test-writer
- [ ] T063 [PLT-03] [PFR-020] [PFR-026] [NFR-024] Playwright harness `tests/e2e/playwright.config.ts` (projects chromium, firefox, webkit at 1280 px and a 320 px mobile project; `webServer` = `npm run build -w apps/web && npm run preview -w apps/web` with a test `config.json`) and `tests/e2e/shell.a11y.spec.ts` (`@axe-core/playwright` WCAG 2.1 A/AA tags, keyboard-only navigation through the shell, language switch, deep link `/app/dashboard` served) (deps: T008, T059, T060) → executor: test-writer

---

## Phase 7: PLT-09 - Domain-ready configuration (P2)

**Goal**: EdgeCert and Messaging stacks, domain mode of Web/Api/Auth.
**Independent Test**: `infra/test/messaging-domain.test.ts` in both modes.

- [ ] T064 [PLT-09] [PFR-005] [NFR-009] [NFR-017] EdgeCert stack `infra/lib/stacks/edge-cert-stack.ts` (us-east-1, `PublicHostedZone.fromPublicHostedZoneAttributes`, ACM `Certificate` for `webHost` with DNS validation, output for cross-region reference; nothing else) (deps: T012) → executor: aws-infrastructure-engineer
- [ ] T065 [PLT-09] [PFR-018] [NFR-030] Messaging stack `infra/lib/stacks/messaging-stack.ts` (configuration set `truffe-pet-health-<env>-default` per PFR-018; domain mode: `EmailIdentity` with `Identity.publicHostedZone`, Easy DKIM 2048, `mailFromDomain` `bounce.<mailDomain>` + `USE_DEFAULT_VALUE`, `TxtRecord` `_dmarc.<mailDomain>`; fallback: `Identity.email(fallbackFromEmail)` only when set; exports the identity and configuration set to Auth) (deps: T012, T020) → executor: aws-infrastructure-engineer
- [ ] T066 [PLT-09] [PFR-004] [PFR-005] [PFR-018] [NFR-030] Domain/fallback tests `infra/test/messaging-domain.test.ts` (fallback: no EdgeCert, no `AWS::CertificateManager::Certificate`, no `AWS::Route53::RecordSet`, no API domain, Cognito `COGNITO_DEFAULT`, email identity only with `fallbackFromEmail`; domain mode dev and prod: EdgeCert in us-east-1 with only the certificate (+ CDK cross-region resources), SES identity name, DKIM 2048, MAIL FROM, DMARC TXT value (with and without `dmarcReportAddress`), configuration set options, no apex record, hosted zone imported by attributes (no lookup in the assembly manifest), Cognito `EmailSendingAccount: DEVELOPER` with the configuration set) (deps: T064, T065, T049, T050, T054, T016) → executor: test-writer

---

## Phase 8: PLT-07 - Alerts and cost guards (P2)

- [ ] T067 [PLT-07] [PFR-019] [NFR-029] [NFR-031] Observability stack `infra/lib/stacks/observability-stack.ts` (dashboard `truffe-pet-health-<env>-platform` widgets of PFR-019; alarm `truffe-pet-health-<env>-api-5xx-rate` with metric math and ≥ 20 requests guard; budgets `truffe-pet-health-<env>-monthly` (cost filter `TagKeyValue` `user:Environment$<env>`) and, prod only, `truffe-pet-health-prod-account`, ACTUAL notifications at 50/80/100% to the alarm topic) (deps: T020, T050, T036) → executor: aws-infrastructure-engineer
- [ ] T068 [PLT-07] [PFR-019] [NFR-029] [NFR-031] Observability tests `infra/test/observability.test.ts` (dashboard name and widget metrics; 5xx alarm expression, period 300, threshold 1, topic action; budgets amounts, tag filter, thresholds, subscribers = topic; account budget only in prod; total alarm count per env reported in the test output for the cost note) (deps: T067, T016) → executor: test-writer

---

## Phase 9: PLT-02 / PLT-08 / PLT-10 - Delivery pipeline, IAM and runbook (P1/P2/P3)

- [ ] T069 [PLT-01] [PLT-02] [PFR-022] `.github/workflows/ci.yml` (triggers PR + push except `main`; job `quality`: checkout, setup-node 22 with npm cache, `npm ci`, `format:check`, lint, typecheck, `npm test -- --coverage`, `npm run i18n:check -w packages/shared`, `npm run synth:all` with `CDK_DOCKER=false`, `npm audit --audit-level=high --omit=dev`; job `e2e`: Playwright browsers install + `npm run test:e2e -w tests`, report artifact; job `av-scanner-image`: `dorny/paths-filter` on `services/av-scanner/**` and `packages/shared/src/events/**`, `docker/setup-qemu-action`, `docker/setup-buildx-action`, `npm run build -w services/av-scanner`, `docker buildx build --platform linux/arm64 --load`, `npm run test:image -w services/av-scanner`; no AWS credentials anywhere; `permissions: contents: read`) (deps: T010, T043, T063, T028) → executor: cicd-github-actions-engineer
- [ ] T070 [PLT-02] [PFR-024] [NFR-013] IAM reconciliation pass (review and adjust, **not a rewrite**): synthesise dev, prod (`allowNoDomain`) and both domain modes; list every resource type, the CloudFormation-side actions they need and every app-role statement; compare with `iam/cdk/cfn-execution-policy-<env>-{1..4}-*.json`, `iam/cdk/app-permissions-boundary-<env>.json` and `iam/github-actions/deploy-policy-<env>.json`; add only what is missing (expected: `lambda:InvokeFunction` on `truffe-pet-health-dev-av-selftest` in `deploy-policy-dev.json`; check Scheduler `iam:PassRole` to `scheduler.amazonaws.com`, trigger/custom-resource needs, CloudFront Function and SES configuration-set actions, `logs` resource policy for the Events → Logs target, explicit role names); review the KMS key policy Deny (PFR-008) and the scan-gate policy (PFR-011) against ADR-0009/0013; **report the rendered size and remaining character budget of every policy (CF-3)**, with the 12-digit account substituted; run the `iam/README.md` local validation checks; update the `iam/README.md` changelog; write `docs/quality/000-platform-foundation/iam-reconciliation.md` (deps: T026, T036, T038, T039, T049, T050, T054, T065, T067) → executor: aws-iam-security-engineer
- [ ] T071 [PLT-02] [PLT-08] [PFR-023] [NFR-005] `.github/workflows/deploy.yml` rewrite per PFR-023: triggers `push: branches [main]` and `workflow_dispatch` (`environment: dev|prod`) only; `resolve` job; `guard-prod` job (fails unless `github.event_name == 'workflow_dispatch' && github.actor == 'sktech-msoukah' && github.triggering_actor == 'sktech-msoukah'` and ref `refs/heads/main` or `refs/tags/v*`; runs before any credential); `test` job; `oidc-claims` job (`environment: <env>`, `permissions: id-token: write, contents: read`, `actions/github-script` `core.getIDToken('sts.amazonaws.com')`, decode the payload only, print the listed claims to the log and step summary, compare `sub` with `jq` from `iam/github-actions/trust-policy-<env>.json`, warning on mismatch, never print the token); `deploy` job (existing guard extended to `CDK_QUALIFIER`; setup-node; `npm ci`; QEMU + buildx; `configure-aws-credentials` with `role-to-assume`, `aws-region`, session name; `npx cdk deploy --all -c env=$DEPLOY_ENV -c qualifier=$CDK_QUALIFIER -c appVersion=$GITHUB_SHA -c dockerCache=gha --require-approval never --outputs-file ../cdk-outputs.json` with `CDK_QUALIFIER` exported; build web; `write-runtime-config`; `s3 sync` (immutable cache except `index.html`, `config.json`, `sw.js`, `manifest.webmanifest` with `no-cache`); invalidation of `/index.html`, `/config.json`, `/sw.js`, `/manifest.webmanifest`, `/`; dev only: invoke the self-test, fail on `FAIL`, warn on `PENDING_DEFINITIONS`; smoke tests with `SMOKE_API_URL`/`SMOKE_WEB_URL`; summary); `concurrency: deploy-<env>`, `cancel-in-progress: false` (deps: T061, T074, T038, T050, T054) → executor: cicd-github-actions-engineer
- [ ] T072 [P] [PLT-02] [PFR-022] [NFR-012] `.github/dependabot.yml` (npm weekly grouped by workspace, github-actions weekly, docker for `/services/av-scanner` weekly so the pinned ClamAV base digest is refreshed) (deps: T028) → executor: cicd-github-actions-engineer
- [ ] T073 [PLT-08] [PLT-02] [PFR-022] [PFR-023] Workflow contract tests `tests/contract/workflows.test.ts` (parse both YAML files: deploy triggers exactly `push main` + `workflow_dispatch`, no `tags`; prod guard expression contains the three checks and the ref check and runs before `configure-aws-credentials`; `id-token: write` only on `oidc-claims` and `deploy`; no `secrets.AWS_*`; `CDK_QUALIFIER` from `vars`; concurrency settings; ci synth steps set `CDK_DOCKER=false`; `oidc-claims` never echoes the raw token) (deps: T008, T069, T071) → executor: test-writer
- [ ] T074 [P] [PLT-02] [PLT-03] [PLT-04] [PFR-026] [NFR-005] [NFR-009] Smoke tests `tests/smoke/platform.smoke.test.ts` (health 200 + schema; whoami 401; web `/`, `/app/dashboard` 200 HTML; `/config.json` valid; security headers of PLT-03 scenario 2; HTTP → HTTPS redirect) (deps: T008, T004) → executor: test-writer
- [ ] T075 [P] [PFR-026] Cross-account suite skeleton (NFR-010 harness, verified from 001): `tests/acceptance/cross-account/registry.ts` (typed registry `{ routeKey, buildRequest(ownerIds), expectedStatus: 404 }` that slices append to), `cross-account.test.ts` (iterates the registry with user A/B tokens from env; skipped with a note when the registry is empty or tokens are missing), `README.md` (how a slice registers its routes) (deps: T008) → executor: test-writer
- [ ] T076 [PLT-10] [PFR-025] Runbook `docs/runbooks/platform-foundation.md` with every section of PFR-025 except the AccessDenied procedure (T077): commands use `tphdev`/`tphprod`, eu-west-1/us-east-1, `CDKToolkit-tph<env>`, the GitHub variables `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION`, `CDK_QUALIFIER`; include the OIDC `sub` comparison using the `oidc-claims` job output against `iam/github-actions/trust-policy-<env>.json`, the Lambda concurrency quota check, `-c alarmEmail`/`-c fallbackFromEmail` or config edits, and the expected `DefinitionsAgeHours` alarm until the first update (deps: T070, T071) → executor: technical-writer
- [ ] T077 [PLT-10] [PFR-025] [PFR-024] Runbook section "First deploy fails with AccessDenied" (CF-2) in `docs/runbooks/platform-foundation.md`: find the failing action and resource in the CloudFormation events (`aws cloudformation describe-stack-events --stack-name TruffePetHealth-Dev-<Stack> --query "StackEvents[?ResourceStatus=='CREATE_FAILED']"`), map it to the Sid of `iam/cdk/cfn-execution-policy-dev-*.json` (table of the known ABAC-conditioned statements from `iam/README.md`: `HttpApiCreateTagged`/`HttpApiManageEnvApi`, `CloudFrontCreateTaggedDistribution`, `CognitoCreateEnvPool`, `AcmRequestEnvCertificate`, `KmsCreateEnvKey`), relax **only that statement** (remove or narrow its tag condition, keep the resource scope), re-run `apply-iam.sh` (no re-bootstrap), rollback the failed stack if needed (`cdk deploy` again or delete `ROLLBACK_COMPLETE` dev stacks), add a changelog line in `iam/README.md`, mirror the change into the prod file only after a prod failure (deps: T076) → executor: technical-writer
- [ ] T078 [P] [PLT-01] [PLT-10] [PFR-001] Root `README.md` (prerequisites, workspace map, local commands incl. `synth:all`, local web dev with `public/config.local.json`, where the runbook and specs are) (deps: T069) → executor: technical-writer

---

## Phase 10: Verification and traceability

- [ ] T080 [PLT-01] [PLT-03] [PLT-08] [PLT-10] [SC-001] [SC-002] [SC-003] [SC-004] [SC-005] [SC-008] Local acceptance pass without credentials: clean install, `npm run lint && npm run typecheck && npm test && npm run synth:all` with `CDK_DOCKER=false`, `npm run test:e2e -w tests`, review of the runbook against PFR-025, tick `checklists/requirements.md` with evidence; report `docs/quality/000-platform-foundation/acceptance-local.md` (deps: all tasks of phases 1 to 9) → executor: qa-acceptance-tester
- [ ] T081 [PFR-026] Traceability matrix `docs/quality/traceability-matrix.md`: add the 000 section (NFR → PFR → tasks → test files/names → status), creating the file if absent (deps: T080) → executor: technical-writer
- [ ] T082 [PLT-02] [PLT-05] [SC-006] [SC-007] **Blocked until the owner runs `apply-iam.sh`, the bootstraps and sets the variables.** First dev deploy validation: watch the run, capture the `oidc-claims` output and compare with the trust policy (report the exact `sub`), apply the T077 procedure if an AccessDenied occurs (route policy edits to aws-iam-security-engineer), check the self-test reaches `PASS` after the first definitions update, run `npm run test:acceptance -w tests`; report `docs/quality/000-platform-foundation/first-dev-deploy.md` (deps: merge of the feature, owner bootstrap) → executor: integration-tester
- [ ] T083 [PLT-02] [PLT-03] [PLT-04] [PLT-05] [SC-006] [SC-007] [SC-009] Post-deploy acceptance on dev (blocked like T082): every acceptance scenario of PLT-02 to PLT-05 against the deployed stack, cost check after 7 days in Cost Explorer against SC-009; report `docs/quality/000-platform-foundation/acceptance-dev.md` (deps: T082) → executor: qa-acceptance-tester

---

## Dependency waves (execution order for the orchestrator)

Each wave starts when its listed dependencies are merged on the feature branch. Tasks inside a wave run in parallel (one agent call each).

| Wave | Tasks |
|---|---|
| W1 | T002, T017 |
| W2 | T003, T008, T010 |
| W3 | T004, T005, T006, T011, T044 |
| W4 | T007, T009, T012, T028, T045, T056 |
| W5 | T013, T014, T015, T016, T019, T020, T021, T029, T046, T057, T058, T060, T061, T064, T072 |
| W6 | T018, T022, T023, T024, T030, T031, T032, T033, T047, T048, T054, T065, T074, T075 |
| W7 | T025, T026, T027, T034, T035, T036, T039, T049, T055, T059 |
| W8 | T037, T038, T040, T041, T042, T050, T051, T062, T063 |
| W9 | T043, T052, T053, T066, T067, T079 |
| W10 | T068, T069 |
| W11 | T070, T071 |
| W12 | T073, T076, T078 |
| W13 | T077 |
| W14 | T080 |
| W15 | T081 |
| after owner bootstrap | T082, then T083 |

Critical path: T002 → T010 → T011 → T012 → T020/T021 → T022 → T036 → T037/T038 → T067 → T070 → T071 → T076 → T077 → T080.

## Traceability (requirements → tasks → tests)

| Requirement | Implementation tasks | Test tasks |
|---|---|---|
| PFR-001 | T002, T003, T010, T028, T044, T056, T078 | T080 |
| PFR-002 | T010, T011, T012 | T016, T026 |
| PFR-003 | T010, T028, T036 | T016, T026, T043, T069 (CI synth) |
| PFR-004 | T011 | T016, T066 |
| PFR-005 | T012, T064 | T026, T066 |
| PFR-006 | T021, T017 | T023, T027 |
| PFR-007 | T022 | T025 |
| PFR-008 | T020 | T024, T070 |
| PFR-009 | T028, T029, T030, T036 | T033, T034, T040 |
| PFR-010 | T031, T036 | T035, T040 |
| PFR-011 | T032, T036, T038 | T035, T041, T079 |
| PFR-012 | T004, T015, T029, T039 | T007, T018, T026, T042 |
| PFR-013 | T014, T046, T050 | T009, T018, T048, T052, T053 |
| PFR-014 | T013 | T018, T026 |
| PFR-015 | T044, T045 | T047 |
| PFR-016 | T049 | T051 |
| PFR-017 | T054 | T055, T074 |
| PFR-018 | T065 | T066 |
| PFR-019 | T020, T037, T067 | T024, T040, T068 |
| PFR-020 | T005, T056, T057, T058, T059, T060 | T062, T063 |
| PFR-021 | T003, T004, T005 | T006, T007, T009 |
| PFR-022 | T019, T069, T072 | T073 |
| PFR-023 | T061, T071 | T073, T082 |
| PFR-024 | T070 | T080 |
| PFR-025 | T076, T077 | T080 |
| PFR-026 | T008, T063, T074, T075 | T080 |
| NFR-005 | T050, T067, T071 | T052, T053, T074 |
| NFR-007 | T021, T022 | T023, T025 |
| NFR-009 | T014, T020, T022, T045, T049, T050, T054 | T024, T025, T051, T052, T055, T074 |
| NFR-012 | T028 to T032, T036, T038 | T033, T034, T035, T040, T041, T079 |
| NFR-013 | T004, T012, T020, T057, T061, T070 | T007, T026 |
| NFR-017 | T012, T064 | T026, T066 |
| NFR-020 | T013, T022, T039 | T025, T026, T042 |
| NFR-024 | T056, T059, T060 | T062, T063 |
| NFR-029 | T013, T029, T037, T044, T045, T067 | T040, T047, T068 |
| NFR-030 | T065 | T066 |
| NFR-031 | T011, T021, T067 | T023, T026, T068 |

## Executor summary

| Executor | Count | Tasks |
|---|---|---|
| aws-infrastructure-engineer | 22 | T002, T010, T011, T012, T013, T014, T015, T019, T020, T021, T022, T028, T036, T037, T038, T039, T049, T050, T054, T064, T065, T067 |
| test-writer | 31 | T006, T007, T008, T009, T016, T018, T023, T024, T025, T026, T033, T034, T035, T040, T041, T042, T043, T047, T048, T051, T052, T053, T055, T062, T063, T066, T068, T073, T074, T075, T079 |
| backend-developer | 9 | T003, T004, T029, T030, T031, T032, T044, T045, T046 |
| frontend-developer | 7 | T005, T056, T057, T058, T059, T060, T061 |
| cicd-github-actions-engineer | 3 | T069, T071, T072 |
| technical-writer | 4 | T076, T077, T078, T081 |
| dynamodb-data-modeler | 2 | T017, T027 |
| aws-iam-security-engineer | 1 | T070 |
| qa-acceptance-tester | 2 | T080, T083 |
| integration-tester | 1 | T082 |
| MAIN | 1 (done) | T001 |
| **Total** | **83** | |

## Notes

- Commit after each task with the IDs, for example `feat(infra): malware-scan construct [PFR-009] [PFR-011] [NFR-012]`.
- Tests are written alongside the implementation of the same wave or the next one; when a test task runs before its implementation is merged it must fail first (TDD), then pass.
- Do not touch `*-prod-*` resources from dev work (ADR-0016). Prod is not deployed in 000.
