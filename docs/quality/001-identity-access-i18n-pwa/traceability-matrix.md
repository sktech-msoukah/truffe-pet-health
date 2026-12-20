# Traceability matrix: 001-identity-access-i18n-pwa (spec-compliance review, iteration 1)

Date: 2026-12-20. Author: spec-compliance-reviewer. Branch `001-identity-access-i18n-pwa`, HEAD `67226ce`.
Sources: `specs/001-identity-access-i18n-pwa/{spec,plan,data-model,tasks}.md`, `contracts/openapi.yaml` 0.3.0, `checklists/requirements.md`, and the test files. Test names were taken from the `it`/`test` titles with grep, not typed from memory. The global matrix `docs/quality/traceability-matrix.md` gets its 001 section from T063, after QA. This file is the input for that task.

Status values:
- **IMPLEMENTED+TESTED**: code present, and at least one unit, component or contract test whose name carries the ID passes. The last full run, reported by the orchestrator: 2,018 passed.
- **COVERED, PENDING EXECUTION**: the offline part is IMPLEMENTED+TESTED. The rest is asserted by an opt-in acceptance test (`RUN_ACCEPTANCE=1`) or a dev-deploy check (T061/T085), or it is a manual QA step (T062).
- **REDUCED (re-run later)**: delivered in the reduced form agreed in the spec scope notes. The owning slice re-runs the full scenario.

Paths: `S/` = `services/api/src/`, `W/` = `apps/web/src/`, `Sh/` = `packages/shared/src/`, `I/` = `infra/`, `T/` = `tests/`.

## Functional requirements (24)

