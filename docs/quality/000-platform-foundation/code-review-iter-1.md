# Code review: 000-platform-foundation, iteration 1

- Branch: `000-platform-foundation` (`git diff main...HEAD`, 268 files)
- Date: 2026-12-02
- Reviewer: code-reviewer (Opus)
- Standards: `aws-stack-standards`, plan.md "Orchestrator amendments" (accepted decisions are not flagged), ADR-0001 to ADR-0017

## Verdict: CHANGES_REQUESTED

| Severity | Count |
|---|---|
| blocker | 0 |
| major | 1 |
| minor | 11 |
| nit | 6 |

The single major finding (CR-01) is a supply-chain issue in the deploy workflow. Everything else is minor or a nit. The code is well structured overall: the scan gate, the KMS env deny, the env-scoped EventBridge rules, the permissions-boundary and arm64 late hooks, the PII-redacting logger and the strict runtime-config schema all hold up under review.

## Verification run

| Check | Result |
|---|---|
| `npm run typecheck` (all workspaces) | pass |
| `npm run lint` (all workspaces) | pass |
| `vitest run src/scan-handler.test.ts src/clamd-client.test.ts` (av-scanner) | 64/64 pass |
| Full suite | not run (orchestrator runs it once per wave) |

## Scope reviewed

`infra/{bin,config,lib}/**`, `services/api/src/**`, `services/av-scanner/{src,scripts,config,Dockerfile,.dockerignore}`, `apps/web/{src,scripts,vite.config.ts,index.html}`, `packages/shared/src/**`, `.github/workflows/*`, `.github/dependabot.yml`, `iam/**` (trust, deploy and boundary policies). Tests were only skimmed: they are focused, with no `.only` and no unexplained skips. The only skips are the opt-in acceptance tests and the documented WebKit Tab case.

## What was checked and found sound

- **Scan gate (PFR-011)**: the read deny on `uploads/*` and `vault/*` uses `StringNotEquals s3:ExistingObjectTag/scan-status`, so a missing tag also denies. The tag-write deny and the deny on PutObject with `s3:RequestObjectTagKeys` both exempt the scanner and doc-processor roles by literal ARN. Versioning means a new version of a clean key starts untagged. PutObjectTagging raises no ObjectCreated event, so there is no scan loop.
- **KMS (PFR-008)**: root delegation plus a Deny on data-key actions for any principal outside `role/<StackPrefix>-*` or `role/truffe-pet-health-<env>-*`. The scanner and self-test grants are limited to `kms:ViaService = s3.<region>`.
- **API**: only `ApiRoutes` creates routes, so a public route has to be listed in PUBLIC_ROUTES. The auth context rejects id tokens (`token_use`) and malformed `sub`. Errors map to the contract model with no stack trace in responses. The request event is never logged and the logger redacts PII keys. Correlation ids are pattern-validated before they are echoed.
- **OIDC**: the trust policies use the immutable `sub`. Prod also checks actor, actor_id and ref (ADR-0015). Workflow permissions default to `{}`, and `guard-prod` runs before any credential is requested.
- **Web**: strict CSP (no inline script or style, verified in `src/`). `/config.json` is excluded from the build and the precache and is validated by a strict Zod schema.

## Findings

### CR-01 [major] Deploy jobs that hold AWS OIDC credentials run actions pinned to mutable tags

- **Where**: `.github/workflows/deploy.yml:92,96` (`test`), `:120,126` (`oidc-claims`, `id-token: write`, `actions/github-script@v9` mints the token), `:197,221,250` (`deploy`, `id-token: write`, `aws-actions/configure-aws-credentials@v6`). The same pattern appears in `ci.yml:30,32,55,73,75,88,105,122,135` (see CR-16).
- **Problem**: the `deploy` and `oidc-claims` jobs can mint an OIDC token for the **prod** role. Inside them, `actions/checkout@v7`, `actions/setup-node@v7`, `actions/github-script@v9` and `aws-actions/configure-aws-credentials@v6` are referenced by a movable tag. `aws-actions` is not GitHub-owned, so the header's own rule ("GitHub-owned and AWS actions are pinned to a major version") is a policy choice that no ADR or plan amendment records. A retagged or compromised release would run with the prod deploy token. That is the tj-actions/changed-files (2025) class of attack, and it is the supply-chain control the brief asks about. The docker and crazy-max actions in the same job are already SHA-pinned, so the job is inconsistent.
- **Fix**: pin every `uses:` in `deploy.yml` to a full 40-character commit SHA with the version in a trailing comment (`uses: aws-actions/configure-aws-credentials@<sha> # v6.x.y`). Dependabot's `github-actions` ecosystem already updates SHA pins together with their comment. Update the header comment of both workflows to say "every action is SHA-pinned", and do the same in `ci.yml` (CR-16). Optionally add a workflow contract test that fails on `uses: .*@v[0-9]`.
- **Owner**: cicd-github-actions-engineer

