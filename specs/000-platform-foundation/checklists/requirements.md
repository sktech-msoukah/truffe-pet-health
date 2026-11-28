# Requirements Checklist: 000-platform-foundation

**Purpose**: one checkbox per requirement in scope, used by spec-compliance-reviewer and qa-acceptance-tester. Tick only with evidence (file path, test name, or run link).
**Created**: 2026-11-28
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md) · [tasks.md](../tasks.md)

## NFR baseline (verified parts per the spec table)

- [ ] CHK001 NFR-005: `/v1/health` public and shallow, post-deploy smoke test, API 5xx alarm (T050, T067, T071, T074, T052)
- [ ] CHK002 NFR-007: prod tables PITR 35 days, deletion protection, RETAIN; documents bucket versioned (T021, T022, T023, T025)
- [ ] CHK003 NFR-009: HSTS + strict CSP, TLS 1.2 with a domain, encryption at rest everywhere, `enforceSSL`, JWT by default, Zod at the boundary, Cognito password policy settings (T014, T020, T022, T045, T049, T050, T054 + tests)
- [ ] CHK004 NFR-012: ClamAV scanner, updater, `scan-status` tags, `ScanCompleted`, scan-gate policy, AV alarms, EICAR self-test (T028 to T041, T079)
- [ ] CHK005 NFR-013: runtime config public ids only, boundary on every role, `grant*` only, no Scan, cdk-nag clean, per-env isolation (T004, T012, T026, T057, T061, T070)
- [ ] CHK006 NFR-017: all regional resources in eu-west-1; us-east-1 only the EdgeCert certificate (T012, T064, T026, T066)
- [ ] CHK007 NFR-020: all log groups 30 days, bucket lifecycles, PITR ≤ 35 days (T013, T022, T039, T025, T026)
- [ ] CHK008 NFR-024: browserslist, build target, Playwright Chromium/Firefox/WebKit + 320 px (T056, T063)
- [ ] CHK009 NFR-029: structured logs with correlation id, error-rate alarm, AV alarms, budgets, dashboard (T037, T045, T067, T047, T068)
- [ ] CHK010 NFR-030: SES domain identity with DKIM, MAIL FROM, DMARC record, configuration set in domain mode (T065, T066)
- [ ] CHK011 NFR-031: no VPC/NAT/EC2, dev DynamoDB ≤ 25/25 without auto scaling, budgets 50/80/100% (T021, T026, T067, T023, T068)
- [ ] CHK012 NFR-010 harness only (not claimed as verified): cross-account suite skeleton exists (T075)

## Platform requirements

- [ ] CHK013 PFR-001 monorepo, workspaces, tooling, scripts in every workspace
- [ ] CHK014 PFR-002 one env per synth, stack names, qualifier, boundary, tags
- [ ] CHK015 PFR-003 synth and tests without credentials, lookups or Docker (`CDK_DOCKER=false` in CI)
- [ ] CHK016 PFR-004 domain optional, fallback, prod `requireDomain` error and `allowNoDomain` override
- [ ] CHK017 PFR-005 EdgeCert only in domain mode, us-east-1, certificate only
- [ ] CHK018 PFR-006 tables: keys, LSIs, GSIs, TTL, stream, capacities, protection, outputs/SSM
- [ ] CHK019 PFR-007 buckets: names, privacy, encryption, lifecycle, versioning, CORS, auto-delete dev only
- [ ] CHK020 PFR-008 KMS CMK, alias, rotation, key policy Deny for non-env principals
- [ ] CHK021 PFR-009 scan pipeline: queue/DLQ, notifications, scanner image and sizing, maxConcurrency, skip tagged, no tag without definitions
- [ ] CHK022 PFR-010 updater, manifest, metric, 6-hour schedule, post-deploy trigger
- [ ] CHK023 PFR-011 scan-gate bucket policy (read gate, tag-forgery guard, literal role ARNs)
- [ ] CHK024 PFR-012 `ScanCompleted` contract with `env`; `EnvScopedRule` everywhere; invariant test on all rules (CF-1)
- [ ] CHK025 PFR-013 HTTP API, authorizer by default, public allow-list, throttling, access logs without IP, CORS, domain mode
- [ ] CHK026 PFR-014 Lambda baseline via `AppFunction` (arm64, Node 22, ESM, explicit names and log groups, tracing)
- [ ] CHK027 PFR-015 API platform middleware (correlation id, logging, error model, Zod, auth context)
- [ ] CHK028 PFR-016 Cognito pool skeleton, groups, web client, email per mode
- [ ] CHK029 PFR-017 Web hosting: OAC, HTTPS, SPA rewrite, security headers, domain mode
- [ ] CHK030 PFR-018 SES configuration set, domain identity + DKIM + MAIL FROM + DMARC, fallback identity
- [ ] CHK031 PFR-019 alarm topic, dashboard, 5xx alarm, AV alarms, budgets
- [ ] CHK032 PFR-020 web shell: runtime config, Amplify config, routes, i18n FR/EN, accessibility, PWA skeleton
- [ ] CHK033 PFR-021 shared exports and schemas mirror the contracts
- [ ] CHK034 PFR-022 ci.yml content (format, lint, typecheck, tests, i18n, 3 synths, audit, e2e, scanner image job)
- [ ] CHK035 PFR-023 deploy.yml content (triggers, prod guard, OIDC claims job, variables guard, Docker/QEMU/buildx, config.json, self-test, smoke, concurrency)
- [ ] CHK036 PFR-024 IAM reconciliation report with remaining size budget per policy (CF-3) and changelog
- [ ] CHK037 PFR-025 runbook complete, including the AccessDenied procedure (CF-2)
- [ ] CHK038 PFR-026 tests workspace: smoke, acceptance (opt-in), contract, e2e, cross-account skeleton; root `npm test` credential-free