| Req ID | Description | Feature | Code location | Test(s) | Status |
|---|---|---|---|---|---|
| FR-001 | Sign up with email and password | F-001 | `S/identity/sign-up.ts`, `Sh/api/auth.ts`, `W/pages/auth/SignUp.tsx` | `SignUp.test.tsx` "[US-001] [FR-001] invalid email is rejected on the client"; `sign-up.test.ts`; `openapi-001.test.ts`; acceptance "[FR-001] [FR-006] [NFR-011] sign-up through the API answers 202…"; smoke (T055) | IMPLEMENTED+TESTED (acceptance pending execution) |
| FR-002 | Password ≥ 12 characters, a letter and a digit, with an explanation | F-001 | `Sh/api/auth.ts` `PasswordSchema`, `W/components/ui/PasswordRules.tsx`, `I/lib/stacks/auth-stack.ts` (min 12, digits) | `auth.test.ts` "[FR-002] …"; `SignUp.test.tsx` "[US-001] [FR-002] weak password: no request, rule explained…"; `ResetPassword.test.tsx` "[FR-002] [CL-05] …" | IMPLEMENTED+TESTED (residual CL-05 accepted in the ASVS document) |
| FR-003 | Terms, Privacy and 15+ accepted before account creation; versions and timestamp recorded | F-001 | `S/identity/sign-up.ts`, `triggers/pre-signup.ts`, `triggers/post-confirmation.ts`, `profile.ts`, `consents.ts`, `W/pages/auth/ConsentRecovery.tsx` | `SignUp.test.tsx` "[US-001] [FR-003] terms not ticked…", "…age declaration missing…"; `pre-signup.test.ts`; `post-confirmation.test.ts`; `consents.test.ts`; `session-guard.test.ts` "[FR-003] [NFR-015] 409 TERMS_ACCEPTANCE_REQUIRED…"; acceptance `consent-recovery.acceptance.test.ts` | IMPLEMENTED+TESTED (acceptance pending execution) |
| FR-004 | Verification required, code valid 24 h, resend ≤ 5/h | F-001 | `S/identity/resend-code.ts`, `triggers/custom-message.ts`, `W/pages/auth/VerifyEmail.tsx`, `W/pages/auth/SignIn.tsx` | `custom-message.test.ts` "[FR-004] CustomMessage_ResendCode throws above 5 per hour"; `VerifyEmail.test.tsx` "[US-002] [FR-004] expired code…", "…resend limit (429)…"; `SignIn.test.tsx` "[FR-004] [US-002] unconfirmed account → verify page"; acceptance "[US-002] [FR-004] an unconfirmed account cannot sign in" | COVERED, PENDING EXECUTION (the 24-h expiry and the real mailbox are T062 manual; the CL-06 trigger cap is confirmed by T061) |
| FR-005 | No email enumeration on sign-up; informational email to the holder | F-001 | `S/identity/sign-up.ts`, `mail/mailer.ts` | `sign-up.test.ts` "[FR-005] [FR-003] existing CONFIRMED account: informational email…", "[FR-005] [CL-04] answers no earlier than 1,000 ms with an identical body…"; `mailer.test.ts`; acceptance "[FR-005] existing email: same status and body…" | IMPLEMENTED+TESTED (acceptance pending execution) |
| FR-006 | Account language from the UI language at sign-up | F-001 | `W/pages/auth/SignUp.tsx`, `S/identity/triggers/post-confirmation.ts` | `SignUp.test.tsx` "[US-001] [FR-006] sends locale en for the English UI"; `post-confirmation.test.ts`; `consents.test.ts` | IMPLEMENTED+TESTED |
| FR-007 | Verified user signs in | F-002 | `W/auth/session.ts`, `W/pages/auth/SignIn.tsx`, `S/identity/triggers/post-auth.ts` | `SignIn.test.tsx`; `session.test.ts` "[US-003] [FR-007] …"; `post-auth.test.ts`; acceptance (SRP sign-in) | IMPLEMENTED+TESTED (REDUCED: lands on `/app` until 005) |
| FR-008 | Lockout after 5 failures for ≥ 15 min; same error for unknown email | F-002 | `S/identity/triggers/lockout.ts`, `pre-auth.ts`, `post-auth.ts`, `W/pages/auth/SignIn.tsx` | `lockout.test.ts`; `pre-auth.test.ts`; `SignIn.test.tsx`; acceptance "[FR-008] [NFR-011] known user: the 6th attempt…", "[FR-008] [SC-003] unknown email…" | IMPLEMENTED+TESTED (acceptance pending execution) |
| FR-009 | Reset by email code valid 1 h, neutral response, ends sessions, security email | F-002 | `W/pages/auth/{ForgotPassword,ResetPassword}.tsx`, `S/identity/triggers/post-confirmation.ts` (ConfirmForgotPassword), `custom-message.ts` | `ForgotPassword.test.tsx`; `ResetPassword.test.tsx` "[FR-009] ExpiredCodeException offers to request a new code"; `post-confirmation.test.ts`; `observability-stack.test.ts` (`reset-signout-failed` alarm) | COVERED, PENDING EXECUTION (reading the code from a real mailbox is T062 manual, as the spec SC-001 exception allows) |
| FR-010 | Sign out of this device, and of all devices | F-002 | `S/identity/sign-out-all.ts`, `S/platform/middleware/session-guard.ts`, `W/pages/settings/SecuritySettings.tsx`, `W/auth/session.ts` | `sign-out-all.test.ts`; `session-guard.test.ts` "[FR-010] [NFR-015] 401 errors.sessionExpired when the token predates tokensValidAfter"; `SecuritySettings.test.tsx` "[US-005] [FR-010] sign out of all devices…"; acceptance "[FR-010] [NFR-015] sign-out-all: the other session gets 401 within 30 s…" | IMPLEMENTED+TESTED (acceptance pending execution) |
| FR-011 | Session ≤ 30 days | F-002 | `I/lib/stacks/auth-stack.ts` (`TOKEN_VALIDITY`), `W/auth/AuthProvider.tsx` | `AuthProvider.test.tsx` "[FR-011] expired refresh token (Hub tokenRefresh_failure) → signedOut…"; `auth-stack.test.ts` (refresh 30 d) | IMPLEMENTED+TESTED |
| FR-012 | Change password with the current one, security email | F-002 | `S/identity/password.ts`, `reauth.ts`, `W/pages/settings/SecuritySettings.tsx` | `password.test.ts`; `reauth.test.ts`; `SecuritySettings.test.tsx`; acceptance "[FR-012] wrong current password: 400…", "[FR-012] correct current password: 204…"; `scope-down.acceptance.test.ts` | IMPLEMENTED+TESTED (acceptance pending execution) |
| FR-013 | TOTP MFA enable; every sign-in then needs a code | F-003 | `S/identity/mfa.ts` (setup, enable), `triggers/pre-token.ts`, `W/pages/settings/{MfaSetup.tsx,totp.ts}`, `W/pages/auth/SignInMfa.tsx`, `I/lib/stacks/auth-stack.ts` (device tracking off) | `mfa.test.ts` "[US-006] [FR-013] returns the secret and revokes the server tokens"; `MfaSetup.test.tsx`; `SignInMfa.test.tsx`; `pre-token.test.ts`; acceptance "[FR-013] sign-in now requires a code…" | IMPLEMENTED+TESTED (acceptance pending execution) |
| FR-015 | MFA disable with password and code; support path; security email for every change | F-003 | `S/identity/mfa.ts` (disable), `W/pages/settings/MfaDisable.tsx` | `mfa.test.ts` "[US-006] [FR-015] [NFR-014] re-authenticates on the server client, revokes, disables, audits and emails", "[US-006] [NFR-014] wrong TOTP code…MFA kept"; `MfaDisable.test.tsx`; acceptance "[FR-015] disable without a code…refused" | IMPLEMENTED+TESTED (support recovery belongs to 002, FR-192) |
| FR-032 | Full FR/EN coverage (interface, emails) | F-008 | `Sh/i18n/{fr,en}/*.json`, `Sh/i18n/check.ts`, `eslint.config.mjs` (no-literal-string) | `check.test.ts` "[FR-032] [NFR-023] every namespace exists in both languages and is checked"; `custom-message.test.ts` "[FR-032] …"; `npm run i18n:check` | IMPLEMENTED+TESTED (PDFs and rules texts arrive in later slices) |
| FR-033 | Visitor language from the browser; switcher; account language wins | F-008 | `W/i18n/index.ts`, `W/components/LanguageSwitcher.tsx`, `S/identity/language.ts` | `AuthProvider.test.tsx` "[FR-033] [US-015] account language en overrides browser language fr"; `LanguageSwitcher.test.tsx`; `i18n.spec.ts` (fr-BE / de-DE); acceptance "[FR-033] [FR-034] PUT /v1/me/language…" | IMPLEMENTED+TESTED |
| FR-034 | Emails in the user's language at send time | F-008 | `S/identity/mail/mailer.ts`, `triggers/custom-message.ts`, `profile.ts` `setLanguage` | `custom-message.test.ts` "[FR-032] [FR-034] renders English from PROFILE.language…"; `mailer.test.ts`; `language.test.ts` | IMPLEMENTED+TESTED |
| FR-035 | Locale date, time and number formats; kg | F-008 | `Sh/i18n/format.ts` | `format.test.ts` "FR-035 handles 29 Feb 2028", "US-015 formats fr as dd/MM/yyyy", "US-015 weights use the locale separator and a non-breaking space" (IDs **without brackets**, finding m1) | IMPLEMENTED+TESTED (REDUCED: real records in 003/005) |
| FR-036 | Reference values translated; free text never translated | F-008 | `W/components/ui/UserText.tsx`, `Sh/i18n/*/reference.json` | `UserText.test.tsx` "[FR-036] [US-015] renders the text as is with translate=\"no\""; `check.test.ts` | IMPLEMENTED+TESTED (REDUCED: real notes in 003) |
| FR-037 | Usable from 320 px, touch | F-009 | `W/app/Layout.tsx`, `W/styles/*.css`, `W/components/ui/*` | `App.test.tsx`; `ui.test.tsx`; `auth.spec.ts` 320/360 px "NFR-022 NFR-024 FR-037 axe…" | IMPLEMENTED+TESTED (REDUCED: later screens re-run) |
| FR-038 | Installable (manifest, own window) | F-009 | `W/pwa/install.ts`, `apps/web/vite.config.ts` (manifest), `W/pages/settings/SecuritySettings.tsx` (InstallApp) | `manifest.test.ts`; `install.test.ts`; `pwa.spec.ts` "US-016 FR-038 the manifest carries the installability fields…"; Lighthouse `installable-manifest` (`workflows.test.ts`) | COVERED, PENDING EXECUTION (installing on real Android and iOS devices is T062 manual) |
| FR-039 | Opens offline, indicator, disabled actions, input kept | F-009 | `W/pwa/{network-status.ts,OfflineBanner.tsx}`, `W/forms/{useOfflineAwareSubmit,useFormDraft}.ts` | `network-status.test.ts`; `useOfflineAwareSubmit.test.tsx`; `useFormDraft.test.ts`; `SignUp.test.tsx` "[FR-039] [US-017] offline…"; `pwa.spec.ts` "US-017 FR-039 …" | IMPLEMENTED+TESTED (the fixture form from T053 is missing, finding m3) |
| FR-040 | Upload controls offer camera or files | F-009 | `W/components/ui/FilePicker.tsx`, `eslint.config.mjs` (raw file input forbidden) | `FilePicker.test.tsx`; `pwa.spec.ts` "US-015 FR-040 file picker" (wrong US tag, finding m2) | IMPLEMENTED+TESTED (REDUCED: real uploads in 003/007) |
| FR-041 | New-version prompt without losing input | F-009 | `W/pwa/UpdatePrompt.tsx`, `W/forms/dirty-registry.ts` | `UpdatePrompt.test.tsx`; `pwa.spec.ts` "US-016 FR-041 a new version shows the prompt…" (should be tagged US-017, finding m2) | IMPLEMENTED+TESTED |

