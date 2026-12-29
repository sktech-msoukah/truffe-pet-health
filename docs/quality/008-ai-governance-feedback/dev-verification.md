# 008 dev verification (T038, fake extractor, owner-approved scope)

Date: 2026-12-28, 13:47 to 13:50 UTC. Target: AWS dev (eu-west-1), main 4f73756. Extractor mode (`/truffe-pet-health/dev/imports/extractor-mode`) read `fake` before and after, never changed. RUN_BEDROCK never set. Prod untouched. 002 and 007 regression suites not run (deferred by the owner).

**Verdict (final, after the us-072 rerun below): PASSED.** The first run (kept as history) was PARTIAL: ai-governance suite passes (8/8), smoke 64/64, cross-account entries valid. The us-072 (feedback and staff inbox) suite did NOT run its tests: a TEST bug in the staff sign-in stopped it (fixed in `tests/acceptance/governance/helpers.ts`), and a rerun needs 2 more sign-ups (over the cap of 2 given for this task). It is waiting for an owner decision.

## Budget used
- Cognito email cap flag `SYSTEM#EMAIL_CAP`: absent before.
- Sign-ups: 2 (main user, staff user). Both were deleted by the global teardown. 0 for the smoke and cross-account runs.
- Import creates: 5 of 6 (2 answered 201, 3 refused 409 as designed: pause, quota). The persisted budget file holds the labels.

## Results
| Suite | Pass | Fail | Skip |
|---|---|---|---|
| `acceptance/governance/ai-governance` (US-067, US-050; FR-148..150, FR-196..199) | 8 | 0 | 0 |
| `acceptance/governance/us-072` (US-072; FR-211, FR-212) | 0 | 1 (suite setup) | 7 |
| `tests/smoke` (6 files, incl. `governance.smoke.test.ts`: import-allowance and feedback answer 401 without token) | 64 | 0 | 0 |
| `acceptance/cross-account` (whole file, no tokens, no sign-up) | 2 (registry and foreign-reference validity, incl. the 008 entries) | 0 | 105 (need user A and B tokens, as in 006/007) |

### us-072 failure: TEST bug (fixed, not re-run)
- Evidence: `Error: Expected tokens, got "error"` at `acceptance/identity/helpers.ts:324`, from `staffSignIn` (`acceptance/governance/helpers.ts:248`, `startStaff` line 304), `us-072.acceptance.test.ts:85`.
- Cause: the staff user is shared with the previous file in the same process. The TOTP code used last by ai-governance was still in the same 30 s window; `lastCode` starts empty per file, so the new file sent the same code and Cognito refused it.
- Fix (tests only): `staffSignIn` now retries once with the next window's code (bounded by `freshTotp`, 70 s). No product code changed.
- Not re-run: the teardown had deleted both users, so a rerun of us-072 needs 2 sign-ups (main plus staff) and 1 import create. Total would be 4 sign-ups. Owner decision needed (cap resets 09:00 UTC).

## SC-008-006 evidence (no standing cost, no Bedrock)
- Resource types of the 8 dev stacks, before and after the run: identical (`.tmp/008-types-before.txt` and `-after.txt`, diff empty). Billable-when-idle types are the 007 ones only: Alarms (Observability 6, Data 6), 1 Budget, 1 Dashboard, EventBridge rules 6, Scheduler 3 schedules plus 1 group, 2 state machines. Nothing from 008 adds a type or a count (008 added routes and Lambda code only; no new alarm, schedule, state machine or metric filter in the deployed stacks).
- `AISPEND#2026-12/TOTAL`: `spentMicroUsd` 7326, 11 pages, updatedAt 2026-12-27T22:36:25Z, before and after (unchanged).
- CloudWatch `AWS/Bedrock` `Invocations`, 13:40 to 14:10 UTC: no datapoint (0).
- Extractor mode: `fake` before and after.

