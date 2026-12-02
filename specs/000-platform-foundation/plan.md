# Implementation Plan: Platform foundation

**Branch**: `000-platform-foundation` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/000-platform-foundation/spec.md`, architecture v1.1, data-model v1.0, ADR-0002 to ADR-0017, `iam/README.md`

## Summary

Deliver the monorepo, the full CDK skeleton of every stack (dev and prod, with or without a domain), the DynamoDB tables, the buckets and KMS key, the ClamAV malware-scan foundation with its scan gate, the HTTP API with the JWT authorizer and `GET /v1/health`, the Cognito pool skeleton, CloudFront hosting with strict headers, SES identity/configuration set, alarms, dashboard and budgets, the React PWA shell, CI and the OIDC deploy pipeline, the IAM reconciliation pass and the runbook. All of it is verifiable locally without AWS credentials and without Docker.

## Technical Context

**Language/Version**: TypeScript 5.x (`strict`), Node.js 22 LTS, ESM (`"type": "module"`) in every workspace
**Primary Dependencies**: aws-cdk-lib 2.x + constructs 10 + cdk-nag 2.x, aws-cdk CLI (dev dependency of `infra`), esbuild, tsx; `@middy/core` + `@middy/http-router`, `@aws-lambda-powertools/{logger,tracer,metrics}` v2, AWS SDK v3 clients; Zod (latest stable major at implementation time; one version for the whole repo); React 19, Vite, `vite-plugin-pwa`, react-router, i18next + react-i18next, `aws-amplify` v6 (Auth only); Vitest, `aws-sdk-client-mock`, Testing Library, `vitest-axe`, Playwright + `@axe-core/playwright`. Executors fetch current docs with Context7 before using any library (constitution III) and pin versions in the lockfile.
**Storage**: DynamoDB (main + audit), S3 (documents, exports, av-definitions, web)
**Testing**: Vitest per workspace (`node` env for infra/api/scanner/shared, `jsdom` for web), CDK `assertions` + `Annotations`, Playwright for e2e, opt-in acceptance and smoke suites against dev
**Target Platform**: AWS eu-west-1 (us-east-1 for EdgeCert only); browsers per NFR-024
**Project Type**: web (SPA + serverless API) monorepo
**Performance Goals**: health endpoint p95 < 300 ms warm; Lambda bundles < 1 MB; scanner warm scan of 10 MB ≤ 3 s
**Constraints**: credential-free and Docker-free synth/tests; dev DynamoDB ≤ 25/25 units; no VPC/NAT; IAM within `iam/` policies; boundary size limit 6,144 characters
**Scale/Scope**: 7 to 9 stacks per env, 4 functions (api-platform, av-scanner, av-definitions-updater, dev-only av-selftest)

### AWS Architecture Impact (factory default stack, see the `aws-stack-standards` skill)

**Requirements covered**: NFR-005, NFR-007, NFR-009, NFR-012, NFR-013, NFR-017, NFR-020, NFR-024, NFR-029, NFR-030, NFR-031 (baseline parts, spec table); PFR-001 to PFR-026; PLT-01 to PLT-10; NFR-010 harness only.
**Cognito**: new user pool `truffe-pet-health-<env>-users` (Essentials), groups `admin`, `support`, `rules-editor`, public client `truffe-pet-health-<env>-web`; no triggers (001). Email: SES in domain mode, Cognito default otherwise.
**API Gateway (HTTP API)**: new API `truffe-pet-health-<env>-api`, JWT authorizer `cognito-jwt`.
- `GET /v1/health` → `truffe-pet-health-<env>-api-platform`, auth: **public**
- `GET /v1/platform/whoami` → `truffe-pet-health-<env>-api-platform`, auth: **JWT**
**Lambda**:
| Function | Type | Memory / timeout | Trigger |
|---|---|---|---|
| `truffe-pet-health-<env>-api-platform` | zip (NodejsFunction) | 512 MB / 10 s | HTTP API |
| `truffe-pet-health-<env>-av-scanner` | image, arm64 | 3,008 MB (ephemeral 2,048) / 120 s | SQS `av-scan`, batch 1, maxConcurrency 2/5 |
| `truffe-pet-health-<env>-av-definitions-updater` | image, arm64 | 2,048 MB (ephemeral 2,048) / 300 s | Scheduler `rate(6 hours)` + post-deploy trigger |
| `truffe-pet-health-dev-av-selftest` (dev only) | zip | 512 MB / 300 s | invoked by `deploy.yml` |
**DynamoDB**: `truffe-pet-health-<env>-main` (PK/SK, LSI1, LSI2, GSI1 ALL, GSI2 KEYS_ONLY, TTL `expiresAt`, stream NEW_AND_OLD_IMAGES) and `truffe-pet-health-<env>-audit` (PK/SK, GSI1, GSI2 ALL, TTL). Dev: classic `Table`, fixed provisioned 25/25 total. Prod: on-demand with max throughput, PITR 35 days. See [data-model.md](./data-model.md).
**Other AWS services**: S3 (4 buckets), KMS (1 CMK per env), SQS (av-scan + DLQ), EventBridge (default bus, 1 rule), EventBridge Scheduler (group + 1 schedule), CloudFront (distribution, OAC, function, headers policy), ACM (domain mode: us-east-1 + eu-west-1), Route 53 records (domain mode), SES v2 (configuration set, identity), SNS (alarm topic), CloudWatch (log groups, alarms, dashboard), AWS Budgets, SSM String parameters, X-Ray.
**IAM impact**: app roles only through `grant*` within `iam/cdk/app-permissions-boundary-<env>.json`. Expected changes found by the reconciliation task T070: `lambda:InvokeFunction` on `truffe-pet-health-dev-av-selftest` in `iam/github-actions/deploy-policy-dev.json`; possibly `scheduler`/`iam:PassRole` details, `lambda:PutFunctionEventInvokeConfig` (trigger), `cloudfront` function actions, `ses` configuration-set options. Every change goes into `iam/*.json` and the README changelog in the same PR, with the remaining size budget reported (dev boundary is about 6,087 characters with the placeholder, about 6,050 rendered: about 90 characters left).
**CI/CD impact**: `ci.yml` (format, i18n, three synths with `CDK_DOCKER=false`, Playwright axe, path-filtered scanner image job), `deploy.yml` (no tag trigger, prod guard, `oidc-claims` job, `CDK_QUALIFIER`, Docker + QEMU/buildx, `config.json`, self-test, smoke). New GitHub environment variable `CDK_QUALIFIER` (already in `iam/README.md`). `.github/dependabot.yml` (npm, github-actions, docker).
**Cost impact (monthly, dev/prod)**: dev ≈ USD 1.5-2.5 (KMS key 1.00, CloudWatch alarms beyond the 10 free per account ≈ 0.40 for both envs, ECR image ≈ 0.05-0.10, S3 definitions ≈ 0.01, DynamoDB 0 (free tier), Lambda 0: updater ≈ 4 runs/day × ≈ 60 s × 2 GB ≈ 15k GB-s/month); prod ≈ USD 1.5-2.5 before traffic (KMS 1.00, DynamoDB on-demand + PITR ≈ 0.05 empty, same alarms/ECR). Within NFR-031.
**Stack deviations**: none. Design refinements recorded below (not deviations).

### Design decisions recorded for 000

| # | Decision | Rationale |
|---|---|---|
| D1 | **Monorepo tooling**: npm workspaces (`apps/*`, `services/*`, `packages/*`, `infra`, `tests`); one `tsconfig.base.json` (`strict`, `moduleResolution: bundler`, `module: ESNext`, `target: ES2023`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) and **one `tsconfig.json` per workspace with `noEmit` typecheck, no project references**; `packages/shared` is consumed as TypeScript source (`exports` → `src/*.ts`), resolved by esbuild, Vite, Vitest and tsc (`bundler` resolution). ESLint 9 flat config at the root (`eslint.config.mjs`: `typescript-eslint` `recommendedTypeChecked` + `stylisticTypeChecked`, `no-explicit-any: error`, explicit return types on exports, `eslint-plugin-react-hooks` + `eslint-plugin-jsx-a11y` for `apps/web`, `eslint-config-prettier`); each workspace's `lint` runs `eslint .`. Prettier at the root (`format`, `format:check`). Vitest per workspace (`vitest run`), coverage v8 with thresholds: shared 90%, api 80%, av-scanner 80%, infra n/a (assertion suite), web 70% lines. | project references add build ordering for no gain when nothing is emitted; source-consumed shared package keeps one source of truth (constitution II) |
| D2 | **CDK app runs with `tsx`** (`cdk.json` `"app": "npx tsx bin/app.ts"`). `bin/app.ts` calls `buildApp(app)` from `lib/app-builder.ts` so tests build the same tree. | fast, ESM-native |
| D3 | **One env per synth** (`-c env=dev|prod`, required, no default): the boundary aspect, qualifier and tags are app-wide and unambiguous. | ADR-0016 |
| D4 | **Account id resolution**: `-c account` > `shared.ts account` > `CDK_DEFAULT_ACCOUNT` > dummy `000000000000` (warning annotation). The CLI refuses to deploy a stack whose account differs from the credentials, so the dummy can never be deployed. | credential-free synth |
| D5 | **Qualifier**: `DefaultStackSynthesizer({ qualifier: config.cdkQualifier })`; `-c qualifier` or `CDK_QUALIFIER`, when set, must equal it or the synth throws. | ADR-0016, iam README |
| D6 | **Docker-free synth**: CDK builds `DockerImageAsset`s only when publishing assets (`cdk deploy`); synth only stages the build context. `NodejsFunction` uses the local `esbuild` (dev dependency of `infra`, never `forceDockerBundling`). The scanner's TypeScript is bundled by **local esbuild at synth time** (`services/av-scanner/scripts/bundle.ts`, called by the construct only when `Stack.of(this).bundlingRequired`) into `services/av-scanner/dist/`; the Docker context is `services/av-scanner` (`.dockerignore` excludes `node_modules`, `src`, `test`). Unit tests set the context `aws:cdk:bundling-stacks: []` (no bundling, fast). CI runs every synth with `CDK_DOCKER=false`, so any Docker call fails. Optional `-c dockerCache=gha` adds buildx `cacheFrom/cacheTo type=gha` in the deploy job only. **No stub image and no `--exclusively` gating is needed.** | brief requirement; verified by T043/T045 and the CI synth |
| D7 | **Stack order and dependencies** (refines architecture §15.1 to avoid cross-stack cycles in fallback mode): `EdgeCert` (us-east-1, domain mode) → `Foundation` → `Web` (needs only EdgeCert) → `Data` (Foundation; Web for the fallback CORS origin) → `Messaging` (Foundation) → `Auth` (Messaging, Web for callback URLs) → `Workflows` (Data) → `Api` (Auth, Data, Web for the CORS origin) → `Observability` (Foundation, Data, Api). The Web CSP therefore uses literal strings: `https://api.<domain>` in domain mode, `https://*.execute-api.eu-west-1.amazonaws.com` in fallback; the documents bucket host is deterministic (`truffe-pet-health-<env>-documents-<acct>.s3.eu-west-1.amazonaws.com`). `config.json` is written by `deploy.yml` from the stack outputs (no `BucketDeployment`), so Web does not depend on Api. | Api CORS needs the CloudFront domain, CSP needed the API URL: a cycle |
| D8 | **CSP** (enforced from day 1, both envs; the architecture's "report-only first" is dropped because there is no report endpoint and the shell is minimal): `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob: https://<documents host>; font-src 'self'; connect-src 'self' <api origin> https://cognito-idp.eu-west-1.amazonaws.com https://<documents host>; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests`. No localhost source is added: the CloudFront CSP does not apply to the local Vite server, and local development reaches the dev API through CORS (`http://localhost:5173`). | NFR-009, NFR-021 |
| D9 | **DynamoDB construct**: classic `aws-dynamodb.Table` in both envs (dev fixed provisioned, prod `PAY_PER_REQUEST` with `maxReadRequestUnits`/`maxWriteRequestUnits` on table and GSIs, `pointInTimeRecoverySpecification` with `recoveryPeriodInDays: 35`). 0 auto-scaling targets, 0 auto-scaling alarms. Closes data-model open point 5. | ADR-0002 orchestrator note |
| D10 | **Scanner concurrency**: SQS event-source `maxConcurrency` (dev 2, prod 5) instead of reserved concurrency (refines ADR-0009 §7): new accounts can have a 10-execution quota, and Lambda refuses reserved concurrency that leaves less than 100 unreserved. | deployability |
| D11 | **Explicit role names** for the scanner (`truffe-pet-health-<env>-av-scanner-role`) and the reserved `doc-processor` (`truffe-pet-health-<env>-doc-processor-role`, created in 003), so the bucket policy uses literal ARNs. Allowed by `CreateEnvRolesOnlyWithEnvBoundary`. Other roles keep CDK-generated names (stack prefix). | no cross-stack tokens, policy fixed before 003 |
| D12 | **Updater first run**: `aws-cdk-lib/triggers` `Trigger` with `InvocationType.EVENT` after the Data stack resources, plus the 6-hour schedule. The trigger's provider role must carry the boundary (checked by the generic invariant test). | definitions present soon after the first deploy |
| D13 | **AV self-test (dev only)**: `truffe-pet-health-dev-av-selftest` writes an EICAR file (string assembled at runtime from fragments) and a clean file under `uploads/selftest/<runId>/`, polls tags (≤ 240 s), checks GetObject denied/allowed and tag forgery denied, deletes all versions, returns `{ status: PASS|FAIL|PENDING_DEFINITIONS, checks[] }`. `deploy.yml` invokes it (needs the deploy-policy change in T070). Its role is not exempt from the gate. | end-to-end proof of NFR-012 without maintainer KMS access |
| D14 | **Seeds**: the seed items listed in data-model §15 (`CONFIG#ai`, `CONFIG#app`, `SYS#JOBS`) move to the slices that define their schemas (003/006/008 for `CONFIG#app`, 008 for `CONFIG#ai`, 004 for the sweep watermark, which initialises itself when absent). 000 writes no item. | schemas belong to the owning slices; recorded in data-model.md by T017 |
| D15 | **Runtime config** (`config.json`): generated in `deploy.yml` by `apps/web/scripts/write-runtime-config.ts` from `cdk-outputs.json`, validated by `RuntimeConfigSchema`, uploaded with `Cache-Control: no-cache`. One web build serves every env. | build once, no secrets in the bundle |
| D16 | **API access logs** exclude source IP and user agent (personal data; logs must hold no PII). Fields: `requestId`, `routeKey`, `status`, `responseLatency`, `integrationLatency`, `integrationErrorMessage`, `responseLength`, `requestTime`. | NFR-020, skill §5 |
| D17 | **Health is shallow** (no DynamoDB call): no read capacity used, availability of dependencies is covered by alarms. | NFR-031 |
| D18 | **`GET /v1/platform/whoami`** is a platform route (no product FR) used by the smoke and acceptance tests to prove the authorizer and by 001 to test tokens. It reads only JWT claims. | PLT-04 |
| D19 | **cdk-nag**: `AwsSolutionsChecks` aspect on the app; error annotations fail `cdk synth`. Suppressions only in `infra/lib/nag-suppressions.ts`, each with a reason and the ADR/NFR: IAM4 (`AWSLambdaBasicExecutionRole`), IAM5 (prefix-scoped `grant*` wildcards), APIG4/COG4 on `GET /v1/health` (public by spec), COG2 (MFA optional, FR-013), COG3 (advanced security not used, ADR-0010), CFR1 (no geo restriction), CFR2 (no WAF, ADR-0012), CFR3 and S1 (no access-log bucket in the MVP), CFR4 (fallback default certificate only), DDB3 (dev PITR off), SNS2 (alarm topic holds no data; a CMK would need CloudWatch/Budgets key grants), SQS3 on the DLQ itself, L1 where the runtime is current. | skill §7 |
| D20 | **EventBridge rules** only through `EnvScopedRule` (`infra/lib/constructs/env-scoped-rule.ts`); explicit names `truffe-pet-health-<env>-*`. | CF-1 |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- [x] Every FR/US/NFR in spec.md is mapped to tasks and tests (Principle IX): the 11 NFRs and PFR-001 to PFR-026 map to tasks and tests in tasks.md ("Traceability" table); no product FR/US is in scope.
- [x] Default AWS serverless stack, or an Accepted ADR for each deviation (Principle X): Lambda (zip + container image per accepted ADR-0009), HTTP API, DynamoDB, S3 + CloudFront, Cognito, CDK v2. No new deviation.
- [x] OIDC-only delivery; `iam/` JSON updated for every new permission (Principle XI): `deploy.yml` uses OIDC only; T070 reconciles `iam/` and updates the changelog.
- [x] Authorizer + in-handler authorization on every non-public route; Zod validation at boundaries: route construct with authorizer by default + invariant test; `whoami` reads only the caller's own claims; Zod middleware in `services/api/src/platform`.
- [x] No `Scan` on request paths; keys match data-model.md: tables built from `ATTR`/`MAIN_INDEX`/`AUDIT_INDEX` of `keys.ts`; invariant test denies any Scan grant.
- [x] Types/schemas in `packages/shared` (Principle II); strict TypeScript (Principle V): health, whoami, error, runtime config, ScanCompleted schemas in `packages/shared`; `strict` + `no-explicit-any`.
- [x] Pay-per-use, no idle fixed cost, Budgets per env (Principle X): no VPC/NAT/instances (invariant test), budgets in Observability.
- [x] Naming `truffe-pet-health-<env>-<name>` and mandatory tags (Principle X): `naming.ts` helpers + tag invariant test.
- [x] Accessibility (Principle XIV): shell axe checks in Vitest and Playwright, keyboard navigation, reduced motion, light/dark.
- [x] Prod only by owner dispatch (Principle XI, ADR-0015): `deploy.yml` guard + workflow contract test + trust policy.

Post-design re-check: PASS (no violation, Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/000-platform-foundation/
├── spec.md
├── plan.md                 # this file
├── data-model.md
├── contracts/
│   ├── openapi.yaml
│   ├── runtime-config.schema.json
│   └── events/scan-completed.schema.json
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
package.json                      # workspaces + root scripts (lint, typecheck, test, build, synth, format, format:check)
tsconfig.base.json  eslint.config.mjs  .prettierrc.json  .prettierignore  .editorconfig  .nvmrc
.github/
├── workflows/ci.yml  deploy.yml
└── dependabot.yml
packages/shared/
├── package.json  tsconfig.json  vitest.config.ts
├── scripts/check-i18n.ts
└── src/
    ├── index.ts
    ├── model/keys.ts (+ keys.test.ts)
    ├── errors.ts
    ├── api/health.ts  api/whoami.ts
    ├── config/runtime-config.ts
    ├── events/scan-completed.ts
    └── i18n/{fr,en}/common.json  i18n/index.ts
services/api/
├── package.json  tsconfig.json  vitest.config.ts
└── src/platform/
    ├── handler.ts                # http-router: GET /v1/health, GET /v1/platform/whoami
    ├── health.ts  whoami.ts
    ├── http.ts  errors.ts  logger.ts
    └── middleware/{correlation-id,error-handler,validate,auth-context}.ts
services/av-scanner/
├── package.json  tsconfig.json  vitest.config.ts  Dockerfile  .dockerignore
├── config/{clamd.conf,freshclam.conf}
├── scripts/bundle.ts  test/image-smoke.sh
└── src/
    ├── scan-handler.ts  update-handler.ts  selftest-handler.ts
    ├── clamd-client.ts  definitions.ts  tags.ts  events.ts  metrics.ts
infra/
├── package.json  tsconfig.json  vitest.config.ts  cdk.json
├── bin/app.ts
├── config/{types,schema,shared,dev,prod,index}.ts
├── lib/
│   ├── app-builder.ts  naming.ts  nag-suppressions.ts
│   ├── constructs/{app-function,api-routes,env-scoped-rule,tables,buckets,malware-scan,malware-scan-alarms,av-selftest}.ts
│   └── stacks/{edge-cert,foundation,web,data,messaging,auth,workflows,api,observability}-stack.ts
└── test/
    ├── helpers/synth.ts
    ├── config.test.ts  invariants.test.ts
    └── {foundation-edge,tables,buckets-scan-gate,malware-scan,web,auth,api,messaging,workflows-observability}.test.ts
apps/web/
├── package.json  tsconfig.json  vite.config.ts  vitest.config.ts  index.html  .browserslistrc
├── public/{icons/,robots.txt}
├── scripts/write-runtime-config.ts
└── src/
    ├── main.tsx
    ├── app/{App,Layout,routes,NotFound}.tsx  pages/{Home,AppPlaceholder,AuthCallback}.tsx  admin/AdminPlaceholder.tsx
    ├── config/runtime-config.ts  auth/amplify.ts  i18n/index.ts  components/LanguageSwitcher.tsx
    ├── pwa/register-sw.ts  platform/README.md  styles/
tests/
├── package.json  tsconfig.json  vitest.{smoke,acceptance,contract}.config.ts
├── contract/{openapi-000,workflows}.test.ts
├── smoke/platform.smoke.test.ts
├── acceptance/platform/{api,av-scan-gate}.acceptance.test.ts
├── acceptance/cross-account/{registry.ts,cross-account.test.ts,README.md}
└── e2e/{playwright.config.ts,shell.a11y.spec.ts}
docs/runbooks/platform-foundation.md
docs/quality/000-platform-foundation/        # IAM reconciliation and acceptance reports
```

**Structure Decision**: web monorepo per the skill §4 and architecture §4, with `services/av-scanner` as the container-image package (ADR-0009) and `tests/` promoted to a workspace so its suites have their own dependencies and scripts.

### Configuration (`infra/config`)

`EnvConfig` (validated with a Zod schema in `infra/config/schema.ts`, infra-only):

| Key | dev | prod |
|---|---|---|
| `envName`, `cdkQualifier`, `stackPrefix` | `dev`, `tphdev`, `TruffePetHealth-Dev` | `prod`, `tphprod`, `TruffePetHealth-Prod` |
| `region` | `eu-west-1` | `eu-west-1` |
| `requireDomain` | `false` | `true` (`-c allowNoDomain=true` overrides) |
| `webHost`, `apiHost`, `mailDomain` | `dev.<d>`, `api.dev.<d>`, `dev.<d>` | `app.<d>`, `api.<d>`, `<d>` (undefined without domain) |
| `fallbackFromEmail` | optional (`-c fallbackFromEmail=`) | none |
| `emailAllowList` | `[]` (used from 004) | none |
| `alarmEmail` | optional (`-c alarmEmail=`) | optional |
| `budgetUsd`, `accountBudgetUsd` | 20, none | 60, 80 |
| `removalPolicy`, `pitr`, `deletionProtection`, `autoDeleteObjects` | DESTROY, off, off, on | RETAIN, 35 d, on, off |
| `dynamo` | provisioned per data-model §13 | on-demand, max R 2000 / W 1000 (main), 500/500 (audit) |
| `logRetentionDays` | 30 | 30 |
| `apiThrottle` | 10 / 20 | 50 / 100 |
| `malwareScan` | arm64, 3008, 2048, maxConcurrency 2, `rate(6 hours)`, selftest on | same, maxConcurrency 5, selftest off |
| `hstsPreload` | false | true in domain mode |

`shared.ts`: `project: 'truffe-pet-health'`, `account?`, `region`, `domain?: { name, hostedZoneId }` (undefined until the owner provides it), `dmarcReportAddress?`, `githubOwner: 'sktech-msoukah'`, `repo: 'truffe-pet-health'`. Context overrides: `env`, `account`, `qualifier`, `domainName`, `hostedZoneId`, `allowNoDomain`, `alarmEmail`, `fallbackFromEmail`, `appVersion`, `dockerCache`.

### Stack outputs (consumed by `deploy.yml`)

`ApiUrl` (Api), `UserPoolId`, `UserPoolClientId` (Auth), `WebBucketName`, `DistributionId`, `DistributionDomainName`, `WebUrl` (Web), `DocumentsBucketName`, `MainTableName`, `AuditTableName` (Data), `AvSelftestFunctionName` (Data, dev). The smoke test calls `${ApiUrl}v1/health`.

## Complexity Tracking

No constitution violation. Nothing to justify.

## Orchestrator amendments

- 2026-11-28: **cdk-nag 3.x** (^3.1.0) instead of 2.x. 3.x is the maintained major (3.0.0, June 2026) and works with aws-cdk-lib 2.278. Tasks using cdk-nag must check the `AwsSolutionsChecks` / `NagSuppressions` 3.x API in Context7.
- 2026-11-28: esbuild install script approved (`npm install-scripts approve esbuild`).
- 2026-11-28: the two lint findings in `packages/shared/src/model/keys.ts` (useless escape, optional chain) were fixed in code, with no behaviour change. No per-file ESLint exemption.
- 2026-11-28 (wave 3 handoffs):
  - **i18n**: the catalogues use ICU MessageFormat. The web runtime (T058) must use `i18next-icu` + `intl-messageformat`. Catalogues use the typographic apostrophe `’`.
  - **Config warnings**: `resolveConfig()` returns `config.warnings`. buildApp (T012) must emit them (e.g. `Annotations.of(stack).addWarningV2`).
  - **Errors**: the T045 error middleware must call `toApiError()` from `services/api/src/platform/errors.ts` and log error codes under `errorCode`.
  - **Contract tests**: `ScanCompletedDetailSchema` also rejects a bucket of the other env (CF-1 safety net, accepted). T009 must compare patterns with `new RegExp(jsonPattern).source`.
  - **Middy 7** with Powertools 2.37.
- 2026-11-28 (wave 4 handoffs):
  - **cdk-nag 3.x API** (supersedes the "Aspect"/`NagSuppressions` wording in D19, T012 and T019): register with `Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true, writeSuppressionsToCloudFormation: true }))`. Suppress with `Validations.of(construct).acknowledge({ id: 'AwsSolutions-<rule>[...]', reason })`. An unacknowledged finding fails synth.
  - **Boundary**: imported in the Foundation stack and applied with `PermissionsBoundary.of(app)`. `explicitStackTags: true`, so the tags are applied both to resources and as stack `tags`.
  - **Observability gap (owner: backend-developer, T046)**: `withPlatform()` must also wire Powertools `captureLambdaHandler(tracer)` and `logMetrics(metrics)` (NFR-029, X-Ray active).
  - **react-router v8** (current major) instead of v7. T059 must use the v8 API.
  - **The ClamAV image has never been built** (no Docker on the dev machine). It is first verified by the T069 CI job. Unverified: the base image has apt and root by default, glibc is compatible, and RIC 4.0.2 resolves the `.mjs` handler.
  - **av-scanner coverage** is below 80% until T029-T035 replace the placeholder handlers.
  - **IAM (T070)**: in domain mode `crossRegionReferences` creates the CDK cross-region export custom resources (SSM `/cdk/exports/...` + a Lambda provider) in EdgeCert and Web. Check that the CFN execution policies and boundaries allow them.
- 2026-11-28 (wave 5 handoffs):
  - **Language detection follows FR-033**: a browser with only unsupported languages (e.g. de-DE) gets **en**, and fr only applies when no language is exposed (T058). **Open fix**: `packages/shared` `matchSupportedLang()` still returns fr for unknown languages. It must follow FR-033 (single source of truth), and T057's `detectBootLang()` (ConfigErrorScreen) must also honour the stored `truffe.lang`. Owner: frontend-developer, before the review loop.
  - **`.visually-hidden` CSS class** (the live-region announcements) must be defined by T059.
  - **deploy.yml (T071)**: replace the jq "Read stack outputs" step with `npm run write-config -w apps/web -- --outputs ../../cdk-outputs.json --dist dist` (it fails on missing or conflicting outputs).
  - **Permissions boundary on CDK custom-resource roles (T070, T054)**: the cross-region export writer/reader roles (domain mode) do NOT get `PermissionsBoundary.of(app)`. Candidate fix: the context `@aws-cdk/core:permissionsBoundary = { name: 'truffe-pet-health-<env>-app-permissions-boundary' }` per env. Must be verified with a domain-mode synth (every AWS::IAM::Role has PermissionsBoundary).
  - **Scanner infra (T036/T037)**: env `AV_DEFINITIONS_BUCKET`. The scanner needs `grantRead` (GetObject + ListBucket on `db/`) on the definitions bucket. Metrics `ScanResult{service=av-scanner,status}`, `ScanDurationMs` and `DefinitionsAgeHours{service=av-scanner}` in namespace `Truffe/<env>/AV`.
  - **cdk-nag registry** (`infra/lib/nag-suppressions.ts`) is applied lazily by an Aspect. Several construct paths are guesses (UserPool, GetV1Health, Buckets/**, *Dlq): every stack task must check `nagSuppressionReport(app).missing` and fix the paths. No `.acknowledge(` outside the registry (test-enforced).
  - **AppFunction**: `new AppFunction(scope, id, { config, name, metricsContext, entry, ... })`; use `.fn` for grants. `appImageFunctionDefaults()` for the ClamAV DockerImageFunction.
- 2026-11-29 (wave 6 handoffs):
  - **Cross-stack references**: `cdk.json` sets `@aws-cdk/core:defaultCrossStackReferences: weak`, so references render as `Fn::GetStackOutput` (including cross-region EdgeCert us-east-1 → Web eu-west-1) and no CrossRegionExport writer/reader is created. The test helper `synthContext` now loads the same flag. **T070**: the CFN execution role probably needs `cloudformation:DescribeStacks` on `TruffePetHealth-<Env>-*` in both regions. The SSM `/cdk/exports/*` permissions aren't needed. **Unverified until the first deploy**: that `Fn::GetStackOutput` works cross-region in this account.
  - **Boundary on late-created roles**: `applyBoundaryToLateRoles()` in app-builder.ts, plus a test that every `AWS::IAM::Role` in every stack and mode has a PermissionsBoundary (including the dev `Custom::S3AutoDeleteObjects` providers).
  - **cdk-nag registry**: the 4 cross-region provider entries are now permanently "missing" (weak refs). T070/T019-owner: remove them or document why they stay.
  - **Scanner event gap (spec issue for 007)**: if `PutEvents(ScanCompleted)` fails after the tag is written, a retry skips the object (it is already tagged), so the event is lost (logged at ERROR). Consumers (007 import pipeline) must not rely only on the event: e.g. also poll `scan-status`, or a reconciliation path. Decide in 007's spec.
  - **Scanner role (T036)**: GetObject/GetObjectVersion/GetObjectTagging/GetObjectVersionTagging/PutObjectTagging/PutObjectVersionTagging on documents; `reportBatchItemFailures: true`. Item failures don't raise Lambda `Errors`, so the T037 alarms must use DLQ depth and oldest age. The updater adds the `DefinitionsUpdateErrors` metric and env `FRESHCLAM_TIMEOUT_MS` (optional, default 240000) and needs DeleteObject on `db/*`.
  - **Self-test role (T038)**: env APP_ENV=dev, DOCUMENTS_BUCKET, AV_DEFINITIONS_BUCKET. It needs GetObject on `manifest.json` + ListBucket on the av-definitions bucket (so data-model §2.3 "reader: scanner role only" must add the self-test role), and optionally ListBucketVersions on `uploads/selftest/*`. No tagging grant.
  - **Messaging**: `DMARC_POLICY` is a constant in messaging-stack.ts (quarantine/quarantine). Move it to infra/config if a per-env value is needed. **Auth (T049)**: `MessagingStack.sender` gives `{ fromEmail, fromName, verifiedDomain, identityName }` for `UserPoolEmail.withSES`. Risk: Cognito may reject an identity that isn't verified yet on the first domain-mode deploy (DKIM verification is async); check at the first deploy.
  - **Lifecycle**: Standard-IA after 30 days applies to all of `vault/` (prefix filters can't match suffixes).
- 2026-11-29 (wave 7 handoffs):
  - **Invariants** (`infra/test/invariants.test.ts`) are the single source of the cross-cutting rules (the boundary on every role, tags, regions, no VPC/EC2, log retention, names, IAM, EnvScopedRule, other-env leak, S3, secrets, the dev capacity, cdk-nag). **Open finding** `it.fails('[NFR-017] every Lambda is arm64')`: CDK's own Lambdas (BucketNotificationsHandler, S3AutoDeleteObjects, the cross-region providers in strong mode) default to x86_64. Fix with an Aspect that sets `Architectures: ['arm64']` on every `AWS::Lambda::Function` without one, then remove `.fails`. Owner: aws-infrastructure-engineer (next wave).
  - **The AV self-test** is implemented inside `infra/lib/constructs/malware-scan.ts` (class `AvSelftest`) by T036, so T038 must verify or mark it, not re-implement it.
  - **The trigger re-runs on `-c appVersion`**: CI must pass `-c appVersion=$GITHUB_SHA` (T071). The trigger provider role's policy is overridden with a literal ARN, which depends on aws-cdk-lib internals; a test guards it.
  - **Cognito**: email is a required standard attribute (immutable). No UserPoolDomain/CognitoDomain output (custom UI + SRP per ADR-0010), so deploy.yml's `VITE_COGNITO_DOMAIN` must be dropped (T071). cdk-nag 3 uses COG8 (not COG3) for the Plus-tier finding.
  - **Workflows**: a native `AWS::Logs::ResourcePolicy` (no CDK custom resource). **Unverified until the first deploy**: the `aws:SourceArn` condition on EventBridge → Logs delivery (if `FailedInvocations` > 0, drop it from `logs:CreateLogStream` first). CloudWatch Logs resource policies are limited to 10 per region per account (dev + prod share one account).
  - **Web bundle**: the main chunk is 567 kB (mostly aws-amplify), above Vite's 500 kB warning. Revisit in the performance review (NFR-001/LCP).
  - **Language detection** now follows FR-033 via the shared `matchSupportedLang`/`resolveVisitorLang` (single source); `.visually-hidden` is defined.
  - **Data-model doc fixes** F1-F4 from the T027 review were applied.
- 2026-11-29 (wave 8 handoffs):
  - **arm64 everywhere**: `infra/lib/aspects/arm64.ts` (a late validation hook, same pattern as `applyBoundaryToLateRoles`) sets arm64 on every `AWS::Lambda::Function` without Architectures, including CDK providers. The NFR-017 invariant is now a normal test.
  - **ApiUrl**: in domain mode it is `https://<apiHost>/` (the CSP connect-src allows only that host). `ApiExecuteUrl` is always the execute-api URL (smoke fallback). The T071 deploy.yml smoke step must use `ApiUrl`, and `ApiExecuteUrl` only as a fallback.
  - **AV alarms**: 6 alarms. `av-definitions-age` uses a 12 h period with TreatMissingData BREACHING (it fires on 12 h without an updater metric as well as on > 48 h), and `av-updater-errors` also counts updater Lambda Errors.
  - **E2E (T063)**: chromium, firefox and mobile-320 all pass with 0 axe violations. **WebKit is unverified** (timeouts on the overloaded dev machine, not violations): SC-008 for WebKit must be confirmed in CI. WebKit keyboard Tab-order tests are skipped by design (Safari doesn't tab links by default).
  - **Orchestration lesson**: agents must run only their own test files. The orchestrator runs the full suite once per wave (parallel full-suite runs saturated the machine: 60+ node processes, 20+ min suites).
  - **T052 (Api tests)** largely overlaps `infra/test/stacks/api-stack.test.ts`: gap analysis only.
- 2026-12-02 (waves 9-10 handoffs):
  - **Observability**: dashboard, `api-5xx-rate` (metric math with a ≥ 20 requests guard), budgets ($20 dev / $60 prod per Environment tag, $80 account-wide in prod only) at 50/80/100% to the alarm topic (+ email if set). 7 alarms per env in total (6 AV + 1 API). **Manual step (runbook, T076)**: activate `Environment` as a user-defined cost-allocation tag in the Billing console, or the per-env budget filters match nothing. **Unverified until the first deploy**: the budgets.amazonaws.com publish to the alarm topic through the weak cross-stack reference.
  - **CI (T069)**: jobs quality / e2e (one per Playwright project, so WebKit SC-008 is verified here) / av-scanner-image (path-filtered, arm64 via QEMU, then `test:image`). No AWS credentials. **Manual step**: branch protection on `main` requiring `quality`, `av-scanner-image` and the 4 `e2e (<project>)` checks.
  - **Acceptance tests** (T053, T079) are opt-in (`RUN_ACCEPTANCE=1`) and need `SMOKE_API_URL`, `SMOKE_WEB_URL`, `AWS_REGION` and `AV_SELFTEST_FUNCTION_NAME` (T082/T083 after the first deploy).
  - **Model policy** (owner, 2026-12-02): Haiku for small tasks, Sonnet for development, Opus only for reasoning (factory CLAUDE.md rule 6).
- 2026-12-02 (wave 11-12 handoffs):
  - **IAM reconciliation (T070)**, report `docs/quality/000-platform-foundation/iam-reconciliation.md`: fixed a deploy-blocking bug. The CloudFront Create* actions have no resource type, so they must be on `"*"` (the tag condition is kept). Every action was checked against the AWS Service Authorization Reference. `cloudformation:DescribeStacks` was added to the CFN execution role for `Fn::GetStackOutput`. The dev deploy role can invoke the AV self-test. SSM `/cdk/exports/*` was removed. The size budget table is in iam/README.md (the boundaries have about 330 characters left). 8 OPEN_RISKS are listed in the report with their symptoms and the statement to relax: T077 must turn them into the AccessDenied runbook section. **Owner action**: re-run `iam/apply-iam.sh` to push the new policy versions (no re-bootstrap).
  - **Cleanup (infra owner)**: remove the 4 `Custom::CrossRegionExport{Writer,Reader}` entries from `infra/lib/nag-suppressions.ts` (they can never match with weak refs).
  - **deploy.yml (T071)**: guard-prod before any credential; oidc-claims prints the decoded claims (token masked); deploy uses `-c qualifier/appVersion/dockerCache=gha`, write-config, s3 sync with no-cache for index/config/sw/manifest, invalidation + wait, dev AV self-test, smoke on ApiUrl (ApiExecuteUrl as a fallback). **Unverified until the first run**: buildx `type=gha` under the CDK CLI, and the arm64 QEMU build of the ClamAV image (the T069 CI job is the first to build it).
  - **README (T078)** corrected: tags never deploy prod (ADR-0015).
- 2026-12-02 (review fix round 2, PFR-019): scans of self-test objects (prefix `uploads/selftest/`, `SELFTEST_PREFIX`) emit `SelftestScanResult{status}` instead of `ScanResult`, which has no alarm and is not on the dashboard, so the dev self-test no longer fires `av-infected-detected` (code review CR-04). Metric names come from `packages/shared/src/events/av-metrics.ts`. Recorded in data-model §2.2.
