# Spec-compliance review: 001-identity-access-i18n-pwa, iteration 1

- Date: 2026-12-20. Reviewer: spec-compliance-reviewer. Branch `001-identity-access-i18n-pwa`, HEAD `67226ce`.
- Inputs: spec.md (FR-001 to FR-013, FR-015, FR-032 to FR-041, US-001 to US-006, US-015 to US-017, the NFR table, SC-001 to SC-009, CL-01 to CL-20), plan.md, data-model.md, contracts/openapi.yaml 0.3.0, tasks.md, checklists/requirements.md, ADR-0010 amendment 2, `iam/`, and the `aws-stack-standards` skill.
- Matrix: `docs/quality/001-identity-access-i18n-pwa/traceability-matrix.md`.

## Verdict: APPROVED

There are no blocker or major findings. All checks pass. The 9 minor findings below can wait. Each is assigned to a task that is already open (T062, T063, T064, T086) or to a follow-up listed at the end.

## Checks (run by this review)

| Check | Result |
|---|---|
| `npm run typecheck` | pass (exit 0) |
| `npm run lint` | pass (exit 0) |
| `npm test` | not re-run, at the orchestrator's request. The orchestrator reports 2,018 passed in the last full run |
| `npx cdk synth -c env=dev` | pass (8 stacks). One expected warning: `fallbackFromEmail` is not set (OQ-1) |

## 1. Requirements coverage

- **FR 24/24 implemented.** 21 are IMPLEMENTED+TESTED. 3 are COVERED, PENDING EXECUTION: FR-004 and FR-009 need a real mailbox, and FR-038 needs a device install. All three are planned as T062 manual steps, which SC-001 allows.
- **US 9/9.** Every story has at least one test whose name carries the ID. The reduced scenarios (US-002 DISC-1, US-015 formats on real records, US-016 later screens, US-017 vaccination form) follow the spec scope notes.
- **NFR 11/11** of the 001 table are covered. NFR-001 and SC-003, SC-004 and SC-009 rely on the opt-in acceptance suites (`identity`, `scope-down`, `consent-recovery`). They count as covered, pending execution (T061/T085).
- **CL-01 to CL-20**: each clarification was checked against the code (see the matrix). Points confirmed in the code:
  - `password.ts` uses `reauthenticate` and `AdminSetUserPassword`. There is no `ChangePassword` call anywhere.
  - `mfa.ts` has setup, enable and disable. The `sync` route is gone (`handler.test.ts` checks exactly 10 routes).
  - `pre-token.ts` is fail-closed and keeps the server client untouched.
  - The session guard returns 409 `consents_missing` with an `allowWithoutProfile` exception only for `POST /v1/me/consents`. `status` and epoch failures stay 401.
  - `consents.ts` reads the email from `AdminGetUser`, never from the request body.
  - The ESLint `no-restricted-imports` rule bans the Amplify admin-scope APIs, and grep finds no use of them in `apps/web/src`.

## 2. Acceptance criteria

Every Gherkin scenario of the 9 user stories has a matching assertion:
- Component or unit tests cover every scenario except those that need a mailbox or a device.
- `auth.spec.ts`, `i18n.spec.ts`, `pwa.spec.ts` and `consent-recovery.spec.ts` cover the browser flows.
- The acceptance suites cover the server-side scenarios: lockout for a known and an unknown email, 2 sessions with sign-out-all, the TOTP lifecycle, scope-down and consent recovery.
- The 31-day session expiry is proven by a unit test plus the token-validity assertion, as the spec allows.

## 3. Contract conformance

- **Routes**: the router (`services/api/src/identity/handler.ts`), the infra (`IDENTITY_ROUTES` in `infra/lib/stacks/api-stack.ts`) and the contract 0.3.0 list the same 10 routes. `PUBLIC_ROUTES` = health, sign-up and resend-code. Every other route goes through the JWT authorizer and the session guard.
- **Status codes**: 202/202/200/200/204/204/200/200/200/201|200, as in the contract.
- **Schemas**: the Zod schemas in `packages/shared` mirror the contract, and `tests/contract/openapi-001.test.ts` checks them.
- **Web client**: it parses responses with the shared schemas (`api/queries.ts`, `api/language.ts`, `pages/settings/totp.ts`, `ConsentRecovery.tsx`, `ApiErrorSchema` in `api/client.ts`).
- One contract documentation gap: m4.

## 4. Data model

- Keys come from `keys.ts`: `pendingSignUp`, `unknownSignInLockout`, `age15`, and the TTL of 7 days.
- No `Scan` on any request path (grep of `services/api/src`).
- `getProfile` and `getPendingSignUp` use `ConsistentRead`.
- Every change from the data-model review is applied in the code: C1 (expired pending item treated as absent, conditional resend), C2 (lockout TTL-lag conditions), C3 (`entityType` on ACTIVITY).
- D1 and D2 are applied in `data-model.md` (rows 001-C and 001-F, the single `SignInLockout` registry entry).

## 5. Tasks

- Every task up to T086 that the plan places before the review is `[X]`, including T056 and T060. Commit `67226ce` ticked them, and the runbook §19 covers Essentials, the pre-token trigger and consent recovery.
- Still open, as expected after the review or the deploy: T061, T062, T063, T064, T085, T086.
- Every test file named in tasks.md exists, except `tests/e2e/fixtures/offline-form.html`. The task allowed "or a test-only route", but neither exists (m3).
- Superseded items (T030 password, T031 sync, T032 MfaSetup, T041 LITE) carry their superseding notes, and T070 to T084 deliver the replacements.

## 6. Standards

