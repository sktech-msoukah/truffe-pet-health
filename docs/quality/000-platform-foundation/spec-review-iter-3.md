# Spec compliance review: 000-platform-foundation, iteration 3 (last allowed)

- Scope: `git diff 8901297..HEAD` (commits 47f908a and a17f5b1, 16 files). Previous report: `spec-review-iter-2.md` (CHANGES_REQUESTED: 2 majors, 3 minors).
- Reviewer: spec-compliance-reviewer. Date: 2026-12-02. HEAD: a17f5b1.

## Verdict: CHANGES_REQUESTED

There are 0 blockers, 1 major and 0 minors. All 5 iteration-2 items are resolved, and PFR-012 is back to IMPLEMENTED+TESTED. No requirement regressed. `npm test` is still red, this time because of a new failure. The `docker-free.test.ts` timeout is gone, but a race between parallel infra test files that share `services/av-scanner/dist/` made `data-stack.test.ts` fail. That file passes on its own. This is a test-isolation defect, not a product defect. It still breaks the "all checks green" gate, and CI runners are exposed to it too.

## 1. Checks (run once each, in sequence, no AWS credentials, nothing left in the background)

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | PASS (exit 0) |
| Typecheck | `npm run typecheck` | PASS (exit 0) |
| Tests | `npm test` | **FAIL** (exit 1, 3 min 56 s). web 105, api 124, av-scanner 196, shared 175 and tests 105 all pass. infra: 23 of 24 files pass, with 586 passed and 14 skipped. `test/stacks/data-stack.test.ts > Data stack tables` fails in its `beforeAll` with `ENOENT: no such file or directory, scandir '...\services\av-scanner\dist'` (from `aws-cdk-lib` `AssetStaging.calculateSourceHash` → `fingerprint` → `walkDirectory`), so its 14 tests are skipped. `docker-free.test.ts` **passed** in the full run: the 300 s `beforeAll` is enough, and there was no hook timeout. |
| Diagnostic | `npx vitest run test/stacks/data-stack.test.ts` (infra, alone) | PASS (14/14, 11.6 s). This confirms load- or order-dependent behaviour, not a code regression. |
| Synth | `CDK_DOCKER=false npm run synth:all` | PASS (exit 0). Dev, prod (allowNoDomain) and dev domain mode all synthesize. The only output is the expected `truffe:config-warning-*` annotations (dummy account, no alarmEmail, no fallbackFromEmail, prod without a domain). There are no cdk-nag errors. |

### Root cause of the test failure

`infra/test/docker-free.test.ts` synthesizes with bundling enabled. `MalwareScan` (`infra/lib/constructs/malware-scan.ts:301`) then calls `bundleAvScanner()`, which first runs `rmSync(services/av-scanner/dist, { recursive, force })` (`services/av-scanner/scripts/bundle.ts:58`) and then rebuilds the folder. Meanwhile, the other infra files run in parallel (vitest default file parallelism, `infra/vitest.config.ts`). Each of them synthesizes the Data stack, and `DockerImageCode.fromImageAsset(AV_SCANNER_DIR)` fingerprints the whole `services/av-scanner` folder, `dist/` included. When the walk lands inside the window between the delete and the rebuild, it throws ENOENT. In iteration 2 the same race existed but was hidden behind the docker-free hook timeout. It is non-deterministic, so it can hit any Data-stack test file, locally or in CI.

## 2. Iteration-2 items