### CR-02 [minor] The S3 body stream is never released when clamd closes early or times out

- **Where**: `services/av-scanner/src/clamd-client.ts:124-145` (`scan`), `:176-211` (`exchange`), `:214-217` (`write`); `services/av-scanner/src/scan-handler.ts:146-155`.
- **Problem**: when clamd answers before the stream ends (`INSTREAM size limit exceeded. ERROR`) or the idle timeout fires, `exchange` settles from the `close` handler. The `send` coroutine can stay blocked forever in `await once(socket, 'drain')`, because `events.once` only rejects on `error` and a plain `close` never wakes it. The `GetObject` body stream is then never destroyed, so its keep-alive HTTP socket and buffers stay allocated in a warm container. Each retry of the same oversized object (CR-03) leaks another one, and over time this can exhaust the SDK socket pool (default 50).
- **Fix**: in `write`, wait for `drain` or `close`/`error` (for example `await Promise.race([once(socket, 'drain'), once(socket, 'close').then(() => { throw new ClamdError(CLAMD_UNAVAILABLE, 'clamd socket closed') })])`, or an `AbortSignal` that `exchange` aborts on `close`). In `scan-handler.ts`, wrap the scan in `try { ... } finally { object.Body.destroy() }` (a no-op when the stream was fully read). Add a unit test with the fake clamd that closes mid-stream and checks the source stream is destroyed.
- **Owner**: backend-developer

### CR-03 [minor] Objects above `StreamMaxLength` (25 MB) fail in a deterministic loop: three full downloads, DLQ, no tag

- **Where**: `services/av-scanner/config/clamd.conf:32`, `services/av-scanner/src/scan-handler.ts:146-158`.
- **Problem**: the 10 MB product limit will be enforced by the upload flow (003). Until then, and for any path that bypasses it, such as a multipart upload or a copy, an object larger than 25 MB always gets a clamd `ERROR`. The handler throws, the message is redelivered up to `maxReceiveCount` (3) times, each delivery streams the whole object again, and the message ends in the DLQ with the object untagged. That is wasted compute, a DLQ alarm, and a gate that stays closed with no explanation in the tags.
- **Fix**: read `ContentLength` from the `GetObject` response, or a `HeadObject` before the definitions and clamd steps. When it exceeds the configured stream limit (exported as a constant shared with `clamd.conf`), stop without retrying. Either tag `scan-status=error`, which matches `Heuristics.Limits.Exceeded*` → `error` in data-model §2.1 and needs a one-line data-model note from se-architect, or log `errorCode: AV_OBJECT_TOO_LARGE` and return success so the message is not retried. Add a test for each path.
- **Owner**: backend-developer

### CR-04 [minor] The dev self-test fires the `av-infected-detected` alarm (and email) on every dev deploy

- **Where**: `services/av-scanner/src/scan-handler.ts:172` (`recordScan`), `infra/lib/constructs/malware-scan-alarms.ts:185-201`.
- **Problem**: deploy.yml invokes the self-test after every dev deploy. It uploads EICAR under `uploads/selftest/`, and the scanner records `ScanResult{status=infected}`. With threshold ≥ 1 over 5 min, every push to `main` pages the alarm topic. That trains people to ignore the alarm, and the alarm is meant to catch a real infected upload.
- **Fix**: in `scanObject`, do not count objects under the self-test prefix (`uploads/selftest/`, a shared constant) in `ScanResult`. Either emit them under a separate metric (`SelftestScanResult`) or skip the infected count for that prefix, and keep the log line. Add a scan-handler test. No infra change is needed if the metric name stays the same for real uploads.
- **Owner**: backend-developer