- **Authorizer**: on every non-public route (`api-routes.test.ts`, invariants).
- **Self-only**: the handlers act only on the JWT `sub` (NFR-010 registry `selfOnlyRoutes`).
- **Secrets**: none in the code. HMAC keys come from SSM SecureString.
- **IAM**:
  - The boundaries (dev and prod) contain `cognito-idp:AdminSetUserPassword`, and `Admin*Auth*` covers the re-authentication calls. Every Cognito action granted to `api-identity` (`api-stack.ts:73-80`) is inside the boundary.
  - `iam/README.md` has changelog lines for T007, T057 and T081.
- **CI/CD**: OIDC only (`deploy.yml` `role-to-assume`, `id-token: write`). `ci.yml` has no AWS credentials.
- **Cognito**: Essentials. No SMS, no add-ons, no WAF (invariants).

## Findings

| # | Severity | Req ID | Finding → expected → location → owner |
|---|---|---|---|
| m1 | minor | FR-035, NFR-023 (SC-001) | **What is wrong**: test names use bare IDs (`'FR-035 handles 29 Feb 2028'`). The `[ID]` convention in tasks.md makes a bracket grep find 0 tests for FR-035. The Playwright specs also use bare IDs. **Expected**: put the IDs in brackets in `format.test.ts`, and in the e2e titles when they are next edited. **Location**: `packages/shared/src/i18n/format.test.ts:7-82`, `tests/e2e/*.spec.ts`. **Owner**: test-writer (haiku) |
| m2 | minor | FR-002, US-016, US-017 | **What is wrong**: some tests carry the wrong ID. `ForgotPassword.test.tsx:65` "[FR-002] rejects an invalid email" should be FR-009 or FR-001. In `pwa.spec.ts:199-206` the FR-041 tests are tagged US-016 and should be US-017. In `pwa.spec.ts:249` FR-040 is tagged US-015 and should be US-016. **Expected**: correct the tags. **Owner**: test-writer (haiku) |
| m3 | minor | US-017, FR-039 | **What is wrong**: the T053 "test fixture form" (`tests/e2e/fixtures/offline-form.html` or a test-only route) is missing. Offline behaviour is proven only on the 001 forms (sign-up, verify). The spec scope note promises both. **Expected**: add the fixture, or amend the scope note and T053 to say that the 001 forms are enough until 005. **Location**: `tests/e2e/pwa.spec.ts`. **Owner**: test-writer |
| m4 | minor | CL-19, contract | **What is wrong**: the operations `getSession`, `setLanguage`, `signOutAll` and `disableMfa` do not list the `409 TermsAcceptanceRequired` response that the session guard returns on every JWT route. It is described only in `info.description` and the security scheme. The `disableMfa` 409 describes only `MFA_NOT_ENABLED`. **Expected**: add `'409': TermsAcceptanceRequired` (for `disableMfa`, a 409 description that covers both codes) and bump the contract to 0.3.1. **Location**: `contracts/openapi.yaml:147,172,232,369`. **Owner**: se-architect |
| m5 | minor | NFR-009 (T059) | **What is wrong**: tasks.md T059 names the file `docs/quality/001-identity-access-i18n-pwa/asvs-auth-session.md`, but the file is `asvs-l2.md`. **Expected**: keep `asvs-l2.md`, because T086, the wave 5b inputs and the arbitration file already point to it, so a rename would break 3 references. Change the T059 path in tasks.md and drop the explanatory line 3 of `asvs-l2.md` at T086. **Owner**: MAIN (T064, haiku) for tasks.md; aws-iam-security-engineer (T086) for the header |
| m6 | minor | NFR-013 | **What is wrong**: the T081 boundary change was checked offline only. Access Analyzer was not re-run because the SSO token had expired. **Expected**: run `aws accessanalyzer validate-policy` on both boundaries before `apply-iam.sh` and the first 5b deploy (an IAM-order gate in tasks.md). **Location**: `iam/README.md` changelog 2026-12-20. **Owner**: aws-iam-security-engineer |
| m7 | minor | CL-20, FR-013 | **What is wrong**: `pre-token.test.ts:33` checks 3 of the 5 trigger sources. `TokenGeneration_NewPasswordChallenge` and `_AuthenticateDevice` are not tested. The handler does not look at the source, so the behaviour is right, but the T073 test list names all 5. **Expected**: add the 2 sources to `it.each`. **Owner**: test-writer (haiku) |
| m8 | minor | traceability | **What is wrong**: commit `9b1256e` cites `FR-014`, which belongs to slice 002 (staff MFA gate) and is not built here. **Expected**: no rewrite of history. T063 must not map FR-014 to 001, and the PR description should not list it. **Owner**: technical-writer (T063) |
| m9 | minor | SC-001 to SC-009 | **What is wrong**: the 001 success criteria reuse the SC IDs of slice 000. `infra/test/invariants.test.ts` `[SC-002]`, `[SC-004]` and `[SC-005]` refer to slice 000, so grep reports false 001 coverage. **Expected**: in T063 and later specs, qualify the slice-level SCs (for example `001/SC-003`) or note the overlap in the matrix, as done here. **Owner**: technical-writer (T063) |

## Follow-up tasks to log (deferred minors)

- m1, m2, m7: one haiku gap-only test-naming task for test-writer, before T063 extracts test names.
- m3: test-writer, or se-architect if the scope note is amended. Before T062.
- m4: se-architect, contract 0.3.1 (documentation only, no code change). `openapi-001.test.ts` must stay green.
- m5: during T064 and T086.
- m6: an IAM pre-deploy gate, before T061.
- m8, m9: during T063.

## Previous iteration

None (iteration 1).
