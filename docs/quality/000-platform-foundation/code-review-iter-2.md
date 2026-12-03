# Code review: 000-platform-foundation, iteration 2

- Branch: `000-platform-foundation`, scope `git diff 8e24eb2..HEAD` (48 files, commits `c7f991b`, `8901297`)
- Date: 2026-12-02
- Reviewer: code-reviewer (Opus)
- Previous report: `code-review-iter-1.md` (CHANGES_REQUESTED: CR-01 major, CR-02..CR-18)
- Standards: `aws-stack-standards`, plan.md amendments, ADR-0001 to ADR-0017

## Verdict: CHANGES_REQUESTED

| Severity | Count (new or still open) |
|---|---|
| blocker | 0 |
| major | 1 (N-01, the CR-05 fix breaks the ScanCompleted log target) |
| minor | 0 |
| nit | 3 (N-02, N-03, N-04) |

17 of the 18 iteration-1 findings are resolved, CR-01 (major) included. CR-05 is not resolved: its fix swaps a PII problem for a delivery failure (N-01). The PFR-012 log group would stay empty after deploy, and no test or alarm would notice.

## Verification run

| Check | Result |
|---|---|
| `npm run typecheck` (all workspaces) | pass |
| `eslint` on every file touched by the fixes | pass (0 problems) |
| av-scanner `vitest run` scan-handler, clamd-client, update-handler, s3-files, metrics | 110/110 pass |
| shared `vitest run src/events/av-metrics.test.ts` | 4/4 pass |
| tests `vitest run contract/workflows.test.ts` | 61/61 pass |
| infra `vitest run` workflows-stack, buckets, malware-scan-alarms, observability-stack | 83/83 pass |
| `playwright test --project=chromium shell.a11y` (preview served with the production CSP) | 21/21 pass, 0 CSP violations |
| Every `uses:` SHA checked against GitHub (`gh api repos/<r>/git/commits/<sha>`) | all 10 are commit objects, none is an annotated-tag object |
| Every new SHA checked against its commented tag (`gh api repos/<r>/commits/<tag>`) | checkout v7.0.1, setup-node v7.2.0, cache v6.1.0, upload-artifact v7.0.2, github-script v9.0.0, configure-aws-credentials v6.3.2 all match |
| Built bundle `apps/web/dist` scanned for `eval(` / `Function(` / string `setTimeout` | only Zod's `allowsEval` probe and its JIT compile path, both gated by `globalConfig.jitless`. `z.config({jitless:true})` (`Ue({jitless:!0})`) is emitted before the first app schema (`ts(['dev','prod'])` of runtime-config). No other eval path. |

## Status of the iteration-1 findings

