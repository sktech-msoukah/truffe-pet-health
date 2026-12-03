# Spec compliance review: 000-platform-foundation, iteration 2

- Scope: `git diff 8e24eb2..HEAD` (commits c7f991b and 8901297). Iteration 1 was APPROVED with 4 minor items.
- Reviewer: spec-compliance-reviewer. Date: 2026-12-02. HEAD: 8901297.

## Verdict: CHANGES_REQUESTED

There are 0 blockers, 2 majors and 3 minors. All 4 items from iteration 1 are resolved. One code-review fix (CR-05, the PII-free scan log) breaks the delivery half of PFR-012: on AWS the log group would stay empty. `npm test` is red because of a hook timeout under full-suite load.

## 1. Checks (run once, in sequence, no AWS credentials)

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | PASS (exit 0) |
| Typecheck | `npm run typecheck` | PASS (exit 0) |
| Tests | `npm test` | **FAIL** (exit 1). web 105, api 124, av-scanner 196, shared 175 and tests 105 all pass. infra: 589 passed, 10 skipped, 1 file failed. `infra/test/docker-free.test.ts` beforeAll took about 130 s against `hookTimeout` 120 s, so its 10 tests were skipped. Run alone afterwards, the file passes (10/10, 25 s), so this is load contention, not a regression of PFR-003. |
| Synth | `CDK_DOCKER=false npm run synth:all` | PASS (exit 0). Dev, prod (allowNoDomain) and dev domain mode give only the expected config-warning annotations and no cdk-nag errors. |
| Extra: e2e | `npm run test:e2e -w tests -- --project=chromium` | PASS: 21 passed. CSP violations are watched on every axe route, plus the new NFR-009 header test. |

## 2. Iteration-1 items

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | Invariant test IDs and the matrix | RESOLVED | All 8 titles are fixed (`infra/test/invariants.test.ts`): region → PFR-005; EC2/VPC → NFR-031; log groups → NFR-020/PFR-014/SC-004; arm64 and naming → PFR-014; no Scan → NFR-013/SC-002; no public S3 → PFR-007/NFR-009; DynamoDB 25/25 → NFR-031/PFR-006/SC-005. The matrix cells are refreshed. |
| 2 | Smoke `/admin` | RESOLVED | `tests/smoke/platform.smoke.test.ts:43,64` covers `/admin` for shell 200 and for the security headers. |
| 3 | e2e under the production CSP | RESOLVED | The CSP moved to `infra/lib/csp.ts`, which is the single source for `web-stack.ts` and `tests/e2e/support/preview-csp.ts`. The preview serves the production CSP minus `upgrade-insecure-requests` only. The test `NFR-009 the e2e server sends the strict CSP...` asserts that the served header equals the preview CSP, that the preview CSP is the production CSP minus exactly that one directive, that production keeps it, and that there is no `unsafe-*`. Every axe route fails on any `securitypolicyviolation` or console CSP error. The Zod `jitless` import (`apps/web/src/platform/zod-csp.ts`, first import of `main.tsx`) removes the `new Function` probe without adding `unsafe-eval`. Verified green on chromium. |
| 4 | tasks.md paths and artifacts | RESOLVED | T023 to T068 now carry `Artifacts:` pointers and every artifact path exists. T018/T040 keep the old path in the task text, but their artifact pointer names the real files. Only T082/T083 are open, and both are blocked on the owner bootstrap, as in iteration 1. |

## 3. Code-review fixes against requirements and contracts

| Requirement | Change | Result |
|---|---|---|
| NFR-020 | `uploads/` noncurrent 1 d + `expired-delete-markers` rule (`infra/lib/constructs/buckets.ts`). Spec NFR-020 row updated. | OK. Stricter than before and tested (`buckets.test.ts`). Minor drift: the PFR-007 text still says only "noncurrent versions 30 days" (finding m2). |
| PFR-009 / PFR-012 / ScanCompleted | Objects > 25 MiB (`AV_MAX_OBJECT_BYTES`) are not scanned. They get the verdict `FOUND Heuristics.Limits.ExceededObjectSize` → `verdictToScanStatus` → `error`, a tag, and a publish. | OK. `ScanCompletedDetailSchema` and `scan-completed.schema.json` accept status `error` with a signature ≤ 256 chars; only `clean` forbids a signature. `publishScanCompleted` validates before PutEvents. data-model §2.1 is updated. The test does not assert the signature (finding m1). |
| PFR-019 | Alarms and dashboard use the shared `AvMetric`/`avNamespace`. The self-test emits `SelftestScanResult` with no alarm. | OK. PFR-019 requires `ScanResult=infected ≥ 1` (informational) and "AV scans by result" on the dashboard. Both still use `ScanResult`, and the self-test was never meant to raise them. No contradiction. Minor doc drift: plan.md:224 does not list `SelftestScanResult` (finding m3). |
| PFR-022 / PFR-023 | Every `uses:` is pinned to a 40-char SHA with a version comment, and `persist-credentials: false` is set on every checkout. Prod with missing vars now exits 1, dev still skips. `PROD_OWNER` is defined once. The web sync is split (immutable hashed files, 7-day pruning). | OK. Verified with grep (no unpinned `uses:`) and covered by `tests/contract/workflows.test.ts`. OIDC only, no `secrets.*`. |
| NFR-013 / PFR-012 | Input transformer on the scan-completed-log target drops `detail.key` and `detail.versionId`. | **BROKEN DELIVERY** (finding M1). The PII intent is right, but the template shape is one that EventBridge rejects for CloudWatch Logs targets. |
| IAM | `iam/README.md` adds a changelog row for the one-time ECR lifecycle policy (admin profile, no JSON change). The deploy `s3api list-objects-v2` and `s3 rm` need ListBucket and DeleteObject, which the deploy policy already grants. | OK |

