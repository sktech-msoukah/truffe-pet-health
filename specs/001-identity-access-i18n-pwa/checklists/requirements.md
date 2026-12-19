# Requirements Checklist: 001-identity-access-i18n-pwa

**Purpose**: one checkbox per requirement in scope, used by spec-compliance-reviewer and qa-acceptance-tester. Tick only with evidence (file path, test name, or run link). "Manual" items need the QA report of T062.
**Created**: 2026-12-19
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md) · [tasks.md](../tasks.md) · [data-model.md](../data-model.md) · [contracts/openapi.yaml](../contracts/openapi.yaml)

## Functional requirements (24)

### F-001 Sign-up and email verification

- [ ] CHK001 FR-001 visitor creates an account with email + password; invalid email blocked client-side (T004, T023, T024; tests T052, T054, T055)
- [ ] CHK002 FR-002 password ≥ 12 with a letter and a digit, rule explained on rejection; enforced on sign-up, change and (client) reset (T004, T008, T023, T024, T028, T030)
- [ ] CHK003 FR-003 Terms, Privacy and "15 or older" required before the account exists; versions + timestamp recorded (`PendingSignUp` → `ConsentRecord` terms/privacy/age15); direct Cognito sign-up rejected (T020, T021, T023; T054)
- [ ] CHK004 FR-004 verification code by email, no access until verified, code valid 24 h, resend ≤ 5 per hour (API and trigger) (T022, T023, T024, T027; T054, T061; manual: expired code with the QA mailbox)
- [ ] CHK005 FR-005 existing email: same message (body and ≥ 1 s latency), informational email to the holder, no second account (T014, T023; T054; manual email check if OQ-1 done)
- [ ] CHK006 FR-006 account language from the interface language at sign-up (T021, T023, T024; T054)

### F-002 Sign-in, session and password reset

- [ ] CHK007 FR-007 verified user signs in with email + password and lands in `/app` (T016, T026, T027; T052, T054)
- [ ] CHK008 FR-008 6th attempt within 15 min after 5 failures refused, for known **and** unknown emails, same generic error for unknown email and wrong password (T025, T027; T054)
- [ ] CHK009 FR-009 reset code valid 1 h, identical response for unknown emails, success ends all sessions (global sign-out + `tokensValidAfter`) and sends a security email (T021, T028; unit tests; manual reset with the QA mailbox)
- [ ] CHK010 FR-010 sign out this device; sign out of all devices from settings (second session rejected within 30 s) (T013, T030, T032; T054)
- [ ] CHK011 FR-011 session ≤ 30 days without credentials (refresh 30 d absolute, expired refresh → sign-in) (T016, T041; `auth-stack.test.ts`, `AuthProvider.test.tsx`)
- [ ] CHK012 FR-012 password change needs the current password, compliant new password, security email (T030, T032; T054)

### F-003 Multi-factor authentication (user part)

- [ ] CHK013 FR-013 TOTP enable from settings (QR + manual secret); every later sign-in requires a valid code; wrong code refused; device tracking off (T027, T031, T032, T041; T054)
- [ ] CHK014 FR-015 disable only with password + valid current code (server re-authentication); without a code MFA stays enabled; lost-device text points to support; every MFA change emails (T031, T032; T054)

### F-008 Bilingual FR/EN

- [ ] CHK015 FR-032 every 001 screen, error and email template in FR and EN; check script covers all namespaces; no literal JSX strings (T006, T009, T022; `i18n:check`, lint)
- [ ] CHK016 FR-033 visitors: `fr*` → French, else English; switcher on every page; signed-in: account language prevails and the switcher updates it (T016, T029, T044; T052 `i18n.spec.ts`)
- [ ] CHK017 FR-034 emails and Cognito messages in the language at send time (`PROFILE.language`, else `locale`) (T014, T015, T022, T029; T054)
- [ ] CHK018 FR-035 FR `01/03/2026`, `23,4 kg`; EN `01 Mar 2026`, `23.4 kg`; 24-hour clock; time zone explicit, DST and leap-year tests (T005)
- [ ] CHK019 FR-036 reference values via `reference.*` keys; free text through `UserText` (`translate="no"`), never translated (T006, T018)

### F-009 Responsive installable web app

- [ ] CHK020 FR-037 every 001 screen usable from 320 px, no horizontal scroll at 320/360 px, touch targets ≥ 44 px (T008, T018, T044; T052)
- [ ] CHK021 FR-038 installable on Android, iOS 16.4+, desktop Chromium: manifest fields, icons, standalone; install entry + iOS instructions (T017, T032, T045; Lighthouse; manual devices in T062)
- [ ] CHK022 FR-039 opens offline, offline banner, network actions disabled with explanation, typed input kept (passwords never stored) (T017, T024, T044; T053)
- [ ] CHK023 FR-040 `FilePicker` offers "Take photo" and "Choose files"; raw file inputs banned by lint (T009, T018; T053)
- [ ] CHK024 FR-041 update prompt "A new version is available, reload"; drafts kept or a warning first (T017, T044; T053)

## User stories (9)