## CONFIG#ai restored
- Before: no `CONFIG#ai/CURRENT` item (deploy defaults apply).
- During: 5 saves via PUT (version 1 to 5; history rows HIST#...#000001..5: switch model plus quota 30, cap 0 pause, cap raised, quota 20, restore).
- After: `CURRENT` exists at version 5 with `activeModelId eu.amazon.nova-lite-v1:0`, `spendCapMicroUsd 200000`, `fileLimits 10/30`, `monthlyImportQuota 500`, `modelSettings {}`. These equal the fallbacks and deploy defaults (`services/api/src/ai-config/read.ts` lines 29 to 30, `AI_CONFIG_DEFAULT_FILE_LIMITS`), so the effective configuration is the same as before. The stored item and its 5 history rows (TTL 365 days) remain; the suite restores through the API and cannot delete the item. Follow-up if wanted: delete `CONFIG#ai/CURRENT` by hand.

## Route timings (API Gateway access log `/truffe-pet-health/dev/api-access`, responseLatency ms, 13:47:40 to 13:50:00 UTC)
| Route | n | min | median | max |
|---|---|---|---|---|
| GET /v1/me/import-allowance (200) | 10 | 28 | 55 | 132 |
| GET /v1/admin/ai-config (200) | 14 | 39 | 91 | 1689 (cold start) |
| PUT /v1/admin/ai-config (200) | 5 | 90 | 99 | 130 |
| PUT /v1/admin/ai-config (400, validation refusals) | 4 | 31 | 585 | 691 |
| GET /v1/admin/me (200) | 3 | 33 | 233 | 1573 (cold start) |
| POST /v1/imports 201 / 409 | 2 / 3 | 119 / 95 | 1518 / 265 | 1518 / 348 |
Not measured (us-072 did not run): feedback create, admin inbox, admin feedback page, resolve.

## Security residual R-3 (live proof, partial)
- Config-change transaction under the LeadingKeys conditions: proved live. 5 PUT `/v1/admin/ai-config` answered 200 (versions 1 to 5, history rows written in the same transaction), 4 refusals answered 400 without writing.
- Resolve transaction (feedback resolve): NOT proved live, it is in us-072 which did not run.

## Cleanup and privacy
Users deleted by the teardown. Local logs hold only `qa@example.com`-based addresses (grep for any other address in `.tmp/008-*` and `.tmp/acceptance-008-*`: none). Nothing left running.

## Product bugs
None found. One test bug (above), fixed.

## Rerun of us-072 (owner-approved, 13:58 to 14:01 UTC)
- Extractor mode `fake` before and after; `SYSTEM#EMAIL_CAP` absent before; RUN_BEDROCK never set.
- Result: `acceptance/governance/us-072`: 7 passed, 0 failed, 0 skipped (feedback create and replay and too_big, report with and without page permission, rules-editor inbox, support detail and page and resolve, admin report and resolve). The `staffSignIn` retry fix was enough; no further test change.
- Sign-ups: 2 more (main and staff), deleted by the teardown. **Total today for T038: 4.** Import creates in the rerun: 1 (U1). Total: 6 (5 + 1).
- Route timings, API access log (responseLatency ms; n, min / median / max):
  - POST /v1/feedback 201: 5, 126 / 205 / 1386 (cold start); replay 200: 1, 66; refusal 400: 1, 370
  - GET /v1/admin/feedback (inbox) 200: 3, 62 / 338 / 402
  - GET /v1/admin/feedback/{userId}/{feedbackId} 200: 4, 40 / 69 / 86; 404 (refused): 1, 83
  - GET .../page 200: 1, 226; 404 (refused): 1, 58
  - POST .../resolve 200: 2, 78 / 82 / 82
- **R-3 live proof, resolve transaction: proved.** Both resolve calls (support and admin) answered 200 under the LeadingKeys conditions, and the test checked expiresAt (12 months), the page permission ending and the audit entry.
- `CONFIG#ai/CURRENT` after the rerun: version 5, updatedAt 13:49:37Z, unchanged (us-072 does not touch it). `AISPEND#2026-12/TOTAL` still 7326 and 11 pages; `AWS/Bedrock` Invocations: no datapoint 13:55 to 14:10 UTC (0). No real email in the local logs.