| ID | Sev | Status | Evidence |
|---|---|---|---|
| CR-01 | major | **Resolved** | Every `uses:` in `deploy.yml` and `ci.yml` is a 40-char commit SHA with a `# vX.Y.Z` comment, and the SHAs match their tags. Both headers are updated. Contract tests now fail on `@v<n>`, on branch refs and on a missing version comment (`tests/contract/workflows.test.ts:487-524`). |
| CR-02 | minor | **Resolved** | `clamd-client.ts:214-230` races `drain` against `close` with an AbortController. The losing `once` is aborted, and its rejection is handled because `Promise.race` subscribes to both. `scan-handler.ts:179-196` destroys the body in `finally`. Tests: clamd-client "releases the source stream when clamd closes early" and scan-handler "the S3 body is destroyed when clamd fails". |
| CR-03 | minor | **Resolved** | `scan-handler.ts:181-189`: `ContentLength > AV_MAX_OBJECT_BYTES` (25 MiB = clamd `StreamMaxLength 25M`) gives a synthetic `FOUND Heuristics.Limits.ExceededObjectSize`, which `verdictToScanStatus` maps to `error`. The handler tags, publishes and records the result, then returns success, so the message is not retried. Exactly 25 MiB is still scanned (tested). data-model §2.1 has the note. |
| CR-04 | minor | **Resolved** | `metrics.ts:31-50` sends `SelftestScanResult` for keys under the shared `SELFTEST_PREFIX`. The alarm and the dashboard keep `ScanResult`, and the tests assert the self-test metric never reaches either. |
| CR-05 | minor | **Not resolved (regression, see N-01)** | The key and versionId are dropped, but the template does not match the format a CloudWatch Logs target accepts. |
| CR-06 | minor | **Resolved** | `deploy.yml:308-320`: the hashed files are synced without `--delete`. The prune removes `assets/*` and `workbox-*` objects only when they are both absent from `dist/` and older than 7 days. The CLI's JMESPath accepts string ordering, and the `LastModified` and cutoff ISO strings compare correctly. `jq` is on ubuntu-latest, and `.[]?` handles an empty listing. |
| CR-07 | minor | **Resolved** | Immutable pass: `--exclude "*" --include "assets/*" --include "workbox-*.js"`. Second pass: `max-age=3600` for the rest, with the four mutable files excluded. Contract tests cover both. |
| CR-08 | minor | **Resolved** | `deploy.yml:211-213`: prod with missing vars emits `::error::` and `exit 1`, and dev still skips softly. Contract test at `workflows.test.ts:225`. |
| CR-09 | minor | **Resolved** | `update-handler.ts:292-307,389-397`: freshclam is skipped when `manifest.updatedAt` is less than 1 h old **and** every required database is in `db/`. `DefinitionsAgeHours` is still published, and the 6-hour schedule always runs freshclam. Three tests. The optional "rate-limit exit as warning" part was not done, which is acceptable. |
| CR-10 | minor | **Resolved (documented)** | Runbook §16.1 adds a one-time ECR lifecycle policy (keep the last 5) per bootstrap repo, applied with the admin profile. `iam/README.md` has a note and a changelog row. This is one of the fix options iteration 1 allowed. |
| CR-11 | minor | **Resolved** | `buckets.ts`: `uploads-expire` has `NoncurrentVersionExpiration 1`, and a separate `expired-delete-markers` rule exists. The total is 32 days, at most 35 (asserted). Where rules overlap, S3 applies the shorter noncurrent expiry. spec.md NFR-020 row updated. |
| CR-12 | minor | **Resolved** | `packages/shared/src/events/av-metrics.ts` is the single contract, imported by the scanner, the alarms, the dashboard and the tests. `SCANNED_PREFIXES` and `ScanStatus.CLEAN` come from shared. Leftover duplicates are minor (N-04). |
| CR-13 | nit | **Resolved** | `src/s3-files.ts` (`isNotFound`, `safeJson`, `downloadAtomic`, `listPrefix`) has 5 tests and is used by `definitions.ts` and `update-handler.ts`. |
| CR-14 | nit | **Resolved** | `routes.tsx:1-3` and `edge-cert-stack.ts:22-25` now describe `spa-rewrite` and the weak `Fn::GetStackOutput` reference. |
| CR-15 | nit | **Resolved** | The guard uses `github.actor == env.PROD_OWNER`. The `env` context is available in step `env:`. The only literal left is `PROD_OWNER` itself, and a contract test checks it. |
| CR-16 | nit | **Resolved** | All 6 checkouts set `persist-credentials: false` (contract test), and everything is SHA-pinned. |
| CR-17 | nit | **Resolved** | `Dockerfile:30-35`: the apt step is gone. `RUN ! ldd /usr/local/bin/node \| grep -q 'not found' && node --version` fails the build on any missing shared library (`!` negates the whole pipeline, and `ldd` ships in the Debian base). |
| CR-18 | nit | **Resolved** | `scan-handler.ts:152-167`: after a reload, `VERSION` is polled every 500 ms (60 tries at most) until it reports `dbVersionOf(manifest)`, and the manifest version is used when a reload happened. The 30 s worst case fits the 300 s timeout. Two tests. See N-03 for one edge case. |

## New findings

### N-01 [major] The ScanCompleted log target's input transformer is not in the CloudWatch Logs format, so the events are not delivered (CR-05 regression)

- **Where**: `infra/lib/stacks/workflows-stack.ts:62-72` (`LogGroupTarget.bind`, `input: RuleTargetInput.fromObject({ id, time, env, bucket, status, ... })`), and the assertion `infra/test/stacks/workflows-stack.test.ts:83-114`.
- **Problem**: an EventBridge rule whose target is a CloudWatch Logs log group only accepts a transformed input of the form `{"timestamp": <time>, "message": "<string>"}`. The aws-cdk-lib `aws-events-targets` README says: "Unlike other event targets, CloudWatchLogs requires a specific input template format." That is why CDK exposes `LogGroupTargetInput.fromObjectV2({ timestamp, message })`, with `message` required to be a string. The AWS EventBridge input-transformation guide gives the same `timestamp`/`message` template for a log group. The new template is a flat object (`{"id":..,"time":..,"env":..}`), so EventBridge cannot turn it into a log event. Each invocation counts as `FailedInvocations` on the rule, and nothing reaches `/truffe-pet-health/<env>/events/scan-completed`. The rule has no DLQ, and no alarm watches `FailedInvocations`. PFR-012 (the ScanCompleted audit log) would fail silently in both envs. Synth and the unit test pass because nothing validates this format before deploy.
- **Fix**:
  1. Build the target input as `RuleTargetInput.fromObject({ timestamp: EventField.time, message: <string> })`. Make the message a string built from the same fields, as `key=value` pairs, for example `` `ScanCompleted id=${EventField.eventId} env=${EventField.fromPath('$.detail.env')} bucket=${...} status=${...} signature=${...} engine=${...} dbVersion=${...} scannedAt=${...}` ``. Do not nest JSON inside the message: EventBridge does not escape inserted values. Keep `detail.key` and `detail.versionId` out.
  2. Update `workflows-stack.test.ts` to assert that `InputTemplate` parses to an object with exactly the keys `timestamp` and `message`, that `message` is a string, and that the key and versionId paths are still absent.
  3. Optional but recommended: in the dev deploy, after the AV self-test, check that `aws logs filter-log-events --log-group-name /truffe-pet-health/dev/events/scan-completed --start-time <run start>` returns at least one event. This catches the class of bug at runtime. It needs `logs:FilterLogEvents` on that log group in the dev deploy policy (aws-iam-security-engineer).
