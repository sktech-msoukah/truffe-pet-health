# Feature Specification: Account, privacy, legal and back office

**Feature Branch**: `002-account-privacy-backoffice`
**Created**: 2026-12-22
**Status**: Ready for implementation (no blocking question; open owner questions OQ-1 to OQ-3 and OQ-5 to OQ-8 in plan.md)
**Input**: Feature map row 2 (`docs/architecture/feature-map.md` v1.1), product definition v1.1 (F-003 FR-014 part, F-004, F-005, F-006, F-007, F-041), architecture v1.1 §5, §6, §8, §12, §17, ADR-0003 (amended 2026-12-22), ADR-0010 (amendment 2), ADR-0012, ADR-0016, ADR-0018 (new), slice 001 as delivered (`services/api/src/identity/*`, `services/api/src/platform/*`, `packages/shared/src/*`, `infra/lib/stacks/*`), orchestrator brief of 2026-12-22.

## Scope and traceability notes

- Slice 002 owns **24 FRs** and **10 USs** (feature map, per-slice table): FR-014, FR-016 to FR-031, FR-190 to FR-195, FR-215; US-007 to US-014, US-065, US-066. They are copied below **verbatim with their original IDs**. No FR or US is renumbered, and no new product ID is created.
- **F-003 is split** (feature map rule 2): FR-014 (staff MFA gate) and US-007 are here; FR-013/FR-015 (user TOTP) were delivered by 001.
- **Scenarios that depend on later slices** (feature map rule 3):
  - US-011 "No more emails after deletion" (FR-024): reminders and their emails arrive in 004. 002 delivers the generic cancellation (pending `NotificationEntry` items lose their slot index, the purge deletes them, `status = deleting` makes every sender skip the user) and proves it with unit tests on fixture items. **004 re-runs the scenario end to end.**
  - US-011 "Shares revoked (v1.1)" (FR-026): trivially satisfied in the MVP (no share exists). The purge has a `grants` unit (no-op in the MVP, asserted by a unit test). **014 re-runs it.**
  - US-014 "Disclaimer always visible" (FR-031): the health record, medication and travel screens arrive in 005, 007 (review) and 010. 002 delivers the `Disc1Footer` component and its contract test. **005, 007 and 010 re-run the scenario on their screens.**
  - US-010 "ZIP contains … the 12 original documents" (FR-020): documents arrive in 006 (pet photos in 003). 002 builds the export from the `DATA_REGISTRY` (every `exported: true` entity, plus the registered file sources), so 003 and 006 only register their entities and file prefixes. 002 proves the archive with account data and fixture files; **006 re-runs the scenario with 12 documents.**
  - US-008 "my next emails and generated PDFs are in English" (FR-016): emails read the account language at send time (001 mailer, proven here with the 002 emails). PDFs arrive in 011, which re-runs the PDF part.
  - US-008 "reminder emails are sent at 07:30 Dublin time" (FR-017, FR-019): 002 stores the time zone and the sending time and shows every 002 date in the user's zone; the sending itself is 004, which re-runs the scenario.
  - US-065 "quota 3/20" and the pet/document/import counts (FR-191): counters are written by 003, 006 and 007. 002 reads `COUNTERS` and `QUOTA#<month>` (absent = 0) and proves the metadata view with fixture items.
  - US-008 "Disable email reminders … I still receive security and account emails" (FR-017): the reminder part is 004; 002 proves that the 002 transactional emails ignore `notify.emailReminders` (FR-106 rule).
- **Carry-overs from 001** (binding): account deletion uses `AdminDeleteUser` (web access tokens have no admin scope); the email change is server-side; 001's `PUT /v1/me/language` and 002's preferences endpoint share `profile.ts#setLanguage`; 002 publishes Terms and Privacy **sequence 1** first (001 D11 contract, satisfied by ADR-0018); the staff MFA gate reads Cognito (`AdminGetUser`), not `PROFILE.mfaEnabled`. 001 OQ-4 (sign out other devices on password change) stays in 011: the product definition does not put it in 002.
- **NFRs verified here** (architecture §16 primary or co-primary for 002): NFR-011 (exports, email change, deletion, support search), NFR-013 (staff MFA, least privilege of the new roles), NFR-014 (email change, exports, deletions, staff actions, consents), NFR-019 (export and erasure), NFR-020 (export 7 days, evidence 3 years, audit 1 year), NFR-033 (legal pages, ePrivacy). Extended here: NFR-009 (re-authentication for deletion and email change, access control of the back office), NFR-010 (export ids, admin routes), NFR-021 (no tracker, FR-030), NFR-022/NFR-023/NFR-024 (every 002 screen), NFR-029 (purge and export alarms), NFR-031 (cost), NFR-001 (latency assertions in acceptance).
- **Current constraints** (orchestrator brief, binding): no domain yet (Cognito default email, 50 per day per account; SES app sender `fallbackFromEmail` still open, OQ-1; everything must switch to SES by config, no code change); no QA mailbox (OQ-2); support contact TBD (OQ-3); 12-month free tier expired, no new paid service without a "Cost impact" line; dev DynamoDB stays inside the 25/25 provisioned free tier; boundary headroom 94 (dev) / 129 (prod) characters.

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

**F-003 Multi-factor authentication (staff part)**
- **FR-014** Accounts holding a staff role (support, rules editor, admin) MUST have MFA enabled; the back office MUST be inaccessible to a staff account without MFA, and the user MUST be guided to enable it.