## 4. Findings

- [SEV: major] [PFR-012] [NFR-013] The `LogGroupTarget` of `truffe-pet-health-<env>-scan-completed-log` now sends an input transformer with the template `{id, time, env, bucket, status, signature, engine, dbVersion, scannedAt}`. For CloudWatch Logs targets, EventBridge accepts only an input template of the form `{"timestamp": <...>, "message": <...>}`. `aws-cdk-lib`'s own `CloudWatchLogGroup` target enforces this ("CloudWatchLogGroup targets only support input templates in the format {timestamp: <timestamp>, message: <message>}"), and the custom target here bypasses that validation. On AWS, the rule's deliveries would fail (FailedInvocations) or the target would be rejected, so PFR-012's "rule ... to the log group" would no longer hold. The offline test asserts only that `key`/`versionId` are absent, so it cannot catch this. → Expected: an `InputTemplate` of exactly `{"timestamp": <time>, "message": "<string>"}`, where `message` is a string built from the non-PII fields only (for example `env=<env> bucket=<bucket> status=<status> signature=<signature> engine=<engine> db=<dbVersion> scannedAt=<scannedAt> id=<id>`), or the CDK `LogGroupTargetInput.fromObjectV2({ timestamp, message })` shape. The test should assert that the template keys are exactly `timestamp` and `message`, that `message` is a string, and that neither `key` nor `versionId` appears. → `infra/lib/stacks/workflows-stack.ts:62`, `infra/test/stacks/workflows-stack.test.ts:93` → owner: aws-infrastructure-engineer (code), test-writer (assertion).
- [SEV: major] [PFR-003] [process] `npm test` is red: in the full infra run, the `docker-free.test.ts` beforeAll (two full synths with esbuild bundling) took about 130 s against the 120 s `hookTimeout`. It passes alone in 25 s. The cause is contention with the other 23 parallel infra files, and CI runners carry the same risk. → Expected: a deterministic green run, for example an explicit `beforeAll(..., 300_000)`, or run this file in a non-parallel vitest project/pool (`fileParallelism: false` for it, or `poolMatchGlobs`). → `infra/test/docker-free.test.ts:58`, `infra/vitest.config.ts:11` → owner: test-writer.
- [SEV: minor] [PFR-009] The CR-03 test checks `status: 'error'` but not that the published detail carries `signature: 'Heuristics.Limits.ExceededObjectSize'`, and does not check that the detail parses against `ScanCompletedDetailSchema`. data-model §2.1 states both. → Expected: `toMatchObject({ status: 'error', signature: 'Heuristics.Limits.ExceededObjectSize' })` and a `ScanCompletedDetailSchema.parse` of the detail. → `services/av-scanner/src/scan-handler.test.ts:549` → owner: test-writer.
- [SEV: minor] [PFR-007] [NFR-020] The PFR-007 text lists "noncurrent versions 30 days" with no `uploads/` 1-day noncurrent rule and no delete-marker cleanup rule. The NFR-020 row and the code were updated, but PFR-007 was not. → Expected: align the PFR-007 lifecycle list (and architecture §8.3 if it lists the rules) with `documentsLifecycleRules()`. → `specs/000-platform-foundation/spec.md:250` → owner: se-architect.
- [SEV: minor] [PFR-019] plan.md lists the AV metrics as `ScanResult`, `ScanDurationMs` and `DefinitionsAgeHours`, but not the new `SelftestScanResult` or the fact that self-test objects are excluded from `ScanResult`. → Expected: one line in plan.md (Scanner infra) and data-model §2.2 (self-test) naming `SelftestScanResult` (no alarm). → `specs/000-platform-foundation/plan.md:224` → owner: se-architect.

## 5. Coverage

56 items in scope (unchanged). IMPLEMENTED+TESTED: 43 (PFR-012 moves to PARTIAL until M1 is fixed). IMPLEMENTED (verified by review): 4. PENDING DEPLOY: 8. PARTIAL: 1 (PFR-012). MISSING/DEVIATES: 0.

## 6. Documents updated

- `docs/quality/traceability-matrix.md`: NFR-020 description and lifecycle test title refreshed (uploads noncurrent 1 d, delete-marker cleanup). PFR-012 set to PARTIAL with a note pointing to `workflows-stack.ts:62`.
- `specs/000-platform-foundation/checklists/requirements.md`: unchanged (CHK024 covers the contract and `EnvScopedRule`, which still hold).
