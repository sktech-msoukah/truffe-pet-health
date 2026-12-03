# Spec compliance review: 000-platform-foundation, iteration 1

Date: 2026-12-02 · Reviewer: spec-compliance-reviewer · Branch: `000-platform-foundation` (HEAD 27ebb78) · Previous report: none

## Verdict: APPROVED

0 blocker, 0 major, 4 minor findings (to log as follow-up tasks). All four checks are green. Requirements that only AWS can prove are listed under "Pending deploy" (T082/T083). Each one has its code, offline tests and runbook steps in place.

## 1. Checks (run by the reviewer, sequentially, no AWS credentials)

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | PASS (6 workspaces, 0 findings) |
| Typecheck | `npm run typecheck` | PASS (6 workspaces) |
| Tests | `npm test` | PASS: 1273 tests, 0 failed (web 105, api 124, av-scanner 180, shared 171, infra 594, tests 99) |
| Synth | `CDK_DOCKER=false npm run synth:all` | PASS: dev, prod (`allowNoDomain`), dev domain mode. Only the expected config warnings (dummy account, no `alarmEmail`/`fallbackFromEmail`, prod without a domain). No cdk-nag error |

## 2. Requirements coverage

Scope: 11 NFR, PFR-001 to PFR-026, PLT-01 to PLT-10, SC-001 to SC-009 (56 items). No product FR/US is in scope.

| Status | Count | Items |
|---|---|---|
| IMPLEMENTED+TESTED | 44 | NFR-007, 009, 013, 017, 020, 024, 029, 030; PFR-002 to PFR-023, PFR-026; PLT-01, 03, 04, 06, 07, 08, 09; SC-001 to SC-005, SC-008 |
| IMPLEMENTED (verified by review) | 4 | PFR-001 (the gate run in section 1 proves every workspace has lint/typecheck/test), PFR-024 (iam-reconciliation.md + README changelog), PFR-025 and PLT-10 (runbook: all PFR-025 topics present, gaps G1 to G4 fixed and re-checked) |
| PENDING DEPLOY (offline part implemented and tested) | 8 | NFR-005, NFR-012, NFR-031, PLT-02, PLT-05, SC-006, SC-007, SC-009 |
| PARTIAL / MISSING / DEVIATES | 0 | none |

Spot verification against the synthesised templates (not taken from earlier reports):

- **PFR-006 / PLT-06**: the dev tables are PROVISIONED with main 11/8, GSI1 6/5, GSI2 3/3 and audit 2/3, 1/3, 2/3, for a total of exactly 25 RCU / 25 WCU. There is no auto scaling, PITR is off and the DeletionPolicy is Delete. In prod both tables are PAY_PER_REQUEST with max 2000/1000 (main) and 500/500 (audit) on the table and on each GSI, PITR is 35 days, deletion protection is on and the policy is Retain. LSI1/LSI2 ALL, GSI1 ALL, GSI2 KEYS_ONLY (main) / ALL (audit), TTL `expiresAt` and stream NEW_AND_OLD_IMAGES on main only all match `data-model.md` §1.
- **PFR-013 / SC-003**: there is exactly one route without an authorizer (`GET /v1/health`), and whoami uses JWT. The issuer is the user pool and the audience is the web client. Stage throttling is 10/20 with 5/10 on the health route. The access-log format has no `sourceIp` or `userAgent`. CORS allows only the web origin plus localhost in dev, with the allowed and exposed headers that PFR-013 lists. The custom domain uses TLS_1_2.
- **PFR-016**: Essentials tier, email username (case-insensitive), password min 12 with digits, MFA OPTIONAL with TOTP only, verification before an email update, recovery by verified email only, client with no secret, SRP + refresh flows, 60 min / 30 days tokens, revocation on, code + PKCE scopes, and localhost callbacks in dev only. In domain mode it sends through SES DEVELOPER with the env's configuration set.
- **PFR-017**: HSTS 2 years with includeSubDomains (no preload in dev). The CSP has no `unsafe-*` and includes `frame-ancestors 'none'`. Also present: nosniff, DENY, strict-origin-when-cross-origin, and the exact Permissions-Policy. `/config.json` uses a no-store variant. The built `index.html` has no inline script or style.
- **PFR-019 / PLT-07**: `api-5xx-rate` uses the expression `IF(requests >= 20, 100*errors/requests, 0) > 1`. Budgets are dev $20 and prod $60 (tag `user:Environment$<env>`), with the prod-only $80 account budget, each with ACTUAL notifications at 50/80/100%.
- **PFR-009 / PFR-010 / PFR-014**: the scanner is an arm64 image with 3008 MB / 120 s / 2048 MB, and the updater has 2048 MB / 300 s / 2048 MB. api-platform and the self-test are nodejs22.x arm64. The CDK provider Lambdas are also arm64 (the arm64 aspect). The self-test exists only in dev.
- **PFR-023 / PLT-08**: triggers are `push` main + `workflow_dispatch` only. `permissions: {}` at workflow level, and `id-token: write` appears only on oidc-claims and deploy. The role and region come from `vars.*` (no `secrets.*`). `guard-prod` checks the actor, triggering_actor, dispatch and ref before any credential is requested. Deploy concurrency has no cancel-in-progress. `oidc-claims` compares `sub` with `trust-policy-<env>.json`. The prod trust policy pins `sub` (immutable ids), `actor`, `actor_id` and ref, which matches the 2026-12-02 amendment to ADR-0015.

