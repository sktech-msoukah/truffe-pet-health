# Code review 2: 003 pet profiles and weight log (round-1 fixes)

- **Scope**: `git diff 3c10a33..432a06e` on branch `003-pet-profiles-weight` (fix commit 432a06e). New contract, e2e and acceptance files were skimmed only.
- **Inputs**: `code-review-1.md` (CR-01 to CR-13), `asvs-l2.md` (L-1 to L-3), `spec-compliance-1.md` (m-1, m-2).
- **Gates** (run by the orchestrator, not re-run here): format, lint and typecheck clean. Tests: shared 354, api 1074 + 2 skipped, web 465, contract 267, infra 715. Synth dev/prod clean. Web build ok.

## Verdict: CHANGES_REQUESTED

One fix (L-1/CR-06, pinning the scanned `VersionId`) adds a production regression the mocked tests cannot catch. The doc-processor role is not allowed `s3:GetObjectVersion`, so every clean photo would fail on its first read in a deployed environment (CR2-01, High). The CR-12 integrity check is also fragile enough to break CI synth at random (CR2-02, Medium). All other round-1 findings are fixed correctly. CR-09 is only partly fixed.

| Severity | Count | IDs |
|---|---|---|
| High | 1 | CR2-01 |
| Medium | 1 | CR2-02 |
| Low | 3 | CR2-03, CR2-04, CR2-05 |
| Info | 3 | CR2-06, CR2-07, CR2-08 |

## Round-1 findings: fix status

