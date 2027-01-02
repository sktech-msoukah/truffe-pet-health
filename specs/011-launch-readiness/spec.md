# Feature Specification: Launch readiness, health summary PDF and operations metrics

**Feature Branch**: `011-launch-readiness`
**Created**: 2027-01-01
**Status**: Ready for implementation. **No blocking product question for the build**: every open question (OQ-1 to OQ-20 below) has a default that the build uses. Four owner inputs block the **public launch** only (not the build), and they are collected in plan.md "Owner actions (end of project)": the publisher identity and support contact (PRD open question 1, legal notice OQ-3/OQ-5), the legal sign-off of the final wording (PRD open question 2), the EUR-Lex verification of rules version 2026.1 (009 OQ-2, A-05), and the domain plus SES decision (PRD open question 4, CD-7). Every item with an AWS cost is a cost decision CD-1 to CD-10 in plan.md "Cost decisions". Only CD-1 (metrics stream consumer) and CD-2 (PDF Lambda) are ON by default, both pay-per-use. CD-3 (Bedrock benchmark), CD-4 (dev restore drill), CD-5 (bounded dev load test) and CD-8 (end-of-project dev regression run) need the owner's go-ahead before the task that spends. **SES stays OFF. No Bedrock call without approval. No new alarm without approval. No domain. The orchestrator never deploys prod.**
**Input**: Feature map row 11 (`docs/architecture/feature-map.md` line 66): F-036, F-044; FR-177 to FR-180, FR-206; US-059, US-070; the launch activities (a11y audit NFR-022, AI benchmark NFR-026, usability test NFR-025, rules verification A-05/NFR-028, legal pages final NFR-033, DPIA/RoPA NFR-018, restore drill NFR-007, load test NFR-008, ASVS review NFR-009, SES production access NFR-030, Bedrock benchmark per allowed model, first owner-dispatched prod deploy). Product definition (F-036, F-044, goals G1 to G9, DISC-6, Roles & permissions rows "Health summary PDF" and "Metrics dashboard", A-09, A-10, A-17, Open questions 1 to 4, NFR-001 to NFR-035). Architecture §5 (reports and admin contexts), §12 (health summary PDF job), §14 (cost), §16 (NFR mapping: 011 is the primary slice of NFR-007 drill, NFR-022 audit, NFR-025, NFR-026 run, NFR-033), §19. Global data model v1.13 (`SummaryJob`, `MetricAggregate`, AP-40, AP-43, §14 streams `metrics-aggregator`, §17 open points 7, 8, 12). ADR-0003, ADR-0012, ADR-0014, ADR-0015, ADR-0016, ADR-0018. Hand-offs to 011 in `docs/quality/00{1,4,5,6,7,8,9}-*/` and `docs/quality/010-travel-readiness/` (folded list in "Follow-ups folded" below).

## Scope and traceability notes

- **Owned here** (feature map, allocation rule 1): FR-177, FR-178, FR-179, FR-180 (F-036), FR-206 (F-044); US-059, US-070. Each appears in exactly one slice (this one). This closes the MVP allocation: 193 FRs and 63 USs.
- **Launch activities verified here** (architecture §16, 011 primary): LA-01 accessibility audit (NFR-022), LA-02 AI benchmark per allowed model (NFR-026, NFR-027; 008 hand-off 1), LA-03 usability test protocol (NFR-025), LA-04 rules verification worksheet (A-05, NFR-028; 009 OQ-2), LA-05 final legal documents (NFR-033, FR-028 content), LA-06 DPIA screening and record of processing (NFR-018), LA-07 restore drill (NFR-007), LA-08 load test (NFR-008, NFR-001), LA-09 ASVS L2 review (NFR-009), LA-10 email go-live preparation (NFR-030), LA-11 observability completion (NFR-029), LA-12 first prod deployment runbook (ADR-0015). Activities that need a human (usability sessions with real users, legal sign-off, DPIA/RoPA sign-off, EUR-Lex verification, SES request, prod dispatch, screen reader pass) are **owner actions at the end of the project**: the build prepares every artefact they need, and the owner list is in plan.md.
- **Follow-ups folded** (from the `docs/quality` reports that name 011; full disposition table in plan.md "Follow-up disposition"):
  - **FU9-06**: restore the `/rules` Lighthouse LCP budget to 2,500 ms (4,000 ms since 009) by loading i18n namespaces per route (CL-24). Outcome 2027-01-02: not reached, the 4,000 ms exception stays until FU11-05 (OA-18).
  - **`/app` TBT margin**: 206 ms once against the 200 ms budget (010 run); target median ≤ 150 ms (CL-24). Outcome 2027-01-02: 167 ms in CI, within budget, margin not reached (FU11-01, OA-18).
  - **FU9-07**: Lambda bundle sizes (`api-records`, `api-reminders`, `api-rules` 1.17-1.19 MB, `api-documents` 1.00 MB, `api-travel` ≈ 1.2 MB) against the "< 1 MB" wording of the NFR-001 row (CL-25).
  - **010 security I-3 / 009 I-3 / 008 I-2 (FU8-03)**: rate limits fail open on a DynamoDB error (CL-26).
  - **001 ASVS R-13**: reject non-JSON bodies with 415 (CL-27). **001 R-06** (breached-password check) re-assessed in the ASVS review (CD-10).
  - **010 I-1, I-4**: private cache exception tests; owner/PK mismatch guard in the trip worker (CL-27).
  - **006 M-1 / FU6-04, 007 SEC-007-05 / FU7-10**: doc-processor parser isolation ADR (CL-28, OQ-14).
  - **FU6-08 / global open point 7**: reconciler for documents stuck in `deleting` (CL-29).
  - **Global open point 8 / FU6-09**: `document_rejected` notification keeps the title 13 months (CL-30, OQ-15).
  - **Global open point 12, 004 S-8 / R-17**: record of processing lines (staff names in rules items, `notifications-failed`, `export-failed`) (LA-06).
  - **FU8-04**: `api-admin` `AISPEND#*` write broader than needed; **004 R-15 / R-17**: failure-queue triage statements (IAM task).
  - **FU7-07, FU8-06**: shell CLS at 768 px (0.342) and after session resolution; "Notifications" link overlapping the language switcher (LA-01 fixes).
  - **FU5-05 / FU4-01**: PWA update-test flake (serialise the two tests).
  - **FU6-11**: `POST /v1/documents/uploads` p95 905 ms on dev: re-measured in the load test (LA-08).
  - **008 hand-off 1**: real NFR-026 approval records for prod (LA-02). **008 hand-off 2, FU7-01, FU7-02, FU5-04, FU6-06, 009 CD-2, 010 CD-3**: alarms, consolidated in CD-6.
  - **FU6-05**: Lambda concurrency quota increase (owner action, free).
  - **Deferred dev regressions** (002 admin, 004, 005 us-018/us-025, 007 imports, 008 governance, 009 us-051, two-user cross-account): one end-of-project dev regression run (CD-8).
