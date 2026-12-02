# Requirements Checklist: 000-platform-foundation

**Purpose**: one checkbox per requirement in scope, used by spec-compliance-reviewer and qa-acceptance-tester. Tick only with evidence (file path, test name, or run link).
**Created**: 2026-11-28
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md) · [tasks.md](../tasks.md)

## NFR baseline (verified parts per the spec table)

- [x] CHK001 NFR-005: `/v1/health` public and shallow, post-deploy smoke test, API 5xx alarm (T050, T067, T071, T074, T052) | tests/smoke/platform.smoke.test.ts; infra/test/stacks/api-stack.test.ts (`GET /v1/health is public...`); 5xx alarm infra/lib/stacks/observability-stack.ts:96. Deployed smoke run pending T082
- [x] CHK002 NFR-007: prod tables PITR 35 days, deletion protection, RETAIN; documents bucket versioned (T021, T022, T023, T025) | infra stack tests (npm test infra 594 passed); not re-read individually by T080
- [x] CHK003 NFR-009: HSTS + strict CSP, TLS 1.2 with a domain, encryption at rest everywhere, `enforceSSL`, JWT by default, Zod at the boundary, Cognito password policy settings (T014, T020, T022, T045, T049, T050, T054 + tests) | api-stack.test.ts `[PFR-013] [NFR-009] has a JWT authorizer...`; invariants `[PFR-014] no public S3: every bucket blocks public access, enforces TLS`; tests/contract/smoke-http.test.ts (headers); all green
- [x] CHK004 NFR-012: ClamAV scanner, updater, `scan-status` tags, `ScanCompleted`, scan-gate policy, AV alarms, EICAR self-test (T028 to T041, T079) | scan alarm construct (6 AV alarms, infra/lib/constructs/malware-scan-alarms.ts) and services/av-scanner 180 tests passed; EICAR self-test needs AWS (T082); ClamAV image never built locally (CI first)
- [x] CHK005 NFR-013: runtime config public ids only, boundary on every role, `grant*` only, no Scan, cdk-nag clean, per-env isolation (T004, T012, T026, T057, T061, T070) | invariants `[NFR-013] [PFR-002] every AWS::IAM::Role ... has the env permissions boundary`, `[PFR-012] no ... dynamodb:Scan, PartiQL ...`, `[PLT-01] [NFR-013] cdk-nag: no unsuppressed error annotation on any stack`; synth:all 0 findings
- [x] CHK006 NFR-017: all regional resources in eu-west-1; us-east-1 only the EdgeCert certificate (T012, T064, T026, T066) | invariants `[PFR-003] [NFR-017] all stacks are in eu-west-1, except EdgeCert (us-east-1)`
- [x] CHK007 NFR-020: all log groups 30 days, bucket lifecycles, PITR ≤ 35 days (T013, T022, T039, T025, T026) | invariants `[NFR-031] every AWS::Logs::LogGroup keeps 30 days and no Custom::LogRetention exists`
- [x] CHK008 NFR-024: browserslist, build target, Playwright Chromium/Firefox/WebKit + 320 px (T056, T063) | e2e: chromium + firefox + mobile-320 60 passed, webkit 15 passed (5 Tab tests skipped by design); tests/e2e/playwright.config.ts
- [x] CHK009 NFR-029: structured logs with correlation id, error-rate alarm, AV alarms, budgets, dashboard (T037, T045, T067, T047, T068) | observability stack tests, 6 AV alarms + 5xx alarm, services/api logging tests (124 passed); dashboard/budgets not individually re-read
- [x] CHK010 NFR-030: SES domain identity with DKIM, MAIL FROM, DMARC record, configuration set in domain mode (T065, T066) | messaging stack domain-mode tests, synth:domain exit 0; DKIM/MAIL FROM verification is deployed-only (runbook 13.4)
- [x] CHK011 NFR-031: no VPC/NAT/EC2, dev DynamoDB ≤ 25/25 without auto scaling, budgets 50/80/100% (T021, T026, T067, T023, T068) | invariants `[NFR-020] no VPC/NAT/EC2 resource ...` and `[NFR-020] DynamoDB: no auto scaling anywhere; dev stays within the 25 RCU / 25 WCU free tier`
- [x] CHK012 NFR-010 harness only (not claimed as verified): cross-account suite skeleton exists (T075) | tests workspace cross-account skeleton present (tests 99 passed); harness only, not claimed verified

## Platform requirements

