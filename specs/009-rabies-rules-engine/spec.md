# Feature Specification: Rabies validity and versioned rules engine

**Feature Branch**: `009-rabies-rules-engine`
**Created**: 2026-12-29
**Status**: Ready for implementation. No blocking product question: every open question (OQ-1 to OQ-14 below) has a proposed default that the build uses. The **legal content** of the initial rules version (values, citations, links) is not invented here: it is copied from the product definition, shipped as an **unpublishable draft**, and must be verified by a rules editor against EUR-Lex before its first publication (A-05, OQ-2). Owner **cost decisions** CD-1 and CD-2 are in plan.md "Owner decisions and cost gate"; none adds a standing cost and none blocks the build. SES stays off (OQ-1): the FR-205 staleness notice is in-app only. **No Bedrock** use: no FR of 009 needs AI.
**Input**: Feature map row 9 (`docs/architecture/feature-map.md`): F-030, F-032, F-043; FR-152 to FR-157, FR-168 to FR-170, FR-200 to FR-205; US-051, US-055, US-068, US-069; depends on 005 and 002. Product definition (F-030 regulatory rules table RULE-ID-1, RULE-RAB-1 to RULE-RAB-5; F-031 rules table RULE-TRV-1, RULE-TRV-2, RULE-PSP-1, RULE-ECH-1, RULE-NB-1, RULE-YNG-1, RULE-NAT-x; DISC-4; Roles & permissions matrix; business entities "Rules version", "Rule", "National note", "Reference test case", "Country"; A-04, A-05, A-06, A-16; NFR-001, NFR-004, NFR-010, NFR-013, NFR-014, NFR-022, NFR-023, NFR-028, NFR-031, NFR-032). Architecture §5 (rules context), §6.2, §8.2 AP-12, AP-35 to AP-38, §11.2 (`rules-staleness-job`), §13, §16 (NFR-004, NFR-028). ADR-0007 (rule kinds in code, values in versioned data), ADR-0016 (one shared account), ADR-0018 (repository content pattern). Global data model v1.11 §4.4, §5.2 (`rabiesSnapshot`), §5.4 (rules items), §6 AP-12, AP-36 to AP-38, AP-49, §12, §14, §17 open point 3. The earlier-slice hand-offs: 005 spec CL-04 (provisional classifier), CL-16 (dashboard rabies slot), `docs/quality/005-health-records-dashboard/qa-report.md` rows "009" (US-018 "Pet cards", US-025 re-run) and spec-compliance S-3; 003 `packages/shared/src/pets/rule-params.ts` (provisional parameters); 008 rule-error feedback category and the rules-editor inbox filter; 004 in-app notifications (`notifications/write.ts`).

## Scope and traceability notes

- **Owned here** (feature map, allocation rule 1): FR-152, FR-153, FR-154, FR-155, FR-156, FR-157 (F-030), FR-168, FR-169, FR-170 (F-032), FR-200, FR-201, FR-202, FR-203, FR-204, FR-205 (F-043); US-051, US-055, US-068, US-069. Each appears in exactly one slice (this one).
- **What earlier slices already deliver and 009 builds on** (no re-implementation):
  - 005: rabies vaccination records with `validFrom`, `validUntil` (as written by the vet), the owner's `rabiesClassification` (`primary_single`, `primary_dose_1`, `primary_dose_2`, `booster`), `isRabies`, the LSI2 query of a pet's rabies vaccinations (`records/repository.ts` `listRabiesVaccinations`), the **provisional** classifier `packages/shared/src/records/rabies-classification.ts` (009 replaces it, same signature, `provisional: false`), the dashboard and health-status `rabies` slot fixed at `{ status: 'unknown' }` (009 fills it), and the booster reminder proposal at save with rabies lead times 60, 30, 7 days (FR-065, `records/valences.ts`), so **FR-156 is mostly built**: 009 verifies it on the manual and import paths and adds its acceptance evidence.
  - 007: the import reminder proposals (FR-146, `imports/reminder-proposals.ts`) for a confirmed future "valid until".
  - 003: pet birth date (exact or approximate month), identification (type, number, date), the provisional rule parameters (`pets/rule-params.ts`), which stay until 010 (passport acceptance belongs to F-031).
  - 002: back office, staff guard (role + TOTP MFA, 404 otherwise), audit table and `writeAudit`; the `rules-editor` Cognito group and the `canEditRules` placeholder route `/admin/rules`.
  - 004: in-app notifications (`writeNotification(s)`, notification centre).
  - 008: the cross-table "item + audit" transaction pattern, `If-Match` versioning, the `rule_error` feedback category that rules editors read.
- **What 009 adds**: the pure rules engine package `packages/rules-engine` (all rule kinds of ADR-0007, the reference-case runner, ≥ 40 reference cases), the rules version document schema, the bundled initial draft content `2026.1`, the rules catalogue in DynamoDB (drafts, immutable published versions, verifications, case runs), the rabies status service (computed on read) and its route, the filled rabies slot on the dashboard and the health status, the pet-profile rabies panel (FR-154), the public "Rules and sources" page (FR-168), the back office rules administration (FR-200 to FR-203), the publication flow (FR-201, FR-202, FR-204), and the daily staleness job (FR-205, CD-1).
- **Engine for 010**: the travel rule kinds (RULE-TRV-1, RULE-TRV-2, RULE-PSP-1, RULE-ECH-1, RULE-NB-1, RULE-YNG-1, RULE-NAT-x) are implemented in the engine **here**, as pure functions with reference cases, because the rules version document, the editor (FR-200 lists territories, window hours, transitional dates, maximum animals) and the reference cases of FR-201 and NFR-028 need them. The travel FRs (FR-158 to FR-167) and their stories (US-052 to US-054) stay owned by **010**, which adds travel plans, checks, the API, the UI, the re-evaluator and notifications, and re-runs the engine cases through its own acceptance.
- **Cited but owned elsewhere**: FR-042 (005: the dashboard card that shows the rabies value), FR-049 and FR-050 (003: identification and passport fields and warnings), FR-062 to FR-065 (005: vaccination records, classification field, booster proposal), FR-146 (007: import reminder proposals), FR-158 to FR-167 (010: travel), FR-190 to FR-194 (002: back office, staff guard, audit), FR-211 and FR-212 (008: rule-error reports), FR-101 (004: notification centre).
- **Re-run scenarios of earlier slices** (allocation rule 3): 005 US-018 "Pet cards" with the computed rabies value; 005 US-025 "Classification computed and shown" and "User override" with the rules engine, including "classification set by you" inside the FR-154 explanation; 005 US-024 "Record a vaccination" booster proposal (FR-065 with FR-156); 007 US-049 "Booster proposal" (FR-146 with FR-156); 002 US-066 "Every staff action is audited" for the 009 staff actions.
- **NFRs verified here** (architecture §16 primary): NFR-004 (rabies status ≤ 1 s p95), NFR-028 (≥ 40 reference cases, legal basis per rule, staleness job, 6-month re-verification). Extended: NFR-001, NFR-010, NFR-011, NFR-013, NFR-014, NFR-021, NFR-022, NFR-023, NFR-024, NFR-031, NFR-032.
- **No email, no Bedrock, no new alarm or custom metric** in this slice.

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

- **FR-152** The system MUST compute for each pet, for any given date, a rabies validity status: valid, not yet valid (with the date validity starts), expired (with the date it ended), invalid (with the failed rule) or unknown (with the missing data), using the rules version applicable to that date (FR-169).
- **FR-153** The computation MUST apply RULE-ID-1 and RULE-RAB-1 to RULE-RAB-5 to the pet's rabies vaccinations in date order, treating a vaccination that fails RULE-RAB-1 or RULE-RAB-2 as not counting for validity; when the date of birth is approximate, the age check MUST be marked "to verify"; when a vet-written "valid from" differs from the computed one, both MUST be shown and the later date MUST be used.
- **FR-154** The system MUST display on the pet profile and dashboard the rabies status, the "valid until" date, the number of days remaining, an explanation of each rule check (passed or failed, with dates), the legal basis, the rules version and DISC-4.
- **FR-155** When the latest rabies vaccination has no "valid until" date, the status MUST be "unknown" with the prompt "Enter the 'valid until' date as written in the passport"; the system MUST NOT assume any vaccine duration.
- **FR-156** For each pet with a rabies vaccination that has a future "valid until" date, the system MUST propose (FR-065, FR-146) a booster reminder with default lead times of 60, 30 and 7 days.
- **FR-157** The system MUST recompute the rabies status whenever the pet's identification, date of birth or rabies records change, or a new rules version is published.
- **FR-168** The system MUST publish a public "Rules and sources" page in French and English listing the current rules version: each rule in plain language with its parameters, legal basis, effective date, last-verified date and official links, accessible without sign-in.
- **FR-169** Each evaluation MUST use the latest published rules version whose effective date is on or before the date evaluated (the entry date for trips, the chosen date for rabies status); if no version is effective yet for a future date, the current version MUST be used and labelled as such; the version used MUST be recorded with each saved result.
- **FR-170** When the last-verified date of a rule used is older than 12 months, results MUST show the warning "These rules may be outdated: check the official source".
- **FR-200** Rules editors MUST be able to create a draft rules version from the latest one and edit: covered destinations, country lists (e.g. echinococcus territories), waiting days, minimum age, treatment window hours, transitional dates, identification cut-off dates, maximum animals, legal-basis citations, official links, plain-language texts in French and English, national notes, effective date and last-verified date.
- **FR-201** Before publication, the system MUST run the reference test cases (scenarios with expected results) against the draft and show which pass, which fail and which results differ from the previous version; publication with failing cases MUST require an explicit justification recorded in the audit log.
- **FR-202** Published versions MUST be immutable; they can only be superseded by a new version; the full version history MUST be viewable.
- **FR-203** Rules editors MUST be able to mark the current version's rules as re-verified (updating the last-verified date, with the source checked and their name) without creating new rule content.
- **FR-204** Publishing a version MUST trigger the re-evaluation of upcoming travel plans and rabies statuses (FR-157, FR-164).
- **FR-205** The system MUST notify rules editors when any rule in the current version has not been verified for 6 months.