**F-004 Profile and preferences**
- **FR-016** The system MUST allow the user to view and edit: display name (optional), language (French or English), time zone (default from the device, fallback Europe/Paris) and home country (default France, used as the default origin of travel plans).
- **FR-017** The system MUST allow the user to set notification preferences: email reminders on/off (default on), preferred sending time (default 09:00 in the user's time zone), default lead times for new reminders, weekly digest on/off (default off), and "import ready" emails on/off (default on).
- **FR-018** The system MUST allow the user to change the account email address after re-authentication; the new address MUST be verified before it takes effect, and the old address MUST be notified.
- **FR-019** The system MUST display all dates and times in the user's time zone and locale format.

**F-005 Data export**
- **FR-020** The system MUST allow the user to request an export of all their personal data: account and preferences, consent records, pets, health records, weight entries, reminders and their history, travel plans and results, vet contacts, import history, and all original documents, as one ZIP archive containing machine-readable JSON plus the original files.
- **FR-021** The system MUST generate the export asynchronously, make it available within 24 hours (target 1 hour), notify the user in-app and by email, require the user to be signed in to download it, and make the download expire after 7 days.
- **FR-022** The system MUST limit export requests to one per user per 24 hours.

**F-006 Account deletion and inactivity purge**
- **FR-023** The system MUST allow the user to delete their account from settings after re-entering the password (and an MFA code if enabled) and explicitly confirming the irreversible deletion.
- **FR-024** On confirmation, the system MUST immediately disable the account, revoke all sessions and cancel all scheduled reminders and pending exports; it MUST permanently delete all personal data, pets, records and documents within 30 days, and backups MUST expire within 35 days.
- **FR-025** The system MUST send a confirmation email when deletion is requested, and MUST allow the same email address to be used for a new account afterwards.
- **FR-026** On deletion, the system MUST revoke all access grants given or received by the account (sharing, v1.1) and notify the affected viewers.
- **FR-027** After deletion, the system MUST retain only the minimum evidence required to prove the request was honoured (a pseudonymised identifier, request and completion timestamps), for at most 3 years.
- **FR-215** The system MUST email users whose account has had no sign-in for 36 months, and delete the account 30 days later unless the user signs in.

**F-007 Legal pages, terms acceptance and mandatory disclaimers**
- **FR-028** The system MUST publish, in French and English, publicly accessible pages for the Privacy Policy (including the list of processors and the current AI processor), Terms of Use (CGU), AI disclaimer, Legal Notice ("mentions légales": publisher, director of publication, host) and Accessibility Statement, linked from the footer of every page including before sign-in.
- **FR-029** The system MUST version the Terms and the Privacy Policy; when a new version is marked "material", signed-in users MUST be shown and accept the new Terms (and acknowledge the new Privacy Policy) at their next sign-in before continuing, and all users MUST be informed by email; acceptance MUST be recorded.
- **FR-030** In the MVP the system MUST use only strictly necessary cookies and local storage (session, language, preferences) and MUST NOT load third-party trackers, analytics or advertising; the Privacy Policy MUST list the storage used. If a non-essential tracker is ever introduced, prior opt-in consent with "accept" and "reject" equally prominent MUST be implemented first.
- **FR-031** The system MUST show the non-advice disclaimer DISC-1 for acknowledgement at the first sign-in (acknowledgement recorded), and permanently in the footer of health-record, medication and travel screens.

**F-041 Admin user management and audit log**
- **FR-190** The back office MUST be accessible only to accounts with a staff role and MFA enabled; any other access MUST return "not found".
- **FR-191** Support and admin staff MUST be able to search a user by exact email address and see account metadata only: creation date, verification status, last sign-in, account status, number of pets, documents and imports, quota usage, email delivery status; they MUST NOT see pet details, health records or documents.
- **FR-192** Support staff MUST be able to disable or re-enable an account (with a mandatory reason), resend the verification email, reset a user's monthly import quota, clear an email suppression after the user asks, and reset a user's MFA after verifying control of the account email.
- **FR-193** The administrator MUST be able to assign and remove staff roles; a user MUST NOT be able to change their own roles.
- **FR-194** Every staff action and every security-relevant user event MUST be recorded in an audit log (actor, action, target, timestamp, reason), viewable and filterable by the administrator and kept 1 year; audit entries MUST NOT be editable.
- **FR-195** Support staff MUST be able to trigger the account deletion process (FR-024) for a user who requested it by email from the account's address.

### Mandatory disclaimer copy used by this slice (copied)

| ID | Where | FR (French) | EN (English) |
|---|---|---|---|
| DISC-1 | First sign-in acknowledgement; footer of health screens; Terms | « Truffe vous aide à suivre et à ne pas oublier les soins de votre animal. Truffe ne fournit aucun conseil vétérinaire : aucun diagnostic, aucune posologie, aucune recommandation de traitement. Suivez toujours les prescriptions de votre vétérinaire. » | "Truffe helps you track and remember your pet's care. Truffe does not provide veterinary advice: no diagnosis, no dosage, no treatment recommendation. Always follow your vet's prescription." |

DISC-2 (AI notice) is shown on the AI disclaimer page (FR-028) as information only; its acknowledgement belongs to 007 (FR-124).

### NFRs in scope (copied)

- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-019** Data subject rights MUST be honoured: access and portability through export (FR-020, legal limit 1 month, target 24 h), erasure (FR-023, ≤ 30 days), rectification by in-app editing, and a privacy contact address in the Privacy Policy answered within 1 month.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-029** The system MUST produce structured logs with a correlation identifier per request and per background job, metrics and alerts for: error rate > 1% over 5 minutes, failed or late reminder sending, AI import failure rate > 10% over 1 hour, email bounce rate > 2% or complaint rate > 0.1%, AI spend at 80% of cap, and cost budget thresholds; dashboards MUST be available to operators.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).
- **NFR-033** Legal compliance before public launch: French legal notice (LCEN), Terms compliant with French consumer law, GDPR documentation, EU AI Act transparency obligations for users interacting with AI (DISC-2, FR-150), ePrivacy (FR-030).

What 002 verifies of each NFR:

| NFR | Part verified in 002 | Verified later |
|---|---|---|
| NFR-009 | server re-authentication (password + TOTP when enabled) for deletion and email change; staff gate (group claim + live group + MFA); Zod on every 002 route; signed cursors; ASVS V4 (access control) checklist for the back office | 006, 011 |
| NFR-010 | export ids are keyed under the caller's partition (foreign id → 404); admin routes → 404 for non-staff; cross-account registry entries for every 002 route | every slice |
| NFR-011 | 1 export per 24 h (gate), per-account limits on email change, deletion, acceptances, preferences; per-staff limits on search and admin writes | 006, 007, 008 |
| NFR-013 | staff MFA enforced (back office 404 without MFA, staff cannot disable own MFA); one role per new Lambda, `AdminDeleteUser` only on the purge worker, `api-admin` limited to non-pet partitions by `dynamodb:LeadingKeys`; no new secret | 007 |
| NFR-014 | audit entries for every 002 security event and staff action (CL-22), 1-year TTL, identifiers only | none (complete with 002) |
| NFR-019 | export (F-005), deletion (F-006), rectification through preferences and email change; privacy contact placeholder in the Privacy Policy (OQ-3) | 011 (final contact) |
| NFR-020 | TTLs: exports 7 days (+ S3 lifecycle), export gate 25 h, evidence 3 years, audit 1 year, pending email change 24 h; purge removes noncurrent S3 versions; PITR 35 days unchanged | every slice (registry) |
| NFR-021 | no third-party request and no cookie on any page (Playwright), legal pages bundled (no external fetch) | 006, 007, 011 |
| NFR-022 | axe 0 violations and keyboard-only flows on every 002 screen, including dialogs and the back office | 011 audit |
| NFR-023 | catalogues `account`, `legal`, `admin`, new `email` templates, FR/EN legal content per manifest entry (check script) | every slice |
| NFR-024 | Playwright Chromium/Firefox/WebKit and 320/360 px on every 002 screen | 011 |
| NFR-029 | correlation ids propagated to the export worker, the purge state machine and the jobs (`jobId`); alarm on purge failure, export failure and 002 function errors | 004, 007, 008 |
| NFR-031 | cost impact ≤ USD 1/month per env (plan.md) | 011 |
| NFR-033 | five legal pages FR/EN from the manifest, LCEN fields as placeholders (OQ-5), ePrivacy (FR-030) proven | 011 (final wording) |

## User Scenarios & Testing *(mandatory)*

The product user stories are copied verbatim, with their Gherkin. "Implementation notes" give the 002 acceptance details; they never weaken the product text.

### US-007 - Staff accounts require MFA (Priority: P1)

**US-007** As the administrator, I want staff accounts to require MFA, so that the back office is protected. *(FR-014, FR-190)*
```gherkin
Scenario: Staff without MFA blocked [FR-014, FR-190]
  Given Nadia has the "support" role and MFA disabled
  When she opens the back office
  Then access is refused and she is guided to enable MFA

Scenario: Regular user cannot reach back office [FR-190]
  Given Claire has no staff role
  When she opens a back-office address
  Then she sees "not found" and no back-office data
```
**Why this priority**: the back office exposes account metadata and destructive actions; it must be closed before any of them exists.
**Independent Test**: `staff-guard.test.ts` (claim only, live group only, both without MFA, both with MFA, removed role within cache, AdminGetUser failure → 404), `admin/handler.test.ts` (every admin route 404 without the gate), `AdminGuard.test.tsx` (guidance page for a staff user without MFA, `NotFound` for a non-staff user), e2e (mocked), acceptance on dev with a staff test user before and after TOTP setup.
**Implementation notes**: every `/v1/admin/*` route answers 404 `NOT_FOUND` unless the caller has a staff role **and** TOTP is enabled (CL-16). The guidance comes from `GET /v1/me/session` (`staffRoles`, `mfaEnabled`), which concerns the caller's own account; no admin data is returned. A staff account cannot disable its own MFA (CL-16).

### US-008 - Owner sets language, time zone, home country and notification preferences (Priority: P1)

**US-008** As an owner, I want to set my language, time zone, home country and notification preferences, so that the app and reminders fit my life. *(FR-016, FR-017, FR-019)*
```gherkin
Scenario: Change language [FR-016]
  When I switch the language to English and save
  Then the interface, my next emails and generated PDFs are in English

Scenario: Change sending time and time zone [FR-017, FR-019]
  Given my time zone is Europe/Paris and the sending time is 09:00
  When I set the time zone to Europe/Dublin and the sending time to 07:30
  Then my reminder emails are sent at 07:30 Dublin time
  And all dates and times on screen are shown in Dublin time

Scenario: Disable email reminders [FR-017]
  When I turn off email reminders
  Then I keep in-app reminders and receive no reminder email
  And I still receive security and account emails

Scenario: Invalid sending time [FR-017]
  When I type "25:00" as the sending time
  Then the value is rejected with a validation message
```
**Independent Test**: `preferences.test.ts` (GET defaults when `notify` is absent, PUT with `If-Match`, 409 on a stale version, language through `setLanguage`, `25:00` rejected, lead times outside the allowed set rejected, unknown time zone and country rejected), shared schema tests, `ProfileSettings.test.tsx` / `NotificationSettings.test.tsx`, `useUserFormat.test.tsx` (Europe/Dublin vs Europe/Paris, DST dates), acceptance on dev (round trip, language change visible in `GET /v1/me/session`).
**Implementation notes**: CL-06, CL-07. Reminder sending at 07:30 Dublin and in-app reminders are verified by 004 (scope notes). Transactional emails of 002 ignore `notify.emailReminders` (FR-106), proven by `mailer` usage tests.