- [x] CHK013 PFR-001 monorepo, workspaces, tooling, scripts in every workspace | npm ci, lint, typecheck, test exit 0 across the 6 workspaces (acceptance-local.md)
- [x] CHK014 PFR-002 one env per synth, stack names, qualifier, boundary, tags | invariants `[PFR-002] [NFR-013] the 4 mandatory tags ...`, `explicit physical names carry the truffe-pet-health-<env>- prefix`
- [x] CHK015 PFR-003 synth and tests without credentials, lookups or Docker (`CDK_DOCKER=false` in CI) | clean run without credentials, CDK_DOCKER=false, no Docker: npm test + synth:all exit 0; tests/contract/workflows.test.ts `[PFR-022] every cdk synth step sets CDK_DOCKER=false`
- [x] CHK016 PFR-004 domain optional, fallback, prod `requireDomain` error and `allowNoDomain` override | synth:prod (allowNoDomain) exit 0; error/override covered by infra config tests (infra 594 passed)
- [x] CHK017 PFR-005 EdgeCert only in domain mode, us-east-1, certificate only | synth:domain exit 0; invariants EdgeCert in us-east-1 only
- [x] CHK018 PFR-006 tables: keys, LSIs, GSIs, TTL, stream, capacities, protection, outputs/SSM | infra data stack tests + invariants DynamoDB test; deployed outputs pending T082
- [x] CHK019 PFR-007 buckets: names, privacy, encryption, lifecycle, versioning, CORS, auto-delete dev only | invariants `[PFR-014] no public S3 ...`; storage stack tests
- [x] CHK020 PFR-008 KMS CMK, alias, rotation, key policy Deny for non-env principals | KMS/foundation stack tests (infra green); not individually re-read
- [x] CHK021 PFR-009 scan pipeline: queue/DLQ, notifications, scanner image and sizing, maxConcurrency, skip tagged, no tag without definitions | malware-scan construct tests (infra) + services/av-scanner 180 tests; image build pending CI
- [x] CHK022 PFR-010 updater, manifest, metric, 6-hour schedule, post-deploy trigger | updater tests (infra, av-scanner); runtime trigger pending T082
- [x] CHK023 PFR-011 scan-gate bucket policy (read gate, tag-forgery guard, literal role ARNs) | scan-gate policy tests in infra (green); runtime check pending T082
- [x] CHK024 PFR-012 `ScanCompleted` contract with `env`; `EnvScopedRule` everywhere; invariant test on all rules (CF-1) | invariants `[PFR-012] every AWS::Events::Rule is env-scoped on the shared default bus (CF-1, EnvScopedRule)`
- [x] CHK025 PFR-013 HTTP API, authorizer by default, public allow-list, throttling, access logs without IP, CORS, domain mode | api-stack.test.ts `[PFR-013] [NFR-009] GET /v1/health is public, whoami and every other route use the JWT authorizer`; constructs/api-routes.test.ts
- [x] CHK026 PFR-014 Lambda baseline via `AppFunction` (arm64, Node 22, ESM, explicit names and log groups, tracing) | invariants `[NFR-017] every Lambda is arm64`; api-stack.test.ts `[PFR-014] [PLT-04] runs api-platform on Node 22, arm64, traced, 30-day log group, Powertools env`
- [x] CHK027 PFR-015 API platform middleware (correlation id, logging, error model, Zod, auth context) | services/api 124 tests passed (middleware, error model, auth context)
- [x] CHK028 PFR-016 Cognito pool skeleton, groups, web client, email per mode | auth stack tests (infra); synth:domain covers SES email mode
- [x] CHK029 PFR-017 Web hosting: OAC, HTTPS, SPA rewrite, security headers, domain mode | web stack tests (infra) + tests/contract/smoke-http.test.ts headers; deployed header check pending T082
- [x] CHK030 PFR-018 SES configuration set, domain identity + DKIM + MAIL FROM + DMARC, fallback identity | messaging stack tests (fallback and domain modes)
- [x] CHK031 PFR-019 alarm topic, dashboard, 5xx alarm, AV alarms, budgets | observability stack tests (5xx alarm observability-stack.ts:96, 6 AV alarms, budgets)
- [x] CHK032 PFR-020 web shell: runtime config, Amplify config, routes, i18n FR/EN, accessibility, PWA skeleton | apps/web 105 tests + tests/e2e/shell.a11y.spec.ts (`PFR-020 ...` axe, deep link, keyboard, language switch)
- [x] CHK033 PFR-021 shared exports and schemas mirror the contracts | packages/shared 171 tests; tests/contract (tests 99 passed)
- [x] CHK034 PFR-022 ci.yml content (format, lint, typecheck, tests, i18n, 3 synths, audit, e2e, scanner image job) | workflows.test.ts `[PFR-022] runs format, lint, typecheck, coverage tests, i18n check and the npm audit`, `[PFR-022] the av-scanner image job builds arm64 with QEMU and buildx, and never pushes`, `[PFR-022] the e2e job covers the four Playwright projects`
- [x] CHK035 PFR-023 deploy.yml content (triggers, prod guard, OIDC claims job, variables guard, Docker/QEMU/buildx, config.json, self-test, smoke, concurrency) | workflows.test.ts `[PFR-023] triggers are exactly push and workflow_dispatch`, `[PFR-023] sets up QEMU and buildx before cdk deploy`, `[PFR-023] writes config.json, syncs the web build, invalidates CloudFront, in that order`, `[PFR-023] deploy concurrency is per environment and never cancels a running deploy`, `[PFR-023] the AV self-test runs in dev only and smoke tests use ApiUrl and WebUrl`
- [x] CHK036 PFR-024 IAM reconciliation report with remaining size budget per policy (CF-3) and changelog | docs/quality/000-platform-foundation/iam-reconciliation.md exists (T070); not re-read by T080
- [x] CHK037 PFR-025 runbook complete, including the AccessDenied procedure (CF-2) | runbook reviewed (acceptance-local.md): all 16 PFR-025 topics present incl. section 18; 4 consistency gaps G1-G4 listed, none blocks the content requirement
- [x] CHK038 PFR-026 tests workspace: smoke, acceptance (opt-in), contract, e2e, cross-account skeleton; root `npm test` credential-free | tests workspace: smoke, acceptance (opt-in), contract, e2e, cross-account skeleton; root npm test credential-free (tests 99 passed)