### Regulatory rules encoded (copied from F-030 and F-031; initial values, to be verified before publication, A-05)

| Rule | Content (initial version) | Legal basis (to cite per version) |
|---|---|---|
| RULE-ID-1 | The animal must be identified by a transponder (microchip); a tattoo is accepted only if applied before 03/07/2011 and clearly legible. Chips implanted before 22/04/2026 under 576/2013 remain valid. | Del. Reg. (EU) 2026/131 and 2026/132; transitional provisions of Reg. (EU) 576/2013 |
| RULE-RAB-1 | The rabies vaccination must not precede the implantation or reading of the transponder (identification date ≤ vaccination date). | Del. Reg. (EU) 2026/133 |
| RULE-RAB-2 | The animal must be at least 12 weeks old (84 days) on the vaccination date. | Del. Reg. (EU) 2026/133 |
| RULE-RAB-3 | Validity of a primary vaccination starts 21 days after completion of the primary vaccination protocol (vaccination date counted as day 0; for a two-dose protocol, from the second dose). A "valid from" date written by the vet is used when recorded. | Del. Reg. (EU) 2026/133 |
| RULE-RAB-4 | A booster given within the validity period of the previous vaccination keeps validity continuous (valid immediately). A vaccination given after the previous validity ended is a new primary vaccination (RULE-RAB-3 applies). | Del. Reg. (EU) 2026/133 |
| RULE-RAB-5 | The validity end is the "valid until" date written by the vet (manufacturer's duration); the system never assumes a duration. | Del. Reg. (EU) 2026/133 |
| RULE-TRV-1 | Scope: non-commercial movement of dogs, cats and ferrets from an EU member state to another EU member state, Northern Ireland or Norway (rules pack "EU-internal"). Other destinations: "not covered". | Del. Reg. (EU) 2026/131 |
| RULE-TRV-2 | The animal must have a valid identification (RULE-ID-1), a valid rabies vaccination on the date of entry (F-030) and a passport. | Del. Reg. (EU) 2026/131, 2026/133 |
| RULE-PSP-1 | Passports of the 577/2013 model issued before 22/04/2026 are accepted until 01/01/2028 (not accepted for an entry on or after that date); 2026/705 model passports are accepted. Older or unknown models: "cannot determine, check with your vet". | Impl. Reg. (EU) 2026/705; transitional provisions |
| RULE-ECH-1 | Dogs entering Finland, Ireland, Malta, Norway or Northern Ireland need a treatment against Echinococcus multilocularis (praziquantel or equivalent), administered and recorded in the passport by a vet not less than 24 hours and not more than 120 hours before the scheduled entry time. Not required for dogs coming directly from another of these territories. Not applicable to cats and ferrets. | Del. Reg. (EU) 2026/133 (with the country list in the applicable implementing act) |
| RULE-NB-1 | At most 5 animals per non-commercial movement (exception conditions exist). | Del. Reg. (EU) 2026/131 |
| RULE-YNG-1 | Young unvaccinated animals (or within the 21-day wait) may be admitted only by some destinations under national derogations: result "cannot determine, check the destination's rules". | Del. Reg. (EU) 2026/131 |
| RULE-NAT-x | National notes per destination (e.g. France prohibits the introduction of category 1 dogs), shown as information, not evaluated. | National law (cited per note) |

The F-031 rows are engine content for 010 (scope note above). The citations above are **as written in the product definition**; their exact EUR-Lex references and links are verified by the rules editor (OQ-2).

### Roles and permissions in scope (copied rows of the product matrix)

| Capability | Visitor | Owner (user) | Support | Rules editor | Admin |
|---|---|---|---|---|---|
| Landing, legal pages, public "Rules and sources" | Yes | Yes | Yes | Yes | Yes |
| Travel plans and rabies status | Quick check needs sign-in | Own pets | No | No | No |
| Back office access (MFA mandatory) | No | No | Yes | Yes | Yes |
| Feedback inbox | No | No | Yes | Read rule-error reports | Yes |
| Rules drafts, reference cases, publish, mark verified | No | No | No | Yes | Yes |
| Read any user's pets, records or documents | No | No | **Never** | **Never** | **Never** |

Rules (copied): a user can hold several staff roles; staff accounts use the same sign-in with mandatory MFA; access to another user's resource always answers "not found"; all staff actions are audit-logged. A-16: a single operator may hold the support, rules-editor and admin roles; there is no mandatory four-eyes rule for publishing rules, replaced by reference test cases and audit (FR-201).

### Mandatory disclaimer copy (copied)

| ID | FR | EN |
|---|---|---|
| DISC-4 | « Résultat établi à partir des données que vous avez confirmées et des règles version {v} (dernière vérification le {date}). Ce n'est pas un avis officiel : confirmez auprès de votre vétérinaire et des autorités du pays de destination. » | "Result based on the data you confirmed and rules version {v} (last verified on {date}). This is not an official opinion: confirm with your vet and the authorities of the destination country." |

### NFRs in scope (copied)

- **NFR-001** Server response time for interactive operations MUST be ≤ 400 ms p95 for reads and ≤ 800 ms p95 for writes at the month-12 load (NFR-008), measured at the service edge, excluding cold first requests after inactivity which MUST stay ≤ 2 s p99.
- **NFR-004** Rabies status and travel checks MUST be computed in ≤ 1 s p95.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-028** The rules engine MUST be covered by at least 40 reference test cases including the edge cases of F-030 and F-031 (day-21 boundary, 84-day age boundary, 24 h and 120 h boundaries, direct movement exemption, 01/01/2028 passport boundary, DST, leap year, approximate birth date); each rule MUST cite its legal basis; the rules MUST be re-verified at least every 6 months and after any announced legal change.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.

NFR-028 note: "re-verified at least every 6 months and after any announced legal change" is a process obligation of the rules editor. 009 delivers the tools (mark verified, FR-203; staleness notice at 6 months, FR-205; stale warning on results at 12 months, FR-170) and the runbook (T046). The first verification against EUR-Lex is an owner / rules-editor action before the first prod publication (OQ-2, hand-off to 011).

## User Scenarios & Testing _(mandatory)_

Values in the Gherkin are copied from the product definition. Dev notes below each story say how a scenario runs on dev when the literal value cannot be reproduced there, following 007 R-25 and 008. Every evaluation scenario is also a **reference case** of the engine (CL-20), so the literal values are proven in CI independently of dev data.

### US-051 - Rabies validity and until when (Priority: P1)

**US-051** As Claire, I want to know whether Rex's rabies vaccination is valid and until when, so that I never travel with an invalid vaccination. *(FR-152, FR-153, FR-154, FR-155, FR-156, FR-157)*

**Why this priority**: it is the core safety result of the product (vision "transparent rules") and the input of every travel check (010).

**Independent test**: with a published rules version, a pet with identification, birth date and rabies records, read the status for several dates through `GET /v1/pets/{petId}/rabies-status?date=`, open the pet profile panel and the dashboard card, edit the chip date and read again.

```gherkin
Background:
  Given Rex, a dog born 2025-10-01, chip implanted 2026-01-10

Scenario: Valid after the 21-day wait [FR-152, FR-153, FR-154]
  Given a primary rabies vaccination on 2026-03-01 valid until 2027-02-28
  Then the status on 2026-03-21 is "not yet valid, valid from 22/03/2026"
  And the status on 2026-11-28 is "valid until 28/02/2027, 92 days left"
  And the explanation lists chip before vaccination (passed), age 21 weeks (passed), 21-day wait (passed)
  And the legal basis, the rules version and DISC-4 are shown

Scenario: Vaccination before chip [FR-153]
  Given the chip was implanted on 2026-03-05 and the vaccination was on 2026-03-01
  Then the status is "invalid: vaccinated before identification (RULE-RAB-1)"
  And I am told a new vaccination after identification is needed, to discuss with my vet

Scenario: Too young [FR-153]
  Given Rex was born 2026-01-01 and vaccinated on 2026-03-01
  Then the status is "invalid: under 12 weeks at vaccination (RULE-RAB-2)"

Scenario: Approximate birth date [FR-153]
  Given the birth date is "October 2025 (approximate)"
  Then the age check is shown as "to verify"

Scenario: Booster on time keeps validity [FR-153]
  Given a booster on 2027-02-20 valid until 2028-02-20
  Then the status on 2027-02-21 is "valid" with no waiting period

Scenario: Late booster restarts the wait [FR-153]
  Given the booster was given on 2027-03-05 instead
  Then the status from 2027-03-01 to 2027-03-25 is "expired" then "not yet valid, valid from 26/03/2027"

Scenario: Vet-written valid-from differs [FR-153]
  Given the vet wrote "valid from 2026-03-25" and the computed date is 2026-03-22
  Then both are shown and 25/03/2026 is used

Scenario: Missing valid-until [FR-155]
  Given the last rabies vaccination has no "valid until"
  Then the status is "unknown" with the prompt to enter it from the passport
  And no duration is assumed

Scenario: Booster reminder proposed [FR-156]
  When I save a rabies vaccination valid until 2027-02-28
  Then a booster reminder with lead times 60, 30, 7 days is proposed

Scenario: Recompute [FR-157]
  When I correct the chip date
  Then the rabies status is recomputed immediately
```

Refinements (no new product ID):

```gherkin
Scenario: Status for a chosen date [FR-152] [FR-169] (CL-10)
  Given Rex's records of the Background and the primary vaccination of 2026-03-01 valid until 2027-02-28
  When I choose the date 2027-03-10 in the rabies panel
  Then the status is "expired on 28/02/2027" and the rules version used for 10/03/2027 is shown

Scenario: Expired with the end date [FR-152] (CL-06)
  Given the primary vaccination of 2026-03-01 valid until 2027-02-28
  Then the status on 2027-03-01 is "expired on 28/02/2027"
  And the status on 2027-02-28 is "valid until 28/02/2027, 0 days left"

Scenario: No identification recorded [FR-152] [FR-153] (CL-05)
  Given Rex has no identification
  Then the status is "unknown" with the missing data "identification" and the action "Add the identification"

Scenario: Tattoo after the cut-off [FR-153] (CL-05)
  Given Rex is identified by a tattoo applied on 2012-05-01
  Then the status is "invalid: identification not accepted (RULE-ID-1)"

Scenario: No rabies vaccination [FR-152] (CL-06)
  Given Rex has no rabies vaccination
  Then the status is "unknown" with the actions "Add a vaccination" and "Import a passport"

Scenario: A later valid vaccination after an invalid one [FR-153] (CL-05)
  Given a vaccination on 2026-01-05 (before the chip) and a primary vaccination on 2026-03-01 valid until 2027-02-28
  Then the 2026-01-05 vaccination is listed as "does not count (RULE-RAB-1)"
  And the status on 2026-11-28 is "valid until 28/02/2027, 92 days left"

Scenario: Classification set by you in the explanation [FR-153] [FR-063] (CL-07)
  Given I marked the 2026-02-20 vaccination as "primary, dose 1 of 2"
  Then the explanation shows "classification set by you"

Scenario: Rules not published yet [FR-152] [FR-169] (CL-08)
  Given no rules version is published
  Then the status is "unknown" with "Rules being verified" and no validity is computed

Scenario: Dashboard card [FR-154] [FR-042] (CL-11)
  Given Rex is valid until 28/02/2027 on 2026-11-28
  Then Rex's dashboard card shows "Rabies: valid until 28/02/2027 (92 days left)" with a link to the explanation

Scenario: Another user's pet [NFR-010] (CL-33)
  When a client reads the rabies status of a pet of another user
  Then it answers 404
```

Dev notes: the dev acceptance uses the reused main user's pet "Rex" (005/007) and a second pet created by the suite, with records seeded through the 005 API to reproduce the Background values (birth 2025-10-01, chip 2026-01-10, vaccinations of 2026-03-01 and the boosters). Every status date is passed explicitly with `?date=` (the "for any given date" form of FR-152), so the literal dates of the Gherkin are asserted on dev whatever the real today, except the two booster scenarios: the 005 API refuses future vaccination dates (`date_in_future`), so the dev suite runs them one year earlier (2026 dates) and the literal 2027 values are proved by the reference cases in CI (SC-m8). The dev rules version is the dev-published `2026.1` (CL-32; dev only, synthetic verification, never prod). "Recompute" corrects the chip date with the 003 identification `PUT` and reads the status in the next request. "Booster reminder proposed" re-runs the 005 save-time proposal (lead times `[60, 30, 7]`) and the 007 import proposal through its unit and depth tests (CL-13). The suite deletes the records and the second pet it created.

---

### US-055 - See the rules, their legal basis and when they were checked (Priority: P1)

**US-055** As a careful owner, I want to see the rules, their legal basis and when they were checked, so that I can trust or verify the results. *(FR-168, FR-169, FR-170)*

**Why this priority**: transparency is a product principle (vision 3) and the legal basis of every result must be checkable by a visitor (NFR-028).

**Independent test**: without signing in, open `/rules` in both languages; read statuses for dates on both sides of a later version's effective date; set a rule's last-verified date 13 months back in an engine test.

```gherkin
Scenario: Public rules page [FR-168]
  Given I am not signed in
  When I open "Rules and sources"
  Then I see every rule in my language with its legal basis, effective date, last-verified date and official links

Scenario: Version by date [FR-169]
  Given version 2026.1 effective 2026-04-22 and version 2027.1 effective 2027-06-01
  When I check a trip with entry 2027-07-10
  Then version 2027.1 is used and recorded with the result
  When I check a trip with entry 2027-01-10
  Then version 2026.1 is used

Scenario: Stale rules warning [FR-170]
  Given the rule RULE-ECH-1 was last verified 13 months ago
  Then results using it show "These rules may be outdated: check the official source"
```

Refinements (no new product ID):

```gherkin
Scenario: Version by date for a rabies status [FR-169] (CL-08)
  Given version 2026.1 effective 2026-04-22 and version 2027.1 effective 2027-06-01
  When I read Rex's rabies status for 2027-07-10
  Then the result says it used rules version 2027.1
  When I read it for 2027-01-10
  Then the result says it used rules version 2026.1

Scenario: Date before every version [FR-169] (CL-08)
  Given the earliest published version is effective 2026-04-22
  When I read the rabies status for 2026-03-21
  Then the current version is used and labelled "current rules version (no version was in force on that date)"

Scenario: Stale rule on a rabies result [FR-170] (CL-09)
  Given the rule RULE-RAB-3 was last verified 13 months ago
  Then Rex's rabies result shows "These rules may be outdated: check the official source"
  And a rule verified 11 months ago shows no warning

Scenario: Drafts are never public [FR-168] [FR-200] (CL-15)
  Given a draft exists with a changed waiting period
  Then the public page shows the published version only

Scenario: Page in both languages and on a phone [FR-168] [NFR-022] [NFR-023] (CL-15)
  When I switch the language to English on "Rules and sources"
  Then every rule text, parameter label and note is in English, and the page works at 320 px with the keyboard
```

Dev notes: "Version by date" for **trips** is a reference case of the engine (CL-20) in 009 and is re-run with real trips by 010 (FR-169 "recorded with the result" applies to saved travel results, owned by 010 FR-164). On dev, the rabies form of the scenario uses the dev baseline `2026.1` and one later dev version published by the US-068 suite with `effectiveFrom = 2099-12-31` (CL-32): that version is listed `scheduled` in the back office and `upcoming` on the public page, and today's status names `2026.1` (the 2099-12-31 status read is not possible on dev, BUG-T038-1; it is proved by the depth test with a 2095 clock). The literal 2027.1 / 2027-06-01 dates run in the engine and depth tests. "Stale rules warning" runs in engine and depth tests with an injected clock (13 and 11 months); on dev the stored last-verified dates are asserted on the public page.

---

### US-068 - Publish a new rules version when the law changes (Priority: P1)

**US-068** As Thomas, I want to publish a new rules version when the law changes, so that results stay correct without a software release. *(FR-200, FR-201, FR-202, FR-204)*

**Why this priority**: the initial content must be verified and published before any result exists in prod (A-05); every later law change depends on this flow.

**Independent test**: as an MFA-enabled rules editor in the back office, create a draft, edit a list and texts, run the reference cases, try to publish without and with a justification, try to edit the published version, check the history, the audit log and the next rabies read.

```gherkin
Scenario: Draft and edit [FR-200]
  When I create a draft from version 2026.1 and change the echinococcus territory list, with legal basis and FR/EN texts
  Then the draft is saved and not visible to users

Scenario: Reference cases [FR-201]
  When I run the reference cases on the draft
  Then I see 48 passed, 2 failed and 3 results that differ from 2026.1
  When I publish without justification
  Then publication is refused
  When I publish with a justification
  Then the version is published and the justification is audit-logged

Scenario: Immutable [FR-202]
  When I try to edit published version 2026.1
  Then it is refused and I am offered to create a new draft

Scenario: Re-evaluation [FR-204]
  When version 2027.1 is published
  Then upcoming trips are re-evaluated and users whose result changed are notified

Scenario: Non-editor [FR-200]
  When Nadia (support only) opens rules administration
  Then access is refused
```

Refinements (no new product ID):

```gherkin
Scenario: One draft at a time [FR-200] (CL-17)
  Given a draft 2026.2 exists
  When I create another draft
  Then it answers 409 with the existing draft, which I can open or discard

Scenario: First draft from the bundled initial content [FR-200] (CL-17)
  Given no version is published or drafted yet
  When I create a draft
  Then the draft 2026.1 contains the initial values of the product definition, each rule without a last-verified date

Scenario: Out-of-bounds or unknown values refused [FR-200] (CL-18)
  When I set the waiting period to 400 days, or add the territory "ZZ"
  Then the save is refused with the field in error and nothing is written

Scenario: Concurrent edits [FR-200] (CL-18)
  Given two editors opened the draft at version 3
  When the first saves
  Then the second save answers 409 with the current draft and nothing is overwritten

Scenario: Cases must run on the saved content [FR-201] (CL-21)
  Given I ran the cases and then edited the draft
  When I publish
  Then publication is refused until I run the cases again

Scenario: Unverified rule blocks publication [FR-201] [FR-200] (CL-21)
  Given a rule of the draft has no last-verified date and source
  When I publish
  Then publication is refused with the rule in error

Scenario: Engine compatibility [FR-201] (CL-21)
  Given a draft whose engine major version is not the deployed one
  When I publish
  Then publication is refused with "this rules version needs a software update"

Scenario: Version history [FR-202] (CL-19)
  When I open the rules administration
  Then I see every published version with its effective date, publication date, author, justification flag and status (in force, scheduled or superseded), and I can open each one read-only

Scenario: Rabies statuses re-evaluated on publication [FR-204] [FR-157] (CL-24)
  Given Rex's status for 2099-12-31 used version 2026.1
  When a version effective 2099-12-31 is published
  Then Rex's next status read for 2099-12-31 uses the new version, within 10 seconds

Dev notes (2026-12-30, BUG-T038-1): the status date stays capped at today + 5 years (CL-10), so `?date=2099-12-31` answers 400 on dev today. This scenario is proved by the depth test with an injected clock in 2095 (`services/api/src/scenarios/`); the dev acceptance (CL-32) proves the publication of the 2099-12-31 version through the back-office overview (`scheduled`) and the public page (`upcoming`), and the 10 s refresh through the depth test.

Scenario: Admin may edit rules, support may not [FR-200] (CL-25)
  Given I hold the admin role only
  Then I can open, draft and publish rules
  Given I hold the support role only
  Then GET /v1/admin/rules answers 404 and the back office shows no "Rules" entry

Scenario: Every rules staff action is audited [FR-201] [FR-194] [NFR-014] (CL-26)
  When I create, edit and discard a draft, run cases, publish and mark rules verified
  Then the audit log has one entry per action naming me, the pack and the version, with the justification for a publication with failures
```

"Re-evaluation" (trips) note: travel plans and their notifications are 010 (FR-164). 009 delivers the rabies half of FR-204 (statuses are computed on read, CL-24) and the publication signal that 010's `trip-reevaluator` consumes (the `RulesCatalog` stream change, CL-24). The trip half of the scenario is **re-run by 010** (handed off, recorded in the traceability matrix).

Dev notes: "48 passed, 2 failed and 3 differ" depends on the case set: on dev the suite changes the echinococcus territory list of a draft (removes `MT` and `IE`; no bundled case covers Malta, Ireland gives failing and differing cases — T042 as built), runs the cases and asserts the response counts are those of the same run computed locally by the engine in the test (`passed + failed = total`, `failed ≥ 1`, `differs ≥ 1`), and that the failing cases are the Malta ones. The literal counts are a unit test of the runner with a fixture set of 50 cases built for that purpose (CL-20). The publication with failures is done with `effectiveFrom = 2099-12-31` so that it never changes today's results on dev (CL-32). "Immutable" tries a `PUT` on the published dev `2026.1`. Nadia is the acceptance staff user (one sign-up per run) whose groups are switched between steps (008 pattern).

---

### US-069 - Record a re-check and be reminded when rules get old (Priority: P2)

**US-069** As Thomas, I want to record that I re-checked the rules and be reminded when they get old, so that the "last verified" date is meaningful. *(FR-203, FR-205)*

**Why this priority**: it keeps NFR-028's 6-month cycle honest and feeds the DISC-4 date and FR-170 warning; lower than US-068 because it has no effect before the first publication.

**Independent test**: as a rules editor, mark one rule of the current version verified with a source; check no new version exists, the public page and the next result show the new date; run the staleness job with an injected clock.

```gherkin
Scenario: Mark verified [FR-203]
  When I mark RULE-RAB-3 verified with source "EUR-Lex 2026/133"
  Then its last-verified date is today, recorded with my name and the source, and no new version is created

Scenario: Staleness reminder [FR-205]
  Given RULE-ECH-1 was last verified 6 months ago
  Then rules editors receive a notification to re-verify it
```

Refinements (no new product ID):

```gherkin
Scenario: Mark several rules at once [FR-203] (CL-22)
  When I select RULE-RAB-1, RULE-RAB-2 and RULE-RAB-3 and mark them verified with one source
  Then each has today's date and the source, and the audit log has one entry listing the three rules

Scenario: Only the version in force can be marked [FR-203] (CL-22)
  When I try to mark a rule of a superseded version or of a draft as verified
  Then it is refused (a draft carries its last-verified dates in its content)

Scenario: The new date reaches the results [FR-203] [FR-170] (CL-09)
  Given RULE-RAB-3 was stale on Rex's result
  When I mark it verified
  Then the next result shows no stale warning and DISC-4 shows the oldest last-verified date of the rules used

Scenario: One notice per stale set, not one per day [FR-205] (CL-23)
  Given RULE-ECH-1 has been unverified for 6 months and the job runs on 3 consecutive days
  Then each rules editor has one notification for it
  When RULE-NB-1 also passes 6 months
  Then each rules editor gets one new notification listing both rules

Scenario: Who is notified [FR-205] (CL-23)
  Then the members of the rules-editor group are notified in the app (no email in the MVP), with a link to the rules administration

Scenario: Public page shows dates, not names [FR-168] [FR-203] (CL-15)
  Then the public page shows the last-verified date of each rule and never the editor's name
```

Dev notes: "Mark verified" runs on the dev `2026.1` with the source "DEV ACCEPTANCE (synthetic)"; "today" is the staff user's local date (Europe/Paris default). The staleness job is invoked once by the suite (`lambda:InvokeFunction` with a test clock override is **not** available on dev: the job uses the real clock), so on dev the suite asserts the job runs, finds no rule stale (fresh dev dates), and writes nothing; the 6-month boundary, the dedupe and the recipients are proven in the depth suite with an injected clock and a fake Cognito group (T038).

---

### Re-run scenarios of earlier slices

| Owner slice | Scenario | Re-run here because |
|---|---|---|
| 005 US-018 | "Pet cards" (FR-042) | the rabies slot now shows the computed status (CL-11) |
| 005 US-025 | "Classification computed and shown", "User override" (FR-063) | the provisional classifier is replaced by the engine; "classification set by you" now appears in the FR-154 explanation (CL-07) |
| 005 US-024 | "Record a vaccination" booster proposal (FR-065) | FR-156 relies on it for rabies (60, 30, 7 days) (CL-13) |
| 007 US-049 | "Booster proposal" (FR-146) | FR-156 relies on it for imported rabies vaccinations (CL-13) |
| 002 US-066 | "Every staff action is audited" (FR-194) | 009 adds 6 staff actions (CL-26) |

### Edge Cases

- Two rabies vaccinations on the same date: ordered by `recordId` (005 rule); the later one is evaluated against the earlier one (booster within validity) (CL-05).
- A vaccination recorded with a date after the evaluated date: ignored for that date (the status "for a given date" only uses facts dated on or before it) (CL-05).
- Leap year: a primary vaccination on 2028-02-08 is valid from 2028-02-29; a birth on 2024-02-29 gives 84 days on 2024-05-23 (calendar-day arithmetic on local dates, never 24-hour multiples) (CL-05, NFR-023).
- Day-21 boundary: valid from = vaccination date + 21 days (day 0 = vaccination date); the status on day 20 is "not yet valid" (CL-05).
- Day-84 boundary: 84 days exactly passes, 83 fails (CL-05).
- Vet-written "valid from" earlier than the computed date: both are shown; the computed (later) date is used (FR-153).
- An earlier vaccination without "valid until" followed by a later one without classification: the later one's classification is "unknown"; the status is "unknown" with the prompt to enter the earlier "valid until" (the 005 `rabies.unknownPrompt` text) (CL-07).
- The identification date is missing (chip recorded without date): RULE-RAB-1 cannot be checked; status "unknown" with the missing data "identification date" (CL-05).
- The pet is archived (deceased or rehomed): the status route still answers for the owner (history); the dashboard does not show archived pets (005 rule) (CL-10).
- Rules version content fails to load (corrupt item, checksum mismatch): the evaluation answers `unknown` with `rules_unavailable`, logs `RulesContentInvalid`, and the dashboard keeps working (CL-11).
- A published version effective in the far future: it only applies to dates on or after its effective date (CL-08).
- Two versions with the same effective date: the one published last wins (corrections) (CL-08).
- A rules editor loses the role while editing: the next request answers 404 (002 staff guard, ≤ 60 s) (CL-25).
- The draft content becomes larger than the stored-content limit (300 KB compressed): the save answers 413 `PAYLOAD_TOO_LARGE` (CL-18).
- Staleness job with no member in the rules-editor group: it logs `RulesStaleNoRecipient` and writes nothing (CL-23).
- A notification recipient deleted their account between the group read and the write: the conditional write fails silently for that user (CL-23).

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| ID | Clarification | FRs |
|---|---|---|
| CL-01 | **Engine package.** New workspace `packages/rules-engine` (`@truffe-pet-health/rules-engine`, pure TypeScript, `sideEffects: false`, no AWS SDK, clock and zone injected; dependencies: `@truffe-pet-health/shared` and `luxon`, both already in the lockfile). It exports `ENGINE_VERSION` (semver string, starts `1.0.0`) and `ENGINE_MAJOR` (`1`), the rule kinds of ADR-0007 as pure functions `(facts, params, ctx) → RuleCheck`, `evaluateRabies(facts, version, ctx)`, `evaluateTravel(facts, version, ctx)` (for 010), `selectVersion(catalog, date)`, `runReferenceCases(content, cases, previousContent?)` and `supportsContent(content)`. Every `RuleCheck` is `{ ruleCode, status: 'pass' \| 'fail' \| 'to_verify' \| 'not_applicable' \| 'unknown', explanationKey, params (dates as YYYY-MM-DD, instants ISO), deadlines?: [], legalBasisRef }`; explanations are i18n keys plus parameters, never sentences (CL-28). | FR-152, FR-153, NFR-028 |
| CL-02 | **Rules version document** (`RulesVersionContentSchema` in `packages/shared/src/rules/version.ts`, strict): `schemaVersion: 1`, `packId: 'eu-internal'`, `engineMajor`, `effectiveFrom` (YYYY-MM-DD), `coverage { origins[], destinations[], notCoveredLink }` (codes: `COUNTRY_CODES` plus `GB-NIR`), `countryZones { <code>: IANA zone }` for every covered destination, `rules { <ruleCode>: { params, title {fr,en}, text {fr,en}, legalBasis [{ citation {fr,en}, celex? }], links [{ label {fr,en}, url }], lastVerified?: { date, by, byName, source } } }` with **exactly** the rule codes the engine knows (`RULE-ID-1`, `RULE-RAB-1` to `RULE-RAB-5`, `RULE-TRV-1`, `RULE-TRV-2`, `RULE-PSP-1`, `RULE-ECH-1`, `RULE-NB-1`, `RULE-YNG-1`), and `nationalNotes [{ noteId, destination, text {fr,en}, legalBasis {fr,en}, link? }]` (RULE-NAT-x, ≤ 100). Parameters per rule (bounds in CL-18): ID-1 `tattooCutoffDate`, `transponderTransitionDate`; RAB-2 `minAgeDays`; RAB-3 `waitingDays`; TRV-1 `species[]`; PSP-1 `transitionDate`, `legacyAcceptedUntil`; ECH-1 `territories[]`, `minHours`, `maxHours`, `species[]`; NB-1 `maxAnimals`; others none. The identity (`version`, `status`, author, publication) is **not** in the content, it is item metadata (data-model §2.2). | FR-200, FR-168, FR-169 |
| CL-03 | **Initial content `2026.1`** (`packages/rules-engine/seed/eu-internal-2026.1.json`, repository content like the legal manifest, ADR-0018): the values of the F-030 and F-031 tables and A-05 (21 days, 84 days, 24-120 h, tattoo cut-off 2011-07-03, transition 2026-04-22, legacy passports until 2028-01-01, 5 animals, territories FI, IE, MT, NO, GB-NIR), covered destinations EU-27 + GB-NIR + NO (A-04), origins EU-27, the country-zone map, the citations **as written in the product definition**, FR/EN plain texts, the France category-1 dog national note, `effectiveFrom: 2026-04-22`, and **no `lastVerified`** on any rule. Every official link is marked in the sources document `docs/rules/eu-internal-2026.1-sources.md` with its status "to verify" (OQ-2). Nothing in the seed is presented as verified law. | FR-200, FR-168, NFR-028 |
| CL-04 | **Rabies facts** loaded for a pet (`services/api/src/rules/rabies-facts.ts`): `META` (`species`, `birthDate` exact or `{ month, approximate: true }`, `status`), `IDENT` (`type`, `date`), and the rabies vaccinations from the 005 LSI2 query (`recordId`, `date`, `validFrom?`, `validUntil?`, `rabiesClassification?`), all strongly consistent (FR-157). Records are the owner's confirmed data only (manual or confirmed import, never proposals). | FR-152, FR-153, FR-157 |
| CL-05 | **Rabies algorithm** (`evaluateRabies`, date D, version V): (1) **RULE-ID-1**: no identification → `unknown` (missing `identification`); microchip → pass (chips implanted before `transponderTransitionDate` remain valid: pass with that note); tattoo with date < `tattooCutoffDate` → `to_verify` ("legibility to verify", OQ-12); tattoo on or after the cut-off, or without date → `fail` → status `invalid` RULE-ID-1. (2) Vaccinations with `date ≤ D`, sorted by `date` then `recordId`. For each: **RULE-RAB-1** pass when identification date ≤ vaccination date, `unknown` when the identification date is missing (status `unknown`, missing `identification_date`), else fail; **RULE-RAB-2**: exact birth date → pass when `days(birth, vaccination) ≥ minAgeDays` else fail; approximate month M → `fail` when even the earliest possible birth day is too late (`days(firstDayOf(M), vaccination) < minAgeDays`), else `to_verify` (FR-153: always "to verify", even when every day of M would pass); missing birth date → status `unknown` (missing `birth_date`, OQ-3). A vaccination failing RAB-1 or RAB-2 **does not count** (listed with its failed rule). (3) The counting vaccinations form a chain (CL-07): each gets a classification and a validity window `[validFrom, validUntil]`. **RULE-RAB-3**: primary (single or dose 2) → `computedValidFrom = date + waitingDays` (calendar days on local dates, day 0 = vaccination date); dose 1 without a later dose 2 → no window (status `unknown`, missing `primary_dose_2`, OQ-6); a vet-written `validFrom` → `validFrom = max(computed, vetWritten)` and both are returned (FR-153). **RULE-RAB-4**: booster given while the previous window covers its date (`prev.validFrom ≤ date ≤ prev.validUntil`, or during the previous primary's waiting period, OQ-11) → `validFrom = prev.validFrom` (continuous, "no waiting period"); given after `prev.validUntil` → treated as a new primary (RAB-3). **RULE-RAB-5**: `validUntil` = the vet-written date only; never computed. (4) Status at D from the latest counting vaccination L with its window and the previous window (CL-06). Leap years and month ends follow Luxon calendar arithmetic on `YYYY-MM-DD` values (no time of day, no time zone in rabies arithmetic). | FR-152, FR-153, FR-155, NFR-023 |
| CL-06 | **Status values and precedence** (`RabiesStatusValue`): `invalid` (ID-1 failed; or every rabies vaccination dated ≤ D fails RAB-1/RAB-2: `failedRule` = the rule of the latest failing one, with the action "a new vaccination after identification / at 12 weeks or older is needed, to discuss with your vet"), `unknown` (`missing[]` ∈ `rules_unavailable`, `identification`, `identification_date`, `birth_date`, `rabies_vaccination`, `valid_until`, `previous_valid_until`, `primary_dose_2`; FR-155 prompt when `valid_until` is missing on L, "no duration is assumed"), `not_yet_valid` (`validFrom`; only when no earlier window covers D), `valid` (`validFrom ≤ D ≤ validUntil`; `validUntil`, `daysLeft = days(D, validUntil)` ≥ 0), `expired` (`D > validUntil` of the last window: `endedOn = validUntil`). **"Valid until" is inclusive** (the status on the "valid until" date is `valid`, 0 days left; OQ-5). Every result also carries `checks[]` (per vaccination and per rule, with dates and the "does not count" flag), `toVerify[]` (age or tattoo checks to verify), `vaccinationId` of L, `computedValidFrom`, `vetValidFrom?`. | FR-152, FR-153, FR-154, FR-155 |
| CL-07 | **Classification** (FR-063 with FR-153). The engine computes the chain classification of each counting vaccination: `booster` when RAB-4 continuity holds, else `primary`; `unknown` when the previous counting vaccination has no `validUntil`. The owner's `rabiesClassification` is used as input: `primary_single`/`primary_dose_2` → primary (RAB-3); `primary_dose_1` → first dose (CL-05); `booster` with a covering previous window → continuous; `booster` with **no** previous counting vaccination recorded → window `validFrom = max(date, vetValidFrom)` and the check `RULE-RAB-4` = `to_verify` ("previous vaccination not recorded: continuity to verify", OQ-4); `booster` after the previous window ended → evaluated as a primary (the rule wins) with the explanation "classified as booster by you, but the previous validity ended on {date}: counted as a new primary vaccination". The explanation always shows "classification set by you" for an owner value. `packages/shared/src/records/rabies-classification.ts` is replaced by a thin adapter over the engine chain with the same `classifyRabies(history, record)` signature and `provisional = false`; the record view keeps `{ value, source, provisional }` (005 CL-04) with `provisional: false`. | FR-153, FR-063 |
| CL-08 | **Version selection** (FR-169, `selectVersion`): among published versions, the one with the greatest `(effectiveFrom, publishedAt)` such that `effectiveFrom ≤ D` → `selection: 'effective'`. If none (D before every effective date), the **current** version (the one selected for today in Europe/Paris) → `selection: 'current_fallback'`, labelled "current rules version (no version was in force on that date)"; if no version is effective today either (only future versions), the earliest published → `current_fallback`. If no version is published at all → status `unknown` with `missing: ['rules_unavailable']` ("Rules being verified"). Selection reads the `RulesCatalog` item (data-model §2.1), never a draft. Every result carries `rules { packId, version, selection, effectiveFrom, lastVerifiedOn, stale }`. Rabies statuses are computed on read and not stored, so "recorded with each saved result" applies to 010's saved travel results; 009's evaluation returns the version so 010 stores it. | FR-169, FR-152 |
| CL-09 | **DISC-4 values and staleness.** `lastVerifiedOn` = the **oldest** effective last-verified date among the rules **used** by the result (rabies: ID-1, RAB-1 to RAB-5; OQ-7). The effective last-verified date of a rule = the later of the content's `lastVerified.date` and the newest verification recorded for that version (FR-203). `stale = true` when any rule used has an effective last-verified date before `today − 12 months` (calendar months, today in the owner's zone; a missing date counts as stale). The warning text is "These rules may be outdated: check the official source" with the link of the stale rule. DISC-4 is shown under every rabies result with `{v}` = `version` and `{date}` = `lastVerifiedOn` in the user's date format; when `selection = current_fallback` the label of CL-08 is shown above it. | FR-170, FR-154, FR-169 |
| CL-10 | **Rabies status API.** `GET /v1/pets/{petId}/rabies-status?date=YYYY-MM-DD` (Lambda `api-records`, JWT + session guard, owner check → 404, `Cache-Control: no-store`). `date` optional (default: today in the owner's time zone), range 2000-01-01 to today + 5 years (400 `out_of_range`). Answers `RabiesStatus` (contract): `petId`, `date`, `status`, `validFrom?`, `validUntil?`, `daysLeft?`, `endedOn?`, `failedRule?`, `missing[]`, `actions[]` (`add_identification`, `add_birth_date`, `add_vaccination`, `import_passport`, `enter_valid_until`, `discuss_with_vet`), `checks[]`, `toVerify[]`, `rules`, `computedAt`. Archived pets are answered (history); deleting pets answer 404 (003 rule). Reads: CL-04 + the catalogue (CL-14); target ≤ 300 ms p95 warm (NFR-004 ≤ 1 s). | FR-152, FR-154, FR-155, NFR-004 |
| CL-11 | **Compact slot on the dashboard and the health status.** `RabiesSlotSchema` becomes `{ status, validUntil?, daysLeft?, validFrom?, endedOn?, failedRule?, missing?, rulesVersion?, stale? }` (additive: `status` widens from `'unknown'` to the 5 values; every new field optional, so 005 clients keep parsing). `GET /v1/dashboard` (`api-reminders`) computes it for today for each active pet shown (≤ 20, 005 `DASHBOARD_LIMITS.pets`) with ≤ 5 pets in parallel; `GET /v1/pets/{petId}/health-status` (`api-records`) for today. A failure to evaluate one pet (catalogue or content error, throttling after retries) gives that pet `{ status: 'unknown', missing: ['rules_unavailable'] }` and logs `RabiesEvaluationFailed { petId, reason }`; the response never fails because of the rabies slot. Card text: "Rabies: valid until {date} ({days} days left)", "Rabies: not yet valid, valid from {date}", "Rabies: expired on {date}", "Rabies: invalid ({rule})", "Rabies: unknown", each with an icon (never colour alone) and a link to the pet profile panel. | FR-154, FR-042 |
| CL-12 | **Pet-profile rabies panel** (FR-154): status badge and sentence (CL-06/CL-11 texts with the long forms of the Gherkin), "valid until" and days remaining, the explanation as a list of checks per vaccination (rule code, plain label, passed / failed / to verify / does not count, the dates used: chip date, age in weeks at vaccination, computed and vet-written valid-from, valid-until), the classification line ("booster (computed)" or the owner's value + "classification set by you"), the legal basis of each rule (citation and link from the version), the rules version, the stale warning (CL-09), DISC-4, actions for `missing[]` (links to the 003 identification form, the pet form, the 005 vaccination form, the 007 import wizard), and a "Status on another date" date field that re-queries with `?date=`. Replaces nothing of the 005 "Vaccination status" section (rabies stays listed there per valence, 005 CL-06). | FR-154, FR-155, NFR-022 |
| CL-13 | **FR-156 booster proposal.** Already built: FR-065 proposes at save a booster reminder due on a future "valid until" with rabies leads `[60, 30, 7]` (`records/valences.ts`), and FR-146 proposes one per confirmed future "valid until" after an import (007). 009 adds no code unless the verification task (T033) finds a gap; it adds the FR-156 acceptance evidence (005 save path on dev, 007 import path in depth tests with the fake extractor) and an invariant test that both paths use `defaultBoosterLeads(['rabies']) = [60, 30, 7]`. | FR-156, FR-065, FR-146 |
| CL-14 | **Recompute and caches** (FR-157). The status is computed on every read from strongly consistent pet data: a change of identification, birth date or rabies record is visible in the next request. Rules: the `RulesCatalog` item is cached ≤ 10 s per container (eventually consistent `GetItem`); version content is cached for the container lifetime by `contentSha256` (immutable once published) and checked against the stored checksum on load. A publication is therefore applied to every rabies read within ≤ 10 s, with no fan-out job. `Pet.rabiesSnapshot` is **not written** (data-model open point 3 closed: no snapshot, nothing to refresh). | FR-157, FR-204, NFR-004 |
| CL-15 | **Public "Rules and sources"** (FR-168). Route `GET /v1/public/rules?lang=fr\|en` (Lambda `api-rules`, **no authorizer**, route throttle rate 5 / burst 10, `Cache-Control: public, max-age=300`) returns the version in force today (CL-08) and, if any, the next scheduled published version (`upcoming`, effective date only and its rules): per rule its code, title and plain text in the requested language, its parameters with labels, legal-basis citations, official links, effective date of the version, effective last-verified date (never the editor's name or `sub`), and the national notes; `version`, `effectiveFrom`, `publishedAt`. When nothing is published it answers 200 `{ status: 'not_published' }` and the page says "The rules are being verified. No result is computed until they are published." Web page `/rules` (public route, lazy, no sign-in; linked from the footer, the landing page and every DISC-4 block), FR/EN by the 001 language rules, headings per rule, `lang` attribute on mixed content, 320 px, keyboard, external links with `rel="noopener noreferrer"` and an "external site" label. Drafts are never returned. | FR-168, FR-170, NFR-022, NFR-023 |
| CL-16 | **Admin overview and version read** (`api-rules`, staff guard roles `rules-editor` and `admin`; others 404). `GET /v1/admin/rules` → `{ packId, engine { version, major }, current, versions[] (published: version, effectiveFrom, publishedAt, publishedByName, withFailures, state: 'in_force' \| 'scheduled' \| 'superseded'), draft (version, basedOn, updatedAt, updatedByName, latestRun?) \| null, staleness { sixMonths[], twelveMonths[] } (rule codes of the version in force with their last-verified date) }`. `GET /v1/admin/rules/versions/{version}` → the full content, metadata, the effective last-verified date per rule with its latest verification (date, editor name, source), the latest run of a draft, and an `ETag: "v<n>"` for a draft. `state` is derived (in force = selected for today; scheduled = effective in the future; superseded = otherwise); published content never changes (FR-202). | FR-202, FR-203, FR-205 |
| CL-17 | **Draft creation** (`POST /v1/admin/rules/drafts`, body `{ basedOn?: version }`, default: the version in force, else the newest published, else the bundled seed `2026.1`). **One open draft per pack** (OQ-10): a second create answers 409 `RESOURCE_READ_ONLY { reason: 'draft_exists', version }`. The new version id is assigned by the server: `<year of creation, Europe/Paris>.<n>` with `n` = 1 + the highest `n` of that year in the catalogue's `usedVersions` (published and discarded drafts: ids are never reused); the draft created from the bundled seed is always `2026.1` (the seed's own id) unless that id is already used, then the creation rule applies. The draft content is a copy of the base content (including its `lastVerified` values). `DELETE /v1/admin/rules/drafts/{version}` (`If-Match`) discards a draft (item deleted, catalogue draft cleared, the id kept as used). Both are audited. | FR-200 |
| CL-18 | **Draft edit** (`PUT /v1/admin/rules/drafts/{version}`, `If-Match: "v<n>"`, body = the whole content of CL-02 + `reason?` ≤ 500): validated by the strict schema; unknown or missing rule codes → 400 `unknown_rule` / `missing_rule` (rule kinds come from the engine, CL-21); bounds: `waitingDays` 0-90, `minAgeDays` 0-365, `minHours` 0-240 and `maxHours` `minHours`-240, `maxAnimals` 1-20, dates valid `YYYY-MM-DD` between 2000-01-01 and 2100-12-31, `transitionDate < legacyAcceptedUntil`, country codes in `COUNTRY_CODES ∪ {GB-NIR}` (`unknown_country`), every destination has a zone (`missing_zone`) that is a valid IANA zone, texts 1-2,000 code points FR and EN both required (`missing_translation`), plain text only (control characters removed, no `<` `>`), links `https:` only, ≤ 500 characters, no credentials; `lastVerified.date` ≤ today and `source` 3-200 characters; `lastVerified.by`/`byName` are set by the server to the editor when the date or source changes (never trusted from the client). FR texts are normalised to the project typography (U+00A0 inside « », before `:`, `;`, `!`, `?`). Over 300 KB compressed → 413 `PAYLOAD_TOO_LARGE`. Published or discarded → 409 `RESOURCE_READ_ONLY { reason: 'version_published' \| 'draft_not_found' }` with the action "create a new draft" (FR-202). Stale `If-Match` → 409 `VERSION_CONFLICT` with `details.current`. An identical body → 400 `no_changes`. | FR-200, FR-202 |
| CL-19 | **Immutability and history** (FR-202). A published version item is never updated (every update expression is conditioned `#status = :draft`); there is no unpublish. History = `GET /v1/admin/rules` `versions[]` plus `GET /v1/admin/rules/versions/{version}` read-only (with the justification text for editors). A newer version supersedes an older one only by selection (CL-08). | FR-202 |
| CL-20 | **Reference cases** (FR-201, NFR-028). Repository fixtures `packages/rules-engine/fixtures/reference-cases/*.json` (≥ 40 at launch; this spec requires ≥ 48, list in plan.md "Reference case catalogue"), each `{ caseId, title, kind: 'rabies' \| 'travel', facts, evaluate { date } \| { trip }, expected { status \| overall, checks { <ruleCode>: status }, dates? } }` with synthetic data only. They cover every Gherkin value of US-051, US-055 (version by date with 2026.1 / 2027.1 catalogue fixtures), and the F-031 boundaries for 010 (24 h and 120 h, DST in Europe/Dublin, direct movement exemption, 01/01/2028 passport boundary, cats and ferrets, 5 and 6 animals, young animal). CI runs them against the bundled seed on every engine change. `POST /v1/admin/rules/drafts/{version}/runs` runs them **synchronously** against the draft content and against the version in force (or the draft's base), and answers `{ runId, contentSha256, engineVersion, comparedWith, passed, failed, differs, total, results[] { caseId, title, kind, status: 'passed' \| 'failed', differs, expected, actual (summary) } }`; "differs" = the draft's actual result is not equal to the compared version's actual result. The run is stored (data-model §2.4). Cases are not editable in the back office (OQ-9). | FR-201, NFR-028 |
| CL-21 | **Publication** (`POST /v1/admin/rules/drafts/{version}/publish`, `If-Match`, body `{ runId, justification? }`). Gates, in order, each refusing with nothing written: the run `runId` exists for this draft and its `contentSha256` equals the draft's (else 409 `RESOURCE_READ_ONLY { reason: 'run_required' }`); `content.engineMajor = ENGINE_MAJOR` and `supportsContent(content)` (else 409 `{ reason: 'engine_incompatible' }`, "this rules version needs a software update"); every rule has `lastVerified { date, source }` (else 400 `not_verified` on each rule path, A-05); `failed > 0` requires `justification` 10-1,000 code points (else 400 `justification_required`). Then **one transaction** (data-model §3): Update the draft item to `published` (condition `#status = :draft AND #version = :v AND contentSha256 = :sha`), Update the catalogue (append the version entry, clear the draft, condition on its `catalogVersion`), Put the audit entry `rules.version_published` (details: pack, version, effectiveFrom, passed, failed, differs, `withFailures`; the justification text in `details.justification`, audit only). `publishedAt` = the transaction instant. The response is the version view with `state`. A `ClientRequestToken` makes a retry after a lost response idempotent (008 rule). | FR-201, FR-202, FR-204 |
| CL-22 | **Mark verified** (FR-203, `POST /v1/admin/rules/versions/{version}/verifications`, body `{ ruleCodes[1..12], source 3-200, note? ≤ 500 }`, `Idempotency-Key`). Only the version **in force** today (else 409 `RESOURCE_READ_ONLY { reason: 'not_in_force' }`; drafts carry dates in their content, CL-18). The date is the editor's local today (profile time zone, Europe/Paris default). One transaction: Put one `VERIFY#` item per rule (history, permanent), Update the catalogue verification overlay for that version (condition `catalogVersion`), Put the audit entry `rules.verified` (rule codes, source). No new version, no content change. "Recorded with my name": `byName` = the editor's display name from their `PROFILE` (002), else "Rules editor"; shown in the back office only (never on the public page or in results, OQ-13). | FR-203 |
| CL-23 | **Staleness notice** (FR-205, Lambda `rules-staleness-job`, EventBridge Scheduler daily 06:00 Europe/Paris, owner cost decision CD-1). It reads the catalogue and the version in force, finds rules whose effective last-verified date is on or before `today − 6 months` (calendar months, Europe/Paris; missing = stale), lists the members of the Cognito group `rules-editor` (`ListUsersInGroup`, paged, `sub` only), and writes for each member one in-app notification `rules_stale` (`titleKey` `notifications.rulesStale.title`, params `{ count, rules: 'RULE-ECH-1, RULE-NB-1', version }`, link `/admin/rules`) with a deterministic id from `(member, version, sorted stale rule codes with their dates)`, so the same stale set is notified once per member and a new stale rule triggers one new notification (OQ-8). No email (OQ-1). The back office overview also shows the 6- and 12-month lists (CL-16) whatever the job. If CD-1 is turned off by config, the schedule is not created and FR-205 is met by the back office list only (degraded, recorded). Logs: `RulesStalenessChecked { version, staleCount, recipients, written }`. | FR-205, NFR-028 |
| CL-24 | **Re-evaluation on publication** (FR-204). Rabies statuses: computed on read with the ≤ 10 s catalogue cache (CL-14), so every status after a publication uses the new selection; nothing is stored, nothing is fanned out. Travel plans (010): the publication changes the `RulesCatalog` item, whose stream MODIFY event is the signal 010's `trip-reevaluator` consumes (one more filter pattern on the existing stream consumer of 010, data-model §5, no new resource in 009). The publish handler also logs `RulesVersionPublished { packId, version, effectiveFrom }`. | FR-204, FR-157 |
| CL-25 | **Roles and access.** Admin routes `/v1/admin/rules*`: staff guard roles `rules-editor` and `admin` (matrix: both "Yes"), others (support only, non-staff, staff without MFA) 404. `GET /v1/admin/me` capabilities gain `rulesCatalog` (additive); the back office navigation entry "Rules" replaces the 002 `RulesPlaceholder` for these roles. The public route has no authorizer. The rabies route is a user route (owner only); staff never read pet data. | FR-200, FR-203, NFR-010, NFR-013 |
| CL-26 | **Audit actions** (`packages/shared/src/governance/audit-actions.ts`, merged into `AuditAction`): `rules.draft_created`, `rules.draft_updated` (changed top-level sections and rule codes, never texts), `rules.draft_discarded`, `rules.cases_run` (passed, failed, differs), `rules.version_published` (CL-21), `rules.verified` (CL-22); target type `rules`, target id `<packId>/<version>`. Written in the same transaction as the change (008 pattern), or before the response for the run. The staleness job writes no audit entry (system, logged). | FR-201, FR-203, FR-194, NFR-014 |
| CL-27 | **Rate limits.** Admin writes (`POST drafts`, `PUT`, `DELETE`, `publish`, `verifications`): scope `rules-admin-write-sub` 60/hour; runs: `rules-run-sub` 30/hour (429 `RATE_LIMITED` with `Retry-After`). Public route: HTTP API route throttle (rate 5 / burst 10) plus the 300 s client cache. The rabies route uses the 005 records read limits (none per route beyond the stage throttle). | NFR-011 |
| CL-28 | **i18n.** New namespace `rules` (status sentences long and short, check labels, "does not count", "to verify", missing-data prompts including FR-155 "Enter the 'valid until' date as written in the passport", actions, classification lines, stale warning, fallback label, DISC-4 already in `legal`, public page, back office: overview, versions, draft editor field labels and errors, runs, publish, verify); additions to `dashboard` (card texts), `notifications` (`rulesStale`), `errors` (new reasons and issue codes), `admin` (navigation). FR and EN complete; French typography with U+00A0 (« », before `:` `;` `!` `?`). Rule texts, citations and national notes are **content** of the version (FR/EN required by the schema), not i18n catalogue entries; their FR typography is normalised at save (CL-18) and checked by a test on the seed. Dates through `useUserFormat()`. | NFR-023, FR-168, FR-154 |
| CL-29 | **Back office screens** (rules-editor, admin): "Rules" overview (version in force, scheduled, history, draft card, staleness lists, engine version, a link to the 008 inbox filtered on "Rule error"); version view (read-only, every rule with parameters, texts FR/EN, legal basis, links, last verified with editor name and source, verification history, "Mark verified" for the version in force); draft editor (sections: coverage and country zones, per-rule parameters, legal basis and links, FR/EN texts, last verified per rule, national notes, effective date; inline field errors from the server issues; save with `If-Match` and the 002 conflict dialog; discard); run results (counts, filter failed / differs, expected vs actual per case); publish dialog (run summary, justification required when failures, confirmation). All follow the 002 layout, keyboard, 320 px and 44 px rules. | FR-200 to FR-203, NFR-022 |
| CL-30 | **Log hygiene.** Logs of `api-rules`, `rules-staleness-job` and the changed `api-records`/`api-reminders` paths carry ids, rule codes, versions, statuses, counts and outcome codes only: never pet data values (dates of birth, chip dates or numbers), rule texts, justifications, sources typed by staff or display names. | NFR-014, NFR-021 |
| CL-31 | **003 provisional parameters.** `packages/shared/src/pets/rule-params.ts` (tattoo cut-off, passport transition, legacy acceptance) stays for the 003 identification and passport hints until 010 replaces them with the published version (passport acceptance is F-031). An invariant test asserts that the seed `2026.1` parameters equal the 003 provisional values, so the hints and the engine never disagree before 010. | FR-153 (with 003 FR-049, FR-050) |
| CL-32 | **Dev acceptance protocol.** Sign-ups ≤ 2 per run (target 1: the staff user; the owner is the reused 005/007 main user; check the Cognito email budget first). Dev rules data: the **first** run creates the draft `2026.1` from the seed, sets every rule's last-verified date to the run date with the source "DEV ACCEPTANCE (synthetic, not a legal verification)", runs the cases and publishes it (dev only; prod never receives it, ADR-0016 shared account: the suite refuses any table name without `-dev-`). Later runs reuse it. Each run publishes **at most one** further version, always with `effectiveFrom = 2099-12-31` so today's results on dev never change. Mark-verified runs on the version in force. The staff user is created per run with `ACCEPTANCE_STAFF_BOOTSTRAP=1` and deleted at the end (002/008 pattern). Pets and records created by the suite are deleted at the end; "Rex" is never deleted. Every request has a timeout; no unbounded loop. | NFR-032 |
| CL-33 | **Access control.** `GET /v1/pets/{petId}/rabies-status` answers 404 for another user's pet (005 ownership helper). Every `/v1/admin/rules*` route answers 404 to non-staff, to staff without the role and to staff without MFA. The cross-account registry gains the rabies route and the 8 admin routes. | NFR-010, FR-190 |

### Open questions (each has a proposed default; none blocks)

| ID | Question | Proposed default (used by the build) |
|---|---|---|
| OQ-1 | SES sender (global) | Off. The FR-205 staleness notice is in-app only; no 009 step sends email. |
| OQ-2 | **Legal content of the initial rules version** (values, the exact EUR-Lex references of Del. Reg. (EU) 2026/131, 2026/132, 2026/133, Impl. Reg. (EU) 2026/705 and the transitional provisions of 576/2013 and 577/2013, official links, FR/EN plain texts, the France category-1 note) | **Owner / rules editor must verify against EUR-Lex before the first prod publication (A-05).** Safe default: the seed is shipped as an **unpublishable draft** (no rule has a last-verified date, CL-21 refuses publication), every link is listed "to verify" in `docs/rules/eu-internal-2026.1-sources.md`, and until a version is published prod shows "Rules being verified" (status `unknown`). Nothing is invented: values and citations are copied from the product definition. Hand-off to 011 (launch check). |
| OQ-3 | Missing date of birth | Status `unknown` with the missing data "date of birth" and the action "add the date of birth or an approximate month" (an approximate month gives "to verify", FR-153). Safer than assuming the age check passed. |
| OQ-4 | The owner marks a vaccination "booster" but no earlier rabies vaccination is recorded | The validity window starts at the vaccination date (or the vet-written "valid from" if later) and the continuity check is "to verify" ("previous vaccination not recorded"). A "booster" given after the previous validity ended is evaluated as a new primary (RULE-RAB-4 wins) and the explanation says so. Legal reading to confirm by the rules editor. |
| OQ-5 | Is the "valid until" date itself valid? | Yes, inclusive (valid through that day; 0 days left on that day). To confirm by the rules editor. |
| OQ-6 | Dose 1 of a two-dose primary protocol without dose 2 | No validity: status `unknown` with "second dose of the primary protocol not recorded" (RULE-RAB-3: validity starts after completion). |
| OQ-7 | Which date does DISC-4 show when the rules used have different last-verified dates? | The oldest one (conservative). |
| OQ-8 | Who receives the staleness notice, and how often? | Members of the `rules-editor` Cognito group (admins who are not in the group are not notified; they see the back office list). One notification per member per distinct set of stale rules; no daily repetition. |
| OQ-9 | Can rules editors add reference cases in the back office? | Not in the MVP: cases are repository fixtures (reviewed with the engine). Editors propose new cases through feedback or a pull request. |
| OQ-10 | Several drafts at once? | One open draft per pack. |
| OQ-11 | A booster given during the 21-day wait of a primary vaccination | Treated as a booster within the previous protocol: the window keeps the primary's "valid from" (no second wait). Legal reading to confirm by the rules editor. |
| OQ-12 | Tattoo legibility is not recorded by 003 | A tattoo applied before the cut-off gives RULE-ID-1 "to verify (legibility)"; the status is computed and carries the "to verify" note. |
| OQ-13 | Show the editor's name publicly? | No. The public page and results show dates and sources only; names are back office only. |
| OQ-14 | Prod at launch has no published version until the owner verifies (OQ-2) | Accepted: rabies statuses show "Rules being verified" in prod until the first publication; 011 checks the publication before the public launch. |

### Functional requirements of this slice

FR-152 to FR-157, FR-168 to FR-170 and FR-200 to FR-205 as copied above, with CL-01 to CL-33.

### Key Entities _(details in data-model.md)_

- **RulesCatalog** (`RULES#<packId>/CATALOG`): published versions index, open draft pointer, verification overlay, `catalogVersion`. First writer 009 (`api-rules`). New in v1.12.
- **RulesVersion** (`RULES#<packId>/VER#<yyyy.nnnn>`): draft or published content (gzip), checksum, metadata. First writer 009.
- **RulesVerification** (`RULES#<packId>/VERIFY#<yyyy.nnnn>#<ruleCode>#<verifiedAt>`): history of FR-203. First writer 009.
- **ReferenceCaseRun** (`RULES#<packId>/RUN#<yyyy.nnnn>#<runAt>`): stored run results. First writer 009.
- **Notification** (004) type `rules_stale` in the editors' partitions.
- **AuditEntry** (002): 6 new `rules.*` actions.
- Not written: `RulesVerificationState`, `ReferenceCase` items, `Pet.rabiesSnapshot`, `LSI1SK` on rules versions (replaced by the catalogue, data-model §1).

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-009-001**: the engine passes 100 % of ≥ 48 reference cases in CI (NFR-028 asks ≥ 40), including each boundary listed in NFR-028, and every Gherkin value of US-051 and US-055.
- **SC-009-002**: the rabies status route answers in ≤ 300 ms p95 warm and ≤ 1 s p95 including the catalogue miss on dev (NFR-004; measured in T048 over ≥ 20 requests).
- **SC-009-003**: 0 published versions changed after publication (every update conditioned on `draft`; depth test tries all 5 write paths on a published item).
- **SC-009-004**: after a publication, 100 % of rabies reads issued more than 10 s later use the new selection (depth test with an injected clock and the cache).
- **SC-009-005**: 0 publications without a run on the current content, without verification dates, with an incompatible engine major, or with failures and no justification (depth test of every gate).
- **SC-009-006**: dev idle cost added by 009 ≤ USD 0.01/month: no new alarm, custom metric, metric filter, queue, state machine, stream consumer, provisioned or reserved concurrency (synth assertion); the only schedule is CD-1 (1 invocation/day); 0 Bedrock and 0 SES calls.
- **SC-009-007**: FR and EN catalogues complete; axe reports 0 violations on the rabies panel, the dashboard card, the public page and the rules back office screens at 320 px and desktop in both languages; every flow is keyboard operable.
- **SC-009-008**: the full Playwright suite passes on the 4 projects (chromium, firefox, webkit, mobile-320) before the PR, because 009 changes the dashboard card, the pet profile, the footer and the back office navigation.
