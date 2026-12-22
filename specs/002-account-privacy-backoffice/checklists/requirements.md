# Requirements Checklist: 002-account-privacy-backoffice

**Purpose**: one checkbox per requirement in scope, used by spec-compliance-reviewer and qa-acceptance-tester. Tick only with evidence (file path, test name, or run link). "Manual" items need the QA report of T062. Items marked "deferred part" are partly re-verified by a later slice (spec "Scope notes"); 002 ticks its own part only.
**Created**: 2026-12-22
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md) · [tasks.md](../tasks.md) · [data-model.md](../data-model.md) · [contracts/openapi.yaml](../contracts/openapi.yaml)

## Functional requirements (24)

### F-003 Staff MFA gate

- [ ] CHK001 FR-014 staff roles require TOTP: back office refused (404) without TOTP, guidance screen, staff cannot disable their own MFA (409 `STAFF_MFA_REQUIRED`); claim + live Cognito check, 60-s cache (T013, T035, T036; tests `staff-guard.test.ts`, `mfa.test.ts`, `AdminGuard.test.tsx`, T054)

### F-004 Profile and preferences

- [ ] CHK002 FR-016 display name, language, time zone, home country editable; language change applies to UI and emails; `If-Match` concurrency (T020, T021; `preferences.test.ts`, `ProfileSettings.test.tsx`, T053)
- [ ] CHK003 FR-017 notification preferences: email reminders on/off, sending time `HH:mm` (invalid `25:00` rejected), default lead times from {0,1,3,7,14,30,60}, weekly digest, import-ready emails; defaults true / 09:00 / [7,0] / false / true (T004, T020, T021; `account.test.ts`, `NotificationSettings.test.tsx`)
- [ ] CHK004 FR-018 email change only after re-authentication (password + TOTP when enabled) at both steps, code to the new address, old address notified and kept until verification, used address → neutral 202 without code (T022, T023; `email-change.test.ts`, `ChangeEmail.test.tsx`, T053; manual: code reading with the QA mailbox, OQ-2)
- [ ] CHK005 FR-019 all dates and times shown in the account time zone and language through `useUserFormat()`; lint rule forbids raw formatting in pages (T016, T021; `useUserFormat.test.tsx`, lint)

### F-005 GDPR export

- [ ] CHK006 FR-020 machine-readable archive (JSON valid against `ExportArchiveSchema` + files + README FR/EN) of all the user's data; deferred part: documents/records content re-run by 003/006 (T024, T025; `export-worker.test.ts`, `export-archive.test.ts`, T053)
- [ ] CHK007 FR-021 asynchronous, ready ≤ 1 h (≤ 5 min on dev), email + in-app notice, download only signed in via a 5-min presigned URL, available 7 days then 410 (T024, T025, T026, T029, T041; `exports.test.ts`, `ExportSection.test.tsx`, T053; manual: export email)
- [ ] CHK008 FR-022 one export per 24 h, 429 with the time a new request is allowed (T024, T026; `exports.test.ts`, T052, T053)

### F-006 Account deletion and inactivity

- [ ] CHK009 FR-023 deletion only after re-authentication and explicit "Delete my account permanently" confirmation; wrong credentials change nothing (T027, T030; `deletion-route.test.ts`, `DeleteAccount.test.tsx`, T053)
- [ ] CHK010 FR-024 all personal data, documents (all versions), pets, records and pending reminders purged ≤ 30 days (Step Functions purge, minutes in practice); deferred part: reminders content by 004 (T014, T028, T041; `purge-worker.test.ts`, `workflows-stack.test.ts`, T053)
- [ ] CHK011 FR-025 sessions revoked immediately (old token 401 ≤ 30 s), confirmation email, same email can sign up again after deletion (T014, T015, T028, T030; `deletion.test.ts`, T053; manual: confirmation email)
- [ ] CHK012 FR-026 shares/grants of the user revoked by the purge (`grants` unit; deferred part: 014 re-runs with real grants) (T028; `purge-worker.test.ts`)
- [ ] CHK013 FR-027 only minimal evidence kept (HMAC key, `requestedAt`, `completedAt`, `trigger`, 3-year TTL; no email, no sub after completion) (T014, T028; `evidence.test.ts`, `purge-worker.test.ts`, T053)
- [ ] CHK014 FR-215 inactivity: warning 30 days before deletion at 36 months without sign-in, sign-in cancels, purge through the standard deletion; dev clock override only (T018, T029, T041; `jobs.test.ts`, `post-auth.test.ts`, T053; manual: warning email)

### F-007 Legal pages and acceptance

- [ ] CHK015 FR-028 Terms, Privacy, AI disclaimer, Legal Notice, Accessibility Statement reachable signed out from every page footer, FR and EN, versioned (ADR-0018 manifest, integrity hashes) (T005, T006, T017, T044; `manifest.test.ts`, `LegalPage.test.tsx`, `Footer.test.tsx`, T052)
- [ ] CHK016 FR-029 material update: users informed by email and asked to accept at next sign-in; refusal → limited mode (export, delete, legal, sign-out only); acceptance recorded with version + timestamp (T012, T015, T029, T031, T032; `session-guard.test.ts`, `acceptances.test.ts`, `jobs.test.ts`, `AcceptanceGate.test.tsx`, T052; manual: campaign email)
- [ ] CHK017 FR-030 only strictly necessary storage, no consent banner, list published in the Privacy Policy and matching `storage-inventory.ts` (T006, T017; `storage-inventory.test.ts`, `privacy-by-default.spec.ts`)
- [ ] CHK018 FR-031 DISC-1 acknowledged at first use (version recorded) and `Disc1Footer` component available; deferred part: footer placement on health screens by 005/007/010 (T005, T009, T012, T031, T032; `Disc1Gate.test.tsx`, `ui-002.test.tsx`, T053)

