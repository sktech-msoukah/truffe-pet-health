# Feature Specification: Identity, access, bilingual UI and installable PWA

**Feature Branch**: `001-identity-access-i18n-pwa`
**Created**: 2026-12-19
**Status**: Ready for implementation (updated 2026-12-20: owner decision F-2 → Cognito Essentials + access-token scope-down, CL-09 rewritten, CL-19 consent recovery, CL-20 scope-down, SC-008 reworded)
**Input**: Feature map row 1 (`docs/architecture/feature-map.md` v1.1), product definition v1.1 (F-001, F-002, F-003 part, F-008, F-009), architecture v1.1 §5, §6, §7, §16, ADR-0008, ADR-0010 (amended 2026-12-19 and 2026-12-20), ADR-0012, ADR-0014, slice 000 as delivered, orchestrator brief of 2026-12-19 (no domain yet, expired 12-month free tier, no SMS, no WAF).

## Scope and traceability notes

- Slice 001 owns **24 FRs** and **9 USs** (feature map, per-slice table): FR-001 to FR-013, FR-015, FR-032 to FR-041; US-001 to US-006, US-015, US-016, US-017. They are copied below **verbatim with their original IDs**. No FR or US is renumbered, and no new product ID is created.
- **F-003 is split** (feature map rule 2): FR-013 and FR-015 (user TOTP MFA) are here. FR-014 (staff MFA gate) and US-007 belong to 002. 001 still keeps the Cognito groups and the TOTP capability that 002's gate checks.
- **Scenarios that depend on later slices** (feature map rule 3) are run here in a reduced form and re-run by the owning slice:
  - US-002 "taken to the first-sign-in disclaimer": 001 lands the verified user in the owner area (`/app`). The DISC-1 gate (FR-031) is inserted by 002, which re-runs the scenario end to end.
  - US-015 "Locale formats" and "Free text not translated" use a vaccination and a note, which arrive in 005 and 003. 001 proves the formatting functions, the reference-value mechanism and the `UserText` rendering with unit and component tests. 003/005 re-run the scenarios on real records.
  - US-016 "Small screen" lists the dashboard, calendar, pet profile and import review (004/005/003/007). 001 proves the 320/360 px layout rules on the shell and every 001 screen. Each later slice re-runs it on its screens.
  - US-016 "Camera capture" happens in an import (007). 001 delivers the `FilePicker` component that every upload control MUST use. 003 (pet photo) and 007 (import) re-run the scenario.
  - US-017 "Offline" uses a vaccination form (005). 001 delivers the offline behaviour for every form and proves it on the 001 forms (sign-up, verify); no separate fixture form is added (a static fixture would not exercise the app hooks). 005 re-runs it.
