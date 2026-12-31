# Feature Specification: Travel readiness, trip re-evaluation and travel deadline reminders

**Feature Branch**: `010-travel-readiness`
**Created**: 2026-12-31
**Status**: Ready for implementation. No blocking product question: every open question (OQ-1 to OQ-17 below) has a default that the build uses, and the owner checks them at the end of the project. Owner **cost decisions** CD-1 to CD-4 are in plan.md "Owner decisions and cost gate": only CD-1 (the DynamoDB stream consumer that FR-164 needs, pay-per-use, numbers stated) is ON by default; the SQS fan-out, the alarm and the daily refresh schedule are OFF. SES stays off (OQ-1): trip-change emails use the existing 004 email path, which is disabled by config, so delivery is ENVIRONMENT-BLOCKED as in 004. **No Bedrock**. No domain.
**Input**: Feature map row 10 (`docs/architecture/feature-map.md`): F-031, F-033, F-010 (FR-046); FR-046, FR-158 to FR-167, FR-171, FR-172; US-052, US-053, US-054, US-056; depends on 009 and 004. Product definition (F-031 regulatory rules table, J4 journey, F-033, F-010 US-018 "Trips and pending imports", DISC-4, Roles & permissions "Travel plans and rabies status", entities "Travel plan" and "Check result", A-04, A-05, A-06, A-14, NFR-001, NFR-004, NFR-010, NFR-011, NFR-013, NFR-014, NFR-019, NFR-020, NFR-022, NFR-023, NFR-024, NFR-028, NFR-031, NFR-032, NFR-034). Architecture §5 (travel context: `api-travel`, `trip-reevaluator`), §8.2 AP-33 to AP-35, §11.4 (time zones), §12 (export and purge registry, `pet-purge` `trips` unit), §13 (+ 009 amendment), §14 (cost), §16. Global data model v1.12 §4.1 (`TravelPlan`, `CheckResult`), §4.2 (`PetTripLink`), §6 AP-33 to AP-35, §12, §14 (stream consumers, `trip-reevaluator` filters), §17 point 4 (`TRIP_HORIZON_MONTHS`). ADR-0003 (async jobs), ADR-0006 (sweep), ADR-0007 (+ 009 amendment), ADR-0016, ADR-0017. The 009 hand-offs (`docs/quality/009-rabies-rules-engine/qa-report.md` "To 010", spec-compliance I-4, code-review CR-10, orchestrator notes T015). The 004 reminder model (`reminders/series.ts` `createSeries`, `sourceTripId`, category `travel`), notification writer (`notifications/write.ts`) and sweep sender; the 005 dashboard reserved `trips` slot and antiparasitic records (`type: echinococcus`, `administeredBy`, `time`); the 003 identification and passport; the 002 export and purge registry.

## Scope and traceability notes

- **Owned here** (feature map, allocation rule 1): FR-046 (F-010), FR-158 to FR-167 (F-031), FR-171, FR-172 (F-033); US-052, US-053, US-054, US-056. Each appears in exactly one slice (this one).
- **Hand-offs from 009 delivered and traced here** (009 QA "To 010", recorded in the traceability matrix):
  - **H-1** the **trip half of FR-204** (US-068 "Re-evaluation"): publishing a rules version re-evaluates upcoming trips and notifies users whose result changed (CL-17, CL-18).
  - **H-2** US-055 **"Version by date" for a trip** and FR-169 **"recorded with the result"** (FR-164): every travel check stores the rules version it used, its selection and its result (CL-09, CL-12).
  - **H-3** **FR-169 travel acceptance**: all 20 travel reference cases of 009 run through the 010 service path, with the worst-item-wins rule, RULE-ECH-1 and RULE-NB-1, and 010 confirms (or changes, with the reason) the 009 interpretations (CL-04, OQ-3 to OQ-7).
  - **H-4** the **stale-rules warning** (FR-170) on a travel result, including RULE-ECH-1 at 13 months (CL-10).
  - **H-5** code review **CR-10**: every 010 API instant needs `Z` or an offset, through the engine's `parseInstant` (CL-07).
  - **H-6** allocation rule 4: every new entity is registered in the export and purge registries and in the cross-account suite (NFR-010) (CL-26, CL-27).
  - The `rules:check.<code>.<reason>` i18n keys of the travel kinds (009 T015 note) (CL-24).
- **What earlier slices already deliver and 010 builds on** (no re-implementation):
  - 009: the pure engine `packages/rules-engine` with the travel kinds (`evaluateTravel`, `rabiesEvaluatorFor`, `worstStatus`, RULE-TRV-1, RULE-TRV-2, RULE-PSP-1, RULE-ECH-1 with real elapsed hours, RULE-NB-1, RULE-YNG-1, RULE-NAT-x), version selection (`selectVersion`), staleness (`rulesUsed`, `isStale`), the 20 travel reference cases, the shared rules service (`services/api/src/rules/catalog.ts` `readCatalog`, `resolveEngineVersion`, `RULES_TIME_ZONE`; `rabies-facts.ts`), the `RulesCatalog` item whose MODIFY is the publication signal, DISC-4, `StaleWarning`, `CheckList`.
  - 004: reminder series and occurrences (`createSeries` with `sourceTripId`, category `travel`), the notification centre and `writeNotification`, the sweep and its email path (disabled while OQ-1 holds), the calendar.
  - 005: antiparasitic records with `type: echinococcus`, `administeredBy` (`owner` / `vet`), `date` and `time` (FR-069 warning), rabies vaccinations, the dashboard with the reserved optional `trips` array.
  - 003: pets (species, birth date, status, French category), identification, passport (model derived, override "older or unknown"), the `pet-purge` state machine with a `trips` unit that is a no-op until 010.
  - 002: export and purge registry (`TravelPlan`, `CheckResult`, `PetTripLink` entries already declared), cross-account suite.
- **What 010 adds**: an engine minor release (1.1.0: FR-160 checklist mapping, FR-161 deadlines for rabies and passport, RULE-TRV-2 "cannot determine" on missing rabies data) with new reference cases; the `api-travel` Lambda (coverage, quick check, travel plans CRUD, results history, deadline reminders); the `trip-reevaluator` Lambda (DynamoDB stream consumer for pet data changes and rules publication, publication fan-out by an asynchronous self-invoked chain); trip-change notifications; the default trip reminders and the calendar trip layer; the dashboard trips card; web pages (trip wizard, quick check, checklist, trips list and detail, "Create reminders"); the 005 antiparasitic record `timeZone` field (OQ-2); the `trips` unit of `pet-purge`.
- **Re-run scenarios of earlier slices** (allocation rule 3): **005 US-018 "Trips and pending imports"** (the FR-046 half: the trip with its readiness status on the dashboard; the FR-047 half is 007); **009 US-068 "Re-evaluation"** (trip half, H-1); **009 US-055 "Version by date"** (trip form, H-2) and **"Stale rules warning"** (travel result, H-4); **005 US-026 "Owner-administered echinococcus"** (FR-069: the travel checker does not count it, also US-052 scenario); **004 US-032 "Detail panel"** for the trip item and the trip reminders (calendar).
- **Cited but owned elsewhere**: FR-042 to FR-045 (005 dashboard), FR-049, FR-050 (003 identification and passport), FR-062 to FR-069 (005 records, FR-069 owner-administered echinococcus), FR-083 to FR-101 (004 calendar, reminders, notification centre), FR-102 to FR-107 (004 email, OQ-1), FR-152 to FR-157 (009 rabies), FR-168 to FR-170, FR-200 to FR-205 (009 rules), FR-020, FR-024, FR-055 (002/003 export, purge, pet deletion).
- **NFRs verified here** (architecture §16 primary for travel): NFR-004 (travel check ≤ 1 s p95), NFR-023 (destination time zone and DST for the window, FR-167), NFR-028 (the travel boundary cases). Extended: NFR-001, NFR-010, NFR-011, NFR-013, NFR-014, NFR-019, NFR-020, NFR-021, NFR-022, NFR-024, NFR-031, NFR-032, NFR-034.
- **No email delivery, no Bedrock, no new alarm, custom metric, metric filter, schedule, SQS consumer, provisioned or reserved concurrency** in this slice (plan "Owner decisions").

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