### US-009 - User changes the email address (Priority: P2)

**US-009** As a user, I want to change my email address, so that reminders go to my current mailbox. *(FR-018)*
```gherkin
Scenario: Change email with verification [FR-018]
  When I enter my password and the new address "claire.new@example.com"
  Then a code is sent to the new address and the old address is notified
  And the change takes effect only after I enter the code

Scenario: New address not verified [FR-018]
  Given I did not enter the code
  Then sign-in and reminders keep using the old address
```
**Independent Test**: `email-change.test.ts` (wrong password → 400 and no Cognito update; MFA user without code → 400; alias conflict → same 202 and no code; verify with wrong code → 400 `INVALID_VERIFICATION_CODE` mismatch; expired → `expired`; success → GSI2 email lookup updated, old address notified, audit), `ChangeEmail.test.tsx`, acceptance on dev for the request step (Cognito keeps the old email while pending: `AdminGetUser` shows the old `email`), manual QA for reading the code (OQ-2).
**Implementation notes**: CL-08. The code is sent by Cognito (custom-message trigger `CustomMessage_UpdateUserAttribute`, FR/EN template of 001), so it works without the SES app sender; the old-address notices use the 002 mailer (skipped in dev until OQ-1).

### US-010 - User downloads all their data (Priority: P1)

**US-010** As a user, I want to download all my data, so that I can keep a copy or move to another service. *(FR-020, FR-021, FR-022)*
```gherkin
Scenario: Request export [FR-020, FR-021]
  Given I have 2 pets, 40 records and 12 documents
  When I request "Export my data"
  Then I am told the export is being prepared
  And within 24 hours I receive an email and an in-app notification
  And the ZIP contains a JSON file with all my data and the 12 original documents

Scenario: Download requires sign-in and expires [FR-021]
  Given the export link was created 8 days ago
  When I open it
  Then the download is refused as expired and I can request a new export
  Given a fresh link and I am signed out
  When I open it
  Then I must sign in before downloading

Scenario: One export per 24 hours [FR-022]
  Given I requested an export 3 hours ago
  When I request another
  Then the request is refused with the time when I can retry

Scenario: Empty account export [FR-020]
  Given I have no pets
  When I request an export
  Then the archive contains my account, preferences and consent records
```
**Independent Test**: `exports.test.ts` (gate 429 with `retryAt`, list, get, download presign 5 min, 410 `EXPORT_EXPIRED` after `availableUntil`, 404 for a foreign or unknown id), `export-worker.test.ts` (registry walk with fixture pets/records/documents/photos, `data.json` schema, files streamed, status `ready`, `PROFILE.exportReady`, `Notification` item, email, abort when `status = deleting`), `PrivacySettings.test.tsx` export section and `ExportReadyBanner.test.tsx`, acceptance on dev (request → poll → download → unzip → `data.json` validated against `ExportArchiveSchema`; second request → 429).
**Implementation notes**: CL-09. "2 pets, 40 records and 12 documents" is re-run by 006 with real documents (scope notes); 002 proves it with fixture items and files placed by the test in the user's prefixes. The email link opens `/app/settings/privacy?export=<id>`, which requires sign-in.

### US-011 - User deletes the account and all data (Priority: P1)

**US-011** As a user, I want to delete my account and all my data, so that my right to erasure is respected. *(FR-023, FR-024, FR-025, FR-026, FR-027, FR-215)*
```gherkin
Scenario: Delete account [FR-023, FR-024, FR-025]
  Given I am in Privacy settings
  When I re-enter my password, confirm "Delete my account permanently"
  Then I am signed out everywhere, my reminders are cancelled and I receive a confirmation email
  And within 30 days all my data and documents are permanently deleted

Scenario: Wrong password [FR-023]
  When I enter a wrong password during deletion
  Then nothing is deleted

Scenario: MFA required [FR-023]
  Given MFA is enabled
  When I confirm deletion without a valid code
  Then nothing is deleted

Scenario: No more emails after deletion [FR-024]
  Given I deleted my account yesterday and had a reminder due today
  Then no reminder email is sent

Scenario: Re-use email [FR-025]
  Given my account was deleted
  When I sign up again with the same email
  Then a new, empty account is created

Scenario: Shares revoked (v1.1) [FR-026]
  Given I shared a pet with Julien
  When I delete my account
  Then Julien loses access and is notified

Scenario: Evidence kept is minimal [FR-027]
  Given my deletion is complete
  Then the only remaining trace is a pseudonymised identifier with request and completion timestamps

Scenario: Inactive account purge [FR-215]
  Given I have not signed in for 36 months
  Then I receive an email announcing deletion in 30 days
  When I sign in within those 30 days
  Then the deletion is cancelled
```
**Independent Test**: `deletion.test.ts` (start: transaction contents, evidence, export cancellation, NE de-indexing, global sign-out, StartExecution name, email, audit; idempotent second call), `deletion-route.test.ts` (wrong password / missing MFA code → 400 and nothing written), `purge-worker.test.ts` (every unit, `PROFILE` and `META` last, S3 versions, idempotent re-run, evidence completion keeps only `{hmac, requestedAt, completedAt, trigger}`), `jobs.test.ts` (inactivity warning at 36 months with a fixed clock, PURGEDUE deletion, PURGEDUE catch-up after a 10-day job outage from the watermark, cancellation race, reconciler, legal campaign), `post-auth.test.ts` (sign-in cancels a pending inactivity deletion; sign-in on a deleting account writes nothing and audits no cancellation), `consents.test.ts` / `post-confirmation.test.ts` (succeed when `ACTIVITY` already exists), `DeleteAccount.test.tsx`, acceptance on dev (delete → Cognito user gone, `GET /v1/me/session` 401, sign-up again with the same email accepted, execution `SUCCEEDED`, no `USER#<sub>` item left, evidence shape), inactivity on dev through the dev-only clock override (CL-13).
**Implementation notes**: CL-10 to CL-15. "No more emails" is re-run by 004, "Shares revoked" by 014 (scope notes). The confirmation email uses the 002 mailer (skipped in dev until OQ-1; the skip is logged and asserted).

### US-012 - Visitor reads the legal pages before signing up (Priority: P1)

