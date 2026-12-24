# Code review 3: 003 pet profiles and weight log (round-2 fixes)

- **Scope**: `git diff 432a06e..c39db86` on branch `003-pet-profiles-weight` (fix commit c39db86). This is the last round the review loop allows.
- **Inputs**: `code-review-2.md` (CR2-01 to CR2-08, CR-09 still open).
- **Gates** (run by the orchestrator, not re-run here): format, lint and typecheck clean. Tests: shared 354, api 1078 + 2 skipped, web 465, contract 267, infra 801 (2 files time out under load in the full run and pass alone). Synth dev, prod and domain clean.
- **Extra check run here**: `infra/scripts/install-native-modules.mjs` with an empty temp folder (`TMP` redirected to the scratchpad), so the new `npm ci` path really ran and no cache hit was possible. It printed "added 6 packages", left only `sharp`, `detect-libc`, `@img/colour`, `@img/sharp-linux-arm64` and `@img/sharp-libvips-linux-arm64` installed, and passed both `verify` and `verifyIntegrity`.

## Verdict: APPROVED

Every round-2 finding is fixed correctly, and so is the rest of CR-09. I found no regressions. Three minor items are logged below as follow-ups. None of them blocks the merge.

## Round-2 findings: fix status

| ID | Status | Evidence |
|---|---|---|
| CR2-01 (High) | **Fixed** | `infra/lib/constructs/pets.ts:164` adds `s3:GetObjectVersion` on `uploads/*/photos/*`, and `infra/test/constructs/pets.test.ts:198` asserts it. **Scan gate**: `SCAN_GATE_READ_ACTIONS` (`malware-scan.ts:139`) already lists `s3:GetObjectVersion`. It denies any version whose own `ExistingObjectTag/scan-status` is not `clean`, so a pinned clean version can be read and an unscanned version cannot. The two L-2 Denies (`malware-scan.ts:259-278`) cover only `PutObject` and tag actions, so the read does not hit them. **Boundary**: `S3Env` holds `s3:GetObject*` in both `app-permissions-boundary-{dev,prod}.json`. **KMS**: `Decrypt` via S3 was already granted. Plan line 45 and `iam-reconciliation.md` are updated |
| CR2-02 (Medium) | **Fixed** | `lockSubset` (`install-native-modules.mjs:109-158`) copies the dependency closure of `node_modules/sharp` out of the root lock, keeping each entry's path, version, `resolved` and `integrity`. It resolves dependencies the way Node does, nested first and then the parent levels, so it picks `sharp/node_modules/semver@7.8.6` and not the hoisted dev `semver@6.3.2`. A missing required dependency throws. The root `''` entry and `package.json` carry the same exact versions, and a version check (`:179-182`) guards this, so `npm ci` accepts the pair. The root lock marks every `@img/*` platform package `optional: true`, so `--os/--cpu/--libc` skip the foreign ones. Deleting `dev/devOptional/peer` is safe for this closure: none of those entries has `devOptional`. Every `resolved` points at `registry.npmjs.org`, so a fresh Ubuntu runner needs nothing extra. `verifyIntegrity` still runs on the copied output (`:213-216`). Test: `infra/test/install-native-modules.test.ts`. See FU3-01 (cache key) |
| CR2-03 (Low) | **Fixed, no failure path lost** | Every `Catch` (`States.ALL`, all 12 Lambda tasks) and the 200-iteration cap `Choice` now go straight to the `Fail` state `Pet purge failed`, which ends the execution `FAILED`. The rule `pet-purge-failed` (`pets.ts:342-364`) matches `FAILED`, `TIMED_OUT` and `ABORTED` on the exact state machine ARN. That covers task errors after retries, the cap, the 1 h timeout, aborts, and `States.Runtime` errors, which no Catch can see. Each failure now sends exactly one message, `{kind, status, executionArn}`. The pet id is still there, because the execution name is `petId` or `<petId>-r<n>`. With the `SqsSendMessage` task gone, the state machine role has no `sqs:SendMessage` (test `pets.test.ts:293`). The queue policy for `events.amazonaws.com` is unchanged. The doc-processor DLQ path to `pets-failed` is untouched. See FU3-02 |
| CR2-04 (Low) | **Fixed** | `photo.test.ts:160-182`. The first test replays with `previousPhotoId/Rev` recorded and META already on this photo, then asserts the old folder (`display-3.webp`) and the staging object are deleted. The second asserts that only staging is deleted when nothing was recorded. The test does not separately check the first-attempt `UpdateCommand` that sets `previousPhotoId`. That is acceptable, because the recovery branch was the gap |
| CR2-05 (Low) | **Fixed** | `weights.ts:377-379`: `out.Item === undefined` now throws `NotFoundError` (404), so the API can no longer return a malformed 200. Test `weights.test.ts:363-370` |
| CR-09 (Low, rest) | **Fixed** | `pets.ts:128`: the list route calls `getAppLimits({ fresh: true })`, which also refreshes the 60 s container cache (`app-config.ts:34-46`). Test `pets.test.ts:368-380`. **Cost and latency**: one `GetItem` on `CONFIG#app/CURRENT` with `ConsistentRead: true`, about 1 RCU (the item is under 4 KB) and a few ms per list call, which runs on page load. That is acceptable within the provisioned capacity. See FU3-03 |