## Platform stories (acceptance scenarios)

- [ ] CHK039 PLT-01 scenarios 1-4 (local gates, dev synth, prod synth error/override, qualifier mismatch)
- [ ] CHK040 PLT-02 scenarios 1-3 (skip without variables + claims printed, full dev deploy, no keys/permissions/concurrency) (T082 for scenario 2)
- [ ] CHK041 PLT-03 scenarios 1-5 (deep links + config.json, headers, language, axe, config error screen)
- [ ] CHK042 PLT-04 scenarios 1-6 (health, 401, whoami, CORS, JWT on every route, error model)
- [ ] CHK043 PLT-05 scenarios 1-6 (EICAR, clean, tag forgery, skip tagged, no definitions, updater + alarm)
- [ ] CHK044 PLT-06 scenarios 1-5 (dev capacity, prod protection, buckets, KMS, no Scan)
- [ ] CHK045 PLT-07 scenarios 1-3 (topic + budgets dev, prod budgets, email subscription)
- [ ] CHK046 PLT-08 scenarios 1-3 (triggers, actor/triggering-actor guard, ref guard)
- [ ] CHK047 PLT-09 scenarios 1-3 (fallback, domain mode, attributes import / no apex)
- [ ] CHK048 PLT-10 scenarios 1-2 (runbook sections, AccessDenied procedure)

## Success criteria

- [ ] CHK049 SC-001 local gates < 10 min without credentials or Docker
- [ ] CHK050 SC-002 100% roles with boundary, 0 Scan/PartiQL statements
- [ ] CHK051 SC-003 100% non-public routes with JWT, 1 public route
- [ ] CHK052 SC-004 100% log groups 30 days, 0 `Custom::LogRetention`
- [ ] CHK053 SC-005 dev capacity ≤ 25/25, 0 auto-scaling resources
- [ ] CHK054 SC-006 EICAR self-test PASS ≤ 5 min after deploy (dev, post-bootstrap)
- [ ] CHK055 SC-007 smoke suite green on dev (post-bootstrap)
- [ ] CHK056 SC-008 0 axe violations in 3 browsers at 320 and 1280 px
- [ ] CHK057 SC-009 dev cost ≤ USD 3/month (after 7 days of dev)

## Carry-forward items

- [ ] CHK058 CF-1 shared default bus: every rule filters on env (T015, T026, T039, T042)
- [ ] CHK059 CF-2 runbook AccessDenied procedure (T077)
- [ ] CHK060 CF-3 boundary/policy size budget reported (T070)
- [x] CHK061 CF-4 project `CLAUDE.md` deploy line updated (T001, done by the orchestrator)

## Cross-cutting compliance (spec-compliance-reviewer)

- [ ] CHK062 No change to `keys.ts` key formats; `DATA_REGISTRY` unchanged
- [ ] CHK063 Global `data-model.md` updated per this feature's data-model §5 (T017)
- [ ] CHK064 `iam/` JSON and `iam/README.md` changelog updated in the same PR for every new permission
- [ ] CHK065 No secret, AWS key or `.env.local` committed; no literal EICAR string in the repository
- [ ] CHK066 Test names carry their PLT/PFR/NFR IDs
- [ ] CHK067 `docs/quality/traceability-matrix.md` 000 section complete (T081)

## Notes

- Items that need a deployed dev stack (CHK040 scenario 2, CHK054, CHK055, CHK057) stay open until T082/T083 run after the owner's bootstrap; the feature can be merged with them open, per the orchestrator's gate.