## 3. Acceptance scenarios (Gherkin) → test assertions

| Story | Scenarios | Evidence | Status |
|---|---|---|---|
| PLT-01 | 1-4 | the gate run (section 1); `config.test.ts` "prod without a domain fails naming ADR-0014 and -c allowNoDomain=true", "fails on a CDK_QUALIFIER mismatch"; `app-builder.test.ts` qualifier and bootstrap parameter; invariants on the tphdev qualifier and no lookups | met |
| PLT-02 | 1, 3 | `workflows.test.ts` (variables guard skip, claims printed without the token, `sub` compared with the trust policy, no keys, id-token scoping, concurrency) | met offline |
| PLT-02 | 2 | full dev deploy | pending deploy (T082) |
| PLT-03 | 1-5 | `web-stack.test.ts` (SPA rewrite), `smoke-http.test.ts` headers, `App.test.tsx`/`i18n` persistence of `truffe.lang`, Playwright axe in 3 browsers + 320 px, `ConfigErrorScreen.test.tsx` + `bootstrap.test.tsx` | met locally, live headers/config pending (smoke) |
| PLT-04 | 1-6 | `health.test.ts`, `handler.test.ts`, `auth-context` (token_use must be access), `api-stack.test.ts` CORS/JWT, `error-handler.test.ts` "500 INTERNAL_ERROR without stack", `index.test.ts` correlation id in logs; `api.acceptance.test.ts` 401 and CORS allow/deny (opt-in) | met offline, live pending |
| PLT-05 | 1-6 | `selftest-handler.test.ts` (PASS, FAIL on tag forgery, PENDING_DEFINITIONS), `scan-handler.test.ts` "skips an object that already carries scan-status", "missing definitions: batch item failure, no tag, no event", `buckets-scan-gate.test.ts`, `malware-scan-alarms.test.ts` "definitions age: Maximum > 48 h, missing data BREACHING", updater manifest tests | met offline, runtime pending (T082/T083) |
| PLT-06 | 1-5 | `data-stack.test.ts`, `tables.test.ts`, `buckets.test.ts`, `foundation-stack.test.ts` (one Allow root + one Deny, both PrincipalArn patterns), the invariant against Scan/PartiQL | met |
| PLT-07 | 1-3 | `foundation-stack.test.ts` topic and "no email subscription without alarmEmail", `observability-stack.test.ts` budgets, `config.test.ts` "warns about missing alarmEmail" | met (subscription confirmation is manual after deploy) |
| PLT-08 | 1-3 | `workflows.test.ts` "push deploys main only and never tags", the guard script failing on each check and on a ref outside main/v* | met |
| PLT-09 | 1-3 | `messaging-domain.test.ts`, `edge-cert-stack.test.ts` "imports the zone by attributes ... no lookup", `messaging-stack.test.ts` "writes no record at the apex" | met |
| PLT-10 | 1-2 | runbook sections, §18 AccessDenied procedure (re-checked: G1 to G4 fixed) | met by review |