- [ ] CHK025 US-001 all 6 scenarios (successful sign-up, weak password, Terms missing, age missing, existing email, invalid email) (T052, T054, T062)
- [ ] CHK026 US-002 all 4 scenarios (verification, expired code, resend limit, unverified user blocked); "first-sign-in disclaimer" re-run by 002 (T052, T054, T062)
- [ ] CHK027 US-003 all 4 scenarios (sign-in, generic error, throttling, session expiry by unit test) (T052, T054, T062)
- [ ] CHK028 US-004 all 3 scenarios (reset with code, unknown email, expired code) (T052, T062 manual mailbox)
- [ ] CHK029 US-005 both scenarios (sign out everywhere, change password) (T052, T054, T062)
- [ ] CHK030 US-006 all 4 scenarios (enable, invalid code, disable, disable without code) (T052, T054, T062)
- [ ] CHK031 US-015 all 5 scenarios (visitor default language, account language prevails, locale formats by unit test, free text by component test, complete coverage) — locale-format and free-text scenarios re-run in 003/005 (T005, T018, T052, T054, T062)
- [ ] CHK032 US-016 small screen on every 001 screen (dashboard/calendar/pet/import re-run in their slices), install, camera capture component (re-run in 003/007) (T052, T053, T062)
- [ ] CHK033 US-017 offline and new-version scenarios on 001 forms and the fixture form (vaccination form re-run in 005) (T053, T062)

## NFRs (001 parts, spec table)

- [ ] CHK034 NFR-002 Lighthouse CI budget on `/`, `/sign-in`, `/app` (LCP ≤ 2.5 s, CLS ≤ 0.1, TBT ≤ 200 ms) (T045)
- [ ] CHK035 NFR-009 ASVS L2 V2/V3 checklist for 001 complete with evidence or accepted residuals (T059)
- [ ] CHK036 NFR-010 001 routes act only on the token `sub`; registry entries "self-only" (T054)
- [ ] CHK037 NFR-011 per-IP and per-email limits on sign-up/resend, per-account limits on password/MFA disable/sign-out-all, lockout for known and unknown users, nonce-gated sign-up, no third-party captcha (T012, T020, T023, T025, T042; T054, T055)
- [ ] CHK038 NFR-014 audit entries for every action of data-model.md §2.7, 1-year TTL, no PII/password/code/token in logs or audit items (T011; `audit.test.ts`, T059)
- [ ] CHK039 NFR-015 access/ID 60 min, refresh 30 d, revocation on, session epoch guard on every JWT route (T013, T041; T054)
- [ ] CHK040 NFR-021 no third-party origin added to the CSP, QR rendered locally, no analytics (T032, T045; 000 smoke CSP)
- [ ] CHK041 NFR-022 axe 0 violations on every 001 screen (Vitest + Playwright), keyboard-only flows, screen-reader spot check (T052, T062)
- [ ] CHK042 NFR-023 namespaces + ICU + check + lint + format helpers with DST/leap tests (T005, T006, T009)
- [ ] CHK043 NFR-024 Chromium, Firefox, WebKit and 320 px projects green on the 001 specs (T052, T053)

## Success criteria

- [ ] CHK044 SC-001 every FR/US maps to a task and a test carrying the ID (T063)
- [ ] CHK045 SC-002 sign-up → verification → first sign-in on a 360 px phone in < 3 min (T062)
- [ ] CHK046 SC-003 lockout identical for known and unknown emails on dev (T054, T061)
- [ ] CHK047 SC-004 sign-out-all effective within 30 s on dev (T054, T061)
- [ ] CHK048 SC-005 axe 0 violations, 3 browsers × 320/1280 px, keyboard-only (T052, T053)
- [ ] CHK049 SC-006 i18n check 0 drift, 0 literal JSX strings (T006, T009)
- [ ] CHK050 SC-007 Lighthouse budget met (T045)
- [ ] CHK051 SC-008 cost added ≤ USD 0.50/month dev; no SMS, WAF, Plus or Essentials-only feature enabled (plan.md Cost impact, T051 invariants)
- [ ] CHK052 SC-009 JWT routes p95 ≤ 400/800 ms warm on dev (T054)

## Design constraints (orchestrator brief)

- [ ] CHK053 Works with no domain: Cognito `COGNITO_DEFAULT` email, callback/logout URLs and CORS from the CloudFront origin, API on `execute-api`; switches to SES/custom hosts through the 000 domain switch only (T041; `auth-stack.test.ts` both modes; T061)
- [ ] CHK054 Cognito Lite plan, TOTP only, no SMS/email MFA, no advanced security (T041, T051)
- [ ] CHK055 IAM: boundary and CFN policies updated with changelog and size table; every role has the boundary; cdk-nag clean (T007, T043, T057)
- [ ] CHK056 Registry: `PendingSignUp` and the unknown-lockout key in `DATA_REGISTRY`; global data model updated (T002, T003, T058)
- [ ] CHK057 ADR-0010 amendment and architecture §6.1 consistent with the implementation (T001, reviewed by spec-compliance-reviewer)