## Platform stories (acceptance scenarios)

- [x] CHK039 PLT-01 scenarios 1-4 (local gates, dev synth, prod synth error/override, qualifier mismatch) | scenarios 1-4: gates exit 0 without credentials or Docker; synth, synth:prod, synth:domain exit 0; prod error/override and qualifier mismatch in infra config tests
- [ ] CHK040 PLT-02 scenarios 1-3 (skip without variables + claims printed, full dev deploy, no keys/permissions/concurrency) (T082 for scenario 2) | pending T082/T083 (needs AWS): scenario 2, the full dev deploy. Scenarios 1 and 3 are covered by workflows.test.ts `[PFR-023] a guard step skips every later step until the three variables exist` and `[PLT-02] id-token: write only on oidc-claims and deploy`
- [x] CHK041 PLT-03 scenarios 1-5 (deep links + config.json, headers, language, axe, config error screen) | e2e 60 + 15 passed, 0 axe violations (shell.a11y.spec.ts); headers in tests/contract/smoke-http.test.ts. Deployed config.json/headers pending T082
- [x] CHK042 PLT-04 scenarios 1-6 (health, 401, whoami, CORS, JWT on every route, error model) | api-stack/api-routes tests + services/api 124 tests; live CORS/whoami pending T082/T083
- [ ] CHK043 PLT-05 scenarios 1-6 (EICAR, clean, tag forgery, skip tagged, no definitions, updater + alarm) | pending T082/T083 (needs AWS): runtime EICAR/tag-forgery/updater; unit-level coverage in services/av-scanner 180 + infra tests
- [ ] CHK044 PLT-06 scenarios 1-5 (dev capacity, prod protection, buckets, KMS, no Scan) | partial: dev capacity, prod protection, no Scan proven by infra tests; KMS/bucket runtime pending T082
- [ ] CHK045 PLT-07 scenarios 1-3 (topic + budgets dev, prod budgets, email subscription) | partial: topic and budgets by observability stack tests; subscription confirmation is manual after deploy (runbook 10.2)
- [x] CHK046 PLT-08 scenarios 1-3 (triggers, actor/triggering-actor guard, ref guard) | workflows.test.ts `[PLT-08] push deploys main only and never tags`, `[PLT-08] the script fails on each check and on a ref outside main or v* tags`, `[PLT-08] the three owner/dispatch checks are built from expressions`, `[PLT-08] guard-prod has no permissions and no AWS credential step`, `[PLT-08] test, oidc-claims and deploy all depend on guard-prod`
- [x] CHK047 PLT-09 scenarios 1-3 (fallback, domain mode, attributes import / no apex) | fallback and domain modes: messaging/auth/web stack tests, synth:domain exit 0
- [x] CHK048 PLT-10 scenarios 1-2 (runbook sections, AccessDenied procedure) | runbook review (acceptance-local.md): sections for every PFR-025 topic with qualifiers tphdev/tphprod and eu-west-1/us-east-1; AccessDenied procedure section 18 (18.1 find, 18.2 map, 18.3 relax one Sid, 18.4 apply-iam, 18.5 changelog)

## Success criteria