### CR-05 [minor] The ScanCompleted log rule writes object keys (which contain the Cognito `sub`) to CloudWatch Logs in clear

- **Where**: `infra/lib/stacks/workflows-stack.ts:112-127`.
- **Problem**: the scanner never logs keys in clear (`keyHash` only, `logger.ts`), because data-model §4 says keys contain the owner's `sub`. The `scan-completed-log` rule, however, delivers the whole event, `detail.key` included, to `/truffe-pet-health/<env>/events/scan-completed`. PFR-012 mandates the rule and the log group but not the payload, so this is an inconsistency in the PII policy (plan D16), not an accepted decision.
- **Fix**: give `LogGroupTarget` an input transformer that keeps `env`, `bucket`, `status`, `signature`, `engine`, `dbVersion`, `scannedAt`, `hasVersionId` and the EventBridge `id`/`time`, and drops `key` and `versionId`. CloudWatch Logs targets accept `{"timestamp": <time>, "message": "<json>"}`. Assert it in `workflows-stack.test.ts`. If the team wants the key for debugging, record that decision in plan.md instead.
- **Owner**: aws-infrastructure-engineer

### CR-06 [minor] `aws s3 sync --delete` removes the previous build's hashed assets at once

- **Where**: `.github/workflows/deploy.yml:305-307`.
- **Problem**: a tab opened before the deploy, or a client whose service worker has not precached yet, still runs the old `index.html`. When it lazy-loads a chunk (the admin route is a separate chunk), the old `assets/*-<hash>.js` is already gone and the route fails with a chunk-load error.
- **Fix**: upload the new build without `--delete`, then prune separately. Either delete only `assets/*` objects absent from the new build and older than N days (`aws s3api list-objects-v2` plus a filter), or skip pruning and add a lifecycle rule on the web bucket. A simple version: run `sync` without `--delete` first, then `sync --delete` on the next deploy (keeping exactly one previous build).
- **Owner**: cicd-github-actions-engineer

### CR-07 [minor] Non-hashed public files are uploaded as `immutable, max-age=31536000`

- **Where**: `.github/workflows/deploy.yml:305-307`.
- **Problem**: the first `sync` applies the immutable cache header to everything except four files, including `icons/*.png` (manifest and apple-touch icons) and any future file in `public/`. A change to an icon would then never reach browsers that cached it.
- **Fix**: apply the immutable header only to `assets/*` and the content-hashed `workbox-*.js`, for example with `--exclude "*" --include "assets/*" --include "workbox-*.js"` for the immutable pass and a second pass with `--cache-control "public,max-age=3600"` for the rest. Extend the workflow contract test accordingly.
- **Owner**: cicd-github-actions-engineer

### CR-08 [minor] A prod run with missing variables finishes green without deploying

- **Where**: `.github/workflows/deploy.yml:201-219`.
- **Problem**: the "Guard (AWS bootstrapped?)" step only emits a `::notice::` and sets `ready=false` when `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION` or `CDK_QUALIFIER` is missing. This is fine for dev before the bootstrap. For a manual prod dispatch, though, the owner sees a successful run and believes prod was deployed.
- **Fix**: when `DEPLOY_ENV == prod` and anything is missing, `exit 1` with `::error::`. Keep the soft skip for dev only.
- **Owner**: cicd-github-actions-engineer

### CR-09 [minor] The updater runs freshclam after every deploy in both envs, which risks ClamAV CDN rate limiting

- **Where**: `infra/lib/constructs/malware-scan.ts:389-399` (the trigger is re-run on every new `appVersion`), `services/av-scanner/src/update-handler.ts:294-307`.
- **Problem**: every push to `main` changes `appVersion`, and every deploy then calls freshclam from a fresh Lambda IP, on top of the 6-hour schedule. With several merges an hour, or dev and prod deploys close together, the ClamAV CDN can answer 429 with a cool-down. freshclam then exits non-zero, `DefinitionsUpdateErrors` counts it, and two such 6-hour windows fire `av-updater-errors`. The cool-down state (`freshclam.dat`) is also lost with the container.
- **Fix**: in `update-handler.ts`, skip the freshclam step when the remote manifest's `updatedAt` is less than 1 h old (still publish `DefinitionsAgeHours`), and log `skipped: recent`. Alternatively, make the trigger property depend on the image asset hash only, not on `appVersion`. Treat freshclam's rate-limit exit code as a warning, not an update error. Add tests.
- **Owner**: backend-developer