- **What earlier slices deliver and 011 builds on** (no re-implementation): 005 records and health status (vaccinations, antiparasitics, courses, visits, allergies and conditions, `origin.confirmedBy`); 003 pet profile, identification, passport; 006 contacts (`emergency` flag, `primaryVetContactId`); 009 rabies helpers (record `validUntil` only, see OQ-4); 002 back office shell, staff guard (MFA), roles `support`, `rules-editor`, `admin`, `api-admin` partition allow-list; 008 AI config (`CONFIG#ai`, cap) and `AISPEND#<month>`; 007 import `META` (status, `submittedAt`, `readyAt`) and `PROP#` (`confirmState`, `fields`, `edited`); 004 notification entries and SES event handler (suppression on `PROFILE`); 001 `MonthlyActive` markers, post-confirmation profile; 010 `api-travel`; the ClamAV scan, the import benchmark harness (`tools/ai-benchmark`), the legal manifest (ADR-0018), the Lighthouse CI matrix.
- **Cited but owned elsewhere**: FR-028 (legal pages, 002), FR-029 (material version gate and campaign, 002), FR-062 to FR-082 (005), FR-114 to FR-121, FR-174 (006), FR-123 to FR-150 (007, 008), FR-152 to FR-157 (009), FR-190 to FR-195 (002 back office), FR-196 to FR-199 (008).
- **NFRs verified here** (primary): NFR-007 (drill), NFR-008 (load), NFR-009 (ASVS L2 complete), NFR-018, NFR-022 (audit), NFR-025 (protocol; sessions are an owner action), NFR-026 (benchmark run), NFR-029 (completion), NFR-030 (preparation), NFR-033. Extended: NFR-001, NFR-002, NFR-010, NFR-011, NFR-013, NFR-014, NFR-017, NFR-019, NFR-020, NFR-021, NFR-023, NFR-024, NFR-027, NFR-028, NFR-031, NFR-032.
- **No email delivery, no Bedrock call (except CD-3 once approved), no new CloudWatch alarm, custom metric or metric filter (CD-6 code behind flags set to false), no schedule, no SQS consumer, no provisioned or reserved concurrency, no domain** in this slice (plan "Cost decisions").

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

- **FR-177** The system MUST generate a PDF health summary per pet with selectable sections: identification and passport, active allergies and conditions, current medication courses, vaccinations with validity, antiparasitic treatments of the last 12 months, vet visits of a chosen period (default 12 months), primary vet and emergency contacts, and optionally the owner's name and phone (off by default).
- **FR-178** The user MUST choose the PDF language (French or English) and sections before generation.
- **FR-179** The PDF MUST show the generation date and DISC-6, and MUST contain only confirmed data.
- **FR-180** The system MUST let the user download the PDF and, on mobile, share it through the device's share function.
- **FR-206** The back office MUST show aggregated metrics without personal data: sign-ups, verified users, monthly active users, pets per species, imports (count, success and failure rates, median and p95 processing time), AI spend this month against the cap, field edit rate during review, reminders sent, email bounces and complaints, export and deletion requests, travel checks, and the success metrics G1 to G8.

### Success metrics G1 to G8 (copied from "Vision & goals"; FR-206 displays them)

| # | Goal | Metric | Target (month 3 after launch) |
|---|---|---|---|
| G1 | Fast activation | % of verified users who create at least one pet within 7 days | ≥ 60% |
| G2 | AI import is the preferred entry path | % of active users who complete (confirm) at least one AI import | ≥ 40% |
| G3 | AI extraction is trustworthy | % of proposed fields confirmed without edit (field edit rate ≤ 15%); benchmark accuracy per NFR-024 | ≥ 85% unedited |
| G4 | Reminders are useful | % of due reminders marked done or skipped within 7 days of due date | ≥ 70% |
| G5 | Travel checker is used | % of users with at least one travel plan; number of travel checks per month | ≥ 20%; growing month over month |
| G6 | Retention | 30-day retention of verified users (signed in again on day 23-37) | ≥ 30% |
| G7 | Safety | Records saved without user confirmation; dosage or diagnosis texts generated by the system | 0 (hard requirement) |
| G8 | Delivery quality | Reminder emails delivered (not bounced) | ≥ 98% |

(G3 cites "NFR-024" in the product definition; the benchmark is NFR-026. The dashboard links the G3 row to the latest NFR-026 report, CL-17.)

### Roles and permissions in scope (copied rows of the product matrix)

| Capability | Visitor | Owner (user) | Viewer (v1.1, per pet) | Co-owner (later, per pet) | Support | Rules editor | Admin |
|---|---|---|---|---|---|---|---|
| Health summary PDF | No | Own pets | Shared pets | Shared pets | No | No | No |
| Back office access (MFA mandatory) | No | No | No | No | Yes | Yes | Yes |
| Metrics dashboard | No | No | No | No | Read | Read | Read |
| Read any user's pets, records or documents | No | No | No | No | **Never** | **Never** | **Never** |

Rules (copied): access to another user's resource always answers "not found". All staff actions are audit-logged. Viewer and co-owner are v1.1 and later: in the MVP only the owner generates a pet's PDF.

### Mandatory disclaimer copy (copied)

| ID | FR | EN |
|---|---|---|
| DISC-5 | « Posologie telle que prescrite par votre vétérinaire. Truffe ne vérifie ni ne calcule les doses. » | "Dosage as prescribed by your vet. Truffe does not check or calculate doses." |
| DISC-6 | « Document généré à partir des données saisies par le propriétaire. Ce n'est pas un document officiel et il ne remplace pas le passeport européen pour animaux de compagnie. » | "Generated from owner-entered data. This is not an official document and does not replace the EU pet passport." |

"Final legal wording is subject to review (see Open questions); the meaning above is the acceptance criterion." (copied). DISC-5 is cited because the PDF shows medication courses with their dosage (CL-05).

### NFRs in scope (copied)

- **NFR-001** Server response time for interactive operations MUST be ≤ 400 ms p95 for reads and ≤ 800 ms p95 for writes at the month-12 load (NFR-008), measured at the service edge, excluding cold first requests after inactivity which MUST stay ≤ 2 s p99.
- **NFR-002** On a mid-range phone over 4G, the dashboard MUST reach Largest Contentful Paint ≤ 2.5 s (p75), Interaction to Next Paint ≤ 200 ms and Cumulative Layout Shift ≤ 0.1; calendar month view with 200 items MUST render in ≤ 1 s.
- **NFR-007** Recovery point objective ≤ 24 h (target ≤ 5 min for records) and recovery time objective ≤ 8 h; documents MUST be stored with high durability; a restore test MUST be performed before public launch and every 6 months.
- **NFR-008** Expected volumes: month 1: 200 registered users, 100 MAU, 300 pets, 200 imports (about 800 pages), 2,000 reminder emails; month 12: 5,000 registered users, 2,000 MAU, 8,000 pets, 2,000 imports per month (about 8,000 pages), 30,000 reminder emails per month, 50 GB of documents. The solution MUST handle 5 times the month-12 volume (10,000 MAU) without redesign, and peaks of 50 concurrent imports.
- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-017** All personal data, documents, backups, logs and AI processing MUST stay in the EU/EEA (France preferred); no transfer outside the EEA; AI processing MUST use only the single EU-hosted AI processor, in an EU region; every processor MUST be bound by a data processing agreement and MUST NOT use the data for training or product improvement.
- **NFR-018** Lawful basis: performance of the contract (Terms) for core processing; legitimate interest for security logs; the record of processing activities and a data protection impact assessment screening MUST be documented before launch.
- **NFR-019** Data subject rights MUST be honoured: access and portability through export (FR-020, legal limit 1 month, target 24 h), erasure (FR-023, ≤ 30 days), rectification by in-app editing, and a privacy contact address in the Privacy Policy answered within 1 month.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-025** Usability: in a moderated test with 5 first-time users on phones, at least 4 MUST complete "add a pet", "record a vaccination" and "review and confirm an import of 3 pages" without help, each in ≤ 3 minutes.
- **NFR-026** Before launch and before approving or activating any AI model, extraction MUST be benchmarked on a set of at least 30 anonymised or synthetic documents (both passport models, vaccination booklets, prescriptions, French and at least 3 other EU languages, handwriting and stamps): ≥ 95% of values marked high confidence MUST be correct, ≥ 85% of key fields (identification number, rabies vaccination date and valid-until date, product, batch) MUST be found, and owner personal data MUST be extracted in 0 cases.
- **NFR-027** Switching the AI model MUST be a configuration operation without release and without user-visible change, and a model MUST pass NFR-026 before activation. Changing the AI processor is not a configuration operation: it requires a product decision, a data processing agreement review (NFR-017) and the DISC-2 re-acknowledgement safeguard (FR-199).
- **NFR-028** The rules engine MUST be covered by at least 40 reference test cases including the edge cases of F-030 and F-031 (day-21 boundary, 84-day age boundary, 24 h and 120 h boundaries, direct movement exemption, 01/01/2028 passport boundary, DST, leap year, approximate birth date); each rule MUST cite its legal basis; the rules MUST be re-verified at least every 6 months and after any announced legal change.
- **NFR-029** The system MUST produce structured logs with a correlation identifier per request and per background job, metrics and alerts for: error rate > 1% over 5 minutes, failed or late reminder sending, AI import failure rate > 10% over 1 hour, email bounce rate > 2% or complaint rate > 0.1%, AI spend at 80% of cap, and cost budget thresholds; dashboards MUST be available to operators.
- **NFR-030** Email deliverability: sending domain authenticated (sender policy, domain signature, domain policy aligned); bounce rate < 2% and complaint rate < 0.1%.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.
- **NFR-033** Legal compliance before public launch: French legal notice (LCEN), Terms compliant with French consumer law, GDPR documentation, EU AI Act transparency obligations for users interacting with AI (DISC-2, FR-150), ePrivacy (FR-030).

