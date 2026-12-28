# Feature Specification: AI governance and feedback

**Feature Branch**: `008-ai-governance-feedback`
**Created**: 2026-12-28
**Status**: Ready for implementation. No blocking product question: every open question (OQ-2 to OQ-8 below) has a proposed default that the build uses. Owner **cost decisions** CD-1 to CD-4 are in plan.md "Owner decisions and cost gate"; all default to OFF or to config-only values and none blocks the build. SES stays off (OQ-1): this slice has **no email step** (no FR of 008 asks for an email), so nothing is ENVIRONMENT-BLOCKED by SES.
**Input**: Feature map row 8 (`docs/architecture/feature-map.md` v1.1): F-029, F-042, F-046; FR-148 to FR-150, FR-196 to FR-199, FR-211, FR-212; US-050, US-067, US-072; depends on 007 and 002. Product definition v1.1 (Roles & permissions matrix, business data entities "AI configuration", "Quota usage", "Feedback report", "Import", DISC-2, P8, NFR-010, NFR-011, NFR-013, NFR-014, NFR-017, NFR-020, NFR-022, NFR-023, NFR-026, NFR-027, NFR-029, NFR-031, NFR-033). Architecture v1.2 §6 (roles, FR-212 exception), §7, §10.2 and its 007 amendment, §14, §16, §17. Global data model v1.10 (§4.4 `CONFIG#ai`, `AISPEND#`, §5.1 `Feedback`, §6 AP-02, AP-29, AP-31, AP-42). ADR-0004 (single processor, model selection), ADR-0012 (rate limits), ADR-0016 (one shared account), ADR-0018 (legal manifest), ADR-0019 (import chain). The 007 hand-offs: `specs/007-ai-import-review/spec.md` CL-03, CL-30, CL-31; `docs/quality/007-ai-import-review/qa-report.md` §"Hand-offs" and FU7-01/FU7-02; `docs/quality/007-ai-import-review/orchestrator-notes.md` R-05, R-10, R-22 (prod guard USD 10 and prod quota 20 "to be confirmed by the owner"), R-29 (`ai.eeaRegions`), R-35; `docs/quality/traceability-matrix.md` rows NFR-029, NFR-031 and the 008 hand-off rows. The 002 back office (`services/api/src/admin/*`, `apps/web/src/admin/*`, staff guard CL-16, audit CL-21).

## Scope and traceability notes