| ID | Status | Evidence |
|---|---|---|
| CR-01 (High, CL-20) | **Fixed** | `platform/middleware/error-handler.ts:20-42`: `sanitizeError` builds a new `Error`, drops `Item`, `Attributes`, `Items` and `Key`, reduces `CancellationReasons[]` to `{ Code }`, and recurses into `cause` up to depth 5. Non-Error causes become `'non-error object'`. This matters because Powertools `LogFormatter.formatError` logs every enumerable own property (checked in `node_modules/@aws-lambda-powertools/logger/lib/esm/formatter/LogFormatter.js:37-52`). The smithy `$response` is non-enumerable (`@smithy/core` `defineProperty(..., enumerable: false)`), so the raw body is not copied. Test `error-handler.test.ts:60-78` covers a wrapped cancellation with a nested `ConditionalCheckFailedException`. **No other raw error logging**: grep of `services/api/src` shows that every `logger.*` call with an error passes `errorName(...)` or `.name` only. Non-HTTP Lambdas (doc-processor, pet-purge-worker) rethrow, and the Node runtime logs only `errorType`, `errorMessage` and `trace` |
| L-3 | **Fixed** | `platform/logger.ts:63-74` adds `confirmname`, `petname`, `identificationnumber`, `passportnumber`, `passportid`, `notes`, `note`, `breed`, `colour`, `color`. Test `logger.test.ts:139-159`. Bare `name` stays readable on purpose (it is the error name), and item images are stripped upstream |
| CR-02 (Medium) | **Fixed** | `pets/photo-routes.ts:215-218`: the crop route uses `PHOTO_UPLOAD_RATE_LIMITS` (20/h per account, 60/h per IP). The contract already lists 429 on crop. See CR2-07 (shared budget) |
| CR-03 | **Fixed, untested branch** | `doc-processor/photo.ts:233-263` records `previousPhotoId/Rev` on the `processing` upload before the switch. The retry is idempotent because the early return at `:244` fires when META already shows this photo. Recovery deletion is at `:385-396`. Races checked: a newer upload in between causes a rollback, never a deletion of the newer folder. A crop of the old photo in between only orphans one rev, which the purge removes later. No unit test covers the recovery branch (CR2-04) |
| CR-04 | **Fixed** | `doc-processor/image.ts:79-126`: bounded ISO-BMFF walk `meta → iprp → ipco → ispe`. Every header is bounds-checked, 64-bit sizes are compared as BigInt, `size 0` runs to the end, and the walker never throws. The post-decode check is still in place |
| CR-05 | **Fixed** | `pets/weights.ts:320-366`: `transact()` with `Update WEIGHT#` (version) and `ConditionCheck META` (`ownerId` and `status = active`). Reason mapping: weight failure → `weightConflict` (404 when there is no item), META failure → 404 for another owner or `deleting`, otherwise 409 `RESOURCE_READ_ONLY`. A retryable cancellation becomes 503 through `transact`. The response comes from a consistent `GetItem` at `:369-377`, see CR2-05 |
| CR-06 / L-1 | **Fixed in code, regression in IAM** | `handler.ts:54` passes `detail.versionId`. `photo.ts` reads (`:354`) and deletes (staging on every outcome) with `VersionId`, and a missing version logs `PhotoStagingVersionMissing`. **The doc-processor role lacks `s3:GetObjectVersion`** (CR2-01) |
| CR-07 | **Fixed** | `common.ts:69-71` `retryBackoff` (jittered, test-hookable). Used in `status.ts:100-104`, `deletion.ts:123-126` and `pet-purge-worker.ts:141-145`. Exhaustion gives `ServiceUnavailableError` in `status.ts` and `deletion.ts`. The worker rethrows, and Step Functions retries |
| m-1 | **Fixed, bounded** | `deletion.ts:82` condition is `#status = :from` (the status that was read). On `ConditionalCheckFailed` it throws 404 for another owner or `deleting`, otherwise re-reads. The loop is capped at `MAX_ATTEMPTS = 3`, and the last attempt throws 503 (`:131`). Because the `activePets` decrement now depends on the pinned status, a double decrement is impossible. The condition-failure retry has no backoff, which is fine for a re-read |
| m-2 | **Fixed** | `status.ts:119-124` `versionConflict()` returns `details: { current: PetDetail }` (consistent read) on both conflict paths. There is no import cycle (`pets.ts` does not import `status.ts`) |
| CR-08 | **Fixed, with duplicates** | Iteration counter starts at 1 (`pets.ts:303-305`). The `pet-purge-failed` rule (`pets.ts:350-375`) matches `FAILED`, `TIMED_OUT` and `ABORTED` on the exact state machine ARN. Its SQS target is SSE-SQS, so no KMS grant is needed, and CDK adds the `events.amazonaws.com` queue policy. Message: ids only. See CR2-03 (a caught failure produces two messages) |
| CR-09 | **Partly fixed** | The web refetches the list after a `LIMIT_REACHED` (`apps/web/src/api/pets.ts`, `limits-refetch.test.tsx`). The list route still returns the cached `maxActivePets` (`services/api/src/pets/pets.ts:127`, `:406`), and `PetListPage.tsx:79-90` disables "Add a pet" at that cached limit. On that page the user cannot trigger the deny that would cause the refetch. Still open as Low (the round-1 fix stands: fresh read when `active >= cached max`) |
| CR-10 | **Fixed** | Plan D11 (`plan.md:113`) and CL-13 (`spec.md:334`) state "valid 30 min from a quarter-hour rounded signing time, at least 15 min left" |
| CR-11 | **Fixed** | `identification.ts:91-109`: `UnprocessedKeys` are retried with backoff, at most 3 attempts, then best effort |
| CR-12 | **Fixed, fragile** | `install-native-modules.mjs:75-100`: compares the hidden lockfile against the root lockfile. npm writes `node_modules/.package-lock.json` even with `--no-package-lock`, so the check runs. The comparison covers transitive packages, which drift (CR2-02) |
| CR-13 | **Done** | `pets.test.ts` asserts `MaximumEventAgeInSeconds = 21600`, and plan line 53 records the decision |
| L-2 | **Fixed** | `malware-scan.ts:259-278`: two extra Denies scoped by `ArnEquals aws:PrincipalArn = doc-processor-role`. (a) `PutObject` and tag actions on `NotResource photos/*`. (b) The same actions on `photos/*` when `s3:RequestObjectTag/scan-status != clean`. **Legitimate flows checked**: renditions are a single `PutObjectCommand` with `Tagging scan-status=clean` (`photo.ts:74`; no multipart, so no untagged `UploadPart`); staging cleanup uses `DeleteObject`/`DeleteObjectVersion`, which are not in either Deny; `GetObject` on `photos/*` (crop source) is not affected; the scanner's tagging is not affected (another principal); api-pets presigned POST is not affected. Note: `s3:DeleteObjectTagging` on `photos/*` is now always denied to doc-processor (the key is absent, so `StringNotEquals` matches). Nothing uses it. The identity-level `StringEquals clean` suggested in asvs-l2 was not added, but the bucket Deny gives the same guarantee. Test `buckets-scan-gate.test.ts:110-132` |