Business entities (copied): **Health summary job**: the product definition lists no separate entity; the global data model reserves `SummaryJob` (TTL 1 day, AP-40). 011 does not write it (CL-01, OQ-2). **Metric aggregate**: no personal data (data model `MetricAggregate`, `location: global`).

## User Scenarios & Testing _(mandatory)_

Values in the Gherkin are copied from the product definition. Dev acceptance reuses the 005/007 main user and the pet "Rex" (0 sign-ups) and the existing 002/008 staff user with TOTP (0 sign-ups) (CL-31).

### US-059 - Health summary PDF (Priority: P1)

**US-059** As Léa, I want a clean health summary to give to a new vet or a boarding kennel, so that they have the essentials. *(FR-177, FR-178, FR-179, FR-180)*

**Why this priority**: it is the MVP answer to the pet-sitter and new-vet need (A-03: read-only sharing is v1.1).

**Independent test**: with a pet that has identification, a passport, vaccinations, antiparasitics, a course, visits, an allergy, a primary vet and an emergency clinic, call `POST /v1/pets/{petId}/summary` with chosen sections, language and owner contact; parse the returned PDF (text and structure tree) and check the sections, the language, the DISC-6 footer, the generation date, the tags and the absence of unconfirmed data.

```gherkin
Scenario: Generate in English [FR-177, FR-178]
  When I select vaccinations, allergies and vet contacts, language English, and generate
  Then I get a PDF in English with only these sections and without my name or phone

Scenario: Owner contact optional [FR-177]
  When I tick "include my name and phone"
  Then the PDF includes them

Scenario: Disclaimer and confirmed data [FR-179]
  Given an import waiting for review
  Then its proposals are not in the PDF
  And the PDF shows the generation date and DISC-6

Scenario: Share on mobile [FR-180]
  When I tap "Share" on my phone
  Then the device share sheet opens with the PDF

Scenario: Pet with no records [FR-177]
  Then the PDF shows the identification and "No records" in empty sections
```

Refinements (each cites its FR; literal values are examples of this spec):

```gherkin
Scenario: Identification section always first when selected [FR-177]
  When I generate with every section for Rex (dog, chip 250269604000001)
  Then the first section is "Identification and passport" with the species, breed, sex, birth date, chip number and passport number
  And the sections follow the FR-177 order

Scenario: Vet visits period [FR-177]
  Given Rex has visits on today - 2 months and today - 14 months
  When I generate with "Vet visits" and the default period
  Then only the visit of today - 2 months is listed
  When I choose "24 months"
  Then both visits are listed

Scenario: Antiparasitics of the last 12 months only [FR-177]
  Given antiparasitic records at today - 11 months and today - 13 months
  Then only the first is listed

Scenario: Vaccination validity [FR-177]
  Given a vaccination recorded with "valid until" yesterday and one valid until next year
  Then the first shows "expired on <date>" and the second "valid until <date>"
  And no legal travel status is stated

Scenario: Medication courses show the prescribed dosage with DISC-5 [FR-177]
  Given an active course "Metacam 1.5 mg/ml, 1 dose daily"
  Then the PDF lists it with its dosage as recorded and DISC-5 under the section

Scenario: Owner contact is typed, never stored [FR-177]
  When I tick "include my name and phone" and type "Léa Martin" and "+33 6 12 34 56 78"
  Then the PDF shows them
  And no attribute of my profile or of any stored item contains them

Scenario: Language independent of the interface [FR-178]
  Given my interface is in French
  When I choose English for the PDF
  Then every label, date and section title of the PDF is in English and the interface stays French

Scenario: Nothing selected [FR-178]
  When I clear every section
  Then "Generate" is disabled and the API answers 400 with the issue "too_small" on "sections"

Scenario: Download on desktop [FR-180]
  Given my browser cannot share files
  Then "Share" is not shown and "Download" saves "truffe-<pet>-<yyyy-mm-dd>.pdf"

Scenario: Another user's pet [FR-177]
  When I request the summary of a pet I do not own
  Then the answer is 404 "NOT_FOUND"

Scenario: Accessible PDF [FR-177] [NFR-022]
  Then the PDF is tagged (structure tree with headings, lists and tables with header cells), declares its language and title, embeds its fonts, and has no information by colour alone
```

Dev note: "Rex" has the records of the 005/006/009/010 suites; the suite adds one expired vaccination, one antiparasitic 13 months ago and one emergency contact, and deletes them at the end. The "import waiting for review" uses the fake extractor path already used by 007 (no Bedrock): an import in `ready_for_review` with a proposal for Rex; the test asserts that the proposal's product name is absent from the PDF text. The share sheet is checked by Playwright with a stubbed `navigator.share` / `navigator.canShare` (the real device sheet is an owner manual check, plan OA-14).

### US-070 - Operations metrics (Priority: P2)

**US-070** As the administrator, I want key metrics on one page, so that I monitor quality, adoption and cost. *(FR-206)*

**Why this priority**: the launch needs a way to see G1 to G8, AI spend and email health without any third-party analytics (NFR-021).

**Independent test**: feed the aggregator with stream event fixtures for every counted entity, read `GET /v1/admin/metrics` as admin and as support, check every FR-206 aggregate for the current and previous month, and scan the response for personal data.

```gherkin
Scenario: Metrics [FR-206]
  When I open Metrics
  Then I see the listed aggregates for the current and previous month
  And no email, name or pet name is displayed

Scenario: Support access [FR-206]
  Given Nadia has the support role
  Then she can view the metrics but not change configuration
```

Refinements:

```gherkin
Scenario: Every FR-206 aggregate is present [FR-206]
  When I open Metrics
  Then I see sign-ups, verified users, monthly active users, pets per species, imports (count, success rate, failure rate, median and p95 processing time), AI spend this month against the cap, field edit rate, reminders sent, email bounces and complaints, export requests, deletion requests, travel checks
  And the goals G1 to G8 with their value, target and "met", "not met" or "not enough data" in words

Scenario: Rules editor access [FR-206]
  Given I have only the rules-editor role
  Then I can view the metrics

Scenario: Owner account refused [FR-206]
  Given I am signed in without a staff role
  When I call the metrics route
  Then the answer is 404 "NOT_FOUND" (never 403; amended 2027-01-01, T045) and the back office is not reachable

Scenario: Staff without MFA [FR-206]
  Given a staff account without MFA
  Then the metrics route answers like every back office route without MFA (002 FR-014)

Scenario: Before collection started [FR-206]
  Given the aggregator was deployed on 2027-01-10
  When I open December 2026
  Then the values show "not collected" and the page states "collected since 2027-01-10"

Scenario: Email disabled [FR-206]
  Given SES is off
  Then reminders sent by email, bounces, complaints and G8 show "no data (email disabled)" and reminders sent in-app are counted
```

Dev note: the acceptance suite signs in the existing staff user (admin, support roles) with TOTP (0 sign-ups), creates and deletes one pet for "metric moved" checks with a bounded poll (≤ 2 min, CL-31), and never asserts absolute values (other suites write too): only deltas and shape.

### Launch activities (acceptance of each activity; evidence files under `docs/quality/011-launch-readiness/`)

```gherkin
Scenario: LA-01 accessibility audit [NFR-022]
  When axe runs on every route at 320 px and 1280 px in French and English, every flow is walked with the keyboard, the emails are rendered and scanned, and the summary PDF structure is checked
  Then there is 0 serious or critical violation, every finding is fixed or recorded with an owner decision, and the accessibility statement reflects the result

Scenario: LA-02 AI benchmark per allowed model [NFR-026] [NFR-027]
  Given the owner approved CD-3 for the listed models
  When the harness runs on at least 30 synthetic documents (both passport models, booklets, prescriptions, French and 3 other EU languages, handwriting-style and stamps)
  Then each model's report states precision of high-confidence values, key-field recall and owner-data leaks against the gates
  And only a model that passes every gate receives a real benchmark record in the prod deploy configuration

Scenario: LA-03 usability protocol [NFR-025]
  Then a moderated-test protocol exists for 5 first-time users on phones with the three tasks, the 3-minute limit, the "without help" rule, a consent text and a results sheet
  And the owner runs the sessions at the end of the project

Scenario: LA-04 rules verification worksheet [NFR-028] [A-05]
  Then every parameter, citation and official link of rules version 2026.1 is listed with the EUR-Lex reference to check and a verdict column
  And no prod publication happens before the owner or rules editor completes it

Scenario: LA-05 legal documents final [NFR-033]
  Then drafts of the legal notice v2 (host AWS EMEA SARL, data in Ireland eu-west-1, CloudFront edge), Terms, Privacy Policy, AI disclaimer and accessibility statement exist with every owner value marked
  And they are published as new manifest versions only after the owner supplies the values and the legal sign-off

Scenario: LA-06 DPIA screening and record of processing [NFR-018]
  Then the record of processing lists every processing purpose, category, recipient (AWS, including Amazon Bedrock), retention, transfer (none outside the EEA) and security measure, including staff names in rules items, failure queues and backups
  And the DPIA screening concludes with its criteria and the owner's sign-off box

Scenario: LA-07 restore drill [NFR-007]
  Given the owner approved CD-4
  When the dev main table is restored from a backup to a new on-demand table and a deleted document version is restored in the dev documents bucket
  Then the restored data matches the checked sample, the measured time is recorded against RTO 8 h, and the temporary table and backup are deleted

Scenario: LA-08 load test [NFR-008] [NFR-001]
  Given the owner approved CD-5
  When the bounded dev load profile (month-12 peak, CL-22) runs
  Then reads are ≤ 400 ms p95 and writes ≤ 800 ms p95 excluding cold starts, throttles are recorded, and the 10x and 50-concurrent-import capacity is shown by analysis

Scenario: LA-09 ASVS L2 review [NFR-009]
  Then every ASVS 4.0 L2 chapter in scope is assessed (V1 to V14 as applicable), with evidence or an accepted residual, and no open High finding

Scenario: LA-10 email go-live preparation [NFR-030]
  Then the runbook lists the SES production access request text, the DNS records (DKIM, SPF via custom MAIL FROM, DMARC), the config switches and the post-enable checks
  And nothing is enabled until the owner decides CD-7

Scenario: LA-11 observability completion [NFR-029]
  Then every NFR-029 alert exists either as a deployed alarm or as an alarm construct behind a config flag with the owner decision recorded (CD-6), and the operator dashboard shows the metrics aggregator and summary PDF log widgets

Scenario: LA-12 prod launch runbook [ADR-0015]
  Then the runbook lists every prod step in order for the owner (IAM apply, quota, domain and SES, configuration confirmations, deploy dispatch, smoke, first rules publication by an MFA rules editor, benchmark record, staff accounts)
  And no task of this slice runs any of them
```

### Re-run scenarios of earlier slices

| Owner slice | Scenario | Re-run here because |
|---|---|---|
| 008 US-067 | "Model gated by benchmark" (NFR-026 record) | LA-02 adds real approval records; the prod config test proves a real record is accepted and a synthetic one is still refused |
| 009 US-069 / FR-201 | first publication readiness | LA-04 worksheet; the prod publication itself is an owner action |
| 002 US-066 (FR-028) | legal pages list | LA-05 adds new manifest versions; the 002 manifest tests (append-only, sha256) run unchanged |
| 006 US-042 | document deletion | CL-29 reconciler completes a document stuck in `deleting` |

### Edge Cases