### CR-10 [minor] Cost trap: ~1 GB ClamAV images pile up in the CDK assets ECR repository

- **Where**: `infra/lib/constructs/malware-scan.ts:299-304` (`DockerImageCode.fromImageAsset`), `.github/dependabot.yml` (weekly npm and docker bumps).
- **Problem**: the image asset hash covers `dist/`, which bundles AWS SDK v3, Powertools and `packages/shared`. Every weekly Dependabot merge that touches those dependencies, and every base-image digest bump, pushes a new ~1 GB image to `cdk-<qualifier>-container-assets-*`. The bootstrap repository has no lifecycle policy, so storage grows at about $0.10/GB-month per image, per env, indefinitely. Over a year that is a noticeable share of the $20 dev and $60 prod budgets (NFR-031).
- **Fix**: add an ECR lifecycle rule (keep the last 5 images) to both bootstrap repositories, either with a customised bootstrap template (`cdk bootstrap --template`) or with a documented periodic `cdk gc --type=ecr --unstable=gc`. Record the step in the runbook and in `iam/README.md` if it needs `ecr:PutLifecyclePolicy`.
- **Owner**: aws-infrastructure-engineer

### CR-11 [minor] Expired uploads stay in the bucket for about 61 days and leave delete markers behind

- **Where**: `infra/lib/constructs/buckets.ts:79-109`.
- **Problem**: the documents bucket is versioned. `uploads-expire` (31 days) only adds a delete marker, and the data stays as a noncurrent version for another 30 days (`noncurrent-versions-expire`). Expired upload content therefore lives about 61 days, which is hard to reconcile with NFR-020 ("deleted data disappears within 35 days"). No rule removes the expired-object delete markers either, so they accumulate.
- **Fix**: add a `uploads/` rule with `noncurrentVersionExpiration: Duration.days(1)`, or another value consistent with NFR-020 (uploads are a transient staging area), and a rule with `expiredObjectDeleteMarker: true`. Update `BUCKET_LIFECYCLE_DAYS`, the data-model table and the bucket tests.
- **Owner**: aws-infrastructure-engineer

### CR-12 [minor] AV metric names, namespace and service are defined in four places

- **Where**: `services/av-scanner/src/metrics.ts:9-17` (source of truth), `infra/lib/constructs/malware-scan-alarms.ts:36` (`AV_METRICS_SERVICE_NAME`), `infra/lib/stacks/observability-stack.ts:107-117,170-178` (literal `'av-scanner'`, `'ScanResult'`, `'DefinitionsAgeHours'`, the namespace template); also `infra/lib/constructs/malware-scan.ts:71,115` (`SCANNED_PREFIXES`, `CLEAN_STATUS`), which duplicate `packages/shared/src/events/scan-completed.ts:37` and `ScanStatus.CLEAN`.
- **Problem**: renaming a metric in the scanner silently breaks the dashboard and the alarms, and an alarm on a missing metric with `NOT_BREACHING` never fires. No test ties the two sides together.
- **Fix**: move `AV_METRICS_SERVICE`, `AvMetric`, `SCAN_STATUS_DIMENSION` and `avNamespace(env)` to `packages/shared/src/events/av-metrics.ts`. Import them in the scanner, the alarms construct and the Observability stack, and use the shared `SCANNED_PREFIXES` and `ScanStatus.CLEAN` in `malware-scan.ts`.
- **Owner**: aws-infrastructure-engineer (the scanner import change belongs to backend-developer)

### CR-13 [nit] Duplicated S3 file helpers inside av-scanner

- **Where**: `services/av-scanner/src/definitions.ts:74-77,201-223` and `services/av-scanner/src/update-handler.ts:253-264,438-451` (`isNotFound`, `safeJson`, the `.part` download-then-rename, the `db/` list paginator).
- **Fix**: extract one `src/s3-files.ts` (`isNotFound`, `safeJson`, `downloadAtomic`, `listPrefix`) used by both, with its tests.
- **Owner**: backend-developer