- [x] CHK049 SC-001 local gates < 10 min without credentials or Docker | npm ci + lint + typecheck + test + synth = 442 s (7 min 22 s) < 600 s, no credentials, no Docker
- [x] CHK050 SC-002 100% roles with boundary, 0 Scan/PartiQL statements | infra/test/invariants.test.ts `[NFR-013] [PFR-002] every AWS::IAM::Role (incl. CDK custom-resource provider roles) has the env permissions boundary` and `[PFR-012] no IAM or resource-policy statement allows dynamodb:Scan, PartiQL, dynamodb:* or Action "*"`; passed
- [x] CHK051 SC-003 100% non-public routes with JWT, 1 public route | api-stack.test.ts `[PFR-013] [NFR-009] GET /v1/health is public, whoami and every other route use the JWT authorizer`, `[PFR-013] [NFR-009] every JWT route references the single authorizer by logical id`; api-routes.test.ts `[PLT-04] [PFR-013] PUBLIC_ROUTES lists only GET /v1/health`, `[PLT-04] [PFR-013] [NFR-009] every route not in PUBLIC_ROUTES gets the authorizer`; passed
- [x] CHK052 SC-004 100% log groups 30 days, 0 `Custom::LogRetention` | infra/test/invariants.test.ts `[NFR-031] every AWS::Logs::LogGroup keeps 30 days and no Custom::LogRetention exists`; passed
- [x] CHK053 SC-005 dev capacity ≤ 25/25, 0 auto-scaling resources | infra/test/invariants.test.ts `[NFR-020] DynamoDB: no auto scaling anywhere; dev stays within the 25 RCU / 25 WCU free tier`; passed
- [ ] CHK054 SC-006 EICAR self-test PASS ≤ 5 min after deploy (dev, post-bootstrap) | pending T082/T083 (needs AWS)
- [ ] CHK055 SC-007 smoke suite green on dev (post-bootstrap) | pending T082/T083 (needs AWS)
- [x] CHK056 SC-008 0 axe violations in 3 browsers at 320 and 1280 px | e2e axe (shell.a11y.spec.ts `PFR-020 NFR-024 SC-008 axe: ...`): chromium + firefox + mobile-320 60 passed, webkit 15 passed, 0 violations (local preview); CI re-checks the 4 projects
- [ ] CHK057 SC-009 dev cost ≤ USD 3/month (after 7 days of dev) | pending T083 (needs AWS and 7 days of dev)

## Carry-forward items

- [x] CHK058 CF-1 shared default bus: every rule filters on env (T015, T026, T039, T042) | infra/test/invariants.test.ts `[PFR-012] every AWS::Events::Rule is env-scoped on the shared default bus (CF-1, EnvScopedRule)`
- [x] CHK059 CF-2 runbook AccessDenied procedure (T077) | runbook section 18 (18.1 to 18.5)
- [x] CHK060 CF-3 boundary/policy size budget reported (T070) | docs/quality/000-platform-foundation/iam-reconciliation.md (T070)
- [x] CHK061 CF-4 project `CLAUDE.md` deploy line updated (T001, done by the orchestrator)

## Cross-cutting compliance (spec-compliance-reviewer)

- [x] CHK062 No change to `keys.ts` key formats; `DATA_REGISTRY` unchanged | spec-compliance-reviewer iter 1: `git diff main..HEAD -- packages/shared/src/model/keys.ts` is Prettier reformatting plus the two lint fixes recorded in plan.md amendments (regex `[s.-]` → `[s.-]`, `m === null || m[1] === undefined` → `m?.[1] === undefined`), both behaviour-neutral; a whitespace-insensitive compare shows no other change; no key builder, format or `DATA_REGISTRY` entry added, removed or altered; keys.test.ts passes
- [x] CHK063 Global `data-model.md` updated per this feature's data-model §5 (T017) | docs/architecture/data-model.md exists, T017 marked done
- [x] CHK064 `iam/` JSON and `iam/README.md` changelog updated in the same PR for every new permission | spec-compliance-reviewer iter 1: `git log main..HEAD -- iam infra`: the IAM changes (commit 5fe575a: CFN parts 1-4, boundaries, deploy policies, 7 changelog rows dated 2026-12-02) are on the same branch as every infra commit and come after the last permission-bearing infra commit (94f5671); the only later infra change (2fe4530) removes dead cdk-nag entries and adds no permission
- [x] CHK065 No secret, AWS key or `.env.local` committed; no literal EICAR string in the repository | grep: no literal EICAR string, no AKIA key pattern, no .env.local in the project (excluding node_modules/cdk.out)
- [x] CHK066 Test names carry their PLT/PFR/NFR IDs | spot check: workflows.test.ts, infra tests and e2e spec names carry PLT/PFR/NFR/SC IDs
- [x] CHK067 `docs/quality/traceability-matrix.md` 000 section complete (T081) | docs/quality/traceability-matrix.md written by T081: 11 NFR rows, 26 PFR rows, 10 PLT rows, 9 SC rows; every cited test name checked against the test files

## Notes

- Items that need a deployed dev stack (CHK040 scenario 2, CHK054, CHK055, CHK057) stay open until T082/T083 run after the owner's bootstrap; the feature can be merged with them open, per the orchestrator's gate.