- **Pet being deleted** (`status = deleting`) → 404 on the summary route. **Archived or deceased** pet → allowed; the PDF header states "Archived" or "Deceased" with the date (OQ-6).
- **Very long history**: a section lists at most 200 rows, then "and N more not shown" (CL-06). The PDF stays under 4 MB (Lambda response limit with base64), and the route refuses with 503 `SERVICE_UNAVAILABLE { reason: 'summary_too_large' }` if the rendered file exceeds it (not expected with 200-row caps).
- **Characters outside Latin and Latin Extended** in free text (names, notes): the embedded font covers Latin, Latin Extended, Greek and Cyrillic; other glyphs render as a replacement box, never crash (CL-07).
- **Bidi and control characters** in user text are stripped before rendering (same sanitiser as 008 feedback) (CL-07).
- **Record without date** (conditions "since" unknown): listed with "date unknown".
- **Time zone**: dates are formatted in the owner's profile zone; the generation date shows date, time and zone name (CL-04).
- **Concurrent edit during generation**: the PDF reflects the strongly consistent reads at generation time; no lock.
- **Rate limit**: 20 generations per hour per account → 429 `RATE_LIMITED` with `Retry-After` (CL-08).
- **Metrics stream retries**: a retried batch can count a record twice; tolerated and documented (D6). Distinct-user metrics (G1, G2, G5, G6) use conditional markers: they never double count, but a failure between the marker and the counter write can lose one count (at most once; T055 CR-5).
- **Metrics month boundaries**: months are UTC for event counters and the owner's zone is never used (no personal data); the page states "months in UTC".
- **Staff user deleted**: metrics hold no staff identity.
- **Aggregator disabled** (`metrics.aggregator.enabled = false`): the page shows "collection disabled" and live values only (AI spend, cap).

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| ID | Clarification | FRs |
|---|---|---|
| CL-01 | **Delivery: synchronous, not stored** (OQ-2). `POST /v1/pets/{petId}/summary` (`api-reports`, JWT + session guard + ownership) validates `SummaryRequest`, reads the data, renders the PDF in memory and answers `200 application/pdf` (base64 body, `isBase64Encoded: true`), `Content-Disposition: attachment; filename="health-summary.pdf"`, `Cache-Control: no-store`. Nothing is written: no `SummaryJob` item, no S3 object, no KMS call. The architecture's SQS worker and `summaries/` prefix are not built (ADR-0003 amendment, plan D1). No `Idempotency-Key` (no side effect). | FR-177, FR-180 |
| CL-02 | **Request** (`SummaryRequestSchema`, shared Zod, strict): `language` `fr`\|`en` (required, default in the UI = account language); `sections` non-empty unique subset of `identification`, `conditions`, `courses`, `vaccinations`, `antiparasitics`, `visits`, `contacts` (UI default: all seven); `visitsPeriodMonths` `3`\|`6`\|`12`\|`24`\|`all` (default 12, used only when `visits` is selected); `owner` optional `{ name: 1-80, phone: 3-30 }` (present only when the box is ticked; plain text, sanitised, never stored or logged). Unknown keys → 400. | FR-177, FR-178 |
| CL-03 | **Section content and order** (FR-177 order): (1) `identification`: name, species, breed, sex, neutered, birth date (or "about <year>"), colour, identification type, number and date, passport number, model and issue date; (2) `conditions`: active allergies and conditions (005 FR-078 "active"), with severity and "since"; (3) `courses`: current medication courses (active on the generation date) with product, dosage text as recorded, frequency, start and end, followed by DISC-5; (4) `vaccinations`: every vaccination record, newest first, with product, valences, date, batch when recorded, "valid until <date>" or "expired on <date>" from the recorded valid-until (no legal status, OQ-4); (5) `antiparasitics`: records dated within the 12 months before the generation date (local date), with type, product, date and administered by; (6) `visits`: completed visits, check-ups and procedures within the period (appointments in the future are excluded), with date, reason and clinic; (7) `contacts`: the pet's primary vet, then every contact flagged `emergency` (OQ-7), with clinic, vet, phone, email, address. Owner contact (when present) goes in the header block. Each empty selected section prints "No records" (FR-177 scenario). Pet photo is not included (OQ-5). | FR-177 |
| CL-04 | **Header and footer** (FR-179): title "Health summary: <pet name>", generation date and time in the owner's profile zone with the zone name (for example "Generated on 1 January 2027, 10:04 (Europe/Paris)"), the list of included sections; every page footer carries DISC-6 in the PDF language and "Page n of N". The DISC-6 and DISC-5 texts come from the shared catalogue (`reports` namespace), so the wording review (LA-05) changes one place. | FR-179, NFR-023 |
| CL-05 | **Confirmed data only** (FR-179): the renderer reads only stored records of the pet partition (`REC#`, `IDENT`, `PASSPORT#`, `META`) and the owner's contacts. Import proposals live in `IMPORT#` partitions and are never read (the `api-reports` role has no `IMPORT#*` leading key: IAM-enforced). A record whose `origin.type = 'ai-import'` is included only when `origin.confirmedBy` is present (always true by construction in 007; the check is a guard, and a missing value is logged `SummaryUnconfirmedRecordSkipped { recordId }` and skipped). | FR-179, G7 |
| CL-06 | **Caps**: ≤ 200 rows per section (then "and N more not shown"), ≤ 2,000 characters per free-text field (truncated with "…"), pages unbounded within the 4 MB response guard. | FR-177 |
| CL-07 | **Rendering** (`services/api/src/reports/pdf/*`): **PDFKit** with `pdfVersion: '1.7'`, `subset: 'PDF/UA'`, `tagged: true`, `lang` = request language, `displayTitle: true`, `info.Title`, embedded **Noto Sans** Regular and Bold (OFL, TTF, Latin/Latin Ext/Greek/Cyrillic), structure `Document` > `H1`/`H2` per section > `Table` (`THead`/`TBody`, `TH` with scope) or `L`/`LI`; footers and page numbers are `Artifact`s; text colour contrast ≥ 4.5:1, no colour-only status ("expired" is a word). Free text is sanitised with the 008 `sanitiseFeedbackText` (C0/C1 controls, bidi overrides, zero-width removed). Labels and dates come from the shared `reports` catalogue and Luxon with the PDF language locale. | FR-177, FR-178, NFR-022, NFR-023 |
| CL-08 | **Limits and errors**: rate scope `summary-pdf-sub` 20/hour (**fail closed**, CL-26) → 429 `RATE_LIMITED` with `Retry-After`; pet of another user or `deleting` → 404 `NOT_FOUND`; validation → 400 `VALIDATION_FAILED`; render over 4 MB → 503 `SERVICE_UNAVAILABLE { reason: 'summary_too_large' }`; timeout guard 12 s (function 15 s). | FR-177, NFR-010, NFR-011 |
| CL-09 | **Web** (`apps/web/src/reports/`, lazy route `/app/pets/:petId/summary`, entry "Health summary (PDF)" on the pet profile): form with seven section checkboxes (all ticked), the visits period select (shown when "Vet visits" is ticked), language radio (default account language), "Include my name and phone" box (unticked; reveals two fields, with the note "used only for this PDF, not saved"), "Generate". After generation: "Download" (blob URL, file name `truffe-<slug of pet name>-<yyyy-mm-dd>.pdf`) and "Share" only when `navigator.canShare({ files: [file] })` is true (Web Share API level 2, iOS 16.4+/Android); a share cancelled by the user is not an error. Namespace `reports` loaded lazily. | FR-178, FR-180, NFR-022, NFR-024 |
| CL-10 | **Performance**: p95 ≤ 3 s warm and ≤ 6 s with a cold start for a pet with ≤ 200 records (PDF generation is a job-class operation, outside the NFR-001 interactive budget; architecture §12 treated it as async). Memory 1,024 MB. | FR-177, NFR-001 |
| CL-11 | **Metrics collection** (FR-206, NFR-021): a second main-table stream consumer `metrics-aggregator` (CD-1; ADR-0003's maximum of 2 consumers is reached) with 4 filter patterns (data-model §4, amended F-02 by T003), batch 100, window 60 s, parallelization 1, `bisectBatchOnFunctionError`, `reportBatchItemFailures`, retries 5, max record age 24 h, on-failure SQS `metrics-aggregation-failed` (no consumer). It sums each batch in memory and writes one `UpdateItem ADD` per `(PK, SK)` touched, in `METRICS#<yyyy-mm>` (monthly counters) and `METRICS#ALL` (stocks). It writes **only counts**, keyed by metric name and an allow-listed dimension (species enum, outcome enum, histogram bucket, cohort month). It never writes an id, email, name or free text. | FR-206, NFR-021 |
| CL-12 | **Direct counters** for events that leave no stream record: `signups` (after a successful Cognito `SignUp` in `api-identity`) and `travelChecks#quick` (after a successful `POST /v1/travel-checks` in `api-travel`): one best-effort `UpdateItem ADD` on `METRICS#<month>` that never fails the request (error logged `MetricWriteFailed { metric }`). | FR-206 |
| CL-13 | **Metric catalogue** (single source `packages/shared/src/metrics/catalogue.ts`; exact sources and keys in data-model §3): sign-ups; verified users (month new + total stock); MAU (`MonthlyActive` inserts); pets per species (stock + month new); imports submitted, ready, failed, confirmed, success rate = ready / (ready + failed), failure rate = failed / (ready + failed), median and p95 processing time (`readyAt − submittedAt`) from a 10-bucket histogram (≤ 15, 30, 45, 60, 90, 120, 180, 300, 600 s, > 600 s; shown as "≤ X s"); AI spend this month and cap (live read of `AISPEND#<month>` and `CONFIG#ai`, as the 008 gauge); field edit rate = edited found fields / found fields of proposals whose confirm finished (`PROP#` `confirmState` → `done`); reminders sent per channel (`NotificationEntry` → `sent`, per outcome `inapp`, `email`); email bounces and complaints (`PROFILE` suppression set, by reason) and their rates against emails sent; export requests (`DataExport` inserts); deletion requests (`DeletionEvidence` inserts); travel checks (quick checks, CL-12, + trip creates and updates, `TravelPlan` insert and version change). | FR-206 |
| CL-14 | **Goal definitions** (OQ-8): **G1** = cohort month M: users verified in M who created a first pet ≤ 7 days after verification / users verified in M (verification time = `PROFILE.createdAt`, written at post-confirmation; first-pet marker on `UserCounters`). **G2** = distinct users with ≥ 1 confirmed import in month M / MAU of M (marker `UserCounters.mImportMonth`). **G3** = 1 − field edit rate (CL-13), target ≥ 85 %, plus the link to the latest NFR-026 report (CL-17). **G4** = due month M: occurrences resolved (done or skipped) ≤ 7 days after their due date / occurrences due in M (inserted with due date in M, minus those cancelled or deleted while pending); shown for months whose last due day + 7 days has passed. **G5** = users who ever created a trip / verified users (stock), and travel checks of M with the change against M − 1. **G6** = cohort month M: users verified in M who signed in on day 23 to 37 after verification / users verified in M (from `UserActivity.lastSignInAt` changes); shown for cohorts whose day-37 window has passed. **G7** = records with `origin.type = 'ai-import'` inserted without `origin.confirmedBy` (expected 0) and "dosage or diagnosis texts generated: 0 (structural: the system generates no free text, NFR-016)". **G8** = (emails sent − permanent bounces) / emails sent of M. Status words: "met", "not met", "not enough data" (denominator < 10 or window not complete). | FR-206 |
| CL-15 | **Metrics read** (`GET /v1/admin/metrics?month=YYYY-MM`, `api-admin`, staff guard: any of `support`, `rules-editor`, `admin`, MFA): `month` default the current UTC month, allowed from 12 months before the current month to the current month (13 months in all, as in the contract; clarified 2027-01-01); answer `{ month, previousMonth, collectedFrom, collection: 'enabled'\|'disabled', current: MonthMetrics, previous: MonthMetrics, stock: StockMetrics, aiSpend: { month, spentUsd, capUsd, ratio }, goals: Goal[] }`, with `null` for "not collected" and `{ value: null, reason: 'email_disabled' }` for email metrics while `email.enabled = false`. Reads: 2 `Query PK=METRICS#<m>` + 1 `Query METRICS#ALL` + `GetItem METRICS#META/COLLECTION` + `GetItem AISPEND#<m>/TOTAL` + the config read (≤ 6 reads, EC, ≤ 30 RCU). No write, no audit entry (no personal data read; the access is logged `MetricsViewed { role }`), read only for every role (no configuration on the page). `Cache-Control: no-store`. | FR-206, NFR-014 |
| CL-16 | **Metrics web** (`apps/web/src/admin/metrics/`, back office route `/admin/metrics`, nav entry for the three staff roles): month picker; tables (not charts) with current and previous month columns and the change; the goals table with value, target and status word; a "collected since" note and "months in UTC". No personal data field exists in the response (contract has none; a test scans the JSON for `@`, and for the names and pet names of the fixtures). | FR-206, NFR-021, NFR-022 |
| CL-17 | **NFR-026 link**: `GET /v1/admin/metrics` returns `benchmark: { modelId, reportRef, passedOn } \| null` for the active model from the deploy config `ai.allowedModels[].benchmark` (real records only; synthetic records shown as "synthetic (dev)"). | FR-206, NFR-026 |
| CL-18 | **Collection start**: the first aggregator write of the deployment creates `METRICS#META/COLLECTION` with `collectedFrom` (`attribute_not_exists`). Months before it answer "not collected". No backfill in the MVP (OQ-9). Stocks (verified users, pets per species, users with a trip) count from `collectedFrom`; the page labels them "since <date>". In prod the aggregator is deployed before the public launch, so prod stocks start from zero with the first user. | FR-206 |
| CL-19 | **Benchmark set** (LA-02, PRD open question 3): ≥ 30 synthetic documents generated by the test-writer with `tools/imports/make-fixtures.ts` patterns: both passport models, vaccination booklets, prescriptions; French, German, Italian, Spanish (and Dutch when possible); handwriting-style fonts and stamp overlays; fictitious owner sections. Kept in `.tmp/benchmark-set/` (git-ignored) with a committed generator and `ground-truth.json` generator, so the set is reproducible without committing images. A dry run (fake extractor) validates it at cost 0. | NFR-026 |
| CL-20 | **Benchmark run and records** (CD-3): the harness runs in dev with `--models <approved list> --confirm-cost --max-usd 0.50` inside an owner-approved dev window (the orchestrator opens and closes it, as 007 T043). The report goes to `docs/quality/011-launch-readiness/benchmark-<model>.md` (no extracted value, CL-32 of 007). A model that passes every gate gets `benchmark: { reportRef, passedOn, synthetic: false }` in `AI_ALLOWED_MODELS` (`infra/config/shared.ts`, prod and dev). A failing model gets no record; if Nova Lite fails, prod stays "Not benchmarked yet" and the owner decides (plan OA-9). | NFR-026, NFR-027 |
| CL-21 | **Restore drill** (LA-07, CD-4, dev only): `CreateBackup` of `truffe-pet-health-dev-main` → `RestoreTableFromBackup` to `truffe-pet-health-dev-restore-drill-<yyyymmdd>` with `BillingModeOverride: PAY_PER_REQUEST` and no GSI/LSI change → compare a fixed sample (the main user's PROFILE, Rex's META and 10 records by key and checksum of attributes) → delete the restored table and the backup; then in the dev documents bucket put, delete and restore (copy the noncurrent version) a test object under `drill/` only. Times are recorded against RTO 8 h; RPO is stated from prod PITR (35 days, about 5 min). The runbook `docs/runbooks/restore.md` covers the prod procedure (PITR to a new table, swap by config) for the owner. The drill script refuses any name without `-dev-` and any table other than the dev main table. | NFR-007 |
| CL-22 | **Load profile** (LA-08, CD-5, dev only): month-12 peak ≈ 4 requests/s (about 1 M API requests a month, peak factor 10) for 10 minutes, mix 70 % reads (dashboard, calendar, records list, rabies status, travel plan view) and 30 % writes (weight add and delete, reminder done and undo, trip create and delete), with 2 warm-up minutes excluded; plus 3 concurrent fake-extractor imports of 3 pages (ClamAV scan included, no Bedrock); plus 20 document uploads for the FU6-11 re-measure. Client concurrency ≤ 4 (account Lambda limit 10, shared with prod). Throttles and 5xx are recorded. 10x (10,000 MAU) and 50 concurrent imports are shown by analysis (DynamoDB on-demand table maxima, Lambda concurrency after the FU6-05 quota increase, the 007 import-worker retry model). Tool: `autocannon` (devDependency of `tools/load`) (amended 2027-01-02: `tools/load` uses native `fetch` with a semaphore because the profile needs authenticated multi-step flows; autocannon is not used), token from the acceptance helper, 0 sign-ups; refuses a base URL that is not the dev API. | NFR-008, NFR-001 |
| CL-23 | **ASVS L2 review** (LA-09): chapters V1, V4, V5, V8, V9, V10, V11, V12, V14 assessed in full and V2, V3, V7, V13 re-checked against the 001 review (`docs/quality/001-identity-access-i18n-pwa/asvs-l2.md`), with the residuals R-01 to R-19 re-confirmed and R-06, R-13 revisited; 009 I-2, I-4 and 010 I-3 closed or accepted. | NFR-009 |
| CL-24 | **Web performance** (FU9-06, `/app` TBT): every i18n namespace except `common`, `errors`, `auth` (and what the shell needs before the first route) is loaded by its route chunk (`i18next-resources-to-backend` with dynamic imports, or the 010 `addResourceBundle` pattern), so the entry chunk no longer holds the FR/EN catalogues (~330 KB raw). Then `lighthouserc.json` drops the `/rules` exception: LCP ≤ 2,500 ms, CLS ≤ 0.1, TBT ≤ 200 ms on every URL, and the measured `/app` TBT median is ≤ 150 ms (margin). Entry chunk target ≤ 450 KB minified (from 898 KB). **Amended 2027-01-01 (T056 M-2):** the entry is 38 KB after the vendor split, but that alone proves nothing, because the vendor chunks load in parallel at boot. The measured figure is the boot JS (entry + preloaded vendor chunks): 898 KB → about 600 KB minified (about 175 KB gzip). The remaining weight is react-dom, react-router, zod (needed at boot by the config and session schemas), i18next and TanStack Query. The acceptance gate is the Lighthouse budgets above; reducing boot JS further is a v1.1 follow-up. **Amended again 2027-01-02 (PR #66 CI Lighthouse, main run vs branch run on comparable runners):** the vendor split made the real metrics worse (TBT `/app` 167 → 217 ms, `/app/calendar` 51 → 130 ms, `/app/pets` 108 → 193 ms; `/rules` LCP 3,632 → 3,884 ms), so it is reverted; the entry-chunk target is dropped in favour of the Lighthouse budgets. `/rules` LCP stays above 2,500 ms: its LCP is the intro text, which waits for the whole JS boot chain (HTML, entry, `config.json`, i18n init, route chunk, lazy namespace); removing the API call, prefetching the chunk and the namespace gave at most −0.3 s (web-perf.md). Reaching 2,500 ms needs the heading and intro in the static HTML (prerender), a v1.1 change (FU11-05). Until then `lighthouserc.json` keeps the documented `/rules` LCP exception of 4,000 ms (as since 009); CLS and TBT budgets unchanged on every URL. Owner informed at the end-of-project review (OA-18). | NFR-002, NFR-023 |
| CL-25 | **Lambda bundles** (FU9-07): each API bundle `index.mjs` ≤ 1.0 MiB minified (MiB = 1,048,576 bytes, orchestrator 2027-01-01), measured by `infra/scripts/check-bundles.mjs` with a size budget (`api-reports` exempt: PDFKit and fonts are shipped as node modules and assets, CL-07; its `index.mjs` budget is 1.5 MB; **amended 2027-01-01 (T023): `api-imports` budget 1.3 MB (libphonenumber, zod, luxon) and `account-jobs`/`api-account` 1.25 MB (archiver) as documented exceptions for the MVP, with lazy loading or `zod/mini` tracked for v1.1; doc-processor is a native image function outside the API budget**). Known fixes: `documents/view.ts` stops importing `records/view.ts` (move the classification helper to a leaf module), break the 005 `materialise.ts` ↔ `doses.ts` cycle (FU5-02), no barrel imports of the rules engine where one function is used; the esbuild metafile report is attached to the PR. Cold start measured before and after on dev. | NFR-001 |
| CL-26 | **Rate-limit failure mode** (010 I-3, 009 I-3, 008 I-2): the limiter keeps `failOpen` per route option. **Fail closed** (answer 503 `SERVICE_UNAVAILABLE` with `Retry-After: 5`, log `RateLimitStoreUnavailable { scope }`) for the cost-bearing and abuse-prone scopes: sign-up, verification resend, password reset start (no API route exists: the reset runs in Cognito and is bounded by Cognito limits, so no limiter applies; amended 2027-01-01, T039 S-5), uploads (documents, photos, imports), import submit and retry, export request, feedback create, summary PDF, admin AI config. **Fail open** (logged) for the others (travel writes and checks, rules admin runs, reads with a scope), where the stage throttle is the backstop. A test table lists every scope with its mode. 010 I-3's second half (stale `If-Match` and `no_changes` answered before the limit) is accepted (reads only, stage throttle). | NFR-011 |
| CL-27 | **Platform hardening**: (a) R-13: the validation middleware answers 415 `UNSUPPORTED_MEDIA_TYPE` to a body-carrying request whose `Content-Type` is not `application/json` (charset allowed), except the binary-free routes that take no body; (b) 010 I-1: `http.test.ts` cases for the private cache exception and a walk of every route table asserting that only the coverage route emits `private, max-age`; (c) 010 I-4: the trip worker skips and logs `TripOwnerMismatch { tripId }` when `PK !== USER#<ownerId>`. | NFR-009, NFR-010 |
| CL-28 | **Doc-processor isolation** (006 M-1, FU6-04, FU7-10): ADR-0020 states the threat (parser RCE in `pdfjs-dist`, `sharp`, `@napi-rs/canvas`, HEIC decoding, with the privileged committer role), the options (A: split rendering into a no-data-rights function fed by presigned GET and returning through presigned PUTs; B: keep, with the compensating controls: ClamAV first, no eval/scripting, size and page caps, time budget, per-prefix writes, no network need), their cost (A: one more Lambda, no standing cost, about 3-5 days of work), and the recommendation. Default (OQ-14): accept B for the MVP launch and schedule A for v1.1; the owner signs the risk acceptance. | NFR-009, NFR-012 |
| CL-29 | **Stuck `deleting` documents** (FU6-08, open point 7): a document moved to `deleting` gets the sparse GSI2 key `DOCDELETE` / `<deleteRequestedAt>#<sub>#<docId>` (removed when the item is deleted); the daily `account-jobs` run (existing schedule) queries `DOCDELETE` entries older than 1 h and re-runs the 006 delete path (S3 objects, links, item) with a cap of 100 per run. Dev GSI2 write: 1 per document delete. | FR-117 (006), NFR-020 |
| CL-30 | **`document_rejected` notifications** (open point 8, OQ-15): new ones get a 30-day TTL instead of 13 months; their params keep the title (the user needs it to recognise the file) until expiry. Existing items keep their TTL. | NFR-020 |
| CL-31 | **Dev acceptance protocol** (NFR-032): sign-ups 0 (reuse the main user, "Rex" and the existing staff user with TOTP; the staff TOTP code is never reused within its 30 s window, 008 helper fix); created records, contacts, pets and imports are deleted at the end; every poll ≤ 2 min; refuse to run unless the table name contains `-dev-`; no Bedrock (fake extractor), no SES, no publication. | NFR-032 |
| CL-32 | **Log hygiene** (NFR-014, NFR-021): `api-reports` logs pet id, section codes, language, row counts, byte size and duration only, never names, phone, record text or the owner block; `metrics-aggregator` logs record counts per entity type, writes and errors only. | NFR-014, NFR-021 |
| CL-33 | **Observability** (NFR-029, free parts): Logs Insights widgets on the existing operator dashboard for `SummaryGenerated`/`SummaryFailed`, `MetricsBatchAggregated`/`MetricsAggregationFailed`, `RateLimitStoreUnavailable`; alarm constructs for CD-6 behind `alarms.<name>.enabled` flags, all `false` in dev and prod until the owner decides. | NFR-029 |
| CL-34 | **i18n**: new lazy namespace `reports` (web and PDF labels, DISC-5/DISC-6 copies for the PDF), admin metrics keys in the lazy `admin` namespace; `i18n:check` covers them; the forbidden-wording scan (no advice wording) runs on `reports`. | NFR-023 |

### Open questions (each has a proposed default; none blocks the build; owner checks at the end of the project)

| ID | Question | Proposed default (used by the build) |
|---|---|---|
| OQ-1 | Source of the owner's name and phone (Truffe stores neither) | Typed in the PDF form each time, used only for that PDF, never stored or logged (data minimisation, NFR-021). |
| OQ-2 | Synchronous PDF or async job with a stored file (architecture §12) | Synchronous, nothing stored (CL-01): no S3 object, no job item, no polling; ADR-0003 amendment. |
| OQ-3 | Vet visit period choices | 3, 6, 12 (default), 24 months, all (capped at 200 rows). |
| OQ-4 | "Vaccinations with validity": recorded valid-until or the rules-engine legal status | Recorded valid-until only ("valid until" / "expired on"); no legal status in the PDF (DISC-4 results stay in the app). |
| OQ-5 | Pet photo in the PDF | No (size, KMS reads; not in FR-177). |
| OQ-6 | Archived and deceased pets | Allowed, marked in the header; `deleting` → 404. |
| OQ-7 | "Emergency contacts" | The pet's primary vet plus every contact of the owner flagged `emergency`. |
| OQ-8 | G1 to G8 computation | CL-14 definitions (cohort and distinct-user markers; G4 with the cancellation correction; G7 structural part static). |
| OQ-9 | History before the aggregator existed | "Not collected"; no backfill in the MVP (an owner-run backfill script would need a Scan: not built). |
| OQ-10 | What counts as a "travel check" | Quick checks + trip creates and updates (views excluded). |
| OQ-11 | Audit entry for metrics views | No (no personal data); a log line `MetricsViewed`. |
| OQ-12 | Rate-limit failure mode | Closed for cost-bearing and abuse-prone scopes, open for the rest (CL-26). |
| OQ-13 | Non-rabies booster lead days differ between 005 and 007 (FU9-02) | No change in 011; owner product decision at the end (plan OA-17). |
| OQ-14 | Doc-processor isolation (006 M-1) | ADR-0020 option B accepted for the MVP with compensating controls, option A in v1.1; owner signs (plan OA-10). |
| OQ-15 | `document_rejected` notifications keep the title for 13 months | 30-day TTL for new ones (CL-30). |
| OQ-16 | Automatic sweep of imports stuck with `originalsJob: pending` (FU7-06) | No sweep in the MVP; runbook replay (`docs/runbooks/imports.md`). |
| OQ-17 | Appointment email title = visit reason (FU5-09) | No change in 011 (email is off); owner decision before SES is enabled (plan OA-17). |
| OQ-18 | Where the usability sessions run | On dev with 5 accounts the owner pre-creates over several days (Cognito email budget), or on prod before the public announcement; owner choice (plan OA-3). |
| OQ-19 | Benchmark documents (PRD open question 3) | Synthetic set built by the test-writer (CL-19); the owner may add anonymised real documents. |
| OQ-20 | Accessibility statement conformance level | Written from the LA-01 result: "fully conformant" only with 0 open finding, else "partially conformant" with the list and dates. |

### Functional requirements of this slice

FR-177 to FR-180 and FR-206 as copied above, with CL-01 to CL-18, plus the launch activities LA-01 to LA-12 (CL-19 to CL-23, CL-33) and the folded follow-ups (CL-24 to CL-30).

### Key Entities _(details in data-model.md)_

- **MetricAggregate** (`METRICS#<yyyy-mm>` / `<metric>#<dimension>`; stocks in `METRICS#ALL`; `METRICS#META` / `COLLECTION`): first writer 011 (`metrics-aggregator`; `api-identity` and `api-travel` direct counters).
- **UserCounters** (002): additive metric markers `mVerifiedAt`, `mFirstPetAt`, `mFirstTripAt`, `mRetained30At`, `mImportMonth` (aggregator only).
- **Document** (006): sparse GSI2 `DOCDELETE` while `deleting` (CL-29).
- **Notification** (004): `document_rejected` TTL 30 days (CL-30).
- **SummaryJob**: reserved, **not written** (CL-01).

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-011-001**: 100 % of the US-059 scenarios pass through the real renderer (unit tests parse the PDF text and structure tree with `pdfjs-dist`), in FR and EN, with 0 unconfirmed value and DISC-6 on every page.
- **SC-011-002**: summary generation p95 ≤ 3 s warm and ≤ 6 s with a cold start over ≥ 20 requests on dev (CL-10).
- **SC-011-003**: the summary PDF passes the automated structure checks (tagged, language, title, embedded fonts, headings, table headers) and the owner's PAC or veraPDF check (plan OA-14).
- **SC-011-004**: every FR-206 aggregate and G1 to G8 is present for the current and previous month; stream fixture tests prove each counter; the response contains no personal data (scan test).
- **SC-011-005**: 0 cross-account access on the summary route; support and rules editor read metrics and get 404 on every configuration route (never 403; amended 2027-01-01) (cross-account and staff-role registries).
- **SC-011-006**: dev cost added by 011 ≤ USD 0.01/month idle: exactly one new stream event source mapping, one new SQS queue without consumer, two new Lambdas, no new alarm, custom metric, metric filter, schedule, state machine or reserved concurrency (synth assertion); 0 SES calls; Bedrock calls only inside the CD-3 window.
- **SC-011-007**: Lighthouse LCP ≤ 2,500 ms on every URL including `/rules` (exception removed), CLS ≤ 0.1, TBT ≤ 200 ms, `/app` TBT median ≤ 150 ms; entry chunk ≤ 450 KB, with the boot JS reported honestly (CL-24 amendment). **Amended 2027-01-02:** `/rules` keeps the 4,000 ms LCP exception until the FU11-05 prerender; every other URL LCP ≤ 2,500 ms, CLS ≤ 0.1 and TBT ≤ 200 ms on all URLs (CI Lighthouse is the gate); the entry-chunk target is withdrawn (CL-24 second amendment). The `/app` TBT ≤ 150 ms margin is not met (main 167 ms) and moves to FU11-01.
- **SC-011-008**: every API Lambda `index.mjs` ≤ 1.0 MB (`api-reports` ≤ 1.5 MB), asserted by `check-bundles`.
- **SC-011-009**: the LA evidence set exists in `docs/quality/011-launch-readiness/` (a11y audit, benchmark report(s) if CD-3 approved, usability protocol, rules worksheet, legal drafts, RoPA and DPIA screening, restore drill if CD-4 approved, load test if CD-5 approved, ASVS L2, email go-live runbook, prod launch runbook) and every owner action is listed in plan.md.
- **SC-011-010**: axe reports 0 serious or critical violations on every route at 320 px and 1280 px in FR and EN; the full Playwright suite passes on the 4 projects before the PR.
- **SC-011-011**: the traceability matrix has a row for every MVP FR (193) and US (63) with at least one test or a manual-test reference (NFR-032).