## Issues

### High

#### CR2-01. doc-processor cannot read the pinned staging version: `s3:GetObjectVersion` missing (FR-056, NFR-012, NFR-013)

- **Where**: `infra/lib/constructs/pets.ts:162-166` grants `s3:GetObject`, `s3:DeleteObject` and `s3:DeleteObjectVersion` on `uploads/*/photos/*`. `services/api/src/doc-processor/photo.ts:354` now calls `GetObject` with `VersionId` (L-1 fix). Plan table `specs/003-pet-profiles-weight/plan.md:45` lists the same grants.
- **Impact**: S3 authorises `GetObject` with a `versionId` as the `s3:GetObjectVersion` action. The documents bucket is versioned, so every `ScanCompleted` carries a `versionId`, and every clean photo would get AccessDenied. That means 2 async retries, then `pets-failed`, then the C-1 alarm, and no photo ever reaches `ready`. Unit, contract and acceptance tests mock S3, so the gates stay green. The permissions boundary (`iam/cdk/app-permissions-boundary-*.json` `S3Env`: `s3:GetObject*`) and the scan gate (which already lists `s3:GetObjectVersion` under `SCAN_GATE_READ_ACTIONS`) both allow it. Only the identity policy is missing it.
- **Fix**: add `s3:GetObjectVersion` to the `uploads/*/photos/*` statement. Add an infra assertion that the doc-processor role holds `s3:GetObjectVersion` on that prefix. Update plan.md:45 and `iam-reconciliation.md`.
- **Owner**: aws-infrastructure-engineer (doc lines: se-architect; reconciliation: aws-iam-security-engineer)

### Medium

#### CR2-02. Integrity check fails synth whenever a transitive dependency of sharp publishes a new version (CR-12 follow-up)

- **Where**: `infra/scripts/install-native-modules.mjs:118-136` (a temp `package.json` with only the pinned specs, `npm install --no-package-lock`) and `:84-97` (every installed package must match name@version in the root lockfile).
- **Impact**: the temp install resolves sharp's ranged dependencies (`@img/colour ^1.1.0`, `detect-libc ^2.1.2`, `semver ^7.8.6`, observed in the local cache `truffe-native-modules-cb2f…`) to the latest registry version, not to the root lockfile version. On a fresh CI runner (empty cache), the first upstream patch release (for example semver 7.8.7) makes `integrity mismatch for semver@7.8.7` fail `cdk synth` in `ci.yml` and `deploy.yml`, with no change in the repository. The check fails closed, which is safe, but the pipeline breaks at random.
- **Fix**: pin the whole tree from the root lockfile. For example, write the temp `package.json` with `overrides` (or exact dependencies) for every root-lock entry under `node_modules/sharp`'s dependency closure and the `@img/*-linux-arm64` packages. Better: write a temp `package-lock.json` built from those root entries and run `npm ci --os=linux --cpu=arm64 --libc=glibc --ignore-scripts`. Keep `verifyIntegrity` as the assertion.
- **Owner**: aws-infrastructure-engineer (CI angle: cicd-github-actions-engineer)

### Low

#### CR2-03. A caught pet-purge failure sends two messages to `pets-failed` (CR-08 follow-up)

- **Where**: `infra/lib/constructs/pets.ts:257-274` (Catch or iteration cap → `Notify failure` → `Fail`) and `:350-375` (the rule on `status: FAILED | TIMED_OUT | ABORTED`).
- **Impact**: after `Notify failure`, the `Fail` state ends the execution `FAILED`, so the rule sends a second message with another shape (`{kind, status, executionArn}` instead of `{kind, petId, executionArn}`). The alarm is not affected (it fires either way). Triage sees duplicates, and the comment at `:62` ("the Catch covers task errors only") suggests that this was not intended.
- **Fix**: either accept and document it (runbook T041: "a caught failure gives 2 messages, correlate by executionArn"), or drop `FAILED` from the rule and route uncaught runtime failures through a top-level `Catch` (`States.ALL`) around the units. The first option is cheaper.
- **Owner**: aws-infrastructure-engineer (runbook line: technical-writer)