### F-041 Back office

- [ ] CHK019 FR-190 `/v1/admin/*` and `/admin` reachable only by staff with TOTP; everyone else gets 404 (not 403) (T013, T036, T040; `admin/handler.test.ts`, `AdminGuard.test.tsx`, T051, T054)
- [ ] CHK020 FR-191 support/admin find one account by exact email only and see account metadata only (no pet, record, document or display name); enforced by schema and `LeadingKeys` IAM condition (T033, T036, T042; `users.test.ts`, `user-metadata.test.ts`, `api-stack.test.ts`, T054)
- [ ] CHK021 FR-192 support actions (disable, enable, resend verification, quota reset, suppression clear, MFA reset after email-control attestation) with mandatory reason, audited (T008, T033, T036; `users.test.ts`, `ActionDialog.test.tsx`, T054)
- [ ] CHK022 FR-193 admin sets staff roles of others, never their own; changes audited; removal effective ≤ 60 s (T034, T037; `roles.test.ts`, `RolesEditor.test.tsx`, T054)
- [ ] CHK023 FR-194 audit log append-only (IAM deny), admin-only viewer with filters actor/target/action/date (≤ 31 days) and signed cursor (T011, T034, T037, T042; `audit-log.test.ts`, `cursor.test.ts`, `AuditLog.test.tsx`, `api-stack.test.ts`, T054, T055)
- [ ] CHK024 FR-195 support triggers the standard deletion for a user who asked from the account email (attestation + reason), same purge as FR-023 (T014, T033; `users.test.ts`, `deletion.test.ts`, T054)

## User stories (10)

- [ ] CHK030 US-007 staff MFA: all Gherkin scenarios pass or are mapped to automated evidence (T052, T054, T062)
- [ ] CHK031 US-008 edit profile and preferences (T052, T053, T062)
- [ ] CHK032 US-009 change email with re-authentication (T052, T053, T062; manual code with OQ-2)
- [ ] CHK033 US-010 GDPR export; "12 documents" scenario re-run by 006 (T052, T053, T062)
- [ ] CHK034 US-011 delete account; "No more emails" (004) and "Shares revoked" (014) re-run later (T052, T053, T062)
- [ ] CHK035 US-012 legal pages signed out, FR/EN (T052, T062)
- [ ] CHK036 US-013 accept updated terms / limited mode (T052, T062)
- [ ] CHK037 US-014 DISC-1 acknowledgement; footer scenarios re-run by 005/007/010 (T052, T053, T062)
- [ ] CHK038 US-065 support finds an account and acts on metadata only (T052, T054, T062)
- [ ] CHK039 US-066 admin manages roles and reads the audit log (T054, T055, T062)

## Non-functional requirements (002 parts)

- [ ] CHK040 NFR-001 p95 of the new JWT routes within budget on dev (SC-002-009) (T053)
- [ ] CHK041 NFR-009 re-authentication for deletion and email change; ASVS L2 V2/V4 items (T022, T027, T055)
- [ ] CHK042 NFR-010 foreign export id → 404; non-staff → 404 on admin routes; contract test (T050, T051)
- [ ] CHK043 NFR-011 Zod validation on every new body/query/path; no value echoed in errors (handler tests, T050)
- [ ] CHK044 NFR-013 least privilege: `AdminDeleteUser` only on purge-worker/signup-replay, `api-admin` LeadingKeys and no S3/KMS, boundary updated and re-measured (T008, T042, T055)
- [ ] CHK045 NFR-014 every 002 action audited with actor, roles, target, reason (no PII) (handler tests, T055)
- [ ] CHK046 NFR-019 privacy contact, retention table and processors in the Privacy Policy; export and purge cover all data (T006, T025, T028; OQ-3 placeholder noted)
- [ ] CHK047 NFR-020 retention: export 7 days, email-change 24 h, evidence 3 years, audit 1 year (T003, T028, T056)
- [ ] CHK048 NFR-021 no third-party request, no cookie, no consent banner (`privacy-by-default.spec.ts`)
- [ ] CHK049 NFR-022 WCAG 2.1 AA on every 002 screen: axe, keyboard-only dialog/gates/back office, 44 px targets (component tests, T052, T062)
- [ ] CHK050 NFR-023 FR/EN parity of catalogues and legal documents (`check.test.ts`, `manifest.test.ts`)
- [ ] CHK051 NFR-024 browsers matrix for the 002 Playwright specs (T052)
- [ ] CHK052 NFR-029 observability: account-errors alarm(s), SFN logging without execution data, structured job outcomes (T041, T043)
- [ ] CHK053 NFR-031 cost: no event source mapping, no fixed-price resource, alarm pricing choice recorded (T041, T043, plan "Cost impact")
- [ ] CHK054 NFR-033 legal documents published as versioned FR/EN content; final wording in 011 (OQ-5/OQ-6) (T005, T006, T017)

## Success criteria

- [ ] CHK060 SC-002-001 to SC-002-009 verified and reported in `docs/quality/002-account-privacy-backoffice/qa-acceptance.md` (T061, T062)
- [ ] CHK061 Deploy-to-dev verification within the Cognito budgets (≤ 10 sign-ups/h per IP, ≤ 50 emails/day shared) recorded (T061)
- [ ] CHK062 Full Playwright suite (001 + 002) and `format:check` green before the PR (T058)