Edge cases in spec.md: each one has an assertion or a documented runbook step. These include the prod no-domain error, the dummy account warning, the qualifier mismatch, `CDK_DOCKER=false`, no reserved concurrency (maxConcurrency 2/5), no definitions, limits exceeded → error, duplicates skipped, env-scoped rules, the EICAR string assembled at runtime (repository scan test), and the gateway error body.

## 4. Contract conformance

- `contracts/openapi.yaml` ↔ `packages/shared`: `HealthResponseSchema`, `WhoAmIResponseSchema`, `ErrorCode` (12 codes, same order), `ApiErrorSchema` (strict, message ≤ 200, optional details) and `GatewayErrorSchema` match field by field, including `additionalProperties: false`, the const values, the uuid `sub`, the unique group enum and `tokenUse: access`. `tests/contract/openapi-000.test.ts` enforces the match.
- `runtime-config.schema.json` ↔ `RuntimeConfigSchema`: the same required keys, patterns and strictness at both levels.
- `events/scan-completed.schema.json` ↔ `ScanCompletedDetailSchema`: the same fields, patterns and maxLengths, and signature is forbidden on clean. Zod adds the accepted CF-1 bucket/env check (plan amendment, wave 3).
- Handlers: `health.ts`/`whoami.ts` parse their responses with the shared schemas. `auth-context.ts` rejects non-access tokens and malformed `sub` with 401. Routes and methods match the contract (404/405 use the error model). `x-correlation-id` follows the contract pattern. The web client validates `/config.json` with `RuntimeConfigSchema`.

## 5. Data model

`infra/lib/constructs/tables.ts` takes the attribute and index names from `keys.ts`. The keys, indexes, projections, TTL, stream, capacities and protection match `specs/000-platform-foundation/data-model.md` §1 in both envs (section 2). 000 serves no access pattern, and no request path reads a table. No IAM statement allows `dynamodb:Scan` or PartiQL (invariant, all modes). data-model-review.md (T027) is APPROVED.

**CHK062**: `git diff main..HEAD -- packages/shared/src/model/keys.ts` contains Prettier reformatting and the two behaviour-neutral lint fixes recorded in the plan amendments. One changes the regex `[\s.\-]` to `[\s.-]`. The other changes `m === null || m[1] === undefined` to `m?.[1] === undefined`. A whitespace-insensitive compare shows no other difference. No key format or `DATA_REGISTRY` entry was changed. **Pass** (ticked in the checklist).

## 6. Tasks

T001 to T081 are `[X]`, and the files they cite exist (T023 to T068 test files sometimes live under `infra/test/stacks/` or `constructs/`; see m4). T082 and T083 are open, as expected: they are blocked on the owner's AWS bootstrap. No task was skipped silently. The plan-amendment handoffs were checked: the dead cross-region cdk-nag entries are gone, arm64 is applied everywhere, `matchSupportedLang` follows FR-033, `.visually-hidden` exists, and deploy.yml uses `write-config` and drops `VITE_COGNITO_DOMAIN`.

## 7. Standards

- JWT authorizer on every non-public route, with the auth context checked in the handler (token_use, sub, client_id). 000 has no owner-scoped data.
- No secrets: there are no `secrets.*` in the workflows, and `git grep` finds no AKIA key, private key or tracked `.env`/credentials file. An invariant checks that Lambda environment variables hold no secret.
- CI/CD is OIDC only (section 2). ci.yml has `contents: read` and no credentials.
- **CHK064**: `git log main..HEAD -- iam infra`. All IAM changes (commit 5fe575a: CFN execution parts 1 to 4, both boundaries, both deploy policies, 7 changelog rows dated 2026-12-02 in `iam/README.md`) are on the same branch as every infra commit. They come after the last permission-bearing infra commit (94f5671). The only later infra commit (2fe4530) deletes dead cdk-nag entries and adds no permission. **Pass** (ticked in the checklist).
- The mandatory `iam/` files are present: trust and deploy policies per env, CFN execution policies, boundaries, the 5 maintainer files, README and `apply-iam.sh`.

## 8. Findings