#### CR2-04. No unit test for the CR-03 crash-recovery deletion

- **Where**: `services/api/src/doc-processor/photo.ts:376` (`recordPreviousPhoto`) and `:385-396` (the `alreadyApplied` branch deletes the recorded folder). `photo.test.ts` has no `previousPhotoId` case.
- **Fix**: add two tests. (1) First attempt: the `UpdateCommand` on the upload item sets `previousPhotoId/Rev` from META before the switch. (2) Retry with META already on this photo (`ConditionalCheckFailed`, `Item.photoId = ref.photoId`): `DeleteObject` calls on `photoFolderKeys(previousPhotoId, previousPhotoRev)` and no new record.
- **Owner**: test-writer (haiku-sized)

#### CR2-05. The weight edit response can be empty or newer than the write

- **Where**: `services/api/src/pets/weights.ts:369-377`. After the transaction, a separate consistent `GetItem` builds the response, and `toWeightEntry(out.Item ?? {})` returns a malformed 200 if the entry was deleted in between. A concurrent edit can also return the newer version.
- **Fix**: if `out.Item` is undefined, throw `NotFoundError`. Optionally build the response from the written values (`expected + 1`, input fields, `now`) and drop the extra read.
- **Owner**: backend-developer

### Still open from round 1

- **CR-09 (Low)**: see the status table. The fix is server-side in `services/api/src/pets/pets.ts:127` / `:406`. Owner: backend-developer.

### Info

- **CR2-06**: `sanitizeError` copies the remaining enumerable properties shallowly (`error-handler.ts:30-37`). A future error type that carries a nested error under another key (for example `AggregateError.errors`, `originalError`) would pass through unsanitised. Today no such error reaches the handler. Consider an allow-list (`name`, `message`, `stack`, `code`, `$metadata`, `$fault`, `CancellationReasons`) instead of a deny-list. Owner: backend-developer, optional.
- **CR2-07**: the crop route shares the `pet-photo-sub` / `pet-photo-ip` budget with uploads (20/h per account). That is reasonable, since a crop re-renders a stored source. Record it in plan D5 or CL-13 so that 429s on crop are expected. Owner: se-architect, optional.
- **CR2-08**: while offline, `PetProfilePage.tsx` can show up to three identical `role="status"` notes at once (`:303`, `:438`, and the delete section). This is not a WCAG failure, but screen readers announce it repeatedly. One page-level note would be enough. Owner: frontend-developer, optional.

## Positive patterns

- The error sanitiser is put at the single 5xx log point and tested with a realistic wrapped cancellation, which closes CL-20 by construction.
- Weight edit, deletion and status now share one retry and backoff helper with 503 on exhaustion.
- The L-2 narrowing uses separate Deny statements scoped by principal, instead of widening the existing exemption, and the test locks the exact SIDs.
- The ISO-BMFF walker is fully bounds-checked and cannot throw on hostile input.

## Routing

| Owner | Items |
|---|---|
| aws-infrastructure-engineer | **CR2-01 (blocking)**, **CR2-02 (blocking for CI stability)**, CR2-03 |
| se-architect | CR2-01 (plan.md:45 grant line), CR2-07 (optional) |
| aws-iam-security-engineer | CR2-01 (iam-reconciliation.md line) |
| backend-developer | CR2-05, CR-09 (still open), CR2-06 (optional) |
| test-writer | CR2-04 |
| frontend-developer | CR2-08 (optional) |

Requirement IDs touched: FR-052, FR-053, FR-054, FR-055, FR-056, FR-057, FR-059, NFR-009, NFR-012, NFR-013, NFR-014, NFR-021, NFR-031, NFR-034, CL-10, CL-13, CL-20.
