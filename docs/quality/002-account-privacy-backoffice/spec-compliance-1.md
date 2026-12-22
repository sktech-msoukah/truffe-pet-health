# Spec-compliance review: 002-account-privacy-backoffice, iteration 1

- Date: 2026-12-22. Reviewer: spec-compliance-reviewer. Branch `002-account-privacy-backoffice`, HEAD `1ce326c` (waves 1-4) plus the uncommitted wave 5 test files (`tests/acceptance/{account,admin}/`, `tests/e2e/*.spec.ts`, contract and registry edits, `asvs-l2.md`, `iam-reconciliation.md`, `data-model-review.md`).
- Inputs: spec.md (FR-014, FR-016 to FR-031, FR-190 to FR-195, FR-215, US-007 to US-014, US-065, US-066, the NFR table, SC-002-001 to SC-002-009, CL-01 to CL-26), plan.md (OQ-1 to OQ-8), data-model.md, contracts/openapi.yaml 0.4.0, tasks.md, checklists/requirements.md, `iam/`, `docs/quality/002-account-privacy-backoffice/{asvs-l2,iam-reconciliation,data-model-review}.md`, and the `aws-stack-standards` skill.
- Matrix: section "002-account-privacy-backoffice" of `docs/quality/traceability-matrix.md`.

## Verdict: CHANGES_REQUESTED

- 1 blocker: `npm run lint` fails (3 errors in uncommitted wave 5 test files).
- 1 major: three 002 emails show dates in UTC instead of the user's time zone (FR-019, CL-07).
- 7 minor findings. They can be deferred as follow-up tasks once the blocker and the major are fixed.

The implementation is otherwise complete and close to the spec. All 22 routes, the staff gate, the acceptance gate allow-list, the purge, the jobs and the IAM deliverables match the spec and the contract.

## Checks (run by this review)

| Check | Result |
|---|---|
| `npm run typecheck` | pass (exit 0) |
| `npm run lint` | **fail** (exit 1). `tests`: `acceptance/cross-account/registry.ts:55,63` `@typescript-eslint/dot-notation` (`owner.resourceIds['exportId']`), `contract/openapi-002.test.ts:296` `no-unnecessary-type-assertion` (`m!`). `web`: 1 warning, `pages/settings/ExportSection.tsx:52` `react-hooks/exhaustive-deps`. |
| `npm test` | pass (exit 0): 2,643 tests, 0 failed (web 388, api 800, av-scanner 196, shared 294, infra 735 + 10, tests 220) |
| `npx cdk synth -c env=dev` | pass (9 stacks). 3 expected config warnings: dummy account id, `alarmEmail` not set, `fallbackFromEmail` not set (OQ-1) |
| Playwright (T052 specs) | not run by this review (uncommitted, and T052 is still open). It runs at T058. |

## Settled questions (orchestrator points)