- **Legal documents** (FR-028/FR-029, slice 002): FR-003 needs "the current Terms and Privacy versions". 001 reads the current `LegalDocumentVersion` items (AP-04) and, when none is published yet, records the **baseline sequence 1** for both. 002 MUST publish sequence 1 as the first version of each document (cross-slice contract, recorded in data-model.md). The sign-up form links to `/legal/terms` and `/legal/privacy`; 001 ships placeholder pages there, and 002 replaces them.
- **Account language editing** (FR-016, slice 002): 001 needs the account language for FR-033/FR-034, so it ships the minimal `PUT /v1/me/language`. 002's preferences endpoint MUST reuse the same service function.
- **NFRs verified here** (architecture §16 primary or co-primary for 001): NFR-002 (Lighthouse budget in CI), NFR-009 (authentication and session parts of ASVS L2), NFR-011 (sign-up, sign-in, reset, resend), NFR-014 (sign-in, MFA, password events), NFR-015, NFR-021 (no third-party script on any 001 screen), NFR-022 (all 001 screens), NFR-023 (framework and check), NFR-024 (all 001 screens). NFR-010 is extended (001 routes act only on the caller's own `sub`). NFR-001 gets per-route latency assertions in the acceptance suite.
- **Current constraints** (orchestrator brief, binding): no domain name yet (dev runs on `https://d2u0zjodu9vryo.cloudfront.net` and the `execute-api` URL); the 12-month free tier has expired (always-free offers still apply); no SMS; no AWS WAF; region eu-west-1; one shared account; any recurring cost is listed in plan.md "Cost impact".

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

**F-001 Sign-up and email verification**
- **FR-001** The system MUST allow a visitor to create an account with an email address and a password.
- **FR-002** The system MUST enforce a password policy of at least 12 characters containing at least one letter and one digit, and MUST reject passwords that fail it with an explanation of the rule.
- **FR-003** The system MUST require the visitor, before the account is created, to accept the current Terms of Use and acknowledge the Privacy Policy, and to declare being 15 years of age or older; it MUST record the accepted document versions and the acceptance timestamp.
- **FR-004** The system MUST send a verification code or link to the email address and MUST NOT give access to the application until the address is verified. The code MUST expire after 24 hours, and the user MUST be able to request a new one (at most 5 per hour).
- **FR-005** The system MUST NOT reveal whether an email address is already registered: sign-up with an existing address MUST show the same neutral message as a new sign-up and send an informational email to the existing account holder instead.
- **FR-006** The system MUST set the account language at sign-up from the interface language in use (French if the browser language starts with "fr", otherwise English).

**F-002 Sign-in, session and password reset**
- **FR-007** The system MUST allow a verified user to sign in with email and password.
- **FR-008** After 5 consecutive failed sign-in attempts on an account, the system MUST throttle further attempts for that account for at least 15 minutes, and MUST show the same generic error for an unknown email and a wrong password.
- **FR-009** The system MUST allow a user to reset a forgotten password through a code sent by email, valid for 1 hour; the response to a reset request MUST be identical whether or not the email exists; a successful reset MUST end all existing sessions and send a security notification email.
- **FR-010** The system MUST allow the user to sign out of the current device and, from settings, to sign out of all devices.
- **FR-011** A session MUST remain valid for at most 30 days without re-entering credentials; after that, the user MUST sign in again.
- **FR-012** The system MUST allow a signed-in user to change their password by entering the current password and a new compliant password; a security notification email MUST be sent.

**F-003 Multi-factor authentication (user part)**
- **FR-013** The system MUST allow a user to enable time-based one-time-password (authenticator app) MFA from settings; once enabled, every sign-in MUST require a valid code.
- **FR-015** The system MUST allow a user to disable MFA only after re-entering the password and a valid current code; if the device is lost, recovery MUST go through support after verification of control of the account email (see F-041), and every MFA change MUST trigger a security notification email.

**F-008 Bilingual FR/EN**
- **FR-032** The system MUST provide the complete interface, emails, notifications, generated PDFs, rules texts and legal pages in French and English.
- **FR-033** For visitors, the system MUST choose French if the browser language starts with "fr" and English otherwise, and MUST offer a language switcher on every page; for signed-in users, the account language MUST prevail.
- **FR-034** Emails, notifications and generated documents MUST use the user's language at the time of sending or generation.
- **FR-035** The system MUST format dates, times and numbers according to the language (French: 28/11/2026, 24-hour clock, decimal comma; English: 28 Nov 2026, 24-hour clock, decimal point), and use kilograms for weights.
- **FR-036** Reference values (species, record categories, vaccine valences, countries, statuses) MUST be translated; user-entered free text MUST be shown as entered, never machine-translated.

**F-009 Responsive installable web app**
- **FR-037** The system MUST provide layouts usable from 320 px wide screens to desktop, with every feature available on touch devices.
- **FR-038** The system MUST be installable on the home screen (Android, iOS 16.4+, desktop Chromium browsers) with its own icon, name and standalone window.
- **FR-039** When the device is offline, the system MUST still open, show a clear offline indicator, and disable actions that need the network with an explanation; it MUST NOT lose data the user was typing (the form stays filled until the user retries or leaves).
- **FR-040** On mobile, every upload control MUST offer to take a photo with the camera or pick files.
- **FR-041** When a new version of the application is available, the system MUST invite the user to reload, without losing unsaved form data.

### NFRs in scope (copied)

- **NFR-002** On a mid-range phone over 4G, the dashboard MUST reach Largest Contentful Paint ≤ 2.5 s (p75), Interaction to Next Paint ≤ 200 ms and Cumulative Layout Shift ≤ 0.1; calendar month view with 200 items MUST render in ≤ 1 s.
- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-015** Sessions: access credentials MUST be short-lived (≤ 1 h) and renewed transparently up to the 30-day limit (FR-011), and MUST be revocable (FR-010).
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.

What 001 verifies of each NFR:

| NFR | Part verified in 001 | Verified later |
|---|---|---|
| NFR-002 | Lighthouse CI budget (mobile, simulated 4G) on `/`, `/sign-in` and `/app`: LCP ≤ 2.5 s, CLS ≤ 0.1, TBT ≤ 200 ms (INP proxy); auth screens lazy-loaded | 004, 005 (dashboard, calendar), 011 |
| NFR-009 | password rule, lockout, generic errors, MFA, 60-min tokens, 30-day refresh, revocation, session epoch, re-authentication for MFA disable, Zod on every 001 route, ASVS V2/V3 checklist for 001 | 006, 011 |
| NFR-010 | 001 routes take no resource id; they act only on the JWT `sub`. The cross-account registry gets entries marking them "self only" | every slice |
| NFR-011 | per-IP and per-email limits on sign-up and resend, per-account limits on password change, MFA disable and sign-out-all, Cognito lockout via triggers (known **and** unknown emails), nonce-gated sign-up | 002, 006, 007, 008 |
| NFR-014 | audit entries for sign-up, verification, sign-in attempt/success/locked, password reset and change, sign-out-all, MFA enable/disable, language change; 1-year TTL; no passwords, codes or tokens in logs | 002 |
| NFR-015 | Cognito token validities, session epoch middleware, global sign-out | none |
| NFR-021 | CSP unchanged (no third-party origin), no analytics on 001 screens, QR code rendered locally | 006, 007, 011 |
| NFR-022 | axe 0 violations on every 001 screen (Vitest + Playwright), keyboard-only flows, 44 px targets, visible focus, reduced motion | every slice, 011 audit |
| NFR-023 | catalogue namespaces, ICU formatting, check script extended to every namespace and to email templates, lint rule against literal JSX strings, format helpers with DST/leap tests | every slice |
| NFR-024 | Playwright Chromium, Firefox, WebKit and 320/360 px projects on every 001 screen | 011 |

## User Scenarios & Testing *(mandatory)*

The product user stories are copied verbatim, with their Gherkin. "Implementation notes" give the 001 acceptance details; they never weaken the product text.

### US-001 - Visitor creates an account (Priority: P1)

**US-001** As a visitor, I want to create an account with my email and a password, so that I can store my pets' health records privately. *(FR-001, FR-002, FR-003, FR-005, FR-006)*
```gherkin
Scenario: Successful sign-up [FR-001, FR-003, FR-006]
  Given I am a visitor using a browser set to "fr-FR"
  When I enter "claire@example.com" and the password "Truffe2026abc", tick the Terms, Privacy and "15 or older" boxes and submit
  Then an unverified account is created with language "fr"
  And the accepted Terms and Privacy versions and the timestamp are recorded
  And I see "Vérifiez votre e-mail"

Scenario: Weak password rejected [FR-002]
  When I submit the password "short1"
  Then the account is not created
  And I see that the password needs at least 12 characters, one letter and one digit

Scenario: Terms not accepted [FR-003]
  When I submit the form without ticking the Terms box
  Then the account is not created and the Terms box is flagged as required

Scenario: Age declaration missing [FR-003]
  When I submit the form without ticking "I am 15 or older"
  Then the account is not created and the age box is flagged as required

Scenario: Email already registered [FR-005]
  Given an account exists for "marc@example.com"
  When a visitor signs up with "marc@example.com"
  Then the visitor sees the same message as for a new sign-up
  And the existing account holder receives an email saying someone tried to sign up with their address
  And no second account is created

Scenario: Invalid email format [FR-001]
  When I enter "claire@" as email
  Then I see "Enter a valid email address" and nothing is submitted
```
**Why this priority**: entry point of the product (journey J1).
**Independent Test**: `POST /v1/auth/sign-up` handler and pre-sign-up trigger unit tests; sign-up page component tests; Playwright flow with mocked network; acceptance test against dev (sign-up through the API, then `AdminConfirmSignUp`, then the PROFILE and CONSENT items are checked).
**Implementation notes**: the client validates first (same Zod schema as the server). Consents are recorded server-side before Cognito `SignUp` is called (CL-01, CL-02). The response is `202` with the same body and a minimum latency floor on every path (CL-04).

### US-002 - New user verifies the email address (Priority: P1)

**US-002** As a new user, I want to verify my email address, so that my account is activated and reminders reach me. *(FR-004)*
```gherkin
Scenario: Verification succeeds [FR-004]
  Given I signed up less than 24 hours ago
  When I enter the code received by email
  Then my account is verified and I am taken to the first-sign-in disclaimer

Scenario: Expired code [FR-004]
  Given my code was sent more than 24 hours ago
  When I enter it
  Then I see that the code has expired and I can request a new one

Scenario: Resend limit [FR-004]
  Given I have requested 5 codes in the last hour
  When I request another one
  Then no email is sent and I am told to try again later

Scenario: Unverified user cannot use the app [FR-004]
  Given my account is not verified
  When I sign in with the correct password
  Then I am asked to verify my email and cannot access any pet data
```
**Independent Test**: post-confirmation trigger and custom-message trigger unit tests (resend cap), resend endpoint tests, verify page component tests, acceptance (unconfirmed user gets `UserNotConfirmedException` and no token).
**Implementation notes**: "taken to the first-sign-in disclaimer" lands on `/sign-in?verified=1` then `/app` in 001; 002 inserts the DISC-1 gate (scope notes). Cognito codes are valid 24 h (Cognito fixed value) and cannot be shortened or extended.

### US-003 - User signs in and stays signed in (Priority: P1)

**US-003** As a user, I want to sign in securely and stay signed in on my phone, so that I can check my pets quickly. *(FR-007, FR-008, FR-011)*
```gherkin
Scenario: Successful sign-in [FR-007]
  Given I have a verified account without MFA
  When I sign in with the right email and password
  Then I land on my dashboard

Scenario: Wrong password, generic error [FR-008]
  When I sign in with a wrong password
  Then I see "Email or password incorrect"
  And signing in with an unknown email shows exactly the same message

Scenario: Throttling after repeated failures [FR-008]
  Given 5 consecutive failed attempts on my account
  When I try again within 15 minutes, even with the right password
  Then the attempt is refused with a "too many attempts, try later" message

Scenario: Session expiry [FR-011]
  Given I signed in 31 days ago on this device and have not re-entered credentials
  When I open the app
  Then I am asked to sign in again
```
**Independent Test**: pre-auth/post-auth trigger unit tests (known and unknown users), sign-in page tests with Amplify mocked, Auth stack assertions (token validities), acceptance (5 wrong passwords then the right one is refused; an unknown email gets the same lockout message after 5 attempts).
**Implementation notes**: "dashboard" is `/app` until 005 delivers the dashboard. The session-expiry scenario is proven by a unit test of the session layer (expired refresh token → sign-in screen) plus the Cognito refresh validity assertion; a 31-day wait is not automated.

### US-004 - User resets a forgotten password (Priority: P1)

**US-004** As a user who forgot my password, I want to reset it by email, so that I can regain access. *(FR-009)*
```gherkin
Scenario: Reset with valid code [FR-009]
  Given I requested a reset less than 1 hour ago
  When I enter the emailed code and a compliant new password
  Then my password is changed, all my other sessions are ended and I receive a security email

Scenario: Unknown email [FR-009]
  When I request a reset for "nobody@example.com"
  Then I see the same confirmation message as for an existing account and no email reveals anything

Scenario: Expired reset code [FR-009]
  Given my code is older than 1 hour
  When I use it
  Then the reset is refused and I can request a new code
```
**Independent Test**: post-confirmation trigger (`PostConfirmation_ConfirmForgotPassword`) unit tests, forgot/reset pages tests, manual QA with a real mailbox (codes cannot be read by automation in dev).

### US-005 - User signs out (everywhere) and changes the password (Priority: P2)

**US-005** As a user, I want to sign out (everywhere if needed) and change my password, so that I keep control of my account. *(FR-010, FR-012)*
```gherkin
Scenario: Sign out everywhere [FR-010]
  Given I am signed in on my phone and my laptop
  When I choose "Sign out of all devices" on my laptop
  Then both sessions end and the phone asks me to sign in on next use

Scenario: Change password requires current password [FR-012]
  When I enter a wrong current password and a new password
  Then the change is refused
  When I enter the right current password and a compliant new password
  Then the password is changed and I receive a security notification email
```
**Independent Test**: `POST /v1/me/sign-out-all` and `POST /v1/me/password` handler tests, session-guard middleware tests, acceptance with two SRP sessions (the second session's access token gets `401` on `/v1/me/session` right after sign-out-all, and its refresh fails).

### US-006 - User protects the account with an authenticator app (Priority: P2)

**US-006** As a security-minded user, I want to protect my account with an authenticator app, so that a stolen password is not enough. *(FR-013, FR-015)*
```gherkin
Scenario: Enable MFA [FR-013]
  Given I am in Security settings
  When I scan the QR code and enter a valid code from my authenticator
  Then MFA is enabled and my next sign-in asks for a code

Scenario: Invalid code at sign-in [FR-013]
  Given MFA is enabled
  When I sign in with the right password and a wrong code
  Then access is refused

Scenario: Disable MFA [FR-015]
  When I disable MFA after entering my password and a valid code
  Then MFA is disabled and I receive a security notification email

Scenario: Disable MFA without code refused [FR-015]
  When I try to disable MFA without a valid code
  Then MFA stays enabled
```
**Independent Test**: `POST /v1/me/mfa/setup`, `POST /v1/me/mfa/enable` and `POST /v1/me/mfa/disable` handler tests, security settings page tests, acceptance with `otplib` generating TOTP codes from the secret returned by `POST /v1/me/mfa/setup` (server `AssociateSoftwareToken`), and proof that the web access token cannot call `AssociateSoftwareToken` directly (CL-20).
**Implementation notes**: the "device lost" path shows the support contact (open question OQ-3) and is handled by 002 (FR-192 reset MFA).

### US-015 - Owner uses the whole app in FR or EN (Priority: P1)

**US-015** As a French- or English-speaking owner, I want the whole app in my language, so that I understand every rule and reminder. *(FR-032, FR-033, FR-034, FR-035, FR-036)*
```gherkin
Scenario: Default language for visitors [FR-033]
  Given my browser language is "fr-BE"
  When I open the landing page
  Then it is displayed in French
  Given my browser language is "de-DE"
  Then it is displayed in English

Scenario: Account language prevails [FR-033, FR-034]
  Given my account language is English and my browser is French
  When I sign in
  Then the app is in English and my emails are in English

Scenario: Locale formats [FR-035]
  Given a vaccination on 2026-03-01 and a weight of 23.4 kg
  Then French shows "01/03/2026" and "23,4 kg"
  And English shows "01 Mar 2026" and "23.4 kg"

Scenario: Free text not translated [FR-036]
  Given I wrote the note "Allergique au poulet"
  When I switch to English
  Then the category "Allergy" is translated but the note stays "Allergique au poulet"

Scenario: Complete coverage [FR-032]
  When the automated check scans the French and English catalogues
  Then no interface string, email template or PDF label is missing in either language
```
**Independent Test**: shared format tests (exact strings above), `UserText` and reference-value component tests, catalogue check (all namespaces incl. `email`), Playwright with `locale: 'fr-BE'` and `'de-DE'`, acceptance (account `en` + browser `fr` → UI `en`; custom-message trigger renders `en`).

### US-016 - Marc uses the app on the phone like a native app (Priority: P2)

**US-016** As Marc, I want to use the app on my phone like a native app, so that I can tick a treatment as done in the garden. *(FR-037, FR-038, FR-040)*
```gherkin
Scenario: Small screen [FR-037]
  Given a 360 px wide phone
  When I open the dashboard, calendar, a pet profile and the import review
  Then every element is readable and operable without horizontal scrolling

Scenario: Install [FR-038]
  Given I use Chrome on Android
  When I choose "Install"
  Then Truffe appears on my home screen and opens in its own window

Scenario: Camera capture [FR-040]
  Given I am on a phone
  When I tap "Add files" in an import
  Then I can choose "Take photo" or "Choose files"
```
**Independent Test**: Playwright 320/360 px projects (no horizontal scroll, `scrollWidth <= clientWidth`) on every 001 screen; manifest installability test (name, short_name, icons 192/512 + maskable, `display: standalone`, `start_url`, `scope`, `id`) and a Lighthouse installability check; `FilePicker` component test.

### US-017 - User with a poor connection keeps what was typed (Priority: P2)

**US-017** As a user with a poor connection, I want clear behaviour offline and on updates, so that I never lose what I typed. *(FR-039, FR-041)*
```gherkin
Scenario: Offline [FR-039]
  Given I am filling a vaccination form
  When the connection drops and I tap "Save"
  Then I see "You are offline, try again when connected" and my input is kept

Scenario: New version [FR-041]
  Given a new version is deployed while I use the app
  Then I see "A new version is available, reload" and reloading keeps my unsaved form input or warns me first
```
**Independent Test**: hook and component tests (`useNetworkStatus`, `useOfflineAwareSubmit`, `useFormDraft`, `UpdatePrompt`), Playwright with `context.setOffline(true)` on the 001 forms (sign-up, verify), and a simulated `onNeedRefresh`.

### Edge Cases

- **Direct Cognito `SignUp` call** (bypassing the API): the pre-sign-up trigger finds no matching pending sign-up nonce and rejects it. No account exists without recorded consents (FR-003).
- **Sign-up with an existing UNCONFIRMED email**: the stale unconfirmed Cognito user is deleted and the sign-up is replayed with the new password and consents; the response stays neutral (CL-03). Since 2026-12-20 (CL-03 amendment) the delete and replay run in an asynchronous worker after the neutral answer; the new verification code arrives a few seconds later, as on the other paths.
- **Sign-up with an existing CONFIRMED email**: neutral `202`, informational email to the holder in the holder's account language, no second account (FR-005).
- **Timing side channel on sign-up**: every path answers after the same minimum latency floor (CL-04).
- **Confirmation after the pending sign-up record expired** (only possible through a direct Cognito resend, or a post-confirmation failure): the post-confirmation trigger finds no consents, logs `SIGNUP_RECORD_MISSING` and creates no profile. At first sign-in the API answers `409 TERMS_ACCEPTANCE_REQUIRED` (`reason: consents_missing`) and the app shows the consent screen; `POST /v1/me/consents` creates the profile with three consent records, then the app is usable (CL-19, superseding the earlier "401 until the user signs up again"). The UI never offers resend once the pending record has expired: it tells the user to sign up again.
- **Direct Cognito self-service call with a web access token** (`ChangePassword`, `SetUserMFAPreference`, `AssociateSoftwareToken`, `DeleteUser`, `GlobalSignOut`, `UpdateUserAttributes`): refused by Cognito because the token has no `aws.cognito.signin.user.admin` scope (CL-20).
- **Server re-authentication side effects** (password change, MFA setup/enable/disable): it runs the pre-auth and post-auth triggers, so a wrong password counts for the lockout and a correct one resets it and is audited as `auth.signin.success`; for an MFA user the abandoned challenge of a password change counts as one attempt (like an abandoned sign-in). Accepted: they are real password checks, rate-limited at 5 per 15 min.
- **Unknown email at sign-in**: Cognito invokes the pre-auth trigger with `userNotFound = true` (because `PreventUserExistenceErrors` is on). The trigger keeps an attempt counter keyed by the email HMAC, so the "too many attempts" message appears for unknown emails as well and reveals nothing (CL-07).
- **Abandoned sign-in** (password typed, never submitted to Cognito): not counted. A started SRP exchange that is abandoned counts as a failure (ADR-0010 consequence, accepted).
- **Wrong TOTP code at sign-in**: counts as a failed attempt (no post-auth reset).
- **Token refresh**: Cognito does not invoke the pre-auth trigger on refresh, so refreshes never count as attempts.
- **Access token still valid after sign-out-all** (API Gateway does not check Cognito revocation): the session-epoch middleware rejects any token whose `iat` is before `tokensValidAfter` (cache ≤ 30 s, so revocation takes effect within 30 s).
- **Password reset while signed in elsewhere**: the post-confirmation trigger runs a global sign-out and bumps `tokensValidAfter` (FR-009).
- **MFA disable with a wrong password or code**: refused, MFA stays enabled; the failed attempt counts for the lockout (it goes through Cognito authentication).
- **Lost authenticator**: no self-service recovery; the screen explains the support path (FR-015, 002 FR-192).
- **Cognito default email daily cap** (dev, no domain): 50 emails per day **per AWS account**, shared by dev and prod, reset at 09:00 UTC, not adjustable. Exceeding it returns `LimitExceededException`; the UI shows "We cannot send the email right now, try again later" (CL-10). Prod always has a domain and sends through SES.
- **No SES sender configured in dev** (`fallbackFromEmail` unset): security and informational emails (FR-005, FR-009, FR-012, FR-015) are skipped with a `SecurityEmailSkipped` metric and a warning log; the user flows still succeed (open question OQ-1).
- **SES sandbox** (dev fallback identity): app emails reach only verified recipient addresses; a rejection is logged (`SecurityEmailFailed`) and never fails the user flow.
- **Offline during sign-in or sign-up**: submit disabled with the offline explanation; typed email and ticked boxes kept; passwords and codes are never persisted to storage.
- **Update available while a form is dirty**: the prompt says unsaved input will be restored, drafts are already in session storage; if a field is excluded from drafts (password, code), the prompt warns before reloading.
- **iOS install**: no `beforeinstallprompt` on Safari; the install entry shows "Share, then Add to Home Screen".
- **Native shell (v2)**: the service worker and the install entry are disabled (ADR-0008, existing `isNativeShell`).

## Requirements *(mandatory)*

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| # | Refines | Decision |
|---|---|---|
| CL-01 | FR-001, FR-003, FR-005, FR-006, NFR-011 | Sign-up goes only through the public `POST /v1/auth/sign-up` (body: email, password, `acceptTerms`, `acceptPrivacy`, `ageConfirmed` all `true`, `locale` `fr|en`, optional `timeZone` IANA). Before calling Cognito, the handler writes a **pending sign-up** item keyed by the email HMAC with the resolved Terms/Privacy sequences, the age declaration, the language, the time zone, the acceptance timestamp and a random nonce (TTL 7 days). Cognito `SignUp` receives the nonce in `ClientMetadata`. The pre-sign-up trigger rejects any sign-up whose nonce does not match a fresh (≤ 5 min) pending item. This replaces the HMAC token of ADR-0010 (amended): same guarantee, no extra secret. |
| CL-02 | FR-003 | At confirmation, the post-confirmation trigger creates `PROFILE` (status `active`, `language`, `timeZone` (default `Europe/Paris`), `homeCountry` `FR`, `tokensValidAfter` = confirmation time, `mfaEnabled` false, email HMAC lookup key), one `ConsentRecord` per document (`terms`, `privacy`, `age15`) with the **original acceptance timestamp** and sequence, then deletes the pending item. Idempotent (conditional puts). |
| CL-03 | FR-005 | `UsernameExistsException`: `AdminGetUser`. CONFIRMED → informational email to the holder (holder's language), delete the pending item, neutral `202`. UNCONFIRMED → `AdminDeleteUser`, then one replay of `SignUp`; neutral `202`. **Amended 2026-12-20 (T061 rerun 2, se-architect)**: the UNCONFIRMED delete + replay is **asynchronous**. The handler (pending item already written with a fresh nonce, CL-01) invokes `truffe-pet-health-<env>-identity-signup-replay` with `InvocationType: Event` (payload: email, password, `locale`, `timeZone`, nonce; about 30 ms), records `path = existing_unconfirmed`, and answers the neutral `202` at the floor. The worker: `AdminGetUser` → still `UNCONFIRMED`? → `AdminDeleteUser` → `SignUp` with the same nonce (`ClientMetadata`; the ≤ 5 min gate of the pre-sign-up trigger holds because the async event max age is 60 s); `CONFIRMED` meanwhile → no-op (log `SIGNUP_REPLAY_SKIPPED`), never delete a confirmed user. Async config: `retryAttempts: 0`, `maxEventAge: 60 s`, **no on-failure destination and no DLQ** (the payload carries a password and must never be persisted in a customer-visible store); the worker never logs the event. Worker failures (Cognito error, `LimitExceededException` → sets the email-cap flag as today, nonce expired) are logged `SIGNUP_REPLAY_FAILED` (`errorName`, no PII) and rethrown so the Lambda `Errors` metric feeds the `identity-errors` alarm; the user has to sign up again (pending item kept). If the `Invoke` call itself fails the handler logs `SIGNUP_REPLAY_ENQUEUE_FAILED` and still answers the neutral `202` (a 503 only on this path would be a signal). **Why delete + replay is kept** (and `ResendConfirmationCode` with the new password ignored was rejected): the last submitter, who is the one able to read the code, must own the password. With a plain resend, whoever registered first keeps his password, so an attacker who pre-registers a victim's address takes the account over as soon as the victim confirms it (account pre-hijacking); closing that needs a forced reset at confirmation (`AdminResetUserPassword` in post-confirmation, a pre-auth gate for the failure case, one more Cognito email) and makes the legitimate user's just-chosen password fail at first sign-in. **Accepted residuals**: the password transits the Lambda async queue (AWS-managed, encrypted at rest, ≤ 60 s); a replay failure is silent for the user (he gets no code and retries; it is logged and alarmed); the first code sent to the stale user stops working once the worker runs (unchanged from the synchronous version). |
| CL-04 | FR-005, NFR-009 | Every `POST /v1/auth/sign-up` and `POST /v1/auth/resend-code` response (success, existing account, rate-limited excepted) is sent no earlier than **1,000 ms** after the request started, and has the same body. **Amended 2026-12-20** (code-review-2 m2/n5, se-architect decision): on the CONFIRMED path (CL-03) the informational email to the holder is raced against a **600 ms cap** (`INFORMATIONAL_SEND_CAP_MS`) so that the slow path stays inside the floor; when the cap wins the response is not delayed and the send is **not awaited**. **Accepted residual**: if SES (or the mailer's SSM sender lookup on a cold start) needs longer than the time left before the floor, Lambda may freeze the environment with the send in flight; the email is then sent late on the next thaw or lost if the environment is recycled, and its `SecurityEmailFailed` log/metric can land in a later invocation. Accepted because the email is informational and best effort by design (CL-10), FR-005 asks for no delivery guarantee, the holder is not locked out and can still sign in or reset the password, and the neutral response (the actual FR-005/NFR-009 control) is unaffected. SQS hand-off was rejected (extra queue, consumer Lambda, DLQ and IAM for an informational email). The handler emits a `SignUpAttemptEmailDeferred` metric when the cap wins (backend-developer follow-up); revisit with SQS if that metric exceeds about 5% of existing-account sign-ups on dev or prod. The floor is a minimum only: the UNCONFIRMED path (`AdminDeleteUser` + replayed `SignUp`) and a cold start can exceed 1,000 ms; the p99 of the new-email, existing-confirmed and existing-unconfirmed paths is measured on dev (T061) and any path whose p99 exceeds the floor by more than 200 ms reopens this clarification (raise the floor or restructure the path). **Re-amended 2026-12-20 (T061 arbitration, se-architect)**: the requirement is **indistinguishability between paths** (FR-005/NFR-009), not an absolute latency; the client-side 1,200 ms flag is withdrawn (it includes network and API Gateway time, about 100 ms, common to all paths). T061 measured new 1,052-1,215 ms and existing-unconfirmed 1,257-1,265 ms: the unconfirmed path (`UsernameExists` + `AdminGetUser` + `AdminDeleteUser` + replayed `SignUp`, no `ResendConfirmationCode`) does about 1,150 ms of work, above the floor, so it leaks about +150 ms. Decision: (a) the floor becomes **1,500 ms** (`NEUTRAL_RESPONSE_FLOOR_MS`, sign-up and resend-code; UX cost accepted, the form shows a busy state); restructuring was rejected because every Cognito call on that path is needed and a background replay would answer before the account exists; (b) the handler logs and emits `SignUpWorkMs` (time spent before the floor wait) with a `path` dimension (`new`, `existing_confirmed`, `existing_unconfirmed`, `error`), internal to CloudWatch only (T087). **Acceptance criterion** (dev, n >= 10 per path, from interleaved calls): (1) server-side max `SignUpWorkMs` of every path <= floor - 150 ms (1,350 ms), so every path is padded to the floor; (2) client-side median difference between any two paths < 50 ms. Cold-start init runs before `startedAt` and is path-independent, so it is not part of the criterion. A breach of (1) or (2) reopens this clarification. The per-IP and per-email limits of ADR-0012 stay unchanged for the measurement (they are code constants, not config; no dev override and no bypass header). **Re-amended 2026-12-20 (T061 rerun 2, se-architect)**: the rerun after T087 failed (client p50 new 1,568 / confirmed 1,581 / unconfirmed 1,941 ms; server max `SignUpWorkMs` 3,177 / 2,686 / 3,101 ms). Two distinct findings: (i) the UNCONFIRMED path does structurally more work (a second `SignUp` with its triggers, plus `AdminDeleteUser`) and leaks about +360 ms at the median; (ii) rare spikes (first SDK/TLS use in a fresh environment, Cognito tail latency) above any reasonable floor occur on **every** path. Decision: (a) fix (i) structurally with the asynchronous replay of CL-03 (amended), so that the UNCONFIRMED path does `SignUp` (fails) + `AdminGetUser` + async `Invoke`, the same shape as the CONFIRMED path (`SignUp` fails + `AdminGetUser` + capped send); the floor stays **1,500 ms** (no raise to 2.5 s); (b) treat (ii) as path-independent noise: a single slow answer cannot be attributed to a path because all paths produce them at a similar rate, so the criterion uses robust statistics instead of the maximum. **Acceptance criterion (replaces the previous one; dev, n >= 12 per path, interleaved calls, server `SignUpWorkMs` from Logs Insights and client latency)**: (1) **padding**: p90 of `SignUpWorkMs` of every path <= floor - 150 ms (1,350 ms); (2) **spikes uniform**: samples with `SignUpWorkMs` > 1,350 ms are at most 2 per path (≤ about 15%), and the server median `SignUpWorkMs` of every path is <= 1,350 ms; (3) **indistinguishable**: client median difference between any two paths < 50 ms, and client p75 difference < 100 ms. The rule "max `SignUpWorkMs` <= floor - 150 ms" is **withdrawn** (unattainable at any floor because of (ii), and not a path signal). Samples answered `503 EMAIL_DELIVERY_UNAVAILABLE` (email-cap flag) are excluded and the run is stopped. A breach of (1), (2) or (3) reopens this clarification; the next lever is to move the CONFIRMED informational send to the same async worker pattern, not a higher floor. |
| CL-05 | FR-002 | Password rule in one shared Zod schema: length 12 to 256, at least one Unicode letter (`\p{L}`), at least one digit. Cognito's own policy stays "min 12, digits" (it cannot express "a letter"); the server-side checks in sign-up, change password and the client checks cover "a letter". Reset (`ConfirmForgotPassword`) is a direct Cognito call: the client enforces the rule, and Cognito still enforces length and digit (residual: a reset password without a letter is possible only by calling Cognito directly; accepted and logged in the ASVS checklist). |
| CL-06 | FR-004, NFR-011 | Resend goes through `POST /v1/auth/resend-code` (per-IP 20/h, per-email 5/h) which calls `ResendConfirmationCode` only when a pending sign-up item exists (it refreshes its TTL). The custom-message trigger also counts `CustomMessage_ResendCode` per user (5 per rolling hour) and fails the request above it, so a direct Cognito call cannot exceed 5/h either (to be confirmed on dev, T061). |
| CL-07 | FR-008, NFR-011, NFR-014 | Lockout in the pre-auth trigger: known user → `USER#<sub>/LOCKOUT`; unknown user (`userNotFound`) → `LOCKOUT#<emailHmac>/LOCKOUT`. Each attempt increments `failedAttempts`; at 5, `lockedUntil` = now + 15 min; attempts before `lockedUntil` are denied with the error `TOO_MANY_ATTEMPTS` (no increment); after it, the counter restarts at 1. Post-auth deletes the known user's lockout item. The client shows "Too many attempts. Try again in 15 minutes." for that error and "Email or password incorrect" for `NotAuthorizedException`, identical for unknown emails. TTL 24 h. Cognito's built-in exponential lockout stays on underneath. |
| CL-08 | FR-009, FR-010, NFR-015 | Session epoch: `PROFILE.tokensValidAfter`. Every JWT route (all slices) passes through the `sessionGuard` middleware: `status != active`, or token `iat` < `tokensValidAfter` (compared at second precision: `iat < floor(tokensValidAfter_ms / 1000)`) → `401 UNAUTHORIZED`; no profile → `409 TERMS_ACCEPTANCE_REQUIRED` (`reason: consents_missing`) except on `POST /v1/me/consents` (CL-19, amended 2026-12-20; was 401). Bumped by sign-out-all, password reset, and by 002's deletion. |
| CL-09 | FR-012, FR-013, FR-015 | **Rewritten 2026-12-20** (owner decision F-2, ADR-0010 amendment 2; the 2026-12-19 text with client-side enable + `POST /v1/me/mfa/sync` and `ChangePassword` with the caller's token is superseded). Web access tokens no longer carry `aws.cognito.signin.user.admin` (CL-20), so every change to an authentication factor is done by `api-identity` after a **server re-authentication**: `AdminInitiateAuth` `ADMIN_USER_PASSWORD_AUTH` on the dedicated server app client (`SERVER_CLIENT_ID`). A wrong password or code → `400 INVALID_CREDENTIALS`; the pre-auth lockout denial → `429 RATE_LIMITED`; any tokens obtained are revoked (`RevokeToken`) before answering. **Password change** `POST /v1/me/password {currentPassword, newPassword}`: `PasswordSchema` check, re-authentication proves the current password (tokens, or a `SOFTWARE_TOKEN_MFA` challenge for an MFA user: the password is proven, the challenge is abandoned and the code is **not** asked, FR-012 requires only the current password), then `AdminSetUserPassword (Permanent=true)`, security email, audit `auth.password.changed`. `AdminSetUserPassword` is chosen over `ChangePassword`: `ChangePassword` needs an admin-scoped access token, which an MFA user's re-authentication cannot return without a code. **MFA enable** (two calls, the password typed once and kept in component memory only): `POST /v1/me/mfa/setup {password}` → `AdminGetUser` (TOTP already on → `409 MFA_ALREADY_ENABLED`), re-authentication (MFA off, so tokens come back), `AssociateSoftwareToken` with the server-client access token, revoke, return `{ secretCode }`; the client builds the `otpauth://` URI and the QR locally; `POST /v1/me/mfa/enable {password, code}` → re-authentication, `VerifySoftwareToken` (wrong code → `400 INVALID_CREDENTIALS`), `AdminSetUserMFAPreference` (TOTP enabled, preferred), revoke, `PROFILE.mfaEnabled = true`, audit `auth.mfa.enabled`, email. **MFA disable** unchanged: `POST /v1/me/mfa/disable {password, code}` (re-authentication + `SOFTWARE_TOKEN_MFA` challenge answered, revoke, `AdminSetUserMFAPreference` disabled, profile, audit, email). These replace the generic `POST /v1/me/security-events` of architecture §6.1 and the removed `POST /v1/me/mfa/sync`. |
| CL-10 | FR-004, FR-009 | Email sending modes: Cognito messages (verification, resend, reset) use Cognito's default sender without a domain and SES (`withSES`) with a domain (000 switch, unchanged). App emails (FR-005 informational, FR-009/FR-012/FR-015 security) use SES v2 `SendEmail` from the Messaging sender (`fallbackFromEmail` in dev fallback, `no-reply@<mail domain>` with a domain), FR/EN templates, no tracking, best effort: failures are logged with a metric and never fail the user flow. |
| CL-11 | FR-033, FR-034, FR-006 | Language: visitors per FR-033 (existing `resolveVisitorLang`). After sign-in, `GET /v1/me/session` returns the account language, which overrides the UI language. The switcher, when signed in, calls `PUT /v1/me/language`, which updates `PROFILE.language` and the Cognito `locale` attribute (used by the custom-message trigger when no profile exists yet). Every email renders in the language read at send time. |
| CL-12 | FR-035 | Formatting helpers in `packages/shared/src/i18n/format.ts` (used by web, emails, PDFs): dates fr `dd/MM/yyyy`, en `dd MMM yyyy`; times 24 h `HH:mm` in both; numbers with the locale decimal separator; weights `formatWeightKg(23.4, lang)` → `23,4 kg` / `23.4 kg` (non-breaking space). Built on `Intl`, time-zone explicit, never the host zone. |
| CL-13 | FR-036 | Reference values are i18n keys (`reference.<domain>.<code>`), resolved by `t()`; free text is rendered through `<UserText>` (`translate="no"`, original `lang` unknown, no `t()` call), so browsers do not machine-translate it either. |
| CL-14 | FR-039, FR-041 | Offline: `useNetworkStatus` (`navigator.onLine` + `online`/`offline` events), a persistent `OfflineBanner` (`role="status"`), `NetworkAction` buttons disabled with the explanation `aria-describedby`, `useOfflineAwareSubmit` that refuses a submit while offline with "You are offline, try again when connected" and keeps the form state, `useFormDraft` that mirrors non-sensitive fields to `sessionStorage` (cleared on successful submit or explicit leave; passwords, codes and secrets are never stored). Update: `UpdatePrompt` subscribes to `onNeedRefresh`; "Reload" calls `updateServiceWorker()` after drafts are flushed; if a dirty form has excluded fields it asks for confirmation first. |
| CL-15 | FR-038 | Install: manifest checked for installability; a settings entry "Install the app" uses `beforeinstallprompt` where supported, and shows the iOS "Share, then Add to Home Screen" instructions on iOS Safari. |
| CL-16 | FR-040 | `FilePicker` component: two actions, "Take photo" (`<input type="file" accept="image/*" capture="environment">`) and "Choose files" (`accept` per caller, default `image/*,application/pdf`, `multiple` per caller). Every upload control of later slices MUST use it (lint rule forbids raw `<input type="file">` outside the component). |
| CL-17 | FR-010 | "Sign out" (this device) is Amplify `signOut()` (local tokens removed, refresh token revoked). "Sign out of all devices" is `POST /v1/me/sign-out-all` (`AdminUserGlobalSignOut` + `tokensValidAfter` bump + audit), then local `signOut()`. |
| CL-18 | FR-011, NFR-015 | Tokens: access and ID 60 min, refresh 30 days (absolute, from sign-in; refresh-token rotation off), revocation on, device tracking off (so MFA is asked on every sign-in, FR-013). Amplify keeps tokens in `localStorage` (required to stay signed in across app restarts, FR-011); the strict CSP is the XSS control. |
| CL-19 | FR-003, FR-006, NFR-015 | **Consent recovery at first sign-in** (2026-12-20, data-model review N1). A Cognito user can be `CONFIRMED` without a PROFILE when its pending sign-up was lost (TTL expiry, or a post-confirmation failure). Such a user has not used the account yet, so FR-003 still holds if consents are recorded before any other use. The post-confirmation trigger first reads the profile (a retry → info log, return); on a genuine miss it logs `SIGNUP_RECORD_MISSING` (no PII) and creates nothing. The session guard (CL-08) answers **`409 TERMS_ACCEPTANCE_REQUIRED`** with `details.reason = "consents_missing"` (instead of 401) when the token is valid but no PROFILE exists, on every JWT route except `POST /v1/me/consents`. `status != active` and the `tokensValidAfter` check stay `401`. `POST /v1/me/consents {acceptTerms, acceptPrivacy, ageConfirmed (all true), locale, timeZone?}` (same Zod rules as sign-up): `AdminGetUser(username)` for the verified email → email HMAC, current legal versions, the `createProfileWithConsents` transaction without the pending-item delete, `acceptedAt = now`, `source: "first-sign-in"`; idempotent (profile already there → 200 with the current session, nothing written); audit `auth.consents.recorded`; limit `consents-sub` 5 per 15 min. The web client routes any `TERMS_ACCEPTANCE_REQUIRED` with `reason = consents_missing` to a consent screen that reuses the sign-up consent fields, then retries `GET /v1/me/session`. 002's FR-029 gate reuses the same code with another `reason`. |
| CL-20 | FR-010, FR-012, FR-013, FR-015, NFR-009 | **Access-token scope-down** (2026-12-20, ASVS F-2, ADR-0010 amendment 2). Pool on the **Essentials** plan; a pre-token-generation trigger (`V2_0`) puts `aws.cognito.signin.user.admin` in `accessTokenGeneration.scopesToSuppress` for every app client except the server client (allow-list from SSM, fail-closed), on sign-in and refresh. Consequence: a stolen web access token cannot call `ChangePassword`, `SetUserMFAPreference`, `AssociateSoftwareToken`, `VerifySoftwareToken`, `GlobalSignOut`, `DeleteUser`, `UpdateUserAttributes`, `GetUser` (Cognito answers `NotAuthorizedException`). The web client therefore never calls `fetchUserAttributes`, `updateUserAttributes`, `setUpTOTP`, `verifyTOTPSetup`, `updateMFAPreference`, `fetchMFAPreference`, `updatePassword`, `deleteUser` or `signOut({ global: true })`; the email shown or used in the `otpauth://` label comes from the ID token (`fetchAuthSession().tokens.idToken.payload.email`), the MFA state from `GET /v1/me/session`. `signIn`, `confirmSignIn`, `fetchAuthSession` (refresh), `getCurrentUser` (local token decode) and `signOut()` (refresh-token `RevokeToken`) are unaffected. The JWT authorizer has no scope requirement, so API calls are unaffected. |

### Functional requirements of this slice

FR-001 to FR-013, FR-015, FR-032 to FR-041 as copied above, detailed by CL-01 to CL-20. No other requirement is introduced.

### Key Entities *(details in data-model.md)*

- **UserProfile** (`USER#<sub>/PROFILE`): created by 001 at confirmation (status, language, time zone, home country, consents summary, `tokensValidAfter`, `mfaEnabled`, email HMAC lookup).
- **ConsentRecord** (`USER#<sub>/CONSENT#<docType>#<at>`): `terms`, `privacy`, `age15` (new doc type).
- **PendingSignUp** (new, `SIGNUP#<emailHmac>/SIGNUP`, TTL 7 days): consents captured before the Cognito account exists.
- **SignInLockout** (`USER#<sub>/LOCKOUT`) and the unknown-user variant (`LOCKOUT#<emailHmac>/LOCKOUT`), TTL 24 h.
- **UserActivity** (`USER#<sub>/ACTIVITY`): `lastSignInAt` and the inactivity bucket, written by post-auth.
- **RateLimitWindow** (`RATE#<scope>#<hash>/W#<start>`): sign-up, resend, password, MFA-enable (setup + enable), MFA-disable, sign-out-all, consents scopes.
- **AuditEntry** (audit table): the 001 security actions.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of the 24 FRs and 9 USs of the slice map to at least one task and one automated test whose name carries the ID (manual QA only for the email-reading parts of FR-004 and FR-009, listed in the checklist).
- **SC-002**: A visitor completes sign-up, email verification and first sign-in on a 360 px phone in under 3 minutes in a moderated try (QA run on dev).
- **SC-003**: After 5 failed attempts, the 6th attempt within 15 minutes is refused for a known **and** an unknown email with the same message (acceptance on dev).
- **SC-004**: After "Sign out of all devices", a second session's access token is refused by the API within 30 seconds and its refresh fails (acceptance on dev).
- **SC-005**: 0 axe violations (WCAG 2.1 A/AA) on every 001 screen in Chromium, Firefox, WebKit at 320 px and 1280 px; every 001 flow is completable with the keyboard only.
- **SC-006**: The i18n check reports 0 missing or extra keys across every namespace (including email templates) in FR and EN, and the lint rule reports 0 literal JSX strings in `apps/web/src`.
- **SC-007**: Lighthouse CI (mobile, simulated 4G) on `/`, `/sign-in` and `/app`: LCP ≤ 2.5 s, CLS ≤ 0.1, TBT ≤ 200 ms, PWA installable.
- **SC-008**: 001 adds ≤ USD 0.50/month to the dev bill at dev traffic (plan.md "Cost impact"). No SMS, WAF, Plus tier or threat protection is enabled; the only paid-plan Cognito feature is **Essentials access-token customisation** (pre-token V2, CL-20), free up to 10,000 MAU per account and owner-approved on 2026-12-20 (+USD 0.0095/MAU above vs Lite).
- **SC-009**: p95 latency of the 001 JWT routes ≤ 400 ms (reads) / 800 ms (writes) warm in the dev acceptance run (NFR-001 assertion; sign-up and resend excluded because of the CL-04 floor).