## User stories (9)

| Req ID | Description | Feature | Code location | Test(s) | Status |
|---|---|---|---|---|---|
| US-001 | Visitor creates an account | F-001 | sign-up handler, pre-signup trigger, `SignUp.tsx` | All 6 Gherkin scenarios: `SignUp.test.tsx` (success, weak password, terms, age, invalid email, neutral existing); `sign-up.test.ts` (existing email); `auth.spec.ts`; acceptance `[US-001]` block | IMPLEMENTED+TESTED (acceptance pending execution) |
| US-002 | Email verification | F-001 | post-confirmation and custom-message triggers, `VerifyEmail.tsx`, `ConsentRecovery.tsx` | `VerifyEmail.test.tsx` (expired code, resend limit); `SignIn.test.tsx` (unconfirmed); `custom-message.test.ts`; acceptance | REDUCED (DISC-1 gate in 002), COVERED, PENDING EXECUTION (manual mailbox) |
| US-003 | Sign in and stay signed in | F-002 | `SignIn.tsx`, lockout and pre/post-auth triggers, `AuthProvider.tsx` | All 4 scenarios: `SignIn.test.tsx`, `lockout.test.ts`, `AuthProvider.test.tsx` (expiry), acceptance lockout | IMPLEMENTED+TESTED (acceptance pending execution) |
| US-004 | Password reset | F-002 | `ForgotPassword.tsx`, `ResetPassword.tsx`, post-confirmation trigger | `ForgotPassword.test.tsx`, `ResetPassword.test.tsx` (5 tests carry the ID), `post-confirmation.test.ts` | COVERED, PENDING EXECUTION (manual mailbox, T062) |
| US-005 | Sign out everywhere, change password | F-002 | `sign-out-all.ts`, `password.ts`, `SecuritySettings.tsx` | `SecuritySettings.test.tsx`, `password.test.ts`, `sign-out-all.test.ts`, acceptance (2 sessions) | IMPLEMENTED+TESTED (acceptance pending execution) |
| US-006 | Authenticator-app MFA | F-003 | `mfa.ts`, `MfaSetup.tsx`, `MfaDisable.tsx`, `SignInMfa.tsx` | All 4 scenarios: `mfa.test.ts`, `MfaSetup.test.tsx`, `MfaDisable.test.tsx`, `SignInMfa.test.tsx`, acceptance `[US-006]` and `scope-down` | IMPLEMENTED+TESTED (acceptance pending execution) |
| US-015 | Whole app in FR or EN | F-008 | i18n catalogues, `format.ts`, `UserText.tsx`, `language.ts` | `i18n.spec.ts`, `AuthProvider.test.tsx`, `format.test.ts`, `UserText.test.tsx`, `check.test.ts` | IMPLEMENTED+TESTED (REDUCED: formats and free text on real records in 003/005) |
| US-016 | Native-like on the phone | F-009 | `Layout.tsx`, manifest, `FilePicker.tsx` | `pwa.spec.ts`, `auth.spec.ts` 320/360 px, `FilePicker.test.tsx`, `manifest.test.ts` | REDUCED (later screens), COVERED, PENDING EXECUTION (device install, T062) |
| US-017 | Offline and update safety | F-009 | `pwa/*`, `forms/*` | `useOfflineAwareSubmit.test.tsx`, `UpdatePrompt.test.tsx`, `pwa.spec.ts` | IMPLEMENTED+TESTED (REDUCED: vaccination form in 005, fixture form missing, finding m3) |