### CR-14 [nit] Stale comments about the SPA fallback and cross-region exports

- **Where**: `apps/web/src/app/routes.tsx:2` says CloudFront serves index.html for "403/404 → /index.html", but the viewer-request function `spa-rewrite` does it (with no error-response mapping). `infra/lib/stacks/edge-cert-stack.ts:22-24` describes an "SSM-backed cross-region export", but the references are weak (`Fn::GetStackOutput`, wave-6 amendment).
- **Fix**: update both comments.
- **Owner**: frontend-developer (routes.tsx), aws-infrastructure-engineer (edge-cert-stack.ts)

### CR-15 [nit] `PROD_OWNER` is declared but not used

- **Where**: `.github/workflows/deploy.yml:29` vs `:69-70` (owner login hard-coded in the expressions).
- **Fix**: remove the env var, or compare `github.actor == env.PROD_OWNER` so the owner is defined in one place, and keep the contract test in sync.
- **Owner**: cicd-github-actions-engineer

### CR-16 [nit] ci.yml checkouts keep the token, and GitHub actions are tag-pinned

- **Where**: `.github/workflows/ci.yml:30,73,122` (`actions/checkout@v7` without `persist-credentials: false`), and the tag-pinned `actions/*` across the file.
- **Fix**: add `persist-credentials: false` (no job pushes), and SHA-pin as in CR-01 for consistency.
- **Owner**: cicd-github-actions-engineer

### CR-17 [nit] The runtime image installs `libstdc++6` without a pinned version

- **Where**: `services/av-scanner/Dockerfile:32`.
- **Problem**: `apt-get update && apt-get install libstdc++6` makes the image depend on the Debian mirror state at build time, while both base images are digest-pinned.
- **Fix**: drop the step if the `test:image` job shows `node --version` works without it (the clamav-debian base usually ships libstdc++), or pin the package version (`libstdc++6=<ver>`).
- **Owner**: backend-developer

### CR-18 [nit] `scan-db` may record the previous daily version right after a RELOAD

- **Where**: `services/av-scanner/src/scan-handler.ts:139-143`.
- **Problem**: clamd's `RELOAD` returns `RELOADING` at once and reloads asynchronously, so the `VERSION` sent next can still report the old `daily-<n>`. The tag and the event then name the previous database for that one scan.
- **Fix**: after a reload, poll `VERSION` (bounded, for example 30 s) until it reports `manifest.daily`, or use `dbVersionOf(state.manifest)` when a reload just happened.
- **Owner**: backend-developer

## Findings by owner

| Owner | Findings |
|---|---|
| cicd-github-actions-engineer | CR-01 (major), CR-06, CR-07, CR-08, CR-15, CR-16 |
| backend-developer | CR-02, CR-03, CR-04, CR-09, CR-13, CR-17, CR-18 (plus the scanner import part of CR-12) |
| aws-infrastructure-engineer | CR-05, CR-10, CR-11, CR-12, CR-14 (edge-cert-stack.ts) |
| frontend-developer | CR-14 (routes.tsx) |
| aws-iam-security-engineer | none (a CR-10 bootstrap lifecycle may need an `iam/README.md` note) |
| test-writer | none (each fix above names the test the owner adds) |
| technical-writer | none |

## Accepted decisions deliberately not flagged

- CSP `connect-src https://*.execute-api.<region>.amazonaws.com` in fallback mode (plan D8).
- The execute-api endpoint stays enabled in domain mode (smoke fallback, wave 8).
- Weak cross-stack references and unverified `Fn::GetStackOutput` cross-region (wave 6).
- The scanner event-loss path when `PutEvents` fails after tagging (wave 6, deferred to 007).
- The trigger provider role policy override with a literal ARN (wave 7, test-guarded).
- Prod OIDC actor/ref conditions and the residual `triggering_actor` risk (ADR-0015 amendment).
- DMARC `quarantine` constant in messaging-stack.ts (wave 6).
- `photos/` not scanned (architecture §8.3).