- **Owned here** (feature map, allocation rule 1): FR-148, FR-149, FR-150 (F-029), FR-196, FR-197, FR-198, FR-199 (F-042), FR-211, FR-212 (F-046); US-050, US-067, US-072. Each appears in exactly one slice (this one).
- **What 007 already delivers and 008 builds on** (no re-implementation):
  - the monthly counter `USER#<sub>/QUOTA#<yyyy-mm>` (owner's time-zone month), reserved at submit, released on failure, committed at ready (007 CL-30, D22); a reached limit answers 409 `LIMIT_REACHED monthly_imports { max }`;
  - the spend counter `AISPEND#<yyyy-mm>/TOTAL` (UTC month, per-model flat attributes) and the worker's **engineering spend guard** `ai.spendGuardMicroUsd` (007 CL-31, CD-3);
  - the pins `processor`, `modelId`, `configVersion` on every import `META` at submit (007 CL-31), which already satisfy most of FR-198;
  - the DISC-2 notice (`disc2` seq 1 in the legal manifest) and the 409 `ACKNOWLEDGEMENT_REQUIRED { docType: 'disc2', seq }` check that compares the stored seq with the manifest (007 CL-03, D15);
  - the record origin `origin.type = 'ai-import'` with `confirmedAt`, and the 005 `OriginLine` text "Imported with AI, confirmed by you on {date}" plus the timeline badge "Imported with AI" (005 CL-13, `apps/web/src/records/components/OriginLine.tsx`, `TimelineRow.tsx`). FR-150 is therefore **mostly built**: 008 verifies it on every record surface, fixes the empty-date fallback (CL-08), and adds its acceptance evidence.
- **What 008 adds**: the runtime AI configuration `CONFIG#ai` (admin back office page, approved-model gate, model settings, limits, history, audit), the import allowance read (remaining quota, reset date, pause state, limits), the global spend-cap pause (FR-149), the model-settings and limits pins, the DISC-2 processor/region safeguard (FR-199), and the feedback context (`api-feedback`: user feedback, extraction-problem reports, support inbox, permitted page view, resolution, retention).
- **Cited but owned elsewhere**: FR-123 (007: the bounds of the file limits), FR-124 (007: DISC-2 first acknowledgement), FR-126 and FR-133 (007: statuses, failures do not count), FR-136 (007: review screen, where the report button goes), FR-065 and FR-081 (005: AI-origin records, origin line), FR-190 to FR-194 (002: back office access, staff guard, audit log), FR-020 and FR-024 (002: export and deletion, which carry feedback), FR-206 (011: metrics), NFR-026 (benchmark: harness in 007, the run in 011).
- **Re-run scenarios of earlier slices** (allocation rule 3): US-066 "every staff action is audited" (002) is re-run for the new staff actions (config change, feedback view, page view, resolve); US-044 "Limits" (007) is re-run with configured limits (CL-12); US-050's FR-133 part ("failed imports do not count") stays 007.
- **NFRs verified here** (architecture §16 primary or extended): NFR-027 (with 007: config-only switch, benchmark gate), NFR-031 (spend cap default USD 10, no standing cost added), NFR-029 (AI spend 80 % signal; the alarm itself is a cost decision CD-1), NFR-011 (feedback rate limits), NFR-014 (configuration changes and staff actions audited), NFR-033 (AI Act transparency: DISC-2, FR-150). Extended: NFR-010, NFR-013, NFR-017, NFR-020, NFR-021, NFR-022, NFR-023, NFR-024, NFR-032.
- **No email** in this slice. **No Bedrock call** in any test or agent task; the only Bedrock step is the optional owner-gated T039 (CD-4, default not run).

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

- **FR-148** The system MUST enforce a monthly import quota per user (default 20 imports per calendar month, configurable by the administrator), show the remaining quota before upload, and when it is exhausted block new imports with the reset date while leaving manual entry available.
- **FR-149** The system MUST enforce a global monthly AI spend cap set by the operator; when the cap is reached, new AI imports MUST be paused for all users with an explanatory banner, imports already in progress MUST complete, and imports MUST resume automatically at the start of the next month or when the cap is raised.
- **FR-150** Every record created through AI import MUST show an "Imported with AI, confirmed by you on <date>" label.
- **FR-196** The administrator MUST be able to select the active AI model from an approved list of models offered by the single EU-hosted AI processor (a model is approved only once it has passed NFR-026); the change MUST apply to new imports, and imports in progress MUST finish with the model they started with.
- **FR-197** The administrator MUST be able to configure, per approved model, the model settings, and globally the per-user monthly quota, the global monthly AI spend cap and the file limits within the bounds of FR-123.
- **FR-198** The AI processor and the model used MUST be recorded on each import; every configuration change MUST be audit-logged (FR-194).
- **FR-199** The AI notice (DISC-2) MUST name the AI processor and its processing region. As a safeguard, if the processor or region ever changes (which requires a new product decision), every user MUST acknowledge the updated notice before their next import; a change of model alone MUST NOT require re-acknowledgement.
- **FR-211** From any signed-in screen, the user MUST be able to send feedback (category: bug, idea, rule error, other; free text up to 2,000 characters); from the import review screen, the user MUST be able to report an extraction problem on a field, and MAY explicitly allow support to see the related source page for that report only.
- **FR-212** Support staff MUST be able to list, read and mark feedback as resolved; they MUST be able to see a source page only when the user allowed it for that report, and that permission MUST end when the report is resolved or after 30 days. Feedback MUST be deleted 12 months after resolution.

Bound cited by FR-197 (owned by 007): **FR-123** "... adding 1 to 10 files (photos or PDFs, camera or file picker) for a total of at most 30 pages."

### Roles and permissions in scope (copied rows of the product matrix)

| Capability | Owner (user) | Support | Rules editor | Admin |
|---|---|---|---|---|
| Documents: view | Own pets | Only page permitted in a report (FR-212) | No | No |
| Send feedback | Yes | Yes | Yes | Yes |
| Back office access (MFA mandatory) | No | Yes | Yes | Yes |
| Feedback inbox | No | Yes | Read rule-error reports | Yes |
| AI model, quotas, spend cap, limits | No | No | No | Yes |
| Audit log | No | No | No | Read |
| Read any user's pets, records or documents | No | **Never** | **Never** | **Never** |

Consequence used by this spec (CL-21): the permitted source page is shown to the **support** role only. An admin who is not also support sees the report text but not the page.

### Mandatory disclaimer copy (copied)

| ID | FR | EN |
|---|---|---|
| DISC-2 | « L'import utilise l'intelligence artificielle. Vos documents sont traités par {processeur} dans l'Union européenne et ne servent pas à entraîner de modèles. L'IA peut se tromper : rien n'est enregistré tant que vous n'avez pas vérifié et confirmé chaque information. » | "Import uses artificial intelligence. Your documents are processed by {processor} in the European Union and are not used to train models. AI can make mistakes: nothing is saved until you have checked and confirmed each item." |

### NFRs in scope (copied)

- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-017** All personal data, documents, backups, logs and AI processing MUST stay in the EU/EEA (France preferred); no transfer outside the EEA; AI processing MUST use only the single EU-hosted AI processor, in an EU region; every processor MUST be bound by a data processing agreement and MUST NOT use the data for training or product improvement.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-026** Before launch and before approving or activating any AI model, extraction MUST be benchmarked on a set of at least 30 anonymised or synthetic documents (both passport models, vaccination booklets, prescriptions, French and at least 3 other EU languages, handwriting and stamps): ≥ 95% of values marked high confidence MUST be correct, ≥ 85% of key fields (identification number, rabies vaccination date and valid-until date, product, batch) MUST be found, and owner personal data MUST be extracted in 0 cases.
- **NFR-027** Switching the AI model MUST be a configuration operation without release and without user-visible change, and a model MUST pass NFR-026 before activation. Changing the AI processor is not a configuration operation: it requires a product decision, a data processing agreement review (NFR-017) and the DISC-2 re-acknowledgement safeguard (FR-199).
- **NFR-029** The system MUST produce structured logs with a correlation identifier per request and per background job, metrics and alerts for: error rate > 1% over 5 minutes, failed or late reminder sending, AI import failure rate > 10% over 1 hour, email bounce rate > 2% or complaint rate > 0.1%, AI spend at 80% of cap, and cost budget thresholds; dashboards MUST be available to operators.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.
- **NFR-033** Legal compliance before public launch: French legal notice (LCEN), Terms compliant with French consumer law, GDPR documentation, EU AI Act transparency obligations for users interacting with AI (DISC-2, FR-150), ePrivacy (FR-030).

NFR-029 note: the "AI spend at 80 % of cap" and "AI import failure rate > 10 % over 1 hour" **alarms** need a CloudWatch alarm and a custom metric or metric filter, which cost money (owner rule: no new alarm or custom metric without approval). 008 delivers the **free** parts: the worker writes a once-per-month threshold marker and the log event `AiSpendThresholdCrossed { threshold: 80 | 100 }` (CL-07), the back office AI page shows the spend gauge and an 80 % warning, and a free Logs Insights widget query is added. The alarms are owner cost decisions CD-1 (spend, FU7-02) and CD-2 (failure rate, FU7-01), default OFF.

NFR-026 note: the benchmark **run** is slice 011 (needs the 30-document set, product question 3). 008 makes "approved" a recorded fact (CL-10) and refuses activation of any model without it; it does not run a benchmark.

## User Scenarios & Testing _(mandatory)_

Values in the Gherkin are copied from the product definition. Dev notes below each story say how a scenario is run on dev when the literal value cannot be reproduced there (dev quota 500, dev spend cap ≤ USD 0.20, fake extractor), following 007 R-25.

### US-050 - Clear limits on AI imports (Priority: P1)

**US-050** As a user of a free service, I want clear limits on AI imports, so that I understand when and why import is unavailable. *(FR-148, FR-149, FR-150)*

**Why this priority**: FR-148 and FR-149 protect the running cost of a free service (NFR-031); without the banners the user sees an unexplained refusal. FR-150 is an AI Act transparency item (NFR-033).

**Independent test**: with a seeded quota counter and an admin-set spend cap, open the import wizard and the dashboard; create a manual record; read a confirmed AI-import record.

```gherkin
Scenario: Remaining quota shown [FR-148]
  Given I used 18 of 20 imports this month
  When I start an import
  Then I see "2 imports left this month"

Scenario: Quota exhausted [FR-148]
  Given I used 20 of 20 imports
  When I start an import
  Then I see that imports reset on 01/12/2026 and I can still enter records manually

Scenario: Global cap reached [FR-149]
  Given the monthly AI spend cap is reached
  Then all users see "AI import is paused until 01/12/2026" and manual entry works
  And imports already processing complete normally

Scenario: AI label [FR-150]
  Then a record from an import shows "Imported with AI, confirmed by you on 28/11/2026"
```

Refinements (no new product ID):

```gherkin
Scenario: Remaining quota is read before any upload [FR-148] (CL-01)
  Given the monthly quota is 20 and I used 18 imports this month
  When I open the import wizard
  Then the first step shows "2 imports left this month" before I choose any file
  And no upload request has been made

Scenario: Exhausted quota blocks the server too [FR-148] (CL-02)
  Given I used 20 of 20 imports
  When a client calls POST /v1/imports
  Then it answers 409 LIMIT_REACHED with limit "monthly_imports", max 20, used 20 and resetsOn "2026-12-01"
  And POST /v1/pets/{petId}/vaccinations still answers 201

Scenario: Lowered quota [FR-148] [FR-197] (CL-02)
  Given I used 12 imports this month
  When the administrator sets the quota to 10
  Then I see "0 imports left this month" with the reset date, and my 12 imports stay as they are

Scenario: Draft submitted after the cap is reached [FR-149] (CL-04)
  Given I created an import draft and uploaded its files
  When the spend cap is reached before I submit it
  Then the submit answers 409 LIMIT_REACHED "ai_spend_cap" and the draft is kept until it expires
  And after the cap is raised, the same submit succeeds

Scenario: Retry while paused [FR-149] [FR-133] (CL-04)
  Given a failed import and the spend cap reached
  When I choose "Retry"
  Then I see "AI import is paused until 01/12/2026" and the import stays failed

Scenario: Automatic resume at the start of the month [FR-149] (CL-04)
  Given the spend cap of USD 10 was reached on 2026-11-20
  When the date is 2026-12-01 in UTC
  Then new imports are accepted again without any operator action

Scenario: Cap set to zero [FR-149] [FR-197] (CL-04)
  Given the administrator sets the spend cap to 0
  Then all users see "AI import is paused" without a resume date, and manual entry works

Scenario: Label date never empty [FR-150] (CL-08)
  Given a record created by an import before confirmedAt was stored
  Then the label shows the record's creation date instead of an empty date
```

Dev notes: "Remaining quota shown" and "Quota exhausted" run on dev by setting `monthlyImportQuota` to 20 through the admin API and seeding `USER#<sub>/QUOTA#<month>.importsCounted` to 18 then 20 with the acceptance table access, then restoring both (CL-30). The reset date is asserted as the first day of the next month in the user's time zone (`resetsOn`), rendered as `dd/MM/yyyy` in French. "Global cap reached" runs by setting the spend cap to 0 (dev `spentMicroUsd` is 0 with the fake extractor, so `0 ≥ 0` pauses) and back; "imports already processing complete" uses one import submitted just before the cap is lowered. The banner date for a cap of 0 has no date (CL-04); the "until 01/12/2026" wording is asserted in unit and e2e tests with a positive cap and an injected clock. "AI label" reuses a record confirmed by the 007 acceptance user ("Rex") and asserts the FR and EN texts with the owner's `confirmedAt` local date.

---

### US-067 - Switch the AI model and tune limits by configuration (Priority: P1)

**US-067** As the administrator, I want to switch the AI model and tune limits by configuration, so that I can react to cost, quality or model deprecation without a release. *(FR-196, FR-197, FR-198, FR-199)*

**Why this priority**: NFR-027 (model portability) and NFR-031 (cost) depend on it; it is the operator's only lever against a model deprecation or a price change without a release.

**Independent test**: as an MFA-enabled admin in the back office, switch the active model between two approved models, try an unapproved one, change limits and settings, and check the audit log and the pins of imports created before and after.

```gherkin
Scenario: Switch the AI model [FR-196, FR-198]
  Given an import is processing with model A
  When I switch the active model to model B from the approved list
  Then the running import finishes with model A, new imports use model B, and each import records the processor and the model used
  And the change is in the audit log

Scenario: Unapproved model [FR-196]
  When I try to activate a model that is not in the approved list
  Then the change is refused and the active model is unchanged

Scenario: Configure model settings and limits [FR-197]
  When I set the quota to 30, the spend cap to 15 and the settings of model B
  Then new imports use these values

Scenario: Out-of-bounds value [FR-197]
  When I set the file limit to 50 files
  Then the change is refused

Scenario: No re-acknowledgement for a model change [FR-199]
  Given a user acknowledged DISC-2 naming the EU processor and region
  When the active model changes
  Then the user can import without acknowledging DISC-2 again

Scenario: Re-acknowledgement safeguard [FR-199]
  Given users acknowledged DISC-2 naming the current processor and region
  When the processor or the processing region changes
  Then each user sees the updated DISC-2 naming the new processor and region and must acknowledge it before their next import
```

Refinements (no new product ID):

```gherkin
Scenario: Only the administrator configures AI [FR-197] [FR-190] (CL-11)
  Given I am signed in with the support role only
  When I call GET /v1/admin/ai-config
  Then it answers 404 and the back office shows no "AI configuration" entry

Scenario: Concurrent edits [FR-197] (CL-11)
  Given two administrators opened the AI configuration at version 4
  When the first saves
  Then the second save answers 409 VERSION_CONFLICT with the current configuration and nothing is overwritten

Scenario: Reason required [FR-198] [FR-194] (CL-11)
  When I save a change without a reason
  Then the change is refused with "A reason is required"

Scenario: History of changes [FR-198] (CL-11)
  When I open the AI configuration page
  Then I see the last 20 changes with date, administrator, changed settings and reason

Scenario: Model removed from the deployment [FR-196] (CL-14)
  Given the active model is no longer in the deployed list of allowed models
  Then new imports use the deployment default model, the page shows a warning, and an operator log event is written

Scenario: Approval is recorded, not typed [FR-196] [NFR-026] (CL-10)
  Then the approved list shows, for each model, the benchmark reference and the date it passed
  And there is no control in the back office to approve a model

Scenario: Settings are pinned too [FR-196] [FR-197] (CL-13)
  Given an import submitted with model B and a maximum output of 2,000 tokens
  When I change the maximum output of model B to 3,000 tokens
  Then the running import keeps 2,000 tokens and the next one uses 3,000
```

Dev notes: dev uses the fake extractor (no Bedrock call). On dev, Nova Lite and Nova 2 Lite carry **synthetic** benchmark records so that the switch can be exercised (CL-10; prod refuses synthetic records); Claude Haiku 4.5 is allowed in IAM but has no record, so it is the "unapproved model" of the scenario. "Switch the AI model" asserts `META.processor` (`fake` on dev), `META.modelId` and `META.configVersion` of one import submitted before the switch and one after, with the acceptance table access; the before-import may already be finished, the race itself is a depth test (T028). The audit entry `ai_config.updated` is read through `GET /v1/admin/audit`. "Configure model settings and limits" uses dev-bounded values: quota 30, spend cap USD 0.15 (dev maximum USD 0.20, CL-12), model B `maxOutputTokens` 3,000; "new imports use these values" is asserted on the next import's pins (`modelSettings`, `limits`) and on the allowance read. "Re-acknowledgement safeguard" cannot change the processor on dev (it needs a product decision and a release): it is proven by the CI invariant test, unit tests with an injected manifest `disc2` seq 2, and a mocked-network e2e test (CL-16). The suite restores the configuration it found (CL-30).

---

### US-072 - Report a misread value (Priority: P2)

**US-072** As Claire, I want to report a misread value, so that the service improves. *(FR-211, FR-212)*

**Why this priority**: F-046 is a "Should"; it feeds the extraction quality loop and is the only channel for bug reports in a service without third-party tools (NFR-021).

**Independent test**: as a user, send general feedback and report a field from an import review with and without page permission; as support, list, read, view the permitted page, resolve; check the permission end and the retention.

```gherkin
Scenario: Report extraction problem [FR-211]
  Given the batch number was misread
  When I click "Report a problem" on the field, describe it and allow support to see the page
  Then the report is sent with the import reference and the permission

Scenario: Support sees page only with permission [FR-212]
  Given a report without page permission
  Then Nadia sees the text but not the page
  Given a report with permission
  Then Nadia sees the page until she resolves the report or 30 days pass

Scenario: Text too long [FR-211]
  When I enter 2,500 characters
  Then I am told the limit is 2,000
```

Refinements (no new product ID):

```gherkin
Scenario: Send feedback from any signed-in screen [FR-211] (CL-17)
  Given I am on any signed-in screen, including the back office
  When I choose "Send feedback", pick the category "Idea" and write my text
  Then the feedback is sent and I see "Thank you, your feedback was sent"

Scenario: Page permission is off by default [FR-211] (CL-18)
  When I open "Report a problem" on a field
  Then the box "Allow support to see this page for this report" is not ticked

Scenario: Report on another user's import [FR-211] [NFR-010] (CL-29)
  When a client posts a report naming an import of another user
  Then it answers 404 and nothing is stored

Scenario: Permission ends after 30 days [FR-212] (CL-21)
  Given a report with page permission sent on 2026-11-28 at 08:30 UTC
  When Nadia opens it on 2026-12-28 at 08:31 UTC
  Then she sees the text and "Page permission ended", and no page address is issued

Scenario: Resolving ends the permission and starts the 12 months [FR-212] (CL-22)
  When Nadia marks a report as resolved
  Then the page can no longer be opened, the report shows "Resolved on <date>"
  And it is deleted 12 months after that date

Scenario: Rules editor reads rule errors only [FR-212] (CL-20)
  Given I hold the rules-editor role only
  Then the inbox lists only "Rule error" reports, I can read them, and I cannot resolve them or open any page

Scenario: Admin without the support role [FR-212] (CL-21)
  Given I hold the admin role only
  Then I can read and resolve reports but never see a source page

Scenario: Page no longer exists [FR-212] (CL-21)
  Given a report with page permission whose import was discarded
  Then Nadia sees "The page is no longer available" and no page address is issued

Scenario: Feedback rate limit [FR-211] [NFR-011] (CL-17)
  When I send an 11th feedback within one hour
  Then I am told to try again later

Scenario: Every staff action on feedback is audited [FR-194] [NFR-014] (CL-23)
  When Nadia reads a report, opens its page and resolves it
  Then the audit log has feedback.viewed, feedback.page_viewed and feedback.resolved entries naming her and the report
```

Dev notes: the import reported on is a dev acceptance import made with the fake extractor fixtures (the batch-number fixture of 007 `us-047`), discarded at the end of the run; the "30 days" and "12 months" scenarios are depth tests with an injected clock (T028), and on dev the stored `pagePermissionUntil` and `expiresAt` values are asserted. Nadia is the acceptance staff user (one sign-up, CL-30) with the `support` and `admin` groups and TOTP MFA; a second staff check (rules editor only, admin only) moves that same user's groups between steps.

---

### Re-run scenarios of earlier slices

| Owner slice | Scenario | Re-run here because |
|---|---|---|
| 002 US-066 | "Every staff action is audited" (FR-194) | 008 adds four staff actions (`ai_config.updated`, `feedback.viewed`, `feedback.page_viewed`, `feedback.resolved`) |
| 002 US-065 | "Support sees metadata only: quota usage" (FR-191) | the quota shown to support now comes from `CONFIG#ai` and the owner's time-zone month (CL-28) |
| 002 US-065 | "Reset the monthly import quota" (FR-192) | the reset must hit the same month key as the 007 counter (owner's time zone, CL-28) |
| 007 US-044 | "Limits" (FR-123) | the file and page limits are now configurable within the FR-123 bounds (CL-12) |
| 007 US-044 | "DISC-2 before the first import" (FR-124) | the notice now names the processing region from the manifest parameters (CL-16) |

### Edge Cases

- The administrator lowers the quota below what a user already used: the remaining count is 0, nothing is cancelled (CL-02).
- The spend cap is lowered below the current month's spend: imports pause at once (consistent reads, CL-04).
- The month changes while an import is processing: the import completes; its cost is added to the month in which the worker run ends (007 D18); the quota stays counted in the month of its submit (007).
- A config save races an import submit: the submit pins whichever version it read (strongly consistent), never a mix (CL-14).
- The active model id stored in `CONFIG#ai` is removed from `ai.allowedModels` by a later deploy: new imports fall back to `ai.defaultModelId` and an `AiConfigActiveModelInvalid` log event is written; the admin page shows a warning (CL-14).
- A config item written by a future version with an unknown attribute: the reader ignores unknown attributes; the writer (PUT) replaces the whole editable document (CL-09).
- The `CONFIG#ai` item does not exist yet (fresh environment): the reader returns the deploy defaults with `version 0`; the first PUT with `If-Match: "v0"` creates it (CL-09; no seed script).
- A report is sent from a review whose import is confirmed and whose uploaded page objects were moved to the vault: the page view resolves the vault rendition of the kept original, or "no longer available" when originals were not kept (CL-21).
- The user deletes the source vault document after allowing the page: the page view answers "no longer available" (CL-21).
- The user deletes their account: their feedback is purged with the user partition within the 30-day purge (002), even if open (CL-24).
- A report's free text contains personal data (email, phone): it is stored as written (the user chose to write it), never logged, exported to the user, and purged with the account or 12 months after resolution (CL-24, CL-25).
- Two support staff resolve the same report at the same time: one wins, the other gets the resolved report back (idempotent, CL-22).
- Feedback sent while offline: the button is disabled with the 001 offline explanation (CL-17).
- A model's settings are changed while it is not active: they are stored and used when it becomes active (CL-13).

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| ID | Clarification | FRs |
|---|---|---|
| CL-01 | **Import allowance read.** New route `GET /v1/me/import-allowance` (Lambda `api-imports`, JWT + session guard, `Cache-Control: no-store`) returns `{ monthlyQuota, used, remaining, resetsOn, aiPaused, pause: { reason: 'spend_cap', resumesOn? } \| null, limits: { maxFiles, maxPages } }`. `used` = `importsCounted` of `QUOTA#<month>` (owner's time-zone month, 007 `quotaMonthOf`), clamped at 0; `remaining = max(0, monthlyQuota − used)`; `resetsOn` = the first day of the next month in the owner's time zone (`YYYY-MM-DD`). The wizard calls it when it opens, **before** any file choice, and shows "{count} imports left this month" (i18n plural, `count` = `remaining`). The read is strongly consistent (`QUOTA#`, `CONFIG#ai`, `AISPEND#`: 3 reads, ≤ 3 RCU). | FR-148, FR-149 |
| CL-02 | **Quota enforcement.** The limit is `CONFIG#ai.monthlyImportQuota`; when absent, the deploy default `imports.monthlyImportQuota` (prod 20, dev 500, CL-09). `POST /v1/imports` refuses fast and `POST /submit` and `POST /retry` (from `failed`) reserve under that limit (007 D22, unchanged transaction). Every quota refusal answers 409 `LIMIT_REACHED { limit: 'monthly_imports', max, used, resetsOn }` (additive `used`, `resetsOn`). Lowering the quota never cancels a reservation; `remaining` is clamped at 0. Failed imports still do not count (007 FR-133). | FR-148, FR-197 |
| CL-03 | **Manual entry stays available.** No manual record, pet, weight, reminder or document route reads the quota or the spend cap (asserted by a test that lists the routes reading `CONFIG#ai` and `AISPEND#`). Every quota or pause message has the action "Enter a record manually" (to the pet's record form, or the pet list when no pet is chosen). | FR-148, FR-149 |
| CL-04 | **Global spend cap and pause.** `aiPaused` ⇔ `AISPEND#<current UTC month>.spentMicroUsd ≥ CONFIG#ai.spendCapMicroUsd` (absent spend = 0; absent cap = the deploy default `ai.spendCapDefaultMicroUsd`). The pause is checked with strongly consistent reads at `POST /v1/imports`, `POST /submit` and `POST /retry` (every retry is new AI work, also from `partially_completed`), and answers 409 `LIMIT_REACHED { limit: 'ai_spend_cap', resumesOn? }`. `resumesOn` = the first day of the next UTC month when the cap is > 0; it is **absent** when the cap is 0 (the admin paused AI explicitly; banner "AI import is paused" without a date). The worker never checks the cap: an import that passed submit completes (FR-149); only the engineering guard (CL-05) can stop it. Resume is automatic: a new month starts with no spend, and a raised cap is seen by the next request (no job, no schedule). A draft refused at submit keeps its 1-day TTL (007). The pause applies to every user at once. | FR-149 |
| CL-05 | **Cap versus engineering guard.** The 007 worker guard `ai.spendGuardMicroUsd` stays (deploy config, a hard stop above which pages fail `ai_unavailable`). New deploy keys: `ai.spendCapDefaultMicroUsd` and `ai.spendCapMaxMicroUsd`. The config validator (synth time) requires `spendCapDefault ≤ spendCapMax` and `spendGuard ≥ 1.25 × spendCapMax`, so imports in progress at the cap complete. Values: dev default USD 0.20, max USD 0.20, guard USD 0.25 (unchanged, 007 CD-3); prod default USD 10 (NFR-031), max USD 20, guard USD 25 (owner cost decision CD-3; the 007 prod guard of USD 10 is raised because it would otherwise stop running imports at the default cap). | FR-149, FR-197 |
| CL-06 | **Where the banners show.** The allowance banner (exhausted quota or pause) is shown in the import wizard's first step (start disabled), on the dashboard above the import entry point and the FR-045 empty-state action, and as the disabled reason of the pet profile "Import documents" and vault "Import with AI" actions (007 entry points). It uses the existing `Banner` component, `role="status"`, an icon and text (never colour alone), the local date in the user's format (FR-035). Texts: "{count} imports left this month"; "You have used your {max} imports this month. Imports reset on {date}. You can still enter records manually."; "AI import is paused until {date}. You can still enter records manually."; "AI import is paused. You can still enter records manually." A 409 from the server with these limits shows the same texts (the allowance may be stale). | FR-148, FR-149 |
| CL-07 | **Spend threshold signal** (NFR-029, free part). After its `AISPEND` `ADD` (`ReturnValues: ALL_NEW`, data-model T002), the worker reads `CONFIG#ai` (cached 60 s) and, when `spentMicroUsd` crosses 80 % or 100 % of the cap for the first time in the month, writes `alert80At` or `alert100At` on the `AISPEND#` item (`attribute_not_exists`) and logs `AiSpendThresholdCrossed { month, threshold, capMicroUsd, totalMicroUsd }` (`totalMicroUsd` = the month total after the run, as built) once. The back office AI page shows the month's spend, the cap, the percentage (text and bar), a warning at ≥ 80 % and the pause state. No alarm, no custom metric (CD-1). A free Logs Insights query widget for the event is added to the existing operator dashboard. | FR-149, NFR-029 |
| CL-08 | **"Imported with AI" label.** Shown on every health record whose `origin.type = 'ai-import'`: the record detail origin line "Imported with AI, confirmed by you on {date}" and the timeline row badge "Imported with AI" (all record categories), with `{date}` = `origin.confirmedAt` as a local date in the owner's time zone and language. When `confirmedAt` is absent the record's `createdAt` is used (never an empty date). The label stays after the owner edits the record. Pets, identification and passport fields created by an import are not "records" (business entities table) and carry no label (OQ-6). | FR-150 |
| CL-09 | **Runtime AI configuration item** `CONFIG#ai/CURRENT`: `activeModelId`, `modelSettings` (map by model id), `monthlyImportQuota`, `spendCapMicroUsd`, `fileLimits { maxFiles, maxPages }`, `version`, `updatedAt`, `updatedBy`. It never holds the processor, the region, the allowed-model list or prices (those are deploy config, the IAM source, 007 R-10). Absent item = deploy defaults with `version 0`; absent attribute = its default. One resolver `services/api/src/ai-config/read.ts` is used by `api-imports`, `api-admin` and `import-worker` (replacing the 002 `user-metadata` default 20 and the 007 `IMPORTS_MONTHLY_QUOTA` direct read). | FR-196, FR-197 |
| CL-10 | **Approved list.** A model is offered to the admin only if it is in `ai.allowedModels` (deploy config, IAM-allowed, EU profile) **and** carries a benchmark record `benchmark: { reportRef, passedOn, synthetic? }` in that config. `reportRef` is a repository path to the NFR-026 report (011 writes the first real one under `docs/quality/011-launch-readiness/`). `synthetic: true` records are accepted in dev only; the prod config validator refuses them. Approving a model is therefore a reviewed repository change plus a deploy (the same change regenerates IAM); **activating** an approved model is a runtime admin action. The back office has no "approve" control. Exception: the deployment default `ai.defaultModelId` is the active model while `CONFIG#ai` has never been saved, even without a record (007 CD-1, owner decision); the page labels it "Not benchmarked yet". A PUT may keep the current active model unchanged even when it is not approved (so limits can be edited), but may never switch **to** a non-approved model: 400 `VALIDATION_FAILED` issue `model_not_approved` on `activeModelId`; nothing is written. Dev: Nova Lite and Nova 2 Lite have synthetic records; Haiku 4.5 has none. | FR-196, NFR-026, NFR-027 |
| CL-11 | **Admin AI configuration API** (Lambda `api-admin`, staff guard role `admin` only, others 404): `GET /v1/admin/ai-config` returns the current configuration with its `ETag`, the allowed models (id, label, prices per 1M tokens in USD, approval record or none, `active`), the bounds, the month's spend and pause state, and the last 20 history entries. `PUT /v1/admin/ai-config` (`If-Match: "v<version>"`, body = the whole editable document + `reason` 3-500 characters) validates (CL-10, CL-12) then writes **one transaction**: Put `CURRENT` (`version = :v + 1`, condition `version = :v` or `attribute_not_exists(PK)` when `v = 0`), Put `HIST#<changedAt>#<version>` (before, after, by, reason, TTL 1 year), Put the audit entry `ai_config.updated` in the audit table (target `config`/`ai`, details: `changed` keys, `fromVersion`, `toVersion`, `activeModelId`). A body equal to the current document answers 400 `no_changes`. A stale version answers 409 `VERSION_CONFLICT` with `details.current`. Rate scope `admin-ai-config-sub` 30/hour. | FR-196, FR-197, FR-198, FR-194 |
| CL-12 | **Bounds** (validated by the shared Zod schema and re-checked by the handler): `monthlyImportQuota` integer 1-1,000; `spendCapUsd` 0 to `ai.spendCapMaxMicroUsd`, step 0.01 (wire unit USD with 2 decimals, stored as integer micro-USD); `fileLimits.maxFiles` integer 1-10 and `fileLimits.maxPages` integer 1-30 (FR-123); per model `maxOutputTokens` integer 500-4,000 (default 2,000), `temperature` 0-1 step 0.1 (default 0), `timeoutSeconds` integer 15-60 (default 60; the 007 continuation threshold assumes ≤ 60 s per call). An out-of-bounds value answers 400 `VALIDATION_FAILED` with issue `out_of_bounds { min, max }` on its path; nothing is written. `modelSettings` keys must be allowed model ids (`unknown_model`). The import create schema keeps its absolute bounds (10 files, 30 pages); the handler applies the configured limits and answers 400 `too_many_files { max }` / `too_many_pages { max }` with the configured `max`. As built (review SC-m1): when the upload estimates are within the limit but the uploads plus the selected vault documents exceed the configured `maxPages`, the answer stays the 007 contract 409 `LIMIT_REACHED { limit: 'import_pages', max }` with the configured `max`; the web maps both answers to the same message. | FR-197, FR-123 |
| CL-13 | **Model settings** per allowed model: `maxOutputTokens`, `temperature`, `timeoutSeconds`. Settings of a non-active model can be edited and are kept. They are pinned at submit (CL-14) and passed by the worker to the extractor (`BedrockExtractor` `inferenceConfig.maxTokens`, `temperature`, abort timeout). The fake extractor ignores them. | FR-197, FR-196 |
| CL-14 | **Pins** (007 CL-31 extended). At `POST /v1/imports`: `META.limits = { maxFiles, maxPages }` from `CONFIG#ai` (the worker's real page check uses `META.limits.maxPages`, default 30 when absent). At `POST /submit` (and retry from `failed`): `processor` (007 mode), `modelId` = `CONFIG#ai.activeModelId` when it is in `ai.allowedModels`, else `ai.defaultModelId` with the log event `AiConfigActiveModelInvalid`; `modelSettings` = that model's settings (defaults when absent); `configVersion` = `cfg-v<version>` (or the 007 deploy hash when the item is absent). `CONFIG#ai` is read **strongly consistent** in `api-imports` (never cached), so a saved change applies to the next request. The worker only uses pins (unchanged rule); imports without `modelSettings` use the defaults. | FR-196, FR-198, NFR-027 |
| CL-15 | **FR-198 record**: `META.processor`, `META.modelId`, `META.configVersion` (007) plus `META.modelSettings` are stored on every import and kept with the import metadata (007 retention). They are not shown to the user (NFR-027 "no user-visible change") and not exported (export keeps the 007 Import projection). The config change audit is CL-11. | FR-198 |
| CL-16 | **DISC-2 processor and region safeguard.** (1) New constant `packages/shared/src/ai/processor.ts` `AI_PROCESSOR = { id: 'amazon-bedrock', displayName: 'Amazon Bedrock (Amazon Web Services)', region: 'eu' }`. (2) The manifest `disc2` entry's `params` become `{ processor, region }` and gain `processorFingerprint` = SHA-256 of `id|region` (seq stays 1: the text is unchanged, the parameters only make the existing values explicit). (3) A CI invariant test fails when `AI_PROCESSOR` (or `ai.eeaRegions` classifying outside `eu`) no longer matches the fingerprint of the **current** `disc2` entry: changing the processor or region therefore forces a new `disc2` seq with the new parameters, which 007's check turns into a 409 `ACKNOWLEDGEMENT_REQUIRED { docType: 'disc2', seq: 2 }` for every user before their next import. (4) The DISC-2 dialog renders `{processor}` and the region name from the current manifest entry (i18n region names `legal.regions.eu`), never from a hard-coded string, and handles a stored seq lower than the current one exactly like a missing one ("updated notice"). (5) The admin config schema is strict and has no processor or region field, and a model switch never touches the manifest: proven by unit tests and the dev acceptance "no re-acknowledgement" scenario. | FR-199, NFR-027, NFR-033 |
| CL-17 | **General feedback.** A "Send feedback" entry in the signed-in app shell (user menu and footer) and in the back office layout opens a lazy `FeedbackDialog`: category radio group (Bug, Idea, Rule error, Other; required), text (required, 1-2,000 **Unicode code points** after trim; control characters other than line feed and tab removed), a live counter "{n} / 2,000", and over the limit the error "The limit is 2,000 characters" with submit disabled. `POST /v1/feedback` (`Idempotency-Key`; `api-feedback`) `{ category, text, context?: { screen } }` → 201 `{ feedbackId, status: 'open', createdAt }`. `screen` is the route **pattern** (for example `/app/pets/:petId`), never an id or query (`^/[a-z0-9/:_-]{1,120}$`). The server re-validates (400 `too_big { maximum: 2000 }`). Rate scopes `feedback-create-sub` 10/hour and `feedback-create-ip` 30/hour (429 `RATE_LIMITED` with `Retry-After`). Confirmation "Thank you, your feedback was sent." Offline: the entry is disabled with the 001 explanation. | FR-211, NFR-011 |
| CL-18 | **Extraction-problem report.** Each field row of the 007 review screen (`FieldRow`) gets a "Report a problem" action (44 px, keyboard reachable, in the row's action menu) that opens `ReportProblemDialog`: the field label (read-only), a description (required, same text rules as CL-17), and the unticked box "Allow support to see this page for this report (until it is resolved, at most 30 days)". It posts `POST /v1/feedback` with `category: 'extraction_problem'` and `importRef: { importId, proposalId, field, allowPage }`. The server checks: the import is the caller's (`META.ownerId`, else 404), its status has proposals (`ready_for_review`, `partially_completed`, `confirming`, `confirmed`; else 409 `RESOURCE_READ_ONLY { reason: 'import_not_ready' }`), the proposal exists and `field` is one of its field names (else 400 `unknown_field`). The **source page** is taken by the server from that proposal field's source reference (`fileId`, `page`; or the proposal's first source when the field has none), never from the client. The report does not change the review or the proposal. | FR-211 |
| CL-19 | **Feedback item** (`USER#<sub>/FEEDBACK#<feedbackId>`, data-model.md §2): `feedbackId = idFromKey(sub, 'feedback', <Idempotency-Key>)`; `category` ∈ `bug`, `idea`, `rule_error`, `other`, `extraction_problem`; `text`; `context.screen`; for reports `importRef { importId, proposalId, field, fileId, page, source: 'upload' \| 'vault', docId? }` and, only when allowed, `pagePermissionUntil = createdAt + 30 days`; `status` `open` → `resolved`; GSI2 `FEEDBACK#<status>` / `<createdAt>#<sub>#<feedbackId>`; `version`. The import reference survives the import's own retention (it is an id, not data). | FR-211, FR-212 |
| CL-20 | **Support inbox** (Lambda `api-feedback`, staff guard): `GET /v1/admin/feedback?status=open\|resolved&category=&limit=&cursor=` (newest first, ≤ 50 per page, signed cursor) and `GET /v1/admin/feedback/{userId}/{feedbackId}`. Roles: `support` and `admin` see every category; `rules-editor` sees only `rule_error` (the list forces the filter; another category's detail answers 404) and cannot resolve or open a page. Items show category, created date, status, text (detail), the reporter's `userId` (a link to the 002 user metadata for support and admin), the import reference (ids only), the field name, and the page permission state (`none`, `active` with its end date, `ended`). The reporter's email is **not** shown (OQ-3). Text is rendered as plain text. | FR-212 |
| CL-21 | **Permitted page view.** `GET /v1/admin/feedback/{userId}/{feedbackId}/page`, staff guard role **`support` only** (an admin without the support role gets 404: the matrix gives admin no document view). It answers 200 `{ url, expiresAt }` (presigned GET, 60 s, `Cache-Control: no-store`) only when `status = open` AND `pagePermissionUntil > now` AND the page still exists; otherwise 404 `NOT_FOUND` with `details.reason` ∈ `no_page_permission`, `page_permission_ended`, `page_unavailable`. Resolution order of the object: (1) upload source: `imports/<sub>/<importId>/<fileId>/pages/<n>.webp`; if absent and the import is `confirmed` with `keepOriginals`, the vault rendition of the deterministic originals document `vault/<sub>/<docId>/pages/<n>.webp` (`docId = idFromKey(sub, 'document', 'imp-<importId>-<fileId>')`, 007 CL-27) if that `Document` is `available`; (2) vault source: `vault/<sub>/<docId>/pages/<n>.webp` if the `Document` is `available`. Existence is checked with `HeadObject`. Nothing is copied (no new prefix, no longer retention of user documents). Each issued URL writes the audit entry `feedback.page_viewed`. URLs are never logged. | FR-212, NFR-013, NFR-014 |
| CL-22 | **Resolve.** `POST /v1/admin/feedback/{userId}/{feedbackId}/resolve` (`If-Match`; roles `support`, `admin`): `status = resolved`, `resolvedAt`, `resolvedBy`, `GSI2PK = FEEDBACK#resolved`, `REMOVE pagePermissionUntil`, `expiresAt = resolvedAt + 365 days` (TTL, "12 months"). Replay on an already resolved report answers 200 with the stored report (no second audit entry). Audit `feedback.resolved`. There is no "reopen" (OQ-5). | FR-212, NFR-020 |
| CL-23 | **Audit of feedback staff actions**: `feedback.viewed` (detail read), `feedback.page_viewed` (URL issued), `feedback.resolved`; target type `feedback`, target id `<userId>/<feedbackId>`; details: `category`, never text. Inbox list reads are not audited (no target). | FR-212, FR-194, NFR-014 |
| CL-24 | **Retention, export, purge.** Resolved feedback: TTL 12 months after resolution. Open feedback has no TTL (OQ-4). Feedback lives in the user partition, so the 002 account purge deletes it, open or resolved. The 002 export includes the user's feedback (category, text, screen, import reference ids, status, created, resolved dates; not the page permission dates). Staff never get feedback in an export. | FR-212, NFR-019, NFR-020 |
| CL-25 | **Log hygiene.** Logs of `api-feedback`, `api-admin` (AI config) and the changed `api-imports`/`import-worker` paths carry ids, categories, statuses, versions, counts, amounts and outcome codes only: never feedback text, field values, S3 keys, presigned URLs or reasons typed by staff (the reason goes to the audit table only). | NFR-014, NFR-021 |
| CL-26 | **i18n.** New namespace `feedback`; additions to `imports` (allowance and pause texts, report dialog), `admin` (AI configuration, inbox), `legal` (`legal.regions.eu`), `errors` (`ai_spend_cap`, `out_of_bounds`, `model_not_approved`, `unknown_model`, `no_page_permission`, `page_permission_ended`, `page_unavailable`). FR and EN complete (completeness check). Dates through `useUserFormat()`. | NFR-023 |
| CL-27 | **Back office screens.** "AI configuration" (admin only): approved models table (label, id, price per 1M input and output tokens, benchmark reference and date or "Not approved", radio "Active" disabled for non-approved models), settings per model, global limits (quota, spend cap in USD, max files, max pages), the month's spend gauge and pause state, a required reason, Save with `If-Match` and the 002 conflict dialog, history (last 20). "Feedback" (support, admin; rules editor filtered): list with status and category filters, detail with text, import reference, permission state, "View page" (support only, image shown in memory with the 006 `PageImage`, zoom), "Mark as resolved" with confirmation. Both follow the 002 layout, keyboard and 320 px rules. | FR-196, FR-197, FR-212, NFR-022 |
| CL-28 | **002 consistency fixes.** `admin/user-metadata.ts` reads the quota month with 007 `quotaMonthOf(profile.timeZone)` (today it uses the UTC month) and the limit from the CL-09 resolver; `admin/users.ts` quota reset resets that same month. Without this, support would read and reset the wrong month near month boundaries for users outside UTC. | FR-148 (with 002 FR-191, FR-192) |
| CL-29 | **Access control.** Every new user route acts only on the caller (`/v1/me/import-allowance`, `POST /v1/feedback`); a report naming another user's import or proposal answers 404 and stores nothing. Every `/v1/admin/*` route answers 404 to non-staff, to staff without the route's role and to staff without MFA (002 staff guard). The cross-account registry gains the new routes. | NFR-010, FR-190 |
| CL-30 | **Dev acceptance protocol.** Sign-ups ≤ 2 per run (target 1: the staff user; the user is the reused 005/007 main user; check the Cognito email budget first). Imports created ≤ 6 per run (the 007 `imports-create-sub` limit is 20/hour on a shared user; refusals also count). The suites that change `CONFIG#ai` run in **one file, serially**, read the current configuration first and restore it in `afterAll` with `If-Match` (also on failure); the quota counter they seed is restored with the support reset. Fake extractor only (each suite asserts the dev extractor mode is `fake`). Imports created are discarded at the end. No staff credential is stored: the staff user is created per run with `ACCEPTANCE_STAFF_BOOTSTRAP=1` (002 pattern) and deleted at the end. | NFR-032 |

### Open questions (each has a proposed default; none blocks)

| ID | Question | Proposed default (used by the build) |
|---|---|---|
| OQ-1 | SES sender (global) | Off. No 008 step sends email. |
| OQ-2 | Dev approval records | Dev carries `synthetic: true` benchmark records for Nova Lite and Nova 2 Lite so the switch can be tested; prod refuses synthetic records; Haiku stays unapproved everywhere until 011. |
| OQ-3 | Should support see the reporter's email on a feedback item? | No (data minimisation). Support sees the `userId` and can open the 002 user metadata; contacting the user goes through the support search by email when the user wrote in. |
| OQ-4 | Retention of feedback that is never resolved | No automatic resolution in the MVP (FR-212 only states retention after resolution). It is purged with the account. 011 may add an "auto-resolve after 12 months open" job if the owner wants it. |
| OQ-5 | Can a resolved report be reopened? | No. The user sends a new report. |
| OQ-6 | Does the "Imported with AI" label also apply to pet identification and passport data created by an import? | No: FR-150 says "record", and the business entities table defines records as health records. The pet keeps its 007 `origin` data internally. |
| OQ-7 | Prod AI limits before the first prod deploy (007 R-22 asked the owner to confirm) | Quota 20/month, spend cap default USD 10, cap maximum USD 20, engineering guard USD 25 (CD-3). |
| OQ-8 | Who may resolve rule-error reports? | Support and admin. Rules editors read them (matrix "Read rule-error reports"). |

### Functional requirements of this slice

FR-148, FR-149, FR-150, FR-196, FR-197, FR-198, FR-199, FR-211 and FR-212 as copied above, with CL-01 to CL-30.

### Key Entities _(details in data-model.md)_

- **AiConfig** (`CONFIG#ai/CURRENT`): runtime AI configuration, singleton, versioned (CL-09). First writer: 008.
- **AiConfigHistory** (`CONFIG#ai/HIST#<changedAt>#<version>`): before/after of each change, by, reason, TTL 1 year (CL-11).
- **AiSpend** (`AISPEND#<month>/TOTAL`, 007): + `alert80At`, `alert100At` (CL-07).
- **AiQuotaUsage** (`USER#<sub>/QUOTA#<month>`, 007): read by the allowance route; unchanged writers.
- **Import** `META` (007): + `limits`, `modelSettings` pins (CL-14).
- **Feedback** (`USER#<sub>/FEEDBACK#<feedbackId>`): first writer 008 (CL-19).
- **AuditEntry** (002): new actions `ai_config.updated`, `feedback.viewed`, `feedback.page_viewed`, `feedback.resolved`.
- **Legal manifest `disc2`** (ADR-0018): `params { processor, region }`, `processorFingerprint` (CL-16).

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-008-001**: the allowance read and the server refusals agree in 100 % of the depth-test cases (quota 0-1,000, used before and after a support reset, month boundary in Europe/Paris and Pacific/Auckland).
- **SC-008-002**: a saved configuration change (model, quota, cap, limits) applies to the very next import request (0 requests served with the previous version after the PUT returned, strongly consistent reads; depth test).
- **SC-008-003**: 0 imports pinned to a model without an approval record after a switch attempt (unit, depth and dev acceptance), and 0 imports pinned to a model outside `ai.allowedModels`.
- **SC-008-004**: an import submitted before a model or settings change finishes with its pinned model and settings in 100 % of the depth-test races.
- **SC-008-005**: 0 page URLs issued outside a valid permission (no permission, resolved, at 30 days + 1 second, page gone, role without support) in the depth suite with an injected clock; every issued URL has one audit entry.
- **SC-008-006**: dev idle cost added by 008 = USD 0.00: no new alarm, custom metric, metric filter, schedule, state machine, queue poller, provisioned or reserved concurrency (synth assertion); 0 Bedrock invocations from any test or agent (the `AWS/Bedrock Invocations` metric and `AISPEND#<month>` checked in T038).
- **SC-008-007**: FR and EN catalogues complete; axe reports 0 violations on the new screens at 320 px and desktop in both languages; the feedback dialog, report dialog, AI configuration page and inbox are fully keyboard operable.
- **SC-008-008**: the full Playwright suite passes on the 4 projects (chromium, firefox, webkit, mobile-320) before the PR, because 008 changes the shared shell (feedback entry) and the dashboard (banner).