## NFRs verified in 001 (spec table)

| Req ID | Description (001 part) | Code location | Test(s) | Status |
|---|---|---|---|---|
| NFR-001 | p95 latency of the 001 JWT routes | API routes | acceptance "[NFR-001] [SC-009] …p95…" | COVERED, PENDING EXECUTION |
| NFR-002 | Lighthouse CI budget on `/`, `/sign-in`, `/app` | `lighthouserc.json`, `.github/workflows/ci.yml` | `workflows.test.ts` "[NFR-002] …" (3) | IMPLEMENTED+TESTED (CI job runs on the PR) |
| NFR-009 | ASVS L2 authentication and session controls | triggers, `reauth.ts`, `pre-token.ts`, session guard, auth stack | 96 tests carry the ID; `invariants.test.ts`; `asvs-l2.md` | IMPLEMENTED+TESTED; F-2 is closed in code, its formal closure waits for T085 and T086 |
| NFR-010 | 001 routes are self-only | `handler.ts` (no resource id), `T/acceptance/cross-account/registry.ts` `selfOnlyRoutes` | `cross-account-registry.test.ts`; acceptance "[NFR-010] 001 JWT routes need a token and ignore a smuggled sub" | IMPLEMENTED+TESTED |
| NFR-011 | Rate limits on sign-up, resend, password, MFA, sign-out-all, consents; lockout | `S/platform/middleware/rate-limit.ts`, `Sh/identity/limits.ts`, route throttles | `rate-limit.test.ts`, `mfa.test.ts` "[NFR-011] applies the mfa-enable-sub limit", `consents.test.ts`, `api-stack.test.ts` | IMPLEMENTED+TESTED |
| NFR-014 | Audit of 001 security events, 1-year TTL, no secrets | `S/platform/audit.ts`, `Sh/identity/audit-actions.ts` (14 actions) | `audit.test.ts`, `me.test.ts` "[NFR-014] audit actions are the 14…", handler tests | IMPLEMENTED+TESTED |
| NFR-015 | Token validities, session epoch, revocation | auth stack, `session-guard.ts` | `session-guard.test.ts` (19 tests), `auth-stack.test.ts` | IMPLEMENTED+TESTED |
| NFR-021 | No third-party script; QR code made locally | `W/pages/settings/MfaSetup.tsx` (`qrcode`), CSP from 000 | `MfaSetup.test.tsx` "[US-006] [FR-013] [NFR-021] …local QR…"; 000 CSP smoke | IMPLEMENTED+TESTED |
| NFR-022 | WCAG AA on every 001 screen | `W/components/ui/*`, pages | axe in component tests (28 tests carry the ID); `auth.spec.ts` axe matrix | IMPLEMENTED+TESTED (screen-reader spot check in T062) |
| NFR-023 | Externalised strings, completeness check, time-zone safety | `Sh/i18n/check.ts`, `format.ts`, ESLint i18next rule | `check.test.ts`, `format.test.ts` "NFR-023 …" | IMPLEMENTED+TESTED |
| NFR-024 | Supported browsers and widths | Playwright projects | `auth.spec.ts`, `pwa.spec.ts`, `manifest.test.ts`, `App.test.tsx` | IMPLEMENTED+TESTED (Playwright run in the wave 5 gate) |