- [SEV: minor] [NFR-013, NFR-020, NFR-031, PFR-005, PFR-007, PFR-014, SC-002, SC-004, SC-005] Several invariant test titles carry the wrong requirement IDs, so the traceability matrix misattributes evidence. Examples: "every AWS::Logs::LogGroup keeps 30 days" is tagged NFR-031 instead of NFR-020/PFR-014/SC-004; "no VPC/NAT/EC2" is tagged NFR-020 instead of NFR-031; "DynamoDB ... 25/25" is tagged NFR-020 instead of NFR-031/PFR-006/SC-005; the two arm64/name Lambda tests are tagged NFR-017 instead of PFR-014; "no ... dynamodb:Scan" is tagged PFR-012 instead of NFR-013/SC-002; "no public S3" is tagged PFR-014 instead of PFR-007/NFR-009; "all stacks in eu-west-1" is tagged PFR-003 instead of PFR-005. → Expected: fix the IDs in the titles, then refresh the matrix cells. → `infra/test/invariants.test.ts:201,210,217,225,231,270,351,403` → owner: test-writer. (The matrix now carries a reading note in section 5. No status changes.)
- [SEV: minor] [PLT-03 scenario 1] The smoke suite checks `/` and `/app/dashboard` but not `/admin`, which the scenario names. → Expected: add `/admin` to the `it.each` lists (shell 200 and headers). → `tests/smoke/platform.smoke.test.ts:42,64` → owner: test-writer.
- [SEV: minor] [NFR-009, PFR-020, PLT-03] Nothing proves that the shell runs under the CSP it ships before a deploy. Playwright runs `vite preview` without the CloudFront CSP, and the smoke test only checks that the header is present. A library that needs `eval` or injected styles would only fail in the browser on dev. → Expected: serve the production CSP from the preview server in the e2e harness (built from the same literal as `web-stack.ts`) and fail on any `securitypolicyviolation`. → `tests/e2e/playwright.config.ts:49`, `apps/web/vite.config.ts` → owner: test-writer (with frontend-developer for the preview header).
- [SEV: minor] [process] Some tasks.md test paths do not match the delivered files: T024 `infra/test/foundation.test.ts` is `infra/test/stacks/foundation-stack.test.ts`, T025 `buckets.test.ts` is `constructs/buckets.test.ts`, and T051/T052/T055/T068 point to `auth/api/web/observability.test.ts` while the files are `stacks/*-stack.test.ts`. T023 to T068 have no "Artifacts" pointer. → Expected: add artifact links. → `specs/000-platform-foundation/tasks.md:64-149` → owner: test-writer (or technical-writer).

## 9. Pending deploy (code, tests and runbook steps exist; only AWS can prove them)

- SC-006 (EICAR self-test PASS ≤ 5 min), SC-007 (smoke green on dev), SC-009 (dev cost ≤ USD 3/month after 7 days)
- PLT-02 scenario 2 (full dev deploy through OIDC), PFR-023 runtime (`oidc-claims` `sub` against the trust policy, write-config, sync/invalidation)
- PLT-05 runtime scenarios 1-3, 5, 6 (EICAR tagging and the GetObject deny, clean read, tag forgery deny, first-deploy PENDING_DEFINITIONS, updater + `DefinitionsAgeHours`), PFR-009/010/011 at runtime, NFR-012
- NFR-005 (post-deploy smoke), NFR-031 (measured cost)
- Live parts of PLT-03 scenarios 1-2 (headers and `config.json` on CloudFront) and PLT-04 scenarios 2-4 (401 and CORS on the real API, whoami with a real token, which needs 001)
- PLT-06 KMS/bucket behaviour at runtime, PLT-07 scenario 3 (email subscription confirmation)
- Not AWS but first verified in CI: the ClamAV arm64 image build (`av-scanner-image` job) and WebKit SC-008 in the `e2e (webkit)` job
- Unverified until first use: the prod trust-policy `actor`/`actor_id`/`ref` conditions against a real token (first prod dispatch), and the IAM open risks listed in `iam/README.md` "Still unverifiable without a deploy" (runbook §18)

## 10. Files updated by this review

- `specs/000-platform-foundation/checklists/requirements.md`: CHK062 and CHK064 ticked with evidence (60/67 ticked, the 7 open items are all pending deploy).
- `docs/quality/traceability-matrix.md`: corrected the contradictory "open (fixed)" notes on PFR-025/PLT-10, confirmed PFR-024, recorded the CHK062/CHK064 verification, and added the m1 reading note for the mislabelled invariant titles.