- **FR-046** The dashboard MUST show upcoming travel plans with their readiness status.
- **FR-158** The system MUST allow the owner to create a travel plan with: name, one or more pets, origin country (default: home country), destination country, entry date and time (time required when RULE-ECH-1 can apply to a selected dog), and optional return date.
- **FR-159** The system MUST offer as covered destinations those of the applicable rules pack (initially the EU member states, Northern Ireland and Norway); any other destination MUST show "not covered by Truffe" with a link to the official EU page, and no readiness result.
- **FR-160** The system MUST evaluate for each pet a checklist with a status per item (pass, action needed, fail, cannot determine): species eligible; identification compliant; rabies valid on the entry date; rabies still valid on the return date (warning if it expires during the stay); passport accepted on the entry date; echinococcus treatment within the window (dogs, applicable destinations, not exempt by origin); young-animal case; number of pets in the plan not above 5 (warning).
- **FR-161** For each item that is not passed, the system MUST state the action and its deadline in plain language, such as "a rabies vaccination valid on the entry date is needed: a primary vaccination must be given on or before <entry date minus 21 days>", "echinococcus treatment by a vet between <entry minus 120 h> and <entry minus 24 h>", "rabies validity ends on <date> during your stay", "ask your vet for a new passport before 01/01/2028"; actions MUST be worded as things to discuss with the vet, never as treatment advice.
- **FR-162** Each checklist item MUST show its legal basis, the rules version, the rule's last-verified date and a link to the official source.
- **FR-163** The overall result MUST be worded "appears ready", "action needed", "not ready" or "cannot determine" according to the data the user confirmed, followed by DISC-4; the system MUST NOT state that travel is guaranteed or authorised.
- **FR-164** The system MUST save travel plans, list upcoming and past plans, re-evaluate a plan each time it is viewed and whenever the pet's data or the rules version changes, and notify the user (in-app, and by email if enabled) when the overall result of an upcoming plan changes.
- **FR-165** The system MUST allow a quick check without saving the plan.
- **FR-166** The system MUST show the national notes of the destination as "information, not evaluated".
- **FR-167** Entry date and time MUST be interpreted in the destination's local time zone, and hour-based windows MUST be computed accordingly, including daylight-saving changes.
- **FR-171** From a travel checklist, the system MUST let the user create reminders for each action deadline (for example "vet appointment for rabies vaccination by <date>", "echinococcus treatment window opens <date time>" and "closes <date time>", "new passport before <date>"), one by one or all at once; each is created only after the user confirms it.
- **FR-172** A saved trip MUST appear in the calendar and, by default, generate reminders 30 days and 7 days before entry showing the current readiness status; the user MAY change or remove them.

Cited (owned by 009, re-run here): **FR-169** "… the version used MUST be recorded with each saved result", **FR-170** stale warning, **FR-204** "Publishing a version MUST trigger the re-evaluation of upcoming travel plans …".

### Regulatory rules evaluated (copied from F-031; content of the published rules version, 009)

| Rule | Content (initial version) | Legal basis (to cite per version) |
|---|---|---|
| RULE-TRV-1 | Scope: non-commercial movement of dogs, cats and ferrets from an EU member state to another EU member state, Northern Ireland or Norway (rules pack "EU-internal"). Other destinations: "not covered". | Del. Reg. (EU) 2026/131 |
| RULE-TRV-2 | The animal must have a valid identification (RULE-ID-1), a valid rabies vaccination on the date of entry (F-030) and a passport. | Del. Reg. (EU) 2026/131, 2026/133 |
| RULE-PSP-1 | Passports of the 577/2013 model issued before 22/04/2026 are accepted until 01/01/2028 (not accepted for an entry on or after that date); 2026/705 model passports are accepted. Older or unknown models: "cannot determine, check with your vet". | Impl. Reg. (EU) 2026/705; transitional provisions |
| RULE-ECH-1 | Dogs entering Finland, Ireland, Malta, Norway or Northern Ireland need a treatment against Echinococcus multilocularis (praziquantel or equivalent), administered and recorded in the passport by a vet not less than 24 hours and not more than 120 hours before the scheduled entry time. Not required for dogs coming directly from another of these territories. Not applicable to cats and ferrets. | Del. Reg. (EU) 2026/133 (with the country list in the applicable implementing act) |
| RULE-NB-1 | At most 5 animals per non-commercial movement (exception conditions exist). | Del. Reg. (EU) 2026/131 |
| RULE-YNG-1 | Young unvaccinated animals (or within the 21-day wait) may be admitted only by some destinations under national derogations: result "cannot determine, check the destination's rules". | Del. Reg. (EU) 2026/131 |
| RULE-NAT-x | National notes per destination (e.g. France prohibits the introduction of category 1 dogs), shown as information, not evaluated. | National law (cited per note) |

Values, citations and links are **data of the published rules version** (009): 010 never hard-codes a window, a date, a country list or a citation. Nothing here is presented as verified law; the legal verification of the initial version is 009 OQ-2 (owner / rules editor, before the first prod publication).

### Roles and permissions in scope (copied rows of the product matrix)

| Capability | Visitor | Owner (user) | Viewer (v1.1) | Co-owner (later) | Support | Rules editor | Admin |
|---|---|---|---|---|---|---|---|
| Travel plans and rabies status | Quick check needs sign-in | Own pets | View shared pets' plans | Shared pets | No | No | No |
| Read any user's pets, records or documents | No | No | No | No | **Never** | **Never** | **Never** |

Rules (copied): access to another user's resource always answers "not found". Viewer and co-owner are v1.1 and later (F-037, F-038): in the MVP only the owner reaches a trip. Staff have no travel route.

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
- **NFR-019** Data subject rights MUST be honoured: access and portability through export (FR-020, legal limit 1 month, target 24 h), erasure (FR-023, ≤ 30 days), rectification by in-app editing, and a privacy contact address in the Privacy Policy answered within 1 month.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-028** The rules engine MUST be covered by at least 40 reference test cases including the edge cases of F-030 and F-031 (day-21 boundary, 84-day age boundary, 24 h and 120 h boundaries, direct movement exemption, 01/01/2028 passport boundary, DST, leap year, approximate birth date); each rule MUST cite its legal basis; the rules MUST be re-verified at least every 6 months and after any announced legal change.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.
- **NFR-034** Concurrency: simultaneous actions from several devices MUST never create duplicates or lose updates (FR-093, FR-213, FR-214).

Business entities (copied): **Travel plan** (name, pets, origin, destination, entry date-time, return date, saved flag; n-1 User; n-n Pets; 1-n Check results; kept with the account, past trips kept until deleted by the user; PII indirect). **Check result** (evaluation time, rules version used, overall status, per-pet items with status, deadlines; n-1 Travel plan, or ad hoc, not stored; **last 10 per plan**; no PII).

## User Scenarios & Testing _(mandatory)_

Values in the Gherkin are copied from the product definition. The literal dates are in the past on dev (today is after 2026-12-20): every evaluation scenario is also a **reference case** of the engine run through the 010 service (CL-04, H-3), so the literal values are proven in CI independently of dev data; dev notes say how each runs on dev (relative dates, ≤ 2 sign-ups, CL-28).

### US-052 - Per-pet travel checklist (Priority: P1)

**US-052** As Claire, I want to enter a destination and date and get a per-pet checklist, so that I know if Rex can travel. *(FR-158, FR-159, FR-160, FR-165, FR-167)*

**Why this priority**: it is the core travel result of the product (J4) and the reason the rules engine exists.

**Independent test**: with a published rules version and a pet with identification, rabies records and a passport, run a quick check and save a plan through `POST /v1/travel-checks` and `POST /v1/travel-plans`, for Spain and Ireland, with and without an echinococcus treatment; check the not-covered destination, the time requirement and a DST entry.

```gherkin
Background:
  Given Rex (dog) has chip 2026-01-10, rabies primary 2026-03-01 valid until 2027-02-28, passport issued 2019-05-10 (legacy model)
  And today is 2026-11-28

Scenario: Ready for Spain [FR-158, FR-160]
  When I check a trip France to Spain, entry 2026-12-20 10:00, return 2027-01-05
  Then identification, rabies at entry, rabies at return and passport are "pass"
  And there is no echinococcus item
  And the overall result is "appears ready" followed by DISC-4

Scenario: Ireland needs echinococcus treatment [FR-160, FR-167]
  When I check France to Ireland, entry 2026-12-20 10:00 Irish time
  Then the echinococcus item is "action needed" with the window 15/12/2026 10:00 to 19/12/2026 10:00 (Irish time)

Scenario: Treatment outside the window [FR-160]
  Given a vet-administered echinococcus treatment recorded on 2026-12-19 12:00 Irish time
  Then the echinococcus item is "fail: given 22 hours before entry, minimum 24 hours"

Scenario: Owner-administered treatment not counted [FR-069, FR-160]
  Given the treatment was recorded as administered by the owner
  Then the echinococcus item is "action needed" and explains a vet must administer and record it

Scenario: Exempt when coming directly from a listed country [FR-160]
  When I check origin Finland to destination Norway
  Then the echinococcus item is "not required (direct movement between listed territories)"

Scenario: Cat to Ireland [FR-160]
  Given Léa's cat with valid rabies
  When she checks France to Ireland
  Then no echinococcus item is shown

Scenario: Rabies expires during the stay [FR-160]
  When I check a trip with entry 2027-02-20 and return 2027-03-10
  Then the "rabies at return" item warns that validity ends on 28/02/2027 during the stay

Scenario: More than 5 pets [FR-160]
  When I select 6 pets for one trip
  Then a warning explains the 5-animal limit and that exceptions have conditions

Scenario: Young animal [FR-160]
  Given a puppy of 10 weeks without rabies vaccination
  Then the result for it is "cannot determine: check the destination's rules for young animals"

Scenario: Missing data [FR-160]
  Given Max has no rabies record
  Then the rabies item is "cannot determine" with "Add a vaccination" and "Import a passport" actions

Scenario: Destination not covered [FR-159]
  When I choose the United States
  Then I see "not covered by Truffe" with a link to the official EU page and no readiness result

Scenario: Time required for echinococcus destinations [FR-158]
  When I check a dog trip to Malta without an entry time
  Then I am asked for the entry time before the check runs

Scenario: Quick check [FR-165]
  When I run a check without saving
  Then I see the result and no plan is added to my list

Scenario: DST [FR-167]
  When the entry is 2027-03-29 08:00 Dublin time (after the clock change of 2027-03-28)
  Then the window is computed in real elapsed hours across the change
```