1. **`STAFF_MFA_REQUIRED` status: 409 is correct, and the code is right.** The spec says 409 in CL-16 ("`POST /v1/me/mfa/disable` → `409 STAFF_MFA_REQUIRED`") and in CL-25 (the new error codes). The contract (`openapi.yaml:15`), plan.md:236, checklist CHK001, `platform/errors.ts:31`, `mfa.test.ts:341` and `admin.acceptance.test.ts:272` all say 409 too. No document gives this code a 403. The 403 on `POST /v1/admin/users/{userId}/deletion` (shared `adminActionResponses`) is `FORBIDDEN` with the reasons `self_action`, `self_role_change` and `target_is_staff` (CL-19, `components/responses/Forbidden`). It is a different rule, and it is also right. The only gap is in the documentation: the 409 of the 001 operation `disableMfa` (`specs/001-.../contracts/openapi.yaml:377`) does not list `STAFF_MFA_REQUIRED`, and the 002 contract states it only in `info.description` → finding m3, owner se-architect. No code change.
2. **`POST /v1/me/acceptances` with a missing profile.** The session guard runs first, and this route is not `allowWithoutProfile`. A missing `PROFILE` therefore already gets **409 `TERMS_ACCEPTANCE_REQUIRED` `consents_missing`** (`session-guard.ts:133-138`), as the 001 pattern requires. The contract lists only `409 TermsAcceptanceRequired` for this route (`openapi.yaml:304`), and that response covers both `consents_missing` and `acceptance_pending` (`openapi.yaml:604-610`). CL-03 says nothing about a missing profile, and no document lists a 404. The handler's own `NotFoundError` (`account/acceptances.ts:47`) can only be reached in a race inside the 30-second guard cache. It is not in the contract. The test accepts either code (`acceptances.test.ts:144` `expect([404, 409])`) → finding m2: throw 409 `consents_missing` when the profile is missing and 401 when it is not active, and assert the exact code. Owner backend-developer (plus test-writer for the assertion).
3. **Deletion confirmation date in UTC: the spec requires the user's zone.** FR-019 says "all dates and times in the user's time zone", and CL-07 says "**Emails format with the profile zone read at send time**". CL-13 repeats it for the inactivity warning, which is correct (`jobs.ts:260-264`). Three senders hard-code `timeZone: 'UTC'`: `deletionConfirmation` (`account/deletion.ts:58-59,241`), `exportReady` (`account/export-worker.ts:499`) and `legalMaterialUpdate` (`account/jobs.ts:728`, through the `formatDate` default `'UTC'` at `jobs.ts:116`). Near midnight the date can be one day off (for example an export expiry seen from Europe/Paris) → **finding M1 (major), owner backend-developer**.
4. **Lead times and inactivity timings match the spec.** `DEFAULT_NOTIFY_PREFERENCES.defaultLeadDays = [7, 0]` (`packages/shared/src/api/account.ts:46`) = CL-06 = contract `default: [7, 0]` = plan OQ-8 recommendation. OQ-8 is an owner question with the spec value as default; nothing to change unless the owner answers otherwise. The allowed set {0,1,3,7,14,30,60}, 1–7 unique values and the descending sort (`preferences.ts:43`) are tested (`preferences.test.ts:169`). Inactivity: 36 months, notice 30 days, 7 failed notices → `notice_undeliverable`, daily 03:00 Europe/Paris (`jobs.ts:46-49`, `infra/lib/constructs/account.ts:61-63,405`), PURGEDUE watermark catch-up, clock override dev-only with a prod synth refusal (`infra/config/schema.ts:148-153`). All of it matches CL-13. One deviation: `jobs.ts:268` counts a mailer outcome `skipped` (no sender configured, or outside the dev allow-list) as delivered, so the account is scheduled for deletion without an email. CL-13 allows that only on `sent` or a suppressed address. This is harmless in dev (CL-24: flows still succeed), but a prod environment without a sender would delete inactive accounts without the FR-215 notice → finding m4.
5. **Checklist** `checklists/requirements.md`: see section 7. No box was ticked by this review.

## 1. Requirements coverage

- **FR 24/24 implemented.** 23 are IMPLEMENTED+TESTED. FR-019 is **DEVIATES** (screens are compliant through `useUserFormat()` and the ESLint ban; three emails are not, M1). The 002 parts of FR-020, FR-024, FR-026 and FR-031 are tested; their deferred parts belong to 006, 004, 014 and 005/007/010 as the scope notes say, so they are not findings.
- **US 10/10.** Every story has unit or component tests whose names carry the ID. The dev acceptance suites (T053, T054) are written and run at T061. US-008 "Disable email reminders … I still receive security and account emails": the 002 part (transactional emails ignore `notify.emailReminders`, FR-106) is right by construction, because the mailer never reads `notify`. But no test asserts it, and the spec names "`mailer` usage tests" → m5.
- **NFR 15/15** of the 002 table have evidence: unit, CDK, contract, ASVS (`asvs-l2.md`: PASS, 2 Low), IAM (`iam-reconciliation.md`: PASS). NFR-001 (SC-002-009) and the deployed parts of NFR-029 are pending execution (T053/T061). NFR-022 and NFR-024 rely on the T052 Playwright specs (not run yet).
- **CL-01 to CL-26**: checked against the code. Points confirmed:
  - The acceptance-gate allow-list is exactly CL-02: session, acceptances, consents, language, sign-out-all, the 4 export routes and deletion carry `allowPendingAcceptances`; preferences and email change do not.
  - The staff guard roles follow CL-16: `support|admin` on users, `admin` on roles and audit, any staff role on `/v1/admin/me`.
  - Search uses `AdminGetUser` by normalised email (no `ListUsers`, grep clean).
  - `AdminDeleteUser` exists only on `purge-worker` and `signup-replay` (`workflows-stack.test.ts:334`, `api-stack.test.ts:337`).
  - The `api-admin` statement has `LeadingKeys` plus the `Null` guard (`api-stack.test.ts:364`). The audit table is append-only (`api-stack.test.ts:391`).
  - The evidence keeps only `requestedAt`, `completedAt` and `trigger` (`purge-worker.test.ts:502`).
  - The purge `grants` unit is a no-op (`purge-worker.test.ts:391`).