## Success criteria

001 reuses the IDs SC-001 to SC-009, which slice 000 also uses. The `[SC-002]`, `[SC-004]` and `[SC-005]` tags in `infra/test/invariants.test.ts` are slice 000 criteria, not these ones.

| Req ID | Description | Evidence | Status |
|---|---|---|---|
| SC-001 | Every FR and US maps to a task and to a test whose name carries the ID | This matrix: 24/24 FR, 9/9 US. FR-035 matches only without brackets (m1) | MET, with a naming finding |
| SC-002 | Sign-up, verification and first sign-in in under 3 min on a 360 px phone | T062 moderated try | PENDING (QA) |
| SC-003 | 6th attempt refused for a known and an unknown email | acceptance "[FR-008] [SC-003] …" | COVERED, PENDING EXECUTION |
| SC-004 | Second session refused within 30 s after sign-out-all | acceptance "[FR-010] [NFR-015] sign-out-all…" | COVERED, PENDING EXECUTION |
| SC-005 | 0 axe violations in 3 browsers at 320 and 1280 px; keyboard only | `auth.spec.ts` axe matrix and keyboard flows, component axe tests | IMPLEMENTED+TESTED |
| SC-006 | i18n check 0 missing keys; 0 literal JSX strings | `check.test.ts`, `npm run i18n:check`, `npm run lint` | IMPLEMENTED+TESTED |
| SC-007 | Lighthouse budget and PWA installable | `lighthouserc.json`, `workflows.test.ts` "…asserts the SC-007 budget…" | IMPLEMENTED+TESTED (CI job) |
| SC-008 | ≤ USD 0.50 a month; Essentials is the only paid-plan feature | plan.md "Cost impact"; `invariants.test.ts` (ESSENTIALS, no add-ons, no WAF, no SMS) | IMPLEMENTED (verified by review) |
| SC-009 | p95 ≤ 400 ms for reads and ≤ 800 ms for writes | acceptance "[NFR-001] [SC-009] …" (2) | COVERED, PENDING EXECUTION |