Refinements (no new product ID):

```gherkin
Scenario: Origin defaults to the home country [FR-158] (CL-01)
  Given my home country is France
  When I start a new trip
  Then the origin is France and I can change it to any EU member state

Scenario: Entry date and time in the destination zone [FR-167] (CL-06)
  When I enter 2026-12-20 10:00 for Ireland
  Then the form says "Irish time (Europe/Dublin)" and the stored entry instant is 2026-12-20T10:00:00Z
  When I enter a time that does not exist in the destination zone because of the clock change
  Then the check refuses it with "This time does not exist in the destination's time zone on that day"

Scenario: Treatment time zone [FR-167] [FR-069] (CL-07, OQ-2)
  Given I recorded the echinococcus treatment on 2026-12-19 12:00 with the time zone "Europe/Dublin"
  Then the checker reads it as 2026-12-19T12:00:00Z, 22 hours before the entry
  Given an older treatment record without a time zone
  Then its time is read in my profile time zone

Scenario: Rules version for the entry date [FR-169] [FR-162] (CL-09, H-2)
  Given version 2026.1 effective 2026-04-22 and version 2027.1 effective 2027-06-01
  When I check a trip with entry 2027-07-10
  Then version 2027.1 is used, shown on every item and recorded with the saved result
  When I check a trip with entry 2027-01-10
  Then version 2026.1 is used

Scenario: Stale rule on a travel result [FR-170] [FR-162] (CL-10, H-4)
  Given RULE-ECH-1 was last verified 13 months ago
  When I check a dog trip to Ireland
  Then the echinococcus item and the result show "These rules may be outdated: check the official source"

Scenario: No rules version published [FR-160] [FR-169] (CL-11)
  Given no rules version is published
  When I check a trip
  Then the result is "cannot determine" with "Rules being verified" and no checklist

Scenario: Pets of another user [NFR-010] (CL-27)
  When a client checks or saves a trip with a pet of another user
  Then it answers 404 and nothing is saved

Scenario: At most 10 pets per trip [FR-158] [FR-160] (CL-02)
  When I select 11 pets
  Then the form refuses it ("at most 10 pets per trip")
```

Dev notes: the dev suite reuses the 005/007 main user and their pet "Rex" (never deleted) and creates "Max" (no rabies record) for the missing-data and deadline scenarios, deleted at the end (CL-28). Because the Background dates are in the past on dev, every trip on dev uses an entry date **relative to the run date** (entry = today + 21 to 60 days) with the same shape (France to Spain, France to Ireland at 10:00 destination time, Finland to Norway, a cat is not available on dev: covered by the reference case `ech-cat-not-applicable` through the service, CL-04), and the suite asserts the response equals a local engine run on the same facts (009 pattern). The literal values (window 15/12/2026 10:00 to 19/12/2026 10:00, 22 hours, 2027-03-29 DST, 2027-02-20 / 2027-03-10, 6 pets, 10 weeks) run as reference cases through the 010 service in CI. "Treatment outside the window" on dev records a vet treatment 22 hours before an entry placed less than 26 hours after the run (dev entry = now + 3 h rounded to the next quarter hour, treatment = entry − 22 h, in the past); "More than 5 pets" and "Young animal" are reference-case and depth-only (the main user has fewer pets; no puppy on dev).

---

### US-053 - Deadlines, legal basis and national notes (Priority: P1)

**US-053** As Claire, I want deadlines, legal basis and national notes for each item, so that I know what to do and can check the source. *(FR-161, FR-162, FR-163, FR-166)*

**Why this priority**: a result without its action, deadline and source is not usable or checkable (vision "transparent rules").

**Independent test**: check trips that produce each kind of non-passed item; read the action sentences, deadlines, legal bases, versions, last-verified dates, links, DISC-4 and national notes in FR and EN; scan every travel string for forbidden wording.

```gherkin
Scenario: Deadline for a missing rabies vaccination [FR-161]
  Given Max has no rabies vaccination and a trip with entry 2027-01-15
  Then the item says a primary vaccination must be given on or before 25/12/2026 to be valid on entry, to discuss with your vet

Scenario: Legacy passport after 2028 [FR-161]
  When I check a trip with entry 2028-02-01 using the legacy-model passport
  Then the passport item is "fail" and says "ask your vet for a new passport before 01/01/2028"

Scenario: Legal basis and freshness [FR-162]
  Then each item shows its legal basis, rules version, last-verified date and an official link

Scenario: Wording [FR-163]
  Then no result contains "guaranteed", "authorised" or "you can travel" as a certainty
  And DISC-4 is shown under the result

Scenario: National note [FR-166]
  Given Karim's category 1 dog and a trip ending in France
  Then a note "France prohibits the introduction of category 1 dogs" is shown as "information, not evaluated"
```

Refinements (no new product ID):

```gherkin
Scenario: Echinococcus deadline in plain language [FR-161] [FR-167] (CL-13)
  Given a dog trip to Ireland with entry 2026-12-20 10:00 Irish time and no treatment
  Then the item says "echinococcus treatment by a vet between 15/12/2026 10:00 and 19/12/2026 10:00 (Irish time), to discuss with your vet"

Scenario: Rabies ends during the stay, in plain language [FR-161] (CL-13)
  Given Rex's rabies validity ends on 28/02/2027 and the trip returns on 2027-03-10
  Then the item says "rabies validity ends on 28/02/2027 during your stay: discuss a booster with your vet before that date"

Scenario: Overall wording [FR-163] (CL-05)
  Then the overall result is one of "appears ready", "action needed", "not ready" or "cannot determine", followed by DISC-4 with the version and the oldest last-verified date of the rules used

Scenario: Actions are never treatment advice [FR-161] (CL-13)
  Then every action sentence names the vet ("to discuss with your vet", "by a vet") and none names a product, a dose or a schedule as advice

Scenario: National notes of the destination only [FR-166] (CL-14)
  Given a trip to Spain
  Then no French national note is shown
```

Dev notes: the deadline sentences and the forbidden-wording scan run in unit and component tests with the literal dates (FR and EN catalogues, CL-24). On dev, "Deadline for a missing rabies vaccination" uses "Max" with an entry date relative to the run (the deadline is asserted equal to entry − 21 days). "Legacy passport after 2028" needs an entry after the 24-month horizon on dev today (2028-02-01 is within 24 months of 2026-12-31, so it **is** allowed): the dev suite runs it as a quick check on Rex if Rex's passport is legacy, else as a reference case only. "National note" (category 1 dog) is a reference case through the service (`nat-fr-category-1-note`); the dev main user has no category 1 dog.

---

### US-054 - Saved trips kept up to date (Priority: P1)

**US-054** As Claire, I want my saved trips kept up to date, so that I am warned if something changes. *(FR-164)*

**Why this priority**: a saved trip that silently goes wrong after a record or rules change is worse than no trip (FR-204, safety).

**Independent test**: save an upcoming trip; change the pet's data (record a treatment, correct the chip date, delete a vaccination); publish a rules version that changes the outcome (depth test); open the trip; check the notifications, the stored results (version, result) and the past-trips list.

```gherkin
Scenario: Re-evaluation on data change [FR-164]
  Given a saved trip to Ireland "action needed"
  When I record a vet-administered echinococcus treatment inside the window
  Then the trip becomes "appears ready" and I am notified in-app and by email

Scenario: Re-evaluation on rules change [FR-164]
  Given a saved upcoming trip "appears ready"
  When a new rules version changes the outcome to "action needed"
  Then I am notified with the reason

Scenario: Past trips [FR-164]
  Given a trip whose return date has passed
  Then it is listed under "Past trips" and no longer re-evaluated or notified
```

Refinements (no new product ID):