## Follow-ups (not blocking)

### FU3-01 (Low). The native-module cache key does not depend on the lock subset

- **Where**: `install-native-modules.mjs:164-168`. The key is `sha256(specs + platform)`, and the cache counts as valid when `verify()` finds the binaries.
- **Impact**: a cache that the round-2 `npm install` filled on a developer machine keeps the same key, so `npm ci` never runs there. A later lockfile bump of a transitive dependency (`detect-libc`, `@img/colour`, `semver`) with an unchanged `sharp` version would also reuse a stale cache. In both cases `verifyIntegrity` fails closed, so synth fails locally until someone deletes `%TEMP%/truffe-native-modules-*`. CI runners start empty, so CI is not affected. The cache on this machine passes today.
- **Fix**: add `JSON.stringify(subset)` (or its hash) to the cache key and compute the subset before the cache lookup.
- **Owner**: aws-infrastructure-engineer (haiku-sized)

### FU3-02 (Info). A stale comment and a runbook note for pet-purge failures

- `pets.ts:62` still says "(the Catch covers task errors only)". Since CR2-03 the Catch no longer reaches the queue. Suggested wording: "the rule is the single path to `pets-failed`".
- Runbook (T041): a `pets-failed` message from a pet purge carries `status` and `executionArn`. The pet id is the execution name, with the `-r<n>` suffix removed. The original error is in the execution history, because the `Fail` state reports the generic `PetPurgeFailed`.
- **Owner**: aws-infrastructure-engineer (comment), technical-writer (runbook)

### FU3-03 (Info). The list read could be eventually consistent

- The fresh read on every list call does not need strong consistency. An eventually consistent `GetItem` would halve the cost (0.5 RCU) and would still show an operator change within about a second. Optional. The current cost is acceptable.
- **Owner**: backend-developer, optional

### Carried over from round 2 (Info, optional, unchanged)

- CR2-06 (allow-list in `sanitizeError`), CR2-07 (record the shared crop/upload rate budget in D5/CL-13), CR2-08 (one page-level offline note).

## Regressions checked

- The doc-processor's new read action is still gated per version by the scan tag. The L-2 Denies only cover writes and tags. The permissions boundary already allowed the action.
- The state machine definition holds no reference to the removed `NotifyFailure` state (the test asserts `States['Notify failure']` is undefined), and synth is clean.
- `listPets` is the only call site switched to `fresh`. Create (`pets.ts:407`) and the weight limit checks still use the cached value plus `withFreshLimit` on a refusal.
- `npm ci` runs in an OS temp folder outside the repository, so the root `.npmrc` and the workspaces do not apply. `--ignore-scripts` and `--omit=dev` are kept.

## Routing

| Owner | Items |
|---|---|
| aws-infrastructure-engineer | FU3-01, FU3-02 (comment) |
| technical-writer | FU3-02 (runbook, T041) |
| backend-developer | FU3-03 (optional), CR2-06 (optional) |
| se-architect | CR2-07 (optional) |
| frontend-developer | CR2-08 (optional) |

Requirement IDs touched: FR-055, FR-056, FR-057, FR-059, NFR-010, NFR-012, NFR-013, NFR-031.