## 2. Acceptance criteria

Every Gherkin scenario is mapped to an assertion or to a recorded deferral:
- US-007: `staff-guard.test.ts`, `admin/handler.test.ts`, `AdminGuard.test.tsx`, `admin.acceptance.test.ts`.
- US-008: `preferences.test.ts` (25:00, If-Match, language), `NotificationSettings.test.tsx:63`, `useUserFormat.test.tsx`. "07:30 Dublin sending" and in-app reminders are deferred to 004. The "security emails still sent" assertion is missing (m5).
- US-009: `email-change.test.ts`, `ChangeEmail.test.tsx`. Reading the code needs a mailbox (OQ-2, manual).
- US-010: `exports.test.ts:122` (429 with `retryAt`), `exports.test.ts:265` (410 after 8 days), `export-worker.test.ts`, `export.acceptance.suite.ts`. The 12 documents are deferred to 006.
- US-011:
  - Tests: `deletion.test.ts`, `deletion-route.test.ts`, `purge-worker.test.ts`, `jobs.test.ts:143,179,208`, `post-auth.test.ts:87,101` and the account acceptance suite.
  - Deferred: "No more emails" to 004 (the generic cancellation is tested, `deletion.test.ts` cancelUserNotifications) and "Shares revoked" to 014.
- US-012: `manifest.test.ts`, `LegalPage.test.tsx`, `Footer.test.tsx`, `storage-inventory.test.ts:50` (the Privacy Policy lists every storage item), `legal.spec.ts` and `privacy-by-default.spec.ts` (written, not run here).
- US-013: `session-guard.test.ts`, `acceptances.test.ts`, `jobs.test.ts` (campaign), `gates.test.tsx:64` (decline → limited mode), `deletion-route` and `exports` "allowed in limited mode".
- US-014: `resolve.test.ts:34`, `acceptances.test.ts:98`, `gates.test.tsx` (DISC-1), `ui-002.test.tsx` (`Disc1Footer`). Footer placement is deferred to 005/007/010.
- US-065: `users.test.ts:144,162` (exact email, `claire` → 400 and never a list), `users.test.ts:187-359` (every action, reasons, attestations, 403/409), `roles.test.ts:100` (self → 403), `user-metadata.test.ts`.
- US-066: `audit-log.test.ts`, `cursor.test.ts`, `AuditLog.test.tsx`, CDK append-only assertions, audit TTL 365 days (`audit.test.ts`).

## 3. Contract conformance

- **Routes**: the contract (10 account + 12 admin), `ACCOUNT_ROUTES`/`ADMIN_ROUTES` (`infra/lib/stacks/api-stack.ts:92-118`), the routers and the cross-account registry (all 22 entries) agree. Every route is JWT; there is no new public route.
- **Status codes**: 202 for email change, exports, deletion and admin deletion; 200 elsewhere; 400/404/409/410/429 as documented; `STAFF_MFA_REQUIRED` 409 (settled point 1).
- **Schemas**: the Zod mirrors in `packages/shared/src/api/{account,admin,me}.ts` match `components.schemas` (`tests/contract/openapi-002.test.ts`, error enum included). The web client imports them (`apps/web/src/api/{account,admin}.ts`, the admin and gate components).
- Gaps: m2 (the acceptances 404 is not in the contract) and m3 (`disableMfa` 409 documentation).

## 4. Data model

- Every key comes from `packages/shared/src/model/keys.ts` (`pendingEmailChange`, `exportGate`, `dataExport`, `deletionEvidence`, `userActivity`, `aiQuotaUsage`, `jobWatermark`).
- No `Scan` and no `ListUsers` anywhere in `services/api/src` (grep).
- The global data model is at v1.4 (T002 content present).
- T056 implementation review: `data-model-review.md` has an "Implementation review" section. F-01 to F-08 are reflected in the code: unconditional ACTIVITY upsert, `LeadingKeys` plus Null guard, watermark catch-up, identity unit first, ACTIVITY without an existence condition, quota upsert with `if_not_exists` TTL.

## 5. Tasks

- 39 tasks are `[X]`.
- Open with their artifacts present (only the verify-and-mark is missing): T002 (data model v1.4), T006 (legal content `packages/shared/src/legal/content/{fr,en}`), T007 (catalogues `account/legal/admin/email`), T008 (boundary `ses:DeleteSuppressedDestination`, operator policy, README changelog 2026-12-22), T009 (`Dialog`, `Select`, `Switch`, `TimeField`, `DataTable`, `DescriptionList`, `Disc1Footer`, `ui-002.test.tsx`), T010 (architecture rows) and T045 (ci.yml comments) → m6.
- Open, as expected for wave 5 and later: T052 (e2e written, uncommitted), T055 and T056 (reports written, uncommitted), T058, and T060 to T064.
- No task was silently skipped.