```gherkin
Scenario: Re-evaluated on view [FR-164] (CL-15)
  Given a saved upcoming trip
  When I open it
  Then it is evaluated again with the current data and rules, and a new result is stored only when something changed

Scenario: Recorded with the result [FR-164] [FR-169] (CL-12, H-2)
  When a trip is evaluated and the result changed
  Then the stored result holds the evaluation time, the rules version used, its selection, the overall status and each pet's items with their deadlines, and the trip keeps its last 10 results

Scenario: Publication re-evaluates every upcoming trip [FR-204] [FR-164] (CL-18, H-1)
  Given 3 users with upcoming trips, one past trip and one trip whose result does not change
  When a rules version is published
  Then every upcoming trip is re-evaluated, exactly the users whose overall result changed are notified once, and the past trip is untouched

Scenario: A rules change that is not a publication [FR-164] (CL-18)
  When a rules editor saves a draft or marks a rule verified
  Then no trip is re-evaluated

Scenario: One notification per change [FR-164] [NFR-034] (CL-16)
  Given the same change reaches the re-evaluator twice (retry, duplicate event or two pets of the trip)
  Then the user gets one notification

Scenario: No notification for my own trip edit [FR-164] (CL-16, OQ-13)
  When I edit the trip's destination and the result changes
  Then I see the new result and no notification is sent

Scenario: Edit with a stale copy [NFR-034] (CL-19)
  Given I opened the trip on two devices
  When I save on the first and then on the second
  Then the second save answers 409 with the current trip and nothing is overwritten

Scenario: Delete a trip [FR-164] (CL-19)
  When I delete a trip
  Then it, its results and its pending trip reminders are removed

Scenario: Trip of another user [NFR-010] (CL-27)
  When a client reads, edits, deletes or creates reminders for a trip of another user
  Then it answers 404
```

Dev notes: "Re-evaluation on data change" runs on dev with Rex: save a trip to Ireland whose entry is 30 hours after the run (destination time, rounded to the next quarter hour), so "now − 1 h" lies inside the 24-120 h window; the trip is "action needed" (no treatment); the suite records a vet-administered echinococcus treatment at "now − 1 h" (in the past, accepted by 005) with the zone `Europe/Dublin`, then polls `GET /v1/notifications` with a 2-minute timeout for `trip_result_changed` and reads the stored results. The in-app part is asserted; the email part is **[ENV-BLOCKED: OQ-1]** (the email entry is written and the sender records `skipped: NO_SENDER`, as in 004). "Re-evaluation on rules change" is **depth-only** (in-memory table, stream events and the fan-out chain with an injected catalogue), because the 009 dev rules data is immutable and no further dev publication is allowed without the owner's agreement (009 QA open item 3); on dev the suite asserts that a non-publication catalogue change is ignored only if a staff user exists, else skips it. "Past trips" cannot be produced on dev within a run (a trip's entry must be today or later, CL-02, and the suite cannot wait for it to pass), so it is a depth and unit test with an injected clock; on dev the suite asserts that `scope=past` answers and does not list the upcoming trips it created.

---

### US-056 - Reminders from the trip checklist (Priority: P2)

**US-056** As Claire, I want reminders created from my trip checklist, so that I book the vet at the right moment. *(FR-171, FR-172)*

**Why this priority**: it turns deadlines into actions; F-033 is a "Should" feature (feature map: first candidate to move to v1.1 if the schedule slips).

**Independent test**: from a saved trip with deadlines, open "Create reminders", confirm one and then all; save trips with entry dates more and less than 30 days ahead; open the calendar and the reminders; change and remove a trip reminder.

```gherkin
Scenario: Create deadline reminders [FR-171]
  Given my Ireland trip shows the echinococcus window 15/12/2026 10:00 to 19/12/2026 10:00
  When I click "Create reminders" and confirm
  Then reminders appear at the window opening and 24 hours before it closes, each linked to the trip

Scenario: Trip reminders [FR-172]
  When I save a trip with entry 2026-12-20
  Then the trip is in the calendar and reminders on 2026-11-20 (if not past) and 2026-12-13 show the readiness status
  Given 2026-11-20 is already past
  Then only the 2026-12-13 reminder is created
```

Refinements (no new product ID):

```gherkin
Scenario: One by one or all at once, after confirmation [FR-171] (CL-21)
  Given the checklist proposes 3 deadline reminders
  When I select one and confirm
  Then exactly that reminder is created
  When I choose "all" and confirm
  Then the 2 others are created and the first is not duplicated

Scenario: Nothing without confirmation [FR-171] (CL-21)
  When I close the dialog without confirming
  Then no reminder is created

Scenario: Other deadline reminders [FR-171] (CL-21)
  Given Max needs a rabies vaccination by 25/12/2026 for an entry on 2027-01-15
  Then a reminder "vet appointment for rabies vaccination by 25/12/2026" can be created
  Given a legacy passport and an entry on 2028-02-01
  Then a reminder "new passport before 01/01/2028" can be created

Scenario: Change or remove a trip reminder [FR-172] (CL-20)
  When I change the lead times of the trip reminder or delete it
  Then the change is kept and the trip does not recreate it

Scenario: Trip date changed [FR-172] (CL-20)
  Given the default trip reminder was not changed by me
  When I move the entry date
  Then the reminder moves with it
  Given I had changed it
  Then it stays as I set it and the trip page says it no longer matches the entry date

Scenario: Trip in the calendar [FR-172] (CL-22)
  When I open the calendar on the trip's dates
  Then the trip appears from its entry date to its return date with its readiness status and a link to the checklist
```

Dev notes: on dev the trip entry is relative to the run (one trip at today + 40 days: both reminders; one at today + 20 days: only the 7-day reminder); the literal 2026-11-20 / 2026-12-13 dates run in unit tests with an injected clock. The readiness shown by the reminder notification is asserted in the sender unit tests (the dev sweep would fire after the run); on dev the series, its lead days and `sourceTripId` are asserted through the 004 reminders API. Deadline reminders on dev: Rex's Ireland trip proposals (window opening, 24 hours before closing) are created with one confirmation and then "all", and deleted at the end.

---

### Re-run scenarios of earlier slices

| Owner slice | Scenario | Re-run here because |
|---|---|---|
| 005 US-018 | "Trips and pending imports" (FR-046 half) | the dashboard shows the trip with its readiness status (CL-23) |
| 009 US-068 | "Re-evaluation" (trip half of FR-204) | upcoming trips are re-evaluated and users whose result changed are notified (CL-18, H-1) |
| 009 US-055 | "Version by date" (trip form) and "Stale rules warning" (travel result) | the trip uses the version of its entry date, recorded with the result (CL-09, CL-12, H-2); stale RULE-ECH-1 shows the warning (CL-10, H-4) |
| 005 US-026 | "Owner-administered echinococcus" (FR-069, travel half) | the travel checker does not count it (CL-04) |
| 004 US-032 | "Detail panel" (FR-086) | trip items and trip reminders open from the calendar (CL-22) |

```gherkin
Scenario: Trips and pending imports [FR-046, FR-047] (005 US-018, FR-046 half re-run)
  Given a trip to Ireland on 2026-12-20 with status "Action needed" and an import ready for review
  Then the dashboard shows the trip with "Action needed" and the import with "Review now" and its deletion date
```

Dev note: the dashboard trip is a dev trip relative to the run with status "Action needed" (Ireland without treatment); the import half is 007 and is not re-run.

### Edge Cases