| # | Iter-2 finding | Status | Evidence |
|---|---|---|---|
| M1 | [PFR-012] [NFR-013] CloudWatch Logs target template | **RESOLVED** | `infra/lib/stacks/workflows-stack.ts:62-75` now builds `{timestamp: EventField.time, message: "<k=v ...>"}`. The synthesized dev and prod `ScanCompletedLogRule` target has `InputTemplate` = `{"timestamp":<time>,"message":"id=<id> env=<detail-env> bucket=<detail-bucket> status=<detail-status> signature=<detail-signature> engine=<detail-engine> dbVersion=<detail-dbVersion> scannedAt=<detail-scannedAt>"}`, and `InputPathsMap` holds no `$.detail.key` or `$.detail.versionId`. This is the shape EventBridge accepts for CloudWatch Logs targets (the same as CDK's `LogGroupTargetInput.fromObjectV2`). There is still no role and no `Input`/`InputPath`. |
| M1 (test) | Assertion on the target format | **RESOLVED** | `infra/test/stacks/workflows-stack.test.ts:101-119` (dev and prod) checks: keys exactly `['message','timestamp']`, `message` is a string, each of the 8 `field=<...>` pairs is present, and no `key`/`versionId` appears in the template or in the path-map keys and values. |
| M2 | [PFR-003] docker-free hook timeout | **RESOLVED as stated** | `infra/test/docker-free.test.ts:64` sets `beforeAll(..., 300_000)`, and the file passed in the full run. The test suite is still red for a different reason, which is the new major below. The 300 s budget fixed the timeout but not the deeper issue: this file mutates a shared folder while other files read it. |
| m1 | [PFR-009] oversized-object signature and schema parse | **RESOLVED** | `services/av-scanner/src/scan-handler.test.ts:550-555` parses the PutEvents `Detail` with `ScanCompletedDetailSchema.parse` and asserts `{status: 'error', signature: 'Heuristics.Limits.ExceededObjectSize'}`. |
| m2 | [PFR-007] [NFR-020] lifecycle text | **RESOLVED** | `specs/000-platform-foundation/spec.md:250` now lists the `uploads/` 1-day noncurrent rule and the expired-delete-marker removal (about 32 days in total, per NFR-020), in line with `documentsLifecycleRules()` and the NFR-020 matrix row. |
| m3 | [PFR-019] `SelftestScanResult` in the docs | **RESOLVED** | `specs/000-platform-foundation/data-model.md:83` (§2.2) and the plan.md change log (line 262) name `SelftestScanResult{status}`, which has no alarm and is not on the dashboard, with `SELFTEST_PREFIX` as the source. plan.md:224 itself was not edited. The change-log entry is enough. |

## 3. Other changes in scope, checked against the requirements

| Requirement | Change | Result |
|---|---|---|
| PFR-009 / PFR-010 (N-03) | After a RELOAD poll that has not converged, `scan-db` now carries the version that clamd really reports, not the manifest's, and a PII-free warning is logged (`services/av-scanner/src/scan-handler.ts:158-173`). | OK. This is more truthful tagging, consistent with PFR-009 ("write the tags ... `scan-db`"). It is tested (`scan-handler.test.ts:642-677`): the exact attempt count, the tag value, the warning payload, and no owner `sub` in the log. |
| PFR-019 | `SELFTEST_PREFIX` now comes from one source (`packages/shared/src/events/av-metrics.ts`), re-exported by `malware-scan.ts`. A new test checks that the AV namespace matches `avNamespace(env)`. | OK. |
| PFR-022 / PFR-023 | `deploy.yml` restores the `\` line continuations in the three web-sync commands, which iteration 2 had collapsed into single lines with embedded spaces. | OK. The commands are now well formed. There is still no `secrets.*` and no long-lived key (OIDC only). |
| PFR-025 | The runbook ECR lifecycle command is split with `\`. | OK (docs only). |
| IAM | No change to `iam/`, and no new action is needed. | OK |
| Contract / data model | `ScanCompleted` schema unchanged. data-model §2.2 updated (see m3). | OK |

## 4. Findings

- [SEV: major] [PFR-003] [process] `npm test` is red because of a test-isolation race. `infra/test/docker-free.test.ts` deletes and rebuilds `services/av-scanner/dist/` (through `bundleAvScanner()`, `rmSync` first) while other infra test files, running in parallel, synthesize the Data stack and fingerprint that same folder. In this run `test/stacks/data-stack.test.ts` failed with `ENOENT ... scandir 'services\av-scanner\dist'` (14 tests skipped), even though it passes alone (14/14). The race is non-deterministic and also affects CI. → Expected: `npm test` must be deterministic. Options:
  - (a) Run `docker-free.test.ts` in its own vitest invocation after the parallel suite, for example infra `"test": "vitest run --exclude test/docker-free.test.ts && vitest run test/docker-free.test.ts"`, or a separate vitest project with `fileParallelism: false` that runs after the others.
  - (b) Point the docker-free synth at a temporary bundle directory and asset context instead of the shared `dist/`.
  - (c) Make `bundleAvScanner` build into a temp folder and swap it in atomically. This narrows the window but does not fully remove it on Windows.

  Option (a) is the smallest fix. Then run the full `npm test` twice in a row and get green both times. → `infra/test/docker-free.test.ts:52-64`, `infra/vitest.config.ts:5-13`, `infra/package.json:10`, `services/av-scanner/scripts/bundle.ts:58` → owner: test-writer.

Non-blocking note, for T083 rather than a finding: for `clean` scans `detail.signature` is absent, so the quoted `signature=<detail-signature>` placeholder renders as an empty value. EventBridge does not reject this, but check during the first dev deploy that the log line is well formed (T083 already covers PFR-012 live delivery).

## 5. Coverage

There are 56 items in scope, unchanged from iteration 2:

- IMPLEMENTED+TESTED: 44 (PFR-012 restored).
- IMPLEMENTED (verified by review): 4.
- PENDING DEPLOY: 8.
- PARTIAL, MISSING or DEVIATES: 0.

Tasks: all `[X]` except T082 and T083, which are blocked on the owner's IAM bootstrap and deploy, as in iterations 1 and 2.

## 6. Documents updated

- `docs/quality/traceability-matrix.md`: PFR-012 is back to **IMPLEMENTED+TESTED**, citing the workflows-stack test and the synthesized template, with live delivery deferred to T083. Section 5 gains an iteration-3 line recording the restoration and the test-isolation red run.

## 7. Escalation

This was the last allowed review iteration. Under the factory rules, CHANGES_REQUESTED here means the review loop is exhausted and the orchestrator must go back to the user. There is one remaining item, which is mechanical and limited to the test harness: no product, contract, IAM or infrastructure code needs to change.