**US-012** As a visitor, I want to read the legal pages in my language before signing up, so that I know how my data is handled. *(FR-028, FR-030)*
```gherkin
Scenario: Legal pages available publicly [FR-028]
  Given I am not signed in
  When I open the footer links
  Then I can read the Privacy Policy, Terms, AI disclaimer, Legal Notice and Accessibility Statement in French and in English

Scenario: No trackers, no banner [FR-030]
  When I load any page
  Then no third-party tracker, analytics or advertising script is loaded
  And no cookie consent banner is needed
  And the Privacy Policy lists the strictly necessary storage used
```
**Independent Test**: `manifest.test.ts` (every doc type has a current version in FR and EN, SHA-256 integrity, append-only), `LegalPage.test.tsx` (renders markdown without raw HTML, version label and effective date in the user's format, language switch), `Footer.test.tsx` (5 links on public and signed-in layouts), e2e `legal.spec.ts` (signed out, both languages, axe) and `privacy-by-default.spec.ts` (every request goes to the app origin, the API origin or Cognito; `context.cookies()` is empty; no element with a cookie-banner role), content check that the Privacy Policy lists every storage key of `apps/web/src/platform/storage-inventory.ts`.
**Implementation notes**: CL-01. The content of sequence 1 is a template whose publisher fields are placeholders until OQ-5 is answered (final wording in 011).

### US-013 - User accepts updated terms (Priority: P1)

**US-013** As a user, I want to be asked to accept updated terms, so that I know when the rules change. *(FR-029)*
```gherkin
Scenario: Material update requires acceptance [FR-029]
  Given Terms version 2 is published as material
  When I sign in
  Then I must accept version 2 before reaching my dashboard and my acceptance is recorded

Scenario: Refusal [FR-029]
  When I decline the new Terms
  Then I cannot use the app but I can still export my data or delete my account

Scenario: Non-material update [FR-029]
  Given version 2.1 is a non-material correction
  Then I am not blocked at sign-in
```
**Independent Test**: `session-guard.test.ts` (pending material Terms → 409 with `pending`, allow-listed routes pass, non-material version → no gate, effective date in the future → no gate), `acceptances.test.ts` (wrong seq → 409, records `ConsentRecord` + `PROFILE.consents`, idempotent), `jobs.test.ts` (material campaign: one email per active user, batch bound, resumes from the watermark, non-material → no campaign), `AcceptanceGate.test.tsx` (accept, decline → limited mode with Privacy settings and legal pages only), e2e with a test manifest override.
**Implementation notes**: CL-02 to CL-04. On dev, the material scenario is proven with unit and e2e tests on a test manifest; publishing a real material version is a release activity (011).

### US-014 - The app is clear that it is not a vet (Priority: P1)

**US-014** As an owner, I want the app to be clear that it is not a vet, so that I do not mistake it for medical advice. *(FR-031)*
```gherkin
Scenario: First sign-in disclaimer [FR-031]
  Given I sign in for the first time
  Then I see DISC-1 and must acknowledge it to continue
  And the acknowledgement is recorded with its version

Scenario: Disclaimer always visible [FR-031]
  When I open a health record, medication or travel screen
  Then DISC-1 is visible in the footer
```
**Independent Test**: `session-guard.test.ts` (no `consents.disc1` → 409 pending `disc1`), `acceptances.test.ts` (records `disc1` with its seq), `Disc1Gate.test.tsx`, `Disc1Footer.test.tsx` (exact FR/EN text, landmark, axe), acceptance on dev (a new user gets the gate, acknowledges, then `GET /v1/me/session` has no pending item).
**Implementation notes**: CL-05. The footer scenario is re-run by 005, 007 and 010 (scope notes). 001's US-002 "taken to the first-sign-in disclaimer" is re-run here end to end (verified user → DISC-1 gate → `/app`).

### US-065 - Support helps users without seeing pet data (Priority: P1)

**US-065** As Nadia, I want to help users with their account without seeing their pets' data, so that support respects privacy. *(FR-191, FR-192, FR-193, FR-195)*
```gherkin
Scenario: Search by exact email [FR-191]
  When I search "claire@example.com"
  Then I see creation date, verification, last sign-in, status, 1 pet, 12 documents, 3 imports, quota 3/20, email "delivering"
  And I cannot open any pet, record or document
  When I search "claire"
  Then no partial match list is returned

Scenario: Disable with reason [FR-192]
  When I disable an account without a reason
  Then it is refused
  When I give the reason "abuse report #12"
  Then the account is disabled and the user cannot sign in

Scenario: Reset MFA [FR-192]
  Given the user proved control of the account email
  When I reset MFA
  Then the user can sign in with password only and is invited to set MFA again

Scenario: Role management [FR-193]
  Given I am administrator
  When I grant "rules editor" to Thomas
  Then he can open the rules administration after enabling MFA
  When Thomas tries to grant himself "admin"
  Then it is refused

Scenario: GDPR deletion on request [FR-195]
  Given a user emailed a deletion request from the account address
  When I trigger deletion
  Then the standard deletion process runs and the user gets the confirmation email
```
**Independent Test**: `admin/users.test.ts` (exact search: valid email → metadata, `claire` → 400 validation (not an email) and never a list, unknown → 404; metadata mapping from Cognito + `PROFILE` + `COUNTERS` + `QUOTA` + `ACTIVITY` with no other field; disable without reason → 400, with reason → `AdminDisableUser` + `status = disabled` + epoch bump + audit; enable; resend only for `UNCONFIRMED`; quota reset; suppression clear; MFA reset requires `emailControlVerified: true`; support cannot act on staff accounts or on themselves; deletion calls `startAccountDeletion` with `trigger = support`), `admin/roles.test.ts` (admin grants/removes, self change → 403, support → 404), `UserSearch.test.tsx`, `UserDetail.test.tsx`, `RolesEditor.test.tsx`, IAM assertion that `api-admin` cannot read `PET#`/`IMPORT#` partitions (`dynamodb:LeadingKeys`) and has no documents-bucket or KMS grant, acceptance on dev with two staff test users.
**Implementation notes**: CL-16 to CL-20. "he can open the rules administration" is proven on the back-office shell: the `rules-editor` role sees its (empty, 009) section only after MFA; the rules screens arrive in 009.

### US-066 - Administrator has an immutable audit log (Priority: P1)

**US-066** As the administrator, I want an immutable audit log, so that every sensitive action can be traced. *(FR-194)*
```gherkin
Scenario: Staff action logged [FR-194]
  When Nadia disables an account
  Then the audit log shows Nadia, "disable account", the target, the time and the reason

Scenario: Immutable [FR-194]
  When anyone tries to edit or delete an audit entry
  Then it is refused

Scenario: Retention [FR-194]
  Then entries older than 1 year are removed
```
**Independent Test**: `admin/audit-log.test.ts` (filters by day range ≤ 31 days, actor, target, action; newest first; signed cursor; foreign cursor → 400 `INVALID_CURSOR`; support → 404), `cursor.test.ts`, `AuditLog.test.tsx` (columns actor, action, target, time in the admin's zone, reason), CDK assertions (no app role has `dynamodb:UpdateItem`/`DeleteItem`/`BatchWriteItem` on the audit table; audit TTL attribute `expiresAt`), boundary JSON test (`AuditAppendOnly` Deny present in both envs), `audit.test.ts` (`expiresAt` = ts + 365 days, existing), acceptance on dev (disable a test user, then the entry is found by target with the reason).
**Implementation notes**: CL-21, CL-22. There is no route that edits or deletes an audit entry; immutability is an IAM property (architecture §8.1) and the maintainer admin policy denies item deletes on both audit tables.

### Edge Cases

- **Deletion while an export is pending or running**: the deletion marks pending exports `cancelled`; the worker re-reads `PROFILE.status` before finishing and aborts; the purge deletes `exports/<sub>/` anyway.
- **Deletion request retried** (double click, network retry): the evidence put is conditional (`attribute_not_exists`); a second request for a `deleting` profile cannot pass the session guard (401) and the state machine name is the deletion id (a duplicate start is refused by Step Functions).
- **State machine fails or cannot be started**: the evidence stays in the `PURGEPENDING` index; the daily reconciler restarts the purge (new execution name with an attempt suffix) and an alarm fires on any failed execution. The account is already unusable (`status = deleting`, global sign-out).
- **Email re-use right after deletion**: the Cognito user is deleted by the first state of the purge (seconds after the request); the old `PROFILE` loses its `GSI2` email key in the deletion transaction, so a new account with the same address never collides with the old partition (different `sub`).
- **User signs in during the 30-day inactivity notice**: the post-auth trigger moves `ACTIVITY` back to an `INACTIVE#<month>` bucket and removes the warning fields; the job's conditional update on the `PURGEDUE#` key then fails and no deletion starts.
- **Account confirmed but never signed in**: the post-confirmation trigger (and consent recovery) now writes `ACTIVITY` with `lastSignInAt` = confirmation time, so the account enters the inactivity buckets.
- **Inactivity notice cannot be delivered**: the warning is retried by the next daily runs; after 7 days of failures the deletion is scheduled anyway, with the audit reason `notice_undeliverable` (CL-13).
- **Email change to an address already used by another account**: neutral `202` (same body), no code, no information to the caller, audit `account.email.change.conflict` (CL-08).
- **Email change verified after another pending change**: only the last requested address can be verified (Cognito keeps one pending value).
- **Export larger than expected**: the worker streams the ZIP (no full buffering); 10-minute timeout; the 500 MB storage quota (006) keeps it far below. A worker failure is retried twice; after that the export is `failed` and the user can request again once the gate allows (the failed request does not count when it fails within the worker: the gate is released, CL-09).
- **Download link opened signed out**: the email links to the app page, which requires sign-in (001 `RequireAuth` returns to the page after sign-in); the S3 URL is created only by the signed-in `GET .../download` and lives 5 minutes.
- **Material Terms published while a user is signed in**: the next API call (after the 30-s profile cache, and only once `effectiveAt` has passed) returns 409 with the pending list; the app shows the gate.
- **User declines updated Terms**: the app switches to limited mode (privacy settings: export and deletion, legal pages, sign-out); every other route still returns 409 server-side.
- **Staff role removed while the staff member is signed in**: the token keeps the group claim up to 60 minutes, but the live group check (cache 60 s) closes the back office within 60 s.
- **Staff role granted**: effective at the next token refresh (≤ 60 min) or sign-in, because the gate requires the claim **and** the live membership; the UI tells the admin.
- **Support tries to act on a staff account or on itself**: 403 `FORBIDDEN` (`details.reason = target_is_staff | self_action`); only an admin acts on staff accounts, never on itself.
- **Support resends verification for a confirmed account**: 409 `ACCOUNT_STATE_CONFLICT` (`already_verified`).
- **Disabled user signs in**: Cognito refuses (`NotAuthorizedException`); the app shows the generic sign-in error (no account-state disclosure); existing tokens get 401 from the session guard.
- **Cognito default email cap reached** (email-change code, no domain): `LimitExceededException` → 503 `EMAIL_DELIVERY_UNAVAILABLE` (001 behaviour); the pending change is not recorded.
- **Audit query over more than 31 days**: 400 `VALIDATION_FAILED`.
- **Clock override in prod**: refused at synth (the prod config cannot set `allowClockOverride`) and at runtime (the job ignores the field unless the env flag is true).

## Requirements *(mandatory)*

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| # | Refines | Decision |
|---|---|---|
| CL-01 | FR-028, FR-029, FR-031, FR-003 | **Legal documents are repository content** (ADR-0018). `packages/shared/src/legal/manifest.ts` lists every version (`docType` ∈ `terms`, `privacy`, `ai-disclaimer`, `legal-notice`, `accessibility`, `disc1`; `seq`; `versionLabel`; `material`; `effectiveAt`; per-language file path + SHA-256, or the catalogue key for `disc1`). One sequence per type, shared by FR and EN. Current version = highest `seq` with `effectiveAt ≤ now`; `requiredSeq` = highest **material** `seq` with `effectiveAt ≤ now`. First entries: `terms` seq 1, `privacy` seq 1 (001 contract), the three other pages seq 1, `disc1` seq 1, all `material: true` for seq 1 (seq 1 of terms/privacy is already recorded by every 001 account, so nobody is gated by it). Public pages `/legal/privacy`, `/legal/terms`, `/legal/ai-disclaimer`, `/legal/legal-notice`, `/legal/accessibility` render the bundled markdown (raw HTML disabled) with the version label and effective date. 001's `legal-versions.ts` reads the manifest. `LegalDocumentVersion` items are dropped. |
| CL-02 | FR-029, FR-031 | **Acceptance gate** in the 001 session guard: `pending` = `terms` and `privacy` whose `PROFILE.consents.<type>.seq < requiredSeq`, plus `disc1` when `PROFILE.consents.disc1` is missing or below its `requiredSeq`. Non-empty → `409 TERMS_ACCEPTANCE_REQUIRED` with `details = { reason: 'acceptance_pending', pending: [{ docType, seq }] }` on every JWT route except the allow-list: `GET /v1/me/session`, `POST /v1/me/acceptances`, `POST /v1/me/consents`, `PUT /v1/me/language`, `POST /v1/me/sign-out-all`, every `/v1/me/exports*` route, `POST /v1/me/deletion`. No extra read: `PROFILE` (already cached 30 s) and the bundled manifest. `GET /v1/me/session` returns `pendingAcceptances` so the app shows the gate before calling anything else. |
| CL-03 | FR-029, FR-031 | `POST /v1/me/acceptances { items: [{ docType: 'terms' \| 'privacy' \| 'disc1', seq }] }`: each `seq` must equal the **current** version of its type (else `409 TERMS_ACCEPTANCE_REQUIRED` with the current `pending`); one transaction writes a `ConsentRecord` per item (`source: 'update'` for terms/privacy, `'first-sign-in'` for disc1; `lang` = account language) and sets `PROFILE.consents.<type> = { seq, at }` with `ADD version :1`; already accepted → no write, 200. The response returns the remaining `pending`. Declining is client-side only (limited mode); nothing is recorded. |
| CL-04 | FR-029 | **Material-version email to all users**: the daily `account-jobs` run checks whether a material `terms`/`privacy` version became effective without a campaign (`JobWatermark` `SYS#JOBS / legal-notice#<type>#<seq>`); it then walks the `INACTIVE#<month>` buckets of the last 37 months **and the `PURGEDUE#<date>` buckets from today to today + 30 days** (users already warned of inactivity are still users until deleted; data-model review F-05) (every account has an `ACTIVITY` item, CL-13; accounts created on dev before 002 without `ACTIVITY` are excluded, synthetic data, accepted), reads `PROFILE` (active only) and the email (`AdminGetUser`), and sends the `legalMaterialUpdate` email (transactional, FR-106: ignores reminder preferences) at ≤ 10 emails/s, at most 2,000 per run, saving the cursor after each page. At-most-once per page; a crash can resend one page (accepted). Dev: the mailer's allow-list applies. |
| CL-05 | FR-031 | DISC-1 text lives in the catalogue (`legal.disc1`, FR/EN text above, typographic apostrophe); its version is the manifest `disc1` entry. First-sign-in gate per CL-02/CL-03. `Disc1Footer` (`<aside aria-label>` with the text) is the component every health-record, medication and travel screen MUST render (005/007/010); the 002 e2e proves it on a fixture route only in tests. |
| CL-06 | FR-016, FR-017 | `GET /v1/me/preferences` → `{ displayName, language, timeZone, homeCountry, notify: { emailReminders, sendTime, defaultLeadDays, weeklyDigest, importReadyEmails }, pendingEmailChange?, version }`; missing `notify` = defaults (`true`, `"09:00"`, `[7, 0]`, `false`, `true`). `PUT /v1/me/preferences` (header `If-Match: <version>`, full replacement of the editable fields) → 200 with the new state, `409 VERSION_CONFLICT` with the current one. Validation: `displayName` optional, trimmed, 1–80 characters (free text, rendered with `UserText`); `language` `fr`\|`en` (applied through `profile.ts#setLanguage`, which also writes the Cognito `locale`); `timeZone` the 001 `TimeZoneSchema` (IANA, Intl); `homeCountry` ISO 3166-1 alpha-2 from `packages/shared/src/reference/countries.ts`, names from `Intl.DisplayNames` (FR-036); `sendTime` `^([01]\d|2[0-3]):[0-5]\d$` (so `25:00` fails with `time_format`); `defaultLeadDays` 1–7 unique values from {0, 1, 3, 7, 14, 30, 60} (FR-090 set), sorted descending. Changing `timeZone`, `sendTime` or `emailReminders` calls the registry hook `onNotifyPreferencesChanged(sub)`, a no-op until 004 re-materialises entries. Audit `account.preferences.changed` with the changed field names only. |
| CL-07 | FR-019 | Every date and time on screen goes through `useUserFormat()` (web), which binds the 001 format helpers to `PROFILE.timeZone` and the account language (visitors: device zone, UI language). No component formats with the host zone. Emails format with the profile zone read at send time. |
| CL-08 | FR-018, NFR-009, NFR-014 | **Email change, server-side** (ADR-0010 amendment 2). Step 1 `POST /v1/me/email-change { newEmail, password, mfaCode? }`: 001 `reauthenticate` on the server client (password, plus `mfaCode` when TOTP is on: a challenge without a code → `400 INVALID_CREDENTIALS` with `details.reason = 'mfa_code_required'`); `newEmail` equal to the current email → 400 validation; then `AdminUpdateUserAttributes(email = newEmail)` (the pool already has `keepOriginal: { email: true }`, so Cognito keeps the old address for sign-in and sends a code to the new one through the custom-message trigger); `USER#<sub>/EMAILCHANGE` stores `newEmailHmac`, `newEmailMasked`, `requestedAt`, TTL 24 h (Cognito code validity); the old address gets `emailChangeRequested` (mailer); audit `account.email.change.requested`. `AliasExistsException` → same `202` body, no code, audit `account.email.change.conflict`. Step 2 `POST /v1/me/email-change/verify { code, password, mfaCode? }`: re-authenticate to obtain a server-client access token, `VerifyUserAttribute(email, code)` with it, revoke the server tokens; `CodeMismatchException` → `400 INVALID_VERIFICATION_CODE` (`reason: mismatch`), `ExpiredCodeException` → same with `reason: expired`; success → `PROFILE.GSI2PK = EMAIL#<newHmac>` (`ADD version`), delete `EMAILCHANGE`, `emailChanged` email to the old address, audit `account.email.changed`, 200. The client then forces a token refresh (the ID token carries the email). Rate limits CL-23. Re-sending a code = repeating step 1. The web client's attribute permissions stay unchanged (email remains writable on every client: 001 lesson). |
| CL-09 | FR-020, FR-021, FR-022, NFR-010, NFR-011 | **Exports**. `POST /v1/me/exports`: conditional put `USER#<sub>/EXPORTGATE` (`attribute_not_exists(PK) OR lastRequestedAt < :now-24h`, TTL 25 h); failure → `429 RATE_LIMITED` with `retry-after` and `details.retryAt` (ISO); success → `EXPORT#<exportId>` `{ status: 'pending', requestedAt, availableUntil: null }` then async invoke of `export-worker` (ADR-0003 amendment) → `202 { exportId, status, requestedAt }`. Worker: re-reads `PROFILE` (abort if not `active`), walks the registry (user partition, then each pet and import found through GSI1, `exported: true` entities only, internal keys `PK/SK/GSI*/LSI*/version` stripped), adds the email (`AdminGetUser`) to `account`, streams `truffe-export-<yyyy-mm-dd>.zip` = `data.json` (`ExportArchiveSchema`, `schemaVersion: 1`) + `README.txt` (FR and EN description) + `files/<entity>/<id>/<name>` for every registered file source (002 registers none with data; 003 photos and 006 vault originals register theirs) to `exports/<sub>/<exportId>.zip` with multipart upload; then `status: 'ready'`, `readyAt`, `availableUntil = readyAt + 7 d`, `sizeBytes`, TTL `availableUntil + 1 d`; `PROFILE.exportReady = { exportId, availableUntil }`; a `Notification` item (`type: export-ready`, FR-100 shape, shown by 004's centre); `exportReady` email (transactional); audit `account.export.ready`. Failure after the 2 retries → on-failure destination; the daily job marks `pending` exports older than 24 h `failed` and deletes the gate item (the user may retry). `GET /v1/me/exports` (≤ 7, newest first), `GET /v1/me/exports/{exportId}`, `GET /v1/me/exports/{exportId}/download` → `{ url, expiresAt }` presigned GET 5 min with `attachment` disposition, only when `status = ready` and `now < availableUntil` (`410 EXPORT_EXPIRED` after it, `409 EXPORT_NOT_READY` before), clears `PROFILE.exportReady`, audit `account.export.downloaded`. Unknown or foreign id → 404 (the key is under the caller's partition). In-app: Privacy page status and an app-shell banner from `GET /v1/me/session.exportReady`. |
| CL-10 | FR-023, FR-024, FR-025, NFR-009 | **Deletion request** `POST /v1/me/deletion { password, mfaCode?, confirm: true }`: re-authenticate (wrong password or missing/invalid code → `400 INVALID_CREDENTIALS`, nothing written); read the email (`AdminGetUser`) and language; then `startAccountDeletion(sub, { trigger: 'user' })`: (1) one transaction: `PROFILE` `SET status = deleting, tokensValidAfter = now, deletionRequestedAt REMOVE GSI2PK, GSI2SK` (condition `status <> deleting`), `ACTIVITY` `SET entityType = if_not_exists(entityType, :t) REMOVE GSI2PK, GSI2SK` (no existence condition, so an account without `ACTIVITY` is still deleted; data-model review F-06), `DeletionEvidence` put (`attribute_not_exists`, `requestedAt`, `trigger`, `pendingSub`, `GSI2PK = PURGEPENDING`, TTL 3 years); (2) pending exports → `cancelled`; (3) pending `NotificationEntry` items lose `GSI2PK/GSI2SK` (no-op before 004); (4) `AdminUserGlobalSignOut`; (5) `StartExecution account-purge` (name = `<deletionId>`); (6) `deletionConfirmation` email to the address read before (transactional); (7) audit `account.deletion.requested`. Response `202 { requestedAt }`; the client signs out locally and shows a confirmation page. `invalidateSession(sub)` in the same Lambda; other containers see it within 30 s (CL-08 of 001). |
| CL-11 | FR-024, FR-025, FR-026, NFR-020 | **Purge** (Step Functions Standard `truffe-pet-health-<env>-account-purge`, one `purge-worker` Lambda called per unit, each unit loops with a continuation token until done): `identity` (`AdminUserGlobalSignOut` + `AdminDeleteUser`, `UserNotFoundException` = done; **always the first state, before any DynamoDB or S3 unit**, so the email is free within seconds and no password sign-in can succeed while data is being deleted; data-model review F-04), then a `Map` (max concurrency 2) over `pets` (GSI1 `PET#` → each `PET#<id>` partition, `META` last), `imports` (`IMPORT#<id>`, `META` last), `grants` (v1.1, no-op in the MVP), `lookups` (`ICS#`/`INVITE#` pointers, none in the MVP), `s3` (`vault/`, `uploads/`, `photos/` in documents, `exports/`, `summaries/` in exports, all object versions), then `user-partition` (`Query USER#<sub>`, `PROFILE` last), then `complete` (evidence `SET completedAt REMOVE pendingSub, GSI2PK, GSI2SK`, audit `account.deletion.completed`). Retries with backoff on every task (throttling in dev: 8 WCU). Target: minutes; SLA 30 days. Backups: PITR 35 days and S3 noncurrent versions (deleted explicitly) satisfy "backups expire within 35 days". |
| CL-12 | FR-027, NFR-014, NFR-018 | After completion, the account leaves: `DeletionEvidence` `DELETION#<hmac(sub)>` with only `requestedAt`, `completedAt`, `trigger` (`user`\|`support`\|`inactivity`), TTL 3 years (`hmac` = HKDF subkey `deletion-evidence` of the existing `api/email-hmac-key`); and the security audit entries (random `sub`, email HMACs, never an email), kept ≤ 1 year under legitimate interest (NFR-014). Both are pseudonymised identifiers with no remaining mapping to a person (Cognito user and `PROFILE` deleted). The FR-027 scenario is verified as: no Cognito user, no `USER#<sub>`/`PET#`/`IMPORT#` item, no S3 object under the user's prefixes, evidence item with exactly those attributes. The Privacy Policy states the audit retention (data-model open point 1; legal wording OQ-6). |
| CL-13 | FR-215 | **Inactivity**. Every account has `USER#<sub>/ACTIVITY` (post-auth writes it on sign-in; 002 adds it to the post-confirmation and consent-recovery transactions as an **unconditional upsert** `Update ACTIVITY SET entityType = :t, lastSignInAt = if_not_exists(lastSignInAt, :now), GSI2PK = if_not_exists(GSI2PK, :inactiveBucket), GSI2SK = if_not_exists(GSI2SK, :sub)`, because post-auth may already have written the item (consent recovery always runs after a sign-in); idempotency stays on the `PROFILE` condition; data-model review F-01). Daily `account-jobs` (03:00 Europe/Paris): (a) for each `INACTIVE#<month>` bucket with month ≤ now − 36 months (from the job watermark): re-read `ACTIVITY` and `PROFILE` (active, `lastSignInAt ≤ now − 36 months`), send `inactivityWarning` (deletion date = today + 30 days, in the user's language and zone); on `sent` (or address suppressed): `UpdateItem ACTIVITY SET inactivityWarnedAt, purgeDueOn, GSI2PK = PURGEDUE#<purgeDueOn>` with the condition `GSI2PK = :inactiveKey` (a concurrent sign-in wins), audit `account.inactivity.warned`; otherwise increment `noticeAttempts` and retry next run; at 7 failed attempts schedule anyway with audit reason `notice_undeliverable`. (b) For each `PURGEDUE#<date>` key with date from the watermark `purgeDueLastDateDone` + 1 day to today (`SYS#JOBS/inactivity`; absent watermark = today, since no `PURGEDUE#` date earlier than the first run + 30 days can exist; the watermark advances only past a date whose bucket was fully processed, so a job outage of any length loses no account; data-model review F-03; with the dev `asOf` override the phase queries `asOf − 30 days … asOf` and leaves the watermark unchanged): `startAccountDeletion(sub, { trigger: 'inactivity' })` guarded by `ACTIVITY.GSI2PK = PURGEDUE#…` (condition in the transaction), confirmation email sent. **Cancellation**: the post-auth trigger already sets `GSI2PK = INACTIVE#<month of now>`; 002 adds `REMOVE inactivityWarnedAt, purgeDueOn, noticeAttempts` with `ReturnValues: UPDATED_OLD` and audits `account.inactivity.cancelled` when `purgeDueOn` existed. **Deletion window**: the post-auth `ACTIVITY` update carries `ConditionExpression attribute_not_exists(PK) OR attribute_exists(GSI2PK)`; a deleting account's `ACTIVITY` has no `GSI2PK` (CL-10), so a sign-in between the deletion transaction and the purge's `identity` unit neither re-indexes the account nor audits a cancellation (`ConditionalCheckFailedException` = skip, no extra read; data-model review F-04). (c) Reconciler: `PURGEPENDING` evidence older than 1 hour whose execution is `FAILED`/`TIMED_OUT`/`ABORTED`/absent → restart (`<deletionId>-r<n>`); `pending` exports older than 24 h → `failed`. **Dev-only clock override**: the job event may carry `asOf` (ISO) only when the function env `ALLOW_CLOCK_OVERRIDE=true` (dev config); prod synth fails if it is set. |
| CL-14 | FR-024 | "Cancel all scheduled reminders" is done generically (CL-10 step 3, purge deletes entries, senders skip non-active users). 004 re-runs the "No more emails" scenario. |
| CL-15 | FR-026 | The purge `grants` unit exists and is a no-op in the MVP (no `ShareGrant` entity is written before 014). Unit test asserts it is invoked and returns `done`. 014 implements it and re-runs the scenario. |
| CL-16 | FR-014, FR-190, NFR-013 | **Staff gate** `staffGuard({ roles })` (new platform middleware, after the session guard) on every `/v1/admin/*` route: the access token's `cognito:groups` claim must contain an allowed role **and** a live check must confirm it: `AdminGetUser` (TOTP enabled = `UserMFASettingList` contains `SOFTWARE_TOKEN_MFA`) and `AdminListGroupsForUser`, cached 60 s per `sub`; any failure or mismatch → `404 NOT_FOUND` (no other code, no timing difference worth exploiting: both reads run on every cache miss). Roles per route: `support` or `admin` for `/v1/admin/users*`; `admin` for roles and audit; `GET /v1/admin/me` for any staff role. `GET /v1/me/session` adds `staffRoles` (from the token claim) so the app shows the back-office entry and, for a staff account without MFA, the guidance page ("Enable two-step verification in Security settings to open the back office") instead of the back office. **A staff account cannot disable its own MFA**: `POST /v1/me/mfa/disable` → `409 STAFF_MFA_REQUIRED` (a lost device goes through support reset, FR-192). |
| CL-17 | FR-191, NFR-011 | **Search by exact email**: `POST /v1/admin/users/search { email }` (POST keeps the address out of URLs and access logs). The 001 `EmailSchema` (trim, lower-case, max 254, valid address) rejects `claire` with `400 VALIDATION_FAILED`; there is no list or prefix route. The handler calls `AdminGetUser(Username = normalised email)` (exact match on the username attribute; no `ListUsers`); not found → `404`. Result `UserMetadata`: `userId` (sub), `createdAt` (Cognito), `verification` (`UserStatus`: `confirmed`\|`unconfirmed`, `email_verified`), `lastSignInAt` (`ACTIVITY`), `status` (`active`\|`disabled`\|`deleting`, Cognito `Enabled` + `PROFILE.status`), `counts` (`activePets`/`documents`/`imports` from `COUNTERS`, absent = 0), `quota` (`used` from `QUOTA#<current month>.importsCounted`, `limit` from `CONFIG#ai.monthlyImportQuota`, default 20), `emailDeliveryStatus` (`PROFILE.emailDeliveryStatus`, absent = `delivering`), `mfaEnabled`, `roles`. Nothing else (no display name, no pet field). Audit `support.user.searched` (target `email:<hmac>`, found `sub` in `details`). `GET /v1/admin/users/{userId}` returns the same for a sub. `api-admin` can only touch the partitions `USER#*`, `DELETION#*`, `RATE#*`, `CONFIG#*`, `SYS#*` of the main table (IAM `ForAllValues:StringLike dynamodb:LeadingKeys` plus a `Null` guard on the key, main-table ARN only; the audit table is granted in a separate statement; data-model review F-02) and has no documents bucket or KMS permission. |
| CL-18 | FR-192, FR-195 | **Support actions** (all `POST /v1/admin/users/{userId}/<action>`, body `{ reason }` 3–500 characters, mandatory for every action, plus the attestation flag where stated): `disable` → `AdminDisableUser`, `PROFILE.status = disabled`, `tokensValidAfter = now`, audit `support.account.disabled`; `enable` → `AdminEnableUser`, `status = active`, audit; `resend-verification` → only for `UNCONFIRMED` users, `ResendConfirmationCode` on the web client (Cognito email; the 001 trigger cap of 5/h applies), audit; `quota-reset` → upsert `UpdateItem USER#<sub>/QUOTA#<month> SET entityType = :t, importsCounted = 0, resetBy, resetAt, expiresAt = if_not_exists(expiresAt, :ttl13Months)` (data-model review F-08), audit; `suppression-clear` → SES v2 `DeleteSuppressedDestination` (not found = ok) + `PROFILE.emailDeliveryStatus = delivering`, audit; `mfa-reset { reason, emailControlVerified: true }` → `AdminSetUserMFAPreference` (TOTP disabled), `PROFILE.mfaEnabled = false`, `mfaResetAt = now`, `mfaResetBySupport` email to the user, audit; at next sign-in the app shows the "set up two-step verification again" banner while `mfaResetAt` is set and MFA is off (`GET /v1/me/session.mfaResetPending`); `deletion { reason, requestFromAccountEmail: true }` → `startAccountDeletion(sub, { trigger: 'support', actor })` (the same process and email as CL-10, without re-authentication), audit `support.account.deletion`. A state that makes the action meaningless → `409 ACCOUNT_STATE_CONFLICT` (`details.reason`: `already_disabled`, `already_enabled`, `already_verified`, `mfa_not_enabled`, `deleting`). |
| CL-19 | FR-192, FR-193, NFR-013 | **Who acts on whom**: nobody acts on themselves through `/v1/admin/*` (`403 FORBIDDEN`, `reason: self_action`; self role change → `reason: self_role_change`, FR-193); a `support`-only caller cannot act on an account that holds any staff role (`403`, `reason: target_is_staff`); an admin can. Write actions are limited per staff account (CL-23). |
| CL-20 | FR-193 | **Role management** (admin only): `PUT /v1/admin/users/{userId}/roles { roles: ('support' \| 'rules-editor' \| 'admin')[], reason }` sets the target's staff groups: the diff is applied with `AdminAddUserToGroup` / `AdminRemoveUserFromGroup`, one audit entry per change (`admin.role.granted` / `admin.role.removed`); the response returns the new roles and `effectiveAfterTokenRefresh: true` for grants. No staff list route in the MVP (roles are viewed per user and in the audit log). The first admin is added by the owner with the AWS CLI (runbook, OQ-7). |
| CL-21 | FR-194 | **Audit viewer** (admin only): `GET /v1/admin/audit?from&to&actor&target&action&limit&cursor`. `from`/`to` are dates (`YYYY-MM-DD`, UTC days, range ≤ 31 days, default the last 7 days); `actor` (a sub, `anon` or `unknown:<hmac>`) → audit GSI1; `target` (`<type>:<id>`) → audit GSI2; otherwise the day partitions newest first; `action` is a filter. Response `{ items: AuditEntryView[], nextCursor? }` (`at`, `action`, `actorId`, `actorRoles`, `targetType`, `targetId`, `reason`, `correlationId`), `limit` default 50, max 100; cursors signed (`platform/cursor.ts`, SSM `api/cursor-hmac-key`). Viewing is audited (`admin.audit.viewed`, filter names only). No edit or delete route exists; IAM denies them (architecture §8.1). |
| CL-22 | FR-194, NFR-014 | **Audit actions added by 002** (constants in `packages/shared/src/account/audit-actions.ts`, merged into the 001 union): `account.preferences.changed`, `account.email.change.requested`, `account.email.change.conflict`, `account.email.changed`, `account.export.requested`, `account.export.ready`, `account.export.failed`, `account.export.downloaded`, `account.deletion.requested`, `account.deletion.completed`, `account.inactivity.warned`, `account.inactivity.cancelled`, `account.legal.accepted` (terms/privacy/disc1, with seq), `account.legal.notice.sent` (one per campaign page, counts only), `support.user.searched`, `support.user.viewed`, `support.account.disabled`, `support.account.enabled`, `support.verification.resent`, `support.quota.reset`, `support.suppression.cleared`, `support.mfa.reset`, `support.account.deletion`, `admin.role.granted`, `admin.role.removed`, `admin.audit.viewed`. Staff actions carry `actorRoles` and `reason`. Identifiers only (no email, no free text other than the staff reason). |
| CL-23 | NFR-011 | **Rate limits of 002** (ADR-0012 fixed windows): `email-change-sub` 5 / 3,600 s (step 1), `email-verify-sub` 5 / 900 s, `deletion-sub` 5 / 900 s, `acceptances-sub` 10 / 900 s, `preferences-sub` 30 / 900 s, export gate 1 / 24 h (CL-09, not a window), `admin-search-sub` 60 / 3,600 s, `admin-write-sub` 60 / 3,600 s, `admin-read-sub` 600 / 3,600 s. Constants in `packages/shared/src/account/limits.ts`. Each re-authentication also counts for the 001 lockout. |
| CL-24 | FR-018, FR-021, FR-025, FR-029, FR-192, FR-215, FR-034 | **Emails of 002**: Cognito sends the email-change code (custom-message trigger, Cognito default email without a domain, SES with a domain). The 001 mailer (SES v2, best effort, FR/EN catalogue `email`, user language at send time, no tracking) sends `emailChangeRequested`, `emailChanged`, `exportReady`, `deletionConfirmation`, `inactivityWarning`, `legalMaterialUpdate`, `mfaResetBySupport`. All are transactional (FR-106). Dev without `fallbackFromEmail` (OQ-1): skipped with `SecurityEmailSkipped`, flows still succeed. Switching to SES with a domain needs no code change (000/001 switch). |
| CL-25 | contract | **New error codes**: `INVALID_VERIFICATION_CODE` (400, `reason` `mismatch`\|`expired`), `EXPORT_NOT_READY` (409), `EXPORT_EXPIRED` (410), `ACCOUNT_STATE_CONFLICT` (409), `STAFF_MFA_REQUIRED` (409). Reused: `INVALID_CREDENTIALS` (with `reason: mfa_code_required` when a code is needed), `TERMS_ACCEPTANCE_REQUIRED` (`acceptance_pending`), `FORBIDDEN` (`self_action`, `self_role_change`, `target_is_staff`), `RATE_LIMITED`, `VERSION_CONFLICT`, `INVALID_CURSOR`, `NOT_FOUND`. |
| CL-26 | NFR-010, NFR-032 | **Test data and budgets**: every fixture `sub` uses the Cognito GUID shape and at least one fixture is **not** an RFC 9562 UUID (for example `0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d`); schemas use `z.guid()` (001 lesson). Acceptance on dev creates at most 4 users per run (sign-up limit 10/h per IP) and at most 6 Cognito emails per run (50 per day per account, shared with prod), deletes them in `afterAll` (except the deletion test, which deletes through the product). |

### Functional requirements of this slice

FR-014, FR-016 to FR-031, FR-190 to FR-195 and FR-215 as copied above, detailed by CL-01 to CL-26. No other requirement is introduced.

### Key Entities *(details in data-model.md)*

- **UserProfile** (`USER#<sub>/PROFILE`): gains `displayName`, `homeCountry` edits, `notify`, `consents.disc1`, statuses `disabled`/`deleting`, `exportReady`, `mfaResetAt`, `deletionRequestedAt`, `emailDeliveryStatus` reset.
- **UserActivity** (`USER#<sub>/ACTIVITY`): written at confirmation too; inactivity fields and the `PURGEDUE#` bucket.
- **PendingEmailChange** (new, `USER#<sub>/EMAILCHANGE`, TTL 24 h).
- **ConsentRecord**: `terms`/`privacy` updates (`source: update`) and `disc1` (`source: first-sign-in`).
- **DataExport** and **ExportGate** (`USER#<sub>/EXPORT#<id>`, `EXPORTGATE`), **Notification** (`export-ready`).
- **DeletionEvidence** (`DELETION#<hmac(sub)>/EVIDENCE`): `pendingSub` and the `PURGEPENDING` index while the purge runs.
- **AiQuotaUsage** (`QUOTA#<month>`): reset fields.
- **JobWatermark** (`SYS#JOBS / inactivity`, `SYS#JOBS / legal-notice#<type>#<seq>`).
- **Legal document versions**: repository manifest (no item; `LegalDocumentVersion` removed, ADR-0018).
- **Staff roles**: Cognito groups `support`, `rules-editor`, `admin` (no item).
- **AuditEntry**: the 002 actions (CL-22).

## Success Criteria *(mandatory)*

Success criteria are prefixed with the slice (`SC-002-xxx`), as decided after 001 (traceability note of 001 T063).

### Measurable Outcomes

- **SC-002-001**: 100% of the 24 FRs and 10 USs of the slice map to at least one task and one automated test whose name carries the ID; manual QA only for reading emailed codes (FR-018) and email receipt when OQ-1/OQ-2 are open, listed in the checklist.
- **SC-002-002**: An export of an account with fixture data is `ready` within 5 minutes on dev (target 1 hour, limit 24 hours), and its `data.json` validates against `ExportArchiveSchema` (acceptance).
- **SC-002-003**: After a deletion request on dev, `GET /v1/me/session` with the old token returns 401 within 30 seconds, the same email can sign up again within 2 minutes, and the purge execution is `SUCCEEDED` with no `USER#<sub>` item left within 15 minutes (acceptance).
- **SC-002-004**: A staff account without TOTP, a non-staff account and a staff account whose role was removed (after ≤ 60 s) all get 404 on every `/v1/admin/*` route (unit + acceptance).
- **SC-002-005**: 0 axe violations (WCAG 2.1 A/AA) on every 002 screen (settings, privacy, legal pages, gates, back office) in Chromium, Firefox and WebKit at 320 px and 1280 px; every 002 flow, dialogs included, is completable with the keyboard only.
- **SC-002-006**: No request leaves for a third-party origin and no cookie is set on any page in the Playwright privacy-by-default test (FR-030).
- **SC-002-007**: The i18n check reports 0 missing keys across every namespace, and every manifest entry has FR and EN content with a matching SHA-256.
- **SC-002-008**: 002 adds ≤ USD 1/month per environment at dev traffic (plan.md "Cost impact"); no new always-on resource, no SQS event source mapping, no WAF.
- **SC-002-009**: p95 latency of the 002 JWT read routes ≤ 400 ms and write routes ≤ 800 ms warm in the dev acceptance run (NFR-001), re-authenticating routes excluded (Cognito round trips, budget 1,500 ms).