- **Entry time in a DST gap or overlap** (FR-167): a local time that does not exist on that day in the destination zone (spring forward) answers 400 `nonexistent_local_time`; an ambiguous one (fall back) uses the **earlier** instant and the form shows the offset (OQ-12) (CL-06).
- **Entry time not needed**: no dog in the trip, or a destination outside the RULE-ECH-1 territories, or the direct-movement exemption: the time is optional and, when absent, the entry is evaluated at 12:00 local time, which changes no result (only RULE-ECH-1 uses hours) (OQ-11) (CL-06).
- **Pet added to a trip later** that makes RULE-ECH-1 apply: the update answers 400 `entry_time_required` until a time is given (CL-06).
- **Trip spanning two rules versions**: the version is the one of the **entry date** (FR-169); "rabies at return" uses that version too (CL-09).
- **Rules version published between the save and the entry**: the next evaluation (view, data change or the fan-out) uses the selection for the entry date; a version effective after the entry date never applies (CL-09).
- **No published version** (prod before the first publication, 009 OQ-14): overall `cannot_determine` with `rules_unavailable` and "Rules being verified"; no checklist, no deadline proposals (CL-11).
- **Corrupt rules content** (009 `RulesContentInvalid`): same as no version, logged `RulesContentInvalid` by the 009 loader (CL-11).
- **Pet archived** (deceased, rehomed) in a saved trip: it stays in the trip and is evaluated (history); the trip page shows "archived"; the 004 listener cancels its reminders (FR-099), so a trip reminder anchored on it is re-anchored at the next trip save (CL-20, OQ-15).
- **Pet deleted**: the `pet-purge` `trips` unit removes it from every trip; a trip left without a pet is deleted with its results and reminders (CL-26).
- **Destination or origin removed from the pack** by a new version: the trip becomes `not_covered` at the next evaluation and the user is notified (overall changed) (CL-08).
- **Two evaluations at once** (view and stream): the trip write is conditioned on `version`; the loser re-reads and keeps the newer result; one notification at most per result hash (CL-16).
- **Pet data change during a publication fan-out**: both paths are idempotent on the result hash; the order does not matter (CL-16).
- **Many upcoming trips** (10x scale, ≈ 5,000): the fan-out continues itself in chunks with a cursor (≤ 100 trips or 4 minutes per run) and finishes within ≈ 30 minutes; one chain at a time per publication (CL-18).
- **A record of another category or a weight change** on the pet: the stream filter or the handler ignores it (CL-17).
- **Echinococcus treatment after the entry**: ignored (the engine reads treatments on or before the entry instant).
- **Owner time zone change**: the deadline reminders already created keep their instants (004 rematerialises their entries); trip entry instants do not move (destination zone).
- **Trip name** 1-80 characters, plain text; default "<destination> <month year>" in the user's language (CL-01).
- **Return date** before the entry date → 400 `date_order`; stay above 365 days → 400 `out_of_range`; entry after today + 24 months (`TRIP_HORIZON_MONTHS`) → 400 `out_of_range`; entry before today (destination zone) on create or update → 400 `date_in_past` (CL-02).
- **More than 100 trips** for the account → 409 `LIMIT_REACHED` (`trips`) (CL-02).
- **Quick check flood**: per-account rate limit (CL-25).

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| ID | Clarification | FRs |
|---|---|---|
| CL-01 | **Trip input** (`TravelPlanInput`, shared Zod, strict): `name` 1-80 (plain text; default from the client), `petIds` 1-10 unique `Id26` (the owner's pets with status `active` or `archived`; `deleting` → 404), `origin` (country code of `coverage.origins` or any `COUNTRY_CODES` value; default the profile `homeCountry`, FR-158), `destination` (`COUNTRY_CODES` ∪ {`GB-NIR`}), `directFromOrigin` boolean (default `true`; shown and sent only when origin and destination are both in RULE-ECH-1 territories, OQ-8), `entryDate` `YYYY-MM-DD`, `entryTime` `HH:MM` or null, `returnDate` `YYYY-MM-DD` or null. Quick check (`TravelCheckInput`) is the same without `name`. The engine `Trip` is built as `{ originCountry: origin, destinationCountry: destination, entryLocal: entryDate + 'T' + (entryTime ?? '12:00'), directMovementFrom: directFromOrigin ? origin : null, exitDate: returnDate }`. | FR-158, FR-165 |
| CL-02 | **Limits** (`packages/shared/src/travel/limits.ts`): ≤ 10 pets per trip (the 6-animal case of RULE-NB-1 stays testable; 11 → 400 `too_big` on `petIds`); ≤ 100 trips per account (`COUNTERS.tripCount`, 409 `LIMIT_REACHED { limit: 'trips' }`); `entryDate` from today (destination zone) to today + `TRIP_HORIZON_MONTHS` (24, data model §17 point 4) (else 400 `date_in_past` / `out_of_range`); `returnDate ≥ entryDate` (`date_order`) and ≤ entry + 365 days (`out_of_range`). Origin outside `coverage.origins` (e.g. Switzerland) is allowed and gives `not_covered` (RULE-TRV-1), like a destination outside the pack. | FR-158, FR-159 |
| CL-03 | **Coverage** (`GET /v1/travel/coverage?date=`, `api-travel`, JWT): the version selected for `date` (default today Europe/Paris) → `{ rules (RulesUsed summary), origins[], destinations[{ code, zone, echinococcus: boolean, nationalNotes: count }], echinococcusSpecies[], maxAnimals, notCoveredLink }`, from the cached catalogue and content (009 CL-14). The wizard lists the covered destinations first and every other country under "Other destinations (not covered)"; choosing one shows "not covered by Truffe" with `notCoveredLink` and no result (FR-159). Without a published version: `{ status: 'rules_unavailable' }`. `Cache-Control: private, max-age=300`. | FR-159, FR-158 |
| CL-04 | **Evaluation and the 009 interpretations** (H-3). The service runs `evaluateTravel(facts, version, { today, rabies: rabiesEvaluatorFor(version, today) })` with `today` = today in Europe/Paris (009 `RULES_TIME_ZONE`), then the engine 1.1.0 `buildChecklist` (CL-05). 010 **confirms** the 009 interpretations: (a) **worst item wins** for the overall (fail > cannot determine > action needed > pass; `not_required` and `not_applicable` ignored; outside the pack → `not_covered`); (b) **RULE-NB-1** above `maxAnimals` is `action_needed` and counts in the overall (the "warning" of FR-160 is an action: check the exception conditions with the authorities, OQ-5); (c) **RULE-ECH-1** with no treatment recorded stays `action_needed` even after the window (the owner may have a treatment not yet recorded; a recorded treatment outside the window is `fail`, OQ-6); (d) **RULE-TRV-2** checks passport **presence**, its model is RULE-PSP-1 (OQ-7); (e) the owner-administered treatment is `action_needed` (FR-069). 010 **changes one** interpretation, following the product scenario US-052 "Missing data": RULE-TRV-2 with a rabies status `unknown` (missing data: no vaccination, no "valid until", missing identification date, etc.) is **`cannot_determine`** (was `action_needed`), with the actions of the rabies result (`add_vaccination`, `import_passport`, `enter_valid_until`) (OQ-3). New reference cases prove it (plan "Reference cases added"). | FR-160, FR-069, NFR-028 |
| CL-05 | **Checklist (FR-160)**, pure engine function `buildChecklist(result, facts, trip, version)` (engine 1.1.0): per pet, in this order, the items **`species`** (RULE-TRV-1 species list: pass, or fail "species not covered"), **`identification`** (RULE-TRV-2 identification part from RULE-ID-1: pass, fail, `cannot_determine` "to verify (tattoo legibility)", `cannot_determine` "missing"), **`rabies_entry`** (rabies status on the entry date: valid → pass; not yet valid → `cannot_determine` with RULE-YNG-1 when applicable, else `action_needed` with the valid-from date; expired / invalid → fail; unknown → `cannot_determine`), **`rabies_return`** (only when `returnDate` is set: pass, with `warning: rabies_expires_during_stay` and `validUntil` when it ends before the return date, OQ-4), **`passport`** (RULE-PSP-1 with presence: missing → `action_needed`), **`echinococcus`** (RULE-ECH-1; **omitted** when `not_applicable`: cats, ferrets, other destinations; shown as `not_required` for the direct-movement exemption), **`young`** (RULE-YNG-1; shown only when `cannot_determine`), and per trip **`count`** (RULE-NB-1: shown only when above `maxAnimals`, `action_needed`). Each item: `{ item, ruleCode, status, reasonKey, params, deadlines[], actions[], warning? }`. The overall = worst item wins over the shown items (equal to the engine overall, asserted by every travel reference case). Display words (FR-163): `pass` → "appears ready", `action_needed` → "action needed", `fail` → "not ready", `cannot_determine` → "cannot determine", `not_covered` → "not covered by Truffe" (no readiness result). | FR-160, FR-163 |
| CL-06 | **Entry instant** (FR-167). `entryDate` + `entryTime` are wall-clock time in the destination zone (`countryZones[destination]` of the version, 009 CL-02); `entryAtUtc` = that local time converted with Luxon in that zone. A nonexistent local time (spring-forward gap: Luxon shifts it) → 400 `nonexistent_local_time` on `entryTime` (detected by converting back); an ambiguous time (fall-back overlap) → the earlier instant (OQ-12). **Time required** when at least one pet's species is in RULE-ECH-1 `species`, the destination is in its `territories`, and the direct-movement exemption does not apply → 400 `entry_time_required` on `entryTime` (FR-158, US-052 Malta). Absent otherwise → `12:00` used for the evaluation, `entryTime: null` stored (OQ-11). The zone label shown is the localised zone city plus the zone, without nested parentheses ("Dublin time, IST"; FR "heure de Dublin, IST") **(amended 2026-12-31, T035 / SC-m8)**. Windows are computed by the engine on epoch milliseconds (real elapsed hours across DST, 009 D6). | FR-167, FR-158, NFR-023 |
| CL-07 | **Instants with an offset only** (H-5, CR-10). `packages/shared/src/time/instant.ts` exports `INSTANT_WITH_OFFSET_PATTERN` and `OffsetInstantSchema` (Zod, ISO 8601 with `Z` or `±hh:mm`); the engine's `parseInstant` imports the same pattern (single source). Every 010 API instant **input** (none in the trip input; the history cursor `before`; the deadline proposal ids carry no instant) uses `OffsetInstantSchema`; every instant the 010 code builds for the engine (`administeredAt` of echinococcus treatments) is built with an explicit offset and goes through `parseInstant`; every output instant is UTC `…Z`. Treatment times: the 005 antiparasitic record stores `date` + `time` + (**new, additive, 010**) `timeZone` (IANA; default the owner's profile zone at save; the 005 form shows it for `type: echinococcus` with the profile zone preselected and the zones of the RULE-ECH-1 territories offered, OQ-2); records saved before 010 have no `timeZone` and are read in the owner's **current** profile zone. A test runs the same case with `TZ=America/New_York` and `TZ=UTC`. | FR-167, FR-069, NFR-023 |
| CL-08 | **Facts** (`services/api/src/travel/facts.ts`, all strongly consistent, FR-164 "pet's data"): per pet `META` (species, birth date exact or approximate, status, `frenchCategory`), `IDENT` (type, date), the current passport as 003 defines it (model with the user override, issue date; none → `null`), the rabies vaccinations (009 `queryRabiesVaccinations`, AP-12), and the vet and owner echinococcus treatments (`REC#antiparasitic#` LSI2 range `[entry − maxHours − 48 h, entry]` local dates, `type = echinococcus`, `administeredAt` from CL-07, `byVet = administeredBy === 'vet'`). Confirmed data only (manual records and confirmed imports; never proposals). ≤ 10 pets: one `BatchGetItem` for `META` + `IDENT`, then per pet in parallel (≤ 5 at a time) the passport, rabies and treatment queries. A pet that is not the caller's → 404 for the whole request (no partial answer). | FR-160, FR-164, NFR-010 |
| CL-09 | **Version by entry date** (FR-169, H-2). The version is `selectForDate(catalog, entryDate, today)` (009 CL-08): the greatest `(effectiveFrom, publishedAt)` with `effectiveFrom ≤ entryDate`, else the current one labelled `current_fallback` ("current rules version (no version was in force on that date)"). The whole evaluation of a trip (every pet, every item, "rabies at return") uses that one version. | FR-169, FR-162 |
| CL-10 | **Legal basis, freshness and staleness per item** (FR-162, FR-170, H-4). Each item carries `rule { code, version, lastVerifiedOn, stale, citations[], links[] }` in the caller's language (citations and links from the version content, last verified = the effective date of 009 CL-09 with the verification overlay). The result carries `rules { packId, version, selection, effectiveFrom, lastVerifiedOn (oldest of the rules used), stale, staleRules[] }` (009 `rulesUsed` over the rule codes of the shown items plus RULE-ID-1 and RULE-RAB-1 to RULE-RAB-5 when a rabies item is shown). `stale = true` → the warning "These rules may be outdated: check the official source" with the stale rule's link, on the item and above DISC-4. DISC-4 `{v}` = version, `{date}` = `lastVerifiedOn`. | FR-162, FR-170, FR-163 |
| CL-11 | **Rules unavailable**: nothing published, or the content invalid → `{ overall: 'cannot_determine', reason: 'rules_unavailable', pets: [], deadlines: [] }`, the page says "Rules being verified. No result is computed until they are published." A saved trip stores that result like any other (so the first publication changes it and notifies, CL-18). | FR-160, FR-169 |
| CL-12 | **Stored results** (FR-164 "save", FR-169 "recorded with the result", H-2). A `CheckResult` item (data-model §2.2) holds `evaluatedAt`, `trigger` (`create`, `update`, `view`, `pet_change`, `rules_published`), `rules` (CL-10), `overall`, `reason?`, `entry { at, localDate, zone }`, per pet `{ petId, overall, items[] }` (CL-05, no pet name), trip items, national note ids, deadlines and `resultHash` (SHA-256 of the canonical JSON of everything except `evaluatedAt` and `trigger`). A new result is stored only when `resultHash` differs from the trip's `latest.resultHash`; the trip keeps its **last 10** results (product entity), older ones deleted in the same transaction. The quick check stores nothing (FR-165). | FR-164, FR-169, FR-165 |
| CL-13 | **Actions and deadlines in plain language** (FR-161). Engine 1.1.0 adds two deadline kinds next to the 009 `window_start` / `window_end` instants: `vaccinate_by` (local date `entryDate − waitingDays`, RULE-RAB-3, on `rabies_entry` items that are not pass and not young) and `passport_before` (local date `legacyAcceptedUntil`, RULE-PSP-1, on legacy passports that fail or are accepted transitionally for an entry within 6 months of that date). Sentences are i18n keys `travel:item.<item>.<reasonKey>` with parameters; dates through `useUserFormat()`; window instants **in the destination zone** with the zone label (FR-167); every action ends with "to discuss with your vet" or names the vet ("by a vet") and never names a product, dose or schedule as advice (A-06, FR-161). Examples: "A rabies vaccination valid on the entry date is needed: a primary vaccination must be given on or before 25/12/2026, to discuss with your vet"; "Echinococcus treatment by a vet between 15/12/2026 10:00 and 19/12/2026 10:00 (Irish time)"; "Given 22 hours before entry, minimum 24 hours"; "Rabies validity ends on 28/02/2027 during your stay: discuss a booster with your vet before that date"; "Ask your vet for a new passport before 01/01/2028"; "At most 5 animals per movement. Exceptions have conditions: check with the destination's authorities"; "Cannot determine: check the destination's rules for young animals". | FR-161, FR-167 |
| CL-14 | **National notes** (FR-166): the notes of the version whose `destination` is the trip destination, shown after the checklist under "Information, not evaluated", with their legal basis and link; never a status, never in the overall. When a note concerns a pet attribute (France category 1, `frenchCategory = 1`), the note is listed under that pet too (engine `nationalNotesFor`, case `nat-fr-category-1-note`). | FR-166 |
| CL-15 | **Re-evaluation on view** (FR-164): `GET /v1/travel-plans/{tripId}` evaluates the upcoming trip again (CL-04 to CL-10) and stores a result only when the hash changed (CL-12), **without** a notification (the user is looking at it, OQ-13). A past trip (`lastDay < today` in the owner's zone, CL-19) is not re-evaluated: it returns its latest stored result. If the conditional write loses to another writer, the response still shows the fresh evaluation. | FR-164 |
| CL-16 | **Change notification** (FR-164). When the re-evaluator (CL-17, CL-18) stores a result whose **overall** differs from the previous `latest.overall` for an upcoming trip, it writes one in-app notification `trip_result_changed` (`titleKey` `notifications.tripResultChanged.title`, params `{ from, to, reasonItem, reasonKey, destination }`, link `/app/trips/<tripId>`, id `notificationIdAt(evaluatedAt, 'trip#<tripId>#<resultHash>')`) **in the same transaction** as the trip update and the result put (004 writer items), so retries, duplicate stream records and two pets of the same trip never notify twice. The reason is the first item whose status changed (pet order, item order). Email (`by email if enabled`): when the user's email reminders preference is on, the transaction also puts a 004 notification entry of kind `trip_change` with channel `email` at the next 5-minute slot, sent by the 004 sweep and sender (template `trip_change`); with SES off (OQ-1) the sender records `skipped: NO_SENDER` and nothing is delivered **[ENV-BLOCKED: OQ-1]**. The owner's own trip edit or view never notifies (OQ-13). Notification params hold the destination code and status codes only (no pet name, no trip name). | FR-164, NFR-034 |
| CL-17 | **Re-evaluation on pet data change** (FR-164; architecture §13; data model §14). Lambda `trip-reevaluator` consumes the main table stream (CD-1) with the 4 filter patterns of data-model §5: (1) INSERT/MODIFY `PetIdentification`, `Passport`, `Pet`; (2) INSERT/MODIFY `HealthRecord` with `category` `vaccination` or `antiparasitic`; (3) REMOVE of those by a user (no `userIdentity`); (4) MODIFY `RulesCatalog`. For (1) to (3) it ignores a `Pet` MODIFY that changes none of `species`, `birthDate`, `birthDateApproximate`, `status`, `frenchCategory` (009 data-model note, weight and photo writes), groups the batch by pet, reads the pet's upcoming trip links (`TRIPREF#<today>` to `TRIPREF#~`, AP-34), and re-evaluates each trip once (trigger `pet_change`). A pet with status `deleting` is skipped (the purge handles it). Batch: size 50, window 5 s, `bisectBatchOnFunctionError`, `reportBatchItemFailures`, 5 retries, on-failure destination SQS `trip-reevaluation-failed` (no consumer). | FR-164, FR-157 |
| CL-18 | **Re-evaluation on publication** (trip half of FR-204, H-1). On a `RulesCatalog` MODIFY whose `published` list **grew** (old versus new image length; draft saves, discards and verifications are ignored, 009 data-model §7 F-13), the stream handler starts **one fan-out chain**: it invokes itself asynchronously (`InvocationType: Event`) with `{ kind: 'fanout', packId, versionId, cursor: null }`. Each fan-out run queries the GSI2 buckets `TRIPMONTH#<yyyy-mm>` from the current month to + `TRIP_HORIZON_MONTHS` (AP-35), reads the trips (`BatchGetItem`), skips past ones, re-evaluates each (trigger `rules_published`, CL-12, CL-16), and after 100 trips or 4 minutes invokes itself with the cursor (month index + `LastEvaluatedKey`) and stops (no SQS, CD-2 OFF). Idempotent: a duplicate chain re-evaluates trips whose hash is unchanged and writes nothing. Async invoke settings: 2 retries, max event age 6 h, on-failure destination the same SQS queue. The publication applies within the 10 s catalogue cache (009 CL-14): the fan-out run waits until its catalogue read shows `versionId` (≤ 3 reads 5 s apart) before evaluating. Log `TripFanoutProgress { versionId, evaluated, changed, notified, cursor }` per run. | FR-204, FR-164 |
| CL-19 | **Travel plan CRUD** (`api-travel`). `POST /v1/travel-plans` (`Idempotency-Key`; `tripId = idFromKey(sub, 'trip', key)`; replay → 200 with `Idempotent-Replay: true`) validates (CL-01, CL-02, CL-06, ownership CL-08), evaluates (trigger `create`), writes one transaction (data-model §3: trip, pet links, first result, `COUNTERS.tripCount`), then creates the default trip reminder (CL-20) and answers 201 with the trip view. `GET /v1/travel-plans?scope=upcoming\|past&cursor=` (AP-33: upcoming sorted by entry, past by last day descending, 20 per page, each with `latest`). `GET /v1/travel-plans/{tripId}` (CL-15). `PUT /v1/travel-plans/{tripId}` (`If-Match: "v<n>"`, whole input; stale → 409 `VERSION_CONFLICT` with `details.current`; identical body → 400 `no_changes`; a past trip → 409 `RESOURCE_READ_ONLY { reason: 'trip_past' }`): links moved when pets or the last day change, re-evaluated (trigger `update`, no notification), default reminder moved (CL-20). `DELETE /v1/travel-plans/{tripId}` (`If-Match`): trip, links, results and counter in one transaction, then the pending reminders of the trip cancelled through 004 (CL-20, CL-21). `GET /v1/travel-plans/{tripId}/results?before=` (last 10, newest first). Another user's trip → 404. `lastDay = returnDate ?? entryDate`; past = `lastDay < today` (owner's zone). | FR-164, FR-158, NFR-034 |
| CL-20 | **Default trip reminder** (FR-172). After a trip is saved, one 004 reminder series is created through `createSeries` with `kind: 'trip'`, `category: 'travel'`, `sourceTripId`, the **anchor pet** = the first active pet of the trip (004 reminders are per pet, OQ-10), title "Trip to <destination>: <entry date>" (user's language, ≤ 120), due date = the entry date in the **owner's** zone of `entryAtUtc`, due time = the entry local time when given, recurrence none, `leadDays` = `[30, 7]` **filtered to the leads whose send date is today or later** (owner's zone; FR-172 "if not past"; none left → no series), channels in-app (+ email per the 004 preference, OQ-1), Idempotency-Key `trip#<tripId>#default#<entryDate>`. The reminder notification shows the **current readiness**: the 004 sender reads the trip's `latest.overall` at send time for entries of `kind: 'trip'` series and adds `{ readiness }` to the in-app params and the email (CL-16 template). The user may change or delete it with the 004 routes (FR-172); `version > 1` means changed. On a trip update that moves the entry, an unchanged pending default series is cancelled and recreated for the new date; a changed one is kept and the trip view flags `defaultReminder.matchesEntry = false`. On trip delete, the pending trip series (default and deadline) are cancelled. When the anchor pet is archived (004 cancels its reminders) the next trip save re-anchors. | FR-172 |
| CL-21 | **Deadline reminders** (FR-171). **Amended 2026-12-31 (review CR3-01):** when a trip update removes a pet, that pet's active `trip_deadline` series for the trip are cancelled after the commit (best effort), and the sender skips any remaining occurrence for a pet no longer in the trip (`PET_NOT_IN_TRIP`). The trip view lists `deadlineProposals[]` derived from the latest evaluation: per pet, `ech_window_opens` (due at `window_start`), `ech_window_closes_soon` (due at `window_end − 24 h`, not before `window_start`; US-056 "24 hours before it closes"), `vaccinate_by` (due date, leads `[7, 0]`), `passport_before` (due the day before `legacyAcceptedUntil`, leads `[30, 7]`), each with a deterministic `proposalId` = first 16 base32 characters of `sha256(tripId|petId|kind|at-or-date)`, a localised title (≤ 120, e.g. "Echinococcus treatment window opens: Rex, Ireland trip"), the due date and time in the owner's zone, and `created: boolean` (the series `idFromKey(sub, 'reminder', 'trip#<tripId>#<proposalId>')` exists and is active). Only proposals due today or later are listed. `POST /v1/travel-plans/{tripId}/deadline-reminders` (`Idempotency-Key`, body `{ proposalIds[1..20] }`, the "all" button sends every non-created id) creates each through `createSeries` (`kind: 'trip_deadline'`, `category: 'travel'`, `sourceTripId`, the proposal's pet, recurrence none) and answers the created and the already existing ones (no duplicate, NFR-034); an unknown or outdated id → 409 `RESOURCE_READ_ONLY { reason: 'proposal_outdated' }` with the current proposals. Nothing is created without this call (the UI calls it only after the confirmation dialog). A later change of the deadline makes a new proposal; the old reminder stays (the user's) and the view lists it under "Reminders for this trip" with "no longer matches the checklist". | FR-171 |
| CL-22 | **Calendar** (FR-172). `GET /v1/calendar` (004, `api-reminders`) gains an optional `trips[]` layer: the owner's trips with `lastDay ≥ from` and `entryDate ≤ to` (LSI1 `TRIP#<from>` to `TRIP#~`, ≤ 50, AP-85), each `{ tripId, name, destination, entryDate, entryTime, returnDate, overall, petIds }`. The web calendar shows the trips of the range as a list strip above the calendar items (**amended 2026-12-31, SC-m3**: a list instead of a span item with a detail panel), each with its date span, a status icon and text (never colour alone) and a link to the checklist; the trip's 004 reminder occurrences keep their normal calendar items (FR-086 actions), labelled "Trip" / "Trip deadline", and their detail panel links to the checklist. | FR-172, FR-086 |
| CL-23 | **Dashboard trips** (FR-046). `GET /v1/dashboard` (`api-reminders`) fills `trips` with at most 3 upcoming trips (LSI1 `TRIP#<today>` to `TRIP#~`, ≤ 50 read, sorted by entry instant) and `tripsTotal`: `{ tripId, name, destination, entryDate, entryTime, returnDate, overall, evaluatedAt, petIds, stale }` from the stored `latest` (no evaluation on the dashboard: NFR-002 and cost; `latest` is kept current by CL-15 to CL-18). The card shows the readiness word (CL-05) with an icon, the destination, the entry date and a link to the trip; it reserves its height (CLS). Empty: the card shows "Plan a trip" (link to the wizard). The 005 dashboard sections are unchanged; the trips read failing gives `trips` absent and logs `DashboardTripsFailed` (the dashboard never fails because of trips). | FR-046 |
| CL-24 | **i18n** (NFR-023, FU9-06). New namespace `travel` (wizard, checklist items, reasons, actions, deadlines, overall words, not covered, rules unavailable, trips list and detail, reminders dialog, calendar trip item, history) **loaded lazily** by the travel route chunks with `i18n.addResourceBundle` (it never enters the main bundle); the `rules:check.<code>.<reason>` keys of the travel kinds are in the same lazy bundle (merged into `rules`). Small eager additions only: `dashboard` (trips card), `calendar` (trip item), `notifications` (`tripResultChanged`, trip reminder readiness), `errors` (new reasons and issue codes), `records` (treatment time zone). FR and EN complete (the `i18n:check` script includes the lazy files); French typography with U+00A0. A test scans the `travel` catalogues: no "guaranteed", "authorised", "you can travel", « garanti », « autorisé », « vous pouvez voyager » (FR-163). | NFR-023, FR-163 |
| CL-25 | **Rate limits** (NFR-011, cost): `travel-check-sub` 60/hour (quick check), `travel-write-sub` 60/hour (create, update, delete, deadline reminders); 429 `RATE_LIMITED` with `Retry-After`. Reads use the stage throttle. | NFR-011 |
| CL-26 | **Export, purge and pet deletion** (H-6, NFR-019, NFR-020). Registry entries (already declared in `DATA_REGISTRY`): `TravelPlan` and `CheckResult` (user partition, exported, purged with the account partition), `PetTripLink` (pet partition, not exported, purged with the pet partition); notifications `trip_result_changed` (user partition, exported with the notifications, 13-month TTL); the `trip_change` notification entries (not exported, 004 rule). The `pet-purge` **`trips` unit** (registered by 010): for each `TRIPREF#` link of the pet, remove the pet from the trip (`petIds`, condition `version`), delete the link, and when no pet is left delete the trip, its results and cancel its pending reminders; re-anchor the default reminder when the anchor pet was removed; loop with a continuation token. The GDPR export includes trips and their results (`travel plans and results`, architecture §12). | NFR-019, NFR-020, FR-055 |
| CL-27 | **Access control** (NFR-010). Every travel route is JWT + session guard + ownership: a `tripId` of another user, or any `petId` of another user in an input → 404 `NOT_FOUND`. Staff have no travel route and never read trips. The cross-account registry gains the 8 owner-scoped travel operations (CL-19, CL-21, quick check with a foreign pet). | NFR-010, NFR-013 |
| CL-28 | **Dev acceptance protocol** (NFR-032). Sign-ups ≤ 2 per run, **target 0** (reuse the 005/007 main user and "Rex"; check the Cognito email budget first); an optional second user (1 sign-up) only for a live cross-account check. Pets and records the suite creates ("Max", echinococcus treatments) and every trip it saves are deleted at the end; "Rex" is never deleted and its records are restored. No rules publication on dev (009 data immutable). The suite refuses to run unless the table name contains `-dev-`; every request and poll has a timeout (≤ 2 min per step); no unbounded loop. | NFR-032 |
| CL-29 | **Log hygiene** (NFR-014, NFR-021). Logs of `api-travel` and `trip-reevaluator` carry ids, rule codes, versions, statuses, counts, outcome codes and durations only: never trip names, pet names, pet values (dates of birth, chip dates or numbers, treatment times), destinations combined with a user id beyond the trip id, or notification text. | NFR-014, NFR-021 |
| CL-30 | **Performance** (NFR-004, NFR-001). Quick check and trip evaluation ≤ 1 s p95 (target ≤ 400 ms warm for ≤ 2 pets: 1 `BatchGetItem`, ≤ 3 queries per pet, the cached catalogue and an in-memory engine call); trip list ≤ 400 ms p95; create ≤ 800 ms p95 (evaluation + transaction + `createSeries`). The re-evaluator processes a stream batch in ≤ 10 s and a fan-out chunk of 100 trips in ≤ 4 minutes. | NFR-004, NFR-001 |
| CL-31 | **Web** (NFR-022, NFR-024, FU9-06). Lazy routes `/app/trips` (list: upcoming and past tabs), `/app/trips/new` (wizard: pets, where, when, name, then "Check" or "Save"), `/app/trips/check` (quick check, same wizard without saving), `/app/trips/:tripId` (checklist, history, edit, delete, reminders); a "Trips" entry in the app navigation; each new page meets the default Lighthouse budget (LCP ≤ 2.5 s, CLS ≤ 0.1; the `/rules` 4 s exception of FU9-06 does not apply). WCAG 2.1 AA: wizard steps announced, errors linked to fields, statuses as icon + text, 320 px, 44 px targets, keyboard only (including the reminders dialog and the delete confirmation), reduced motion. No new browser storage (wizard state in memory and the URL only). | NFR-022, NFR-024, NFR-002 |

### Open questions (each has a proposed default; none blocks; owner checks at the end of the project)

| ID | Question | Proposed default (used by the build) |
|---|---|---|
| OQ-1 | SES sender (global) | Off. Trip-change notifications are in-app; the email copy is written to the 004 email path and skipped (`NO_SENDER`) until the owner enables SES. Delivery ENV-BLOCKED as in 004. |
| OQ-2 | Time zone of a recorded echinococcus treatment time (005 stores date + time only) | Store the IANA zone with new echinococcus records (default the profile zone, editable in the form); older records are read in the profile zone. The Gherkin "12:00 Irish time" is a record with `Europe/Dublin`. |
| OQ-3 | Rabies data missing on a trip: "action needed" (009 engine) or "cannot determine" (US-052 "Missing data") | "Cannot determine" with the add / import actions and the `vaccinate_by` deadline (product scenario wins; engine 1.1.0). |
| OQ-4 | Rabies validity ending during the stay: does it change the overall? | No: the "rabies at return" item is pass with a warning sentence (009 case `trv-rabies-expires-during-stay`); the entry rules are met. Legal reading of the return movement belongs to the origin country's rules (outside the pack). |
| OQ-5 | More than 5 animals | `action_needed` (counts in the overall): exceptions exist but have conditions the user must check. |
| OQ-6 | Echinococcus window passed with no treatment recorded | Stays `action_needed` ("record the treatment given by your vet, or discuss with your vet"); a recorded treatment outside the window is `fail`. |
| OQ-7 | RULE-TRV-2 passport | Presence only; acceptance of the model is RULE-PSP-1 (the passport item combines both). |
| OQ-8 | Direct movement (RULE-ECH-1 exemption) | The trip is assumed direct from the origin (`directFromOrigin` default true); the question "travelling directly, without passing through another country?" is asked only when origin and destination are both listed territories. |
| OQ-9 | Time-driven changes (an echinococcus window passing, a rabies validity starting) with no data or rules change | Not notified (FR-164 lists data and rules changes); the result refreshes on view; no daily job (CD-4 OFF). |
| OQ-10 | 004 reminders are per pet; a trip has several pets | The default trip reminder is attached to the first active pet of the trip (anchor); deadline reminders to the pet they concern. |
| OQ-11 | Entry time when not required | Optional; evaluated at 12:00 local time (changes no result). |
| OQ-12 | Ambiguous local entry time (DST fall-back) | The earlier instant; nonexistent times are refused. |
| OQ-13 | Notify the owner for their own trip edits or views? | No; only system re-evaluations (pet data change, including the owner's own record changes, and rules publication) notify. |
| OQ-14 | When is a trip "past"? | `lastDay` (return date, else entry date) before today in the owner's zone: listed under "Past trips", not re-evaluated, not notified, not editable (delete only). |
| OQ-15 | Archived pet in an upcoming trip | Kept and evaluated, marked "archived"; the owner may remove it. |
| OQ-16 | Limits | ≤ 10 pets per trip, ≤ 100 trips per account, entry from today to + 24 months, stay ≤ 365 days. |
| OQ-17 | Prod before the first rules publication (009 OQ-14) | Trips can be saved; results are "cannot determine: rules being verified"; the first publication re-evaluates them and notifies (CL-11, CL-18). |

### Functional requirements of this slice

FR-046, FR-158 to FR-167, FR-171 and FR-172 as copied above, with CL-01 to CL-31, plus the 009 hand-offs H-1 to H-6.

### Key Entities _(details in data-model.md)_

- **TravelPlan** (`USER#<sub>` / `TRIP#<tripId>`; LSI1 `TRIP#<lastDay>#<tripId>`; GSI2 `TRIPMONTH#<yyyy-mm of lastDay>`): first writer 010 (`api-travel`; `trip-reevaluator` updates `latest`).
- **CheckResult** (`USER#<sub>` / `TRIP#<tripId>#RES#<evaluatedAt>`, last 10): first writer 010.
- **PetTripLink** (`PET#<petId>` / `TRIPREF#<lastDay>#<tripId>`): first writer 010.
- **UserCounters** (002): `tripCount` added.
- **ReminderSeries** (004): kinds `trip` and `trip_deadline` with `sourceTripId` (already a field).
- **NotificationEntry** (004): kind `trip_change` (email only).
- **Notification** (004): type `trip_result_changed`; reminder notifications of trip series carry `readiness`.
- **HealthRecord** (005): antiparasitic `timeZone` (additive, echinococcus).

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-010-001**: 100 % of the travel reference cases (the 20 of 009 + the ones added here) pass through the 010 service path (facts → version by entry date → engine → checklist), and the checklist overall equals the engine overall in every case (H-3, NFR-028).
- **SC-010-002**: quick check and trip view answer in ≤ 400 ms p95 warm and ≤ 1 s p95 including a catalogue miss on dev, over ≥ 20 requests (NFR-004; T044).
- **SC-010-003**: after a pet data change on a pet of an upcoming trip whose overall changes, the in-app notification exists within 60 s p95 (dev, T044) and exactly once (depth: duplicates, retries and two pets of a trip).
- **SC-010-004**: a publication re-evaluates 100 % of upcoming trips and 0 past trips, notifies exactly the users whose overall changed (depth test with 250 trips over 3 months and a forced continuation).
- **SC-010-005**: 0 cross-account reads or writes on the 9 travel operations (unit tests, depth, cross-account registry).
- **SC-010-006**: dev cost added by 010 ≤ USD 0.01/month idle: no new CloudWatch alarm, custom metric, metric filter, schedule, state machine, SQS event source mapping, provisioned or reserved concurrency (synth assertion); exactly one new DynamoDB stream event source mapping and one new SQS queue without consumer; 0 Bedrock and 0 SES calls.
- **SC-010-007**: FR and EN catalogues complete; axe reports 0 violations on the wizard, checklist, trips list, trip detail, reminders dialog, dashboard trips card and calendar trip item at 320 px and desktop in both languages; every flow is keyboard operable; the forbidden-wording scan finds nothing.
- **SC-010-008**: the full Playwright suite passes on the 4 projects (chromium, firefox, webkit, mobile-320) before the PR, because 010 changes the dashboard, the calendar, the navigation, the notification centre and the 005 treatment form.
- **SC-010-009**: Lighthouse LCP ≤ 2.5 s (median of 3) and CLS ≤ 0.1 on `/app/trips` and `/app/trips/new`; the main bundle does not grow by more than 5 KB gzip (the travel namespace stays lazy).