## Clarifications CL-01 to CL-20 (behaviour check; tests carry the FR IDs)

| CL | Implemented in | Behaviour asserted by | Status |
|---|---|---|---|
| CL-01 nonce-gated sign-up | `sign-up.ts`, `pre-signup.ts` | `pre-signup.test.ts`, `sign-up.test.ts` "[CL-01]", acceptance "direct Cognito SignUp…rejected" | OK |
| CL-02 profile and consents at confirmation | `post-confirmation.ts`, `profile.ts` | `post-confirmation.test.ts`, `profile.test.ts` | OK |
| CL-03 existing CONFIRMED or UNCONFIRMED | `sign-up.ts` | `sign-up.test.ts` "[FR-005] [CL-03] …" | OK |
| CL-04 1,000 ms floor | `sign-up.ts`, `resend-code.ts` | `sign-up.test.ts`, `resend-code.test.ts` "[CL-04]" | OK |
| CL-05 password rule, reset residual | `Sh/api/auth.ts`, `ResetPassword.tsx` | `ResetPassword.test.tsx` "[CL-05]" | OK (residual R-01) |
| CL-06 resend cap 5/h | `resend-code.ts`, `custom-message.ts` | `resend-code.test.ts`, `custom-message.test.ts` | OK, confirmed on dev by T061 |
| CL-07 lockout for known and unknown users | `lockout.ts`, `pre-auth.ts` (C2 TTL-lag fix applied) | `lockout.test.ts`, `pre-auth.test.ts` | OK |
| CL-08 session epoch | `session-guard.ts` | `session-guard.test.ts` | OK |
| CL-09 server re-authentication for every factor change | `reauth.ts`, `password.ts`, `mfa.ts` (no `ChangePassword`, no sync route) | `reauth.test.ts`, `password.test.ts`, `mfa.test.ts`, `handler.test.ts` (10 routes) | OK |
| CL-10 email modes, best effort | `mail/mailer.ts` | `mailer.test.ts` | OK |
| CL-11 account language | `language.ts`, `W/i18n/index.ts` | `language.test.ts`, `AuthProvider.test.tsx` | OK |
| CL-12 format helpers | `Sh/i18n/format.ts` | `format.test.ts` | OK |
| CL-13 reference keys and `UserText` | `UserText.tsx`, `reference.json` | `UserText.test.tsx` | OK |
| CL-14 offline and update | `pwa/*`, `forms/*` | hook tests, `pwa.spec.ts` | OK |
| CL-15 install entry, iOS instructions | `pwa/install.ts`, `SecuritySettings.tsx` | `install.test.ts`, `SecuritySettings.test.tsx` "[CL-15]" | OK |
| CL-16 `FilePicker` and lint rule | `FilePicker.tsx`, `eslint.config.mjs` | `FilePicker.test.tsx`, lint | OK |
| CL-17 sign-out and sign-out-all | `W/auth/session.ts`, `sign-out-all.ts` | `SecuritySettings.test.tsx`, `sign-out-all.test.ts` | OK |
| CL-18 token validities | `auth-stack.ts` | `auth-stack.test.ts` | OK |
| CL-19 consent recovery | `session-guard.ts`, `consents.ts`, `ConsentRecovery.tsx`, `post-confirmation.ts` | `consents.test.ts` "[CL-19]", `session-guard.test.ts`, `ConsentRecovery.test.tsx`, `consent-recovery.spec.ts`, acceptance | OK |
| CL-20 access-token scope-down | `pre-token.ts`, `auth-stack.ts` (ESSENTIALS, V2_0, SSM allow-list), ESLint `no-restricted-imports` | `pre-token.test.ts`, `auth-stack.test.ts`, `invariants.test.ts`, `scope-down.acceptance.test.ts` | OK, confirmed on dev by T085 |

## Coverage

- FR: 24/24 implemented. 21 IMPLEMENTED+TESTED (some also have opt-in acceptance tests as an extra layer). 3 COVERED, PENDING EXECUTION: FR-004 and FR-009 need the mailbox steps, FR-038 needs the device install.
- US: 9/9 implemented. All 9 have tests whose name carries the ID. US-002, US-004 and US-016 also need the T062 manual steps.
- NFR: 11/11 of the 001 table covered.
- SC: 5 met or tested, 3 waiting for the dev acceptance run, 1 waiting for QA.