## 6. Standards

- **Authorizer and guards**: the JWT authorizer is on all 22 routes, the session guard on all of them, and the staff guard on every `/v1/admin/*` route (404 on any failure, CL-16).
- **Ownership**: the account routes act only on the token `sub`; foreign export ids → 404 (the key is under the caller's partition).
- **Secrets**: none in the code. HMAC keys come from SSM (`api/email-hmac-key`, `api/cursor-hmac-key`).
- **IAM**: the infra diff adds 5 functions, a state machine and a schedule. `iam/` was updated in T008 (both boundaries `NoResourceLevel` += `ses:DeleteSuppressedDestination`, the maintainer operator policy, and the `iam/README.md` changelog 2026-12-22 with Access Analyzer 0 findings). `iam-reconciliation.md` (T055) confirms that no further change is needed.
- **CI/CD**: OIDC only (`deploy.yml` `id-token: write`, `role-to-assume`). `ci.yml` has no AWS credentials.
- **Cost**: there is no event source mapping on `export-failed` (`workflows-stack.test.ts:254`), no WAF and no fixed-price resource.

## 7. Checklist `checklists/requirements.md`: what the evidence supports (not ticked)

- **Supported now (automated evidence in the repository):**
  - Functional items: CHK001, CHK002, CHK003, CHK006 (002 part), CHK008, CHK009, CHK010 (002 part), CHK012 (002 part), CHK013, CHK015, CHK016 (automated part), CHK017, CHK018 (002 part), CHK019, CHK020, CHK021, CHK022, CHK023, CHK024.
  - NFR items: CHK041, CHK042, CHK043, CHK044, CHK045, CHK046 (OQ-3 placeholder), CHK047, CHK050, CHK052, CHK053, CHK054.
- **Supported in part (unit evidence; a deployed or manual step is still open):**
  - CHK004: code reading, OQ-2.
  - CHK007: ≤ 5 min on dev (T053) and the manual export email.
  - CHK011: old token 401 ≤ 30 s and re-sign-up are proven only by the T053 dev run; the confirmation email is manual.
  - CHK014: the warning email is manual. See also m4.
  - CHK048: `privacy-by-default.spec.ts` is written but not yet run.
  - CHK049: component axe tests pass; the Playwright keyboard and axe runs belong to T052.
- **Not supported yet:**
  - CHK005: emails in UTC, M1.
  - CHK030 to CHK039: every US needs T052 and T062.
  - CHK040: NFR-001 p95 on dev, T053.
  - CHK051: browser matrix, T052.
  - CHK060 to CHK062: QA report, dev verification and the full Playwright run (T058, T061, T062).

## Test run

Full `npm test` and `npx cdk synth -c env=dev` were run from `PROJECT_DIR` on 2026-12-22, wave 5 files included: both green (see the Checks table). The only red check is lint (B1).

## Findings

| # | Severity | Req ID | Finding → expected → location → owner |
|---|---|---|---|
| B1 | blocker | NFR-032 (pre-PR gate) | **What is wrong**: `npm run lint` fails with 3 errors in the uncommitted wave 5 test files. **Expected**: `owner.resourceIds.exportId` (2 places) and drop the `!` (or the `as` cast) at the split. Lint must pass with 0 errors before the review can approve. **Location**: `tests/acceptance/cross-account/registry.ts:55,63`, `tests/contract/openapi-002.test.ts:296`. **Owner**: test-writer (haiku) |
| M1 | major | FR-019 (CL-07), FR-021, FR-025, FR-029 | **What is wrong**: the `deletionConfirmation`, `exportReady` and `legalMaterialUpdate` emails format their date with `timeZone: 'UTC'`. The spec requires the profile zone, read at send time (CL-07). **Expected**: pass `PROFILE.timeZone` (fallback `Europe/Paris`, FR-016) to a shared `formatEmailDate(at, lang, timeZone)`. Add `timeZone` to `StartDeletionOptions` and fill it in `deletion-route.ts`, `admin/users.ts` (support trigger) and the `jobs.ts` PURGEDUE phase. Use the profile zone in `export-worker.ts` and `notifyOne`. Add one test per template with a date near midnight UTC (for example `Europe/Paris` vs UTC) whose name carries `[FR-019]`. **Location**: `services/api/src/account/deletion.ts:58-59,241`, `export-worker.ts:499`, `jobs.ts:116-121,728`. **Owner**: backend-developer |
| m1 | minor | NFR-022 | **What is wrong**: a lint warning (`react-hooks/exhaustive-deps`): `items` is rebuilt on every render and used as a `useEffect` dependency. **Expected**: wrap it in `useMemo`. **Location**: `apps/web/src/pages/settings/ExportSection.tsx:52`. **Owner**: frontend-developer (haiku) |
| m2 | minor | FR-029, FR-031 (CL-03), contract | **What is wrong**: `acceptDocuments` throws `NotFoundError` (404) for a missing or non-active profile. That code is not in the contract, and the 001 pattern is 409 `consents_missing`. The test allows either code. **Expected**: missing profile → `TermsAcceptanceRequiredError({ details: { reason: 'consents_missing' } })`; non-active → 401 `UnauthorizedError` (session-expired key); the test asserts the exact code. **Location**: `services/api/src/account/acceptances.ts:47`, `acceptances.test.ts:141-144`. **Owner**: backend-developer (haiku) |
| m3 | minor | FR-014 (CL-16, CL-25), contract | **What is wrong**: the `disableMfa` operation's 409 description lists `MFA_NOT_ENABLED` and `TERMS_ACCEPTANCE_REQUIRED` but not `STAFF_MFA_REQUIRED`. The 002 contract states it only in `info.description`. **Expected**: add `STAFF_MFA_REQUIRED` to the operation-level 409 (001 contract 0.3.2, or a `/v1/me/mfa/disable` override in the 002 contract). Documentation only; the code (409) is correct. **Location**: `specs/001-identity-access-i18n-pwa/contracts/openapi.yaml:377`, `specs/002-account-privacy-backoffice/contracts/openapi.yaml:15`. **Owner**: se-architect |
| m4 | minor | FR-215 (CL-13) | **What is wrong**: the inactivity job treats a mailer outcome `skipped` (no sender configured, or outside the allow-list) as delivered and schedules the deletion without an email. CL-13 allows that only on `sent` or a suppressed address. A prod environment with no `fallbackFromEmail` and no domain would delete inactive accounts without the FR-215 notice. **Expected**: count `skipped` as delivered only when `ALLOW_CLOCK_OVERRIDE`/dev is set (otherwise treat it as a failed attempt), or make the prod config schema require a sender (domain or `fallbackFromEmail`). Add a test for the prod-like path. **Location**: `services/api/src/account/jobs.ts:268`; alternatively `infra/config/schema.ts`. **Owner**: backend-developer (the infra alternative: aws-infrastructure-engineer) |
| m5 | minor | US-008, FR-017 (FR-106 rule) | **What is wrong**: no test asserts that the 002 transactional emails are sent when `notify.emailReminders = false`. The spec names "`mailer` usage tests" as the evidence. **Expected**: one test (for example in `deletion.test.ts` or `export-worker.test.ts`) with a profile whose `notify.emailReminders` is `false`, asserting that the email is still sent. Name it `[US-008] [FR-017]`. **Owner**: test-writer (haiku) |
| m6 | minor | tasks | **What is wrong**: T002, T006, T007, T008, T009, T010 and T045 are delivered (artifacts listed in section 5) but still `[ ]`. **Expected**: tick them with their artifact links in T064. **Location**: `specs/002-account-privacy-backoffice/tasks.md:41,45-50,113`. **Owner**: MAIN (haiku, T064) |
| m7 | minor | FR-215 (maintainability) | **What is wrong**: `jobs.ts` redefines the inactivity constants (`INACTIVITY_MONTHS`, `WARNING_DELAY_DAYS`, `MAX_NOTICE_ATTEMPTS`, `CAMPAIGN_MAX_PER_RUN`) that `ACCOUNT_CONSTANTS` already defines in `packages/shared/src/account/limits.ts:41-47`. The values are equal today, but the two copies can drift. **Expected**: import them from `ACCOUNT_CONSTANTS`. **Location**: `services/api/src/account/jobs.ts:46-51`. **Owner**: backend-developer (haiku) |

## Follow-up tasks to log (deferred minors)

- m1, m2, m5, m7: one haiku pass (frontend-developer for m1, backend-developer for m2/m7, test-writer for m5), before T058.
- m3: se-architect, documentation-only contract bump. `openapi-001.test.ts` and `openapi-002.test.ts` must stay green.
- m4: backend-developer before the first prod deploy (or an infra config guard). Record it as a prod-readiness gate in T061/T062.
- m6: T064.

## Previous iteration

None (iteration 1).