- **Owner**: aws-infrastructure-engineer (cicd-github-actions-engineer and aws-iam-security-engineer for the optional post-deploy check)

### N-02 [nit] The `aws s3 sync` commands and the runbook `ecr put-lifecycle-policy` command lost their line continuations

- **Where**: `.github/workflows/deploy.yml:308` and `:311`, which are each one physical line with runs of 13 spaces where `\`+newline used to be. `docs/runbooks/platform-foundation.md:589` has the same problem.
- **Problem**: the commands work, but each is a 200+ character line that is hard to review, and the contract test's `.replace(/\\\n/g,' ')` no longer does anything. An editor or tool probably ate the backslashes.
- **Fix**: restore the `\` continuations, one option per line.
- **Owner**: cicd-github-actions-engineer (deploy.yml), technical-writer (runbook)

### N-03 [nit] When the manifest and clamd disagree on the daily version, every reload waits 30 s and the tag names the manifest version

- **Where**: `services/av-scanner/src/scan-handler.ts:157-167`.
- **Problem**: with `ConcurrentDatabaseReload no`, `VERSION` normally returns the new version on the first poll. If `manifest.daily` ever differs from the version clamd loads, for example when the manifest is written from `daily.cvd` but a newer `daily.cld` is present, every reloading scan waits the full 30 s. The handler then still writes `scan-db=<manifest>`. Nothing is logged when the poll runs out.
- **Fix**: when the poll runs out, `logger.warn` with the expected and observed versions, and use the observed `version.dbVersion` (what clamd actually loaded) in the tag rather than the manifest value.
- **Owner**: backend-developer

### N-04 [nit] Two leftovers from the CR-12 consolidation

- **Where**: `infra/lib/constructs/malware-scan.ts:81` still defines `SELFTEST_PREFIX` as `${DOCUMENT_PREFIXES.uploads}selftest/` instead of re-exporting the shared constant. `infra/lib/constructs/app-function.ts:124` builds `Truffe/<env>/<metricsContext>` independently of `avNamespace()`.
- **Problem**: the values are equal today, and `malware-scan.test.ts:210` and `malware-scan-alarms.test.ts:195` would catch a divergence, so the risk is low. It is still not the single source the CR-12 fix describes.
- **Fix**: `export { SELFTEST_PREFIX } from '@truffe-pet-health/shared/events/av-metrics'` in malware-scan.ts. For the namespace, assert in `malware-scan.test.ts` that `POWERTOOLS_METRICS_NAMESPACE === avNamespace(env)` instead of using a literal.
- **Owner**: aws-infrastructure-engineer

## Notes on the other changes reviewed (no finding)

- **e2e CSP**: `tests/e2e/support/preview-csp.ts` builds the policy with the same `contentSecurityPolicy()` that `web-stack.ts` re-exports. `infra/lib/csp.ts` and `naming.ts` import only types, so no CDK code reaches Playwright. The preview drops exactly `upgrade-insecure-requests`, and the header test proves it is the only difference. The `securitypolicyviolation` listener goes in through `addInitScript`, before any page script runs, and the console filter catches Chrome's "Refused to ... Content Security Policy" errors. Vite's `preview.headers` applies to every response. Playwright merges `webServer.env` with `process.env`.
- **Zod jitless**: `main.tsx:3` imports `./platform/zod-csp.ts` first, and ESM evaluation order puts it before `bootstrap.tsx` and the shared schemas. The repo has a single `zod@4.6.7` (hoisted), so the shared package and the web app use the same `globalConfig`. The built bundle confirms the order (see "Verification run"). The route chunks are lazy-loaded later, so they are covered.
- **Smoke**: adding `/admin` to the shell and header smoke checks is correct.
- **Test-ID relabelling** in `infra/test/invariants.test.ts` and the traceability matrix: spec-compliance-reviewer should confirm it. The code is unaffected.

## Findings by owner

| Owner | Findings |
|---|---|
| aws-infrastructure-engineer | N-01 (major), N-04 |
| backend-developer | N-03 |
| cicd-github-actions-engineer | N-02 (deploy.yml); optional N-01 post-deploy log check |
| technical-writer | N-02 (runbook line) |
| aws-iam-security-engineer | only if the optional N-01 post-deploy check is adopted (`logs:FilterLogEvents` on the dev scan-completed log group) |
| frontend-developer, test-writer | none |

## Sources

- aws-cdk-lib `aws-events-targets` README, section "Log an event into a LogGroup" (local `node_modules/aws-cdk-lib/aws-events-targets/README.md`, and `log-group.d.ts`: `LogGroupTargetInput.fromObjectV2`, "This field must be a string")
- [Amazon EventBridge input transformation](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-transform-target-input.html) (CloudWatch log group template example, "EventBridge doesn't escape values extracted by Input Path")
