# 011 Launch readiness: QA acceptance (T059)

**Verdict: PASSED for US-059 and US-070; LA evidence set PARTIAL by design (owner actions and one negative benchmark result).** 36 Gherkin scenarios (US-059 16, US-070 8, LA-01 to LA-12 12): **14 PASS, 18 PASS-LOCAL, 1 PARTIAL, 2 PENDING-OWNER, 1 CD-GATED, 0 FAIL.** All 24 user-story scenarios are green (12 PASS, 12 PASS-LOCAL). No product defect was found. The non-PASS rows are listed in "Non-PASS scenarios".

Target: dev evidence already on file (T058, main `86545cf`, 2027-01-02) plus local unit and component tests. **No AWS call and no Playwright run were made for this report.** PASS means the T054 dev suite or another dev artefact proves it; PASS-LOCAL means unit, component or mocked e2e only ("not verified against AWS"), or a document whose scenario is "the artefact exists".

Local runs made here (each with a timeout, nothing left running, no install, `apps/web/dist` untouched):
- `services/api`: `vitest run src/reports src/metrics`: 7 files, 158 tests pass (PDF renderer and structure, model, data loader, handler, aggregator, direct counters, goal rules).
- `services/api`: `vitest run src/admin/metrics.test.ts`: 19 tests pass.
- `apps/web`: `vitest run src/reports src/admin/metrics`: 3 files, 22 tests pass (SummaryPage, SummaryResult, MetricsPage).

Sources: `dev-verification.md` (T054 12 of 12, smoke 72 of 72, SC-011-002, SC-011-006), `load-test.md`, `restore-drill.md`, `benchmark-nova-lite.md`, `benchmark-set.md`, `e2e-full-run.md`, `a11y-audit.md`, `asvs-l2.md`, `usability-protocol.md`, `web-perf.md`, `bundles.md`, `spec-compliance.md` (iteration 2), `docs/runbooks/`, `docs/compliance/`, `docs/rules/`, `docs/legal/drafts/`. Spec: `specs/011-launch-readiness/spec.md`. Owner actions: `plan.md` OA-1 to OA-17.

Dev test files: `tests/acceptance/reports/us-059.acceptance.test.ts` (7 tests) and `tests/acceptance/metrics/us-070.acceptance.test.ts` (5 tests). Local: `services/api/src/reports/{model,data,handler}.test.ts`, `reports/pdf/document.test.ts`, `services/api/src/metrics/*.test.ts`, `services/api/src/admin/metrics.test.ts`, `apps/web/src/reports/*.test.tsx`, `apps/web/src/admin/metrics/MetricsPage.test.tsx`, `tests/e2e/summary.spec.ts`, `tests/e2e/admin-metrics.spec.ts` (mocked, results in `e2e-full-run.md`).

## US-059 Health summary PDF

| # | Scenario | Status | Evidence |
|---|---|---|---|
| 1 | Generate in English | PASS | dev us-059 "English PDF with only the chosen sections, no owner block, generation date and DISC-6"; local `model.test.ts` (only chosen sections, FR-177 order) |
| 2 | Owner contact optional | PASS | dev us-059 (owner block typed in the request); `model.test.ts` "no owner block unless requested, and then the typed name and phone"; `document.test.ts` |
| 3 | Disclaimer and confirmed data | PASS | dev us-059 "Confirmed data only" with a fake-extractor import in `ready_for_review` (no Bedrock); `document.test.ts` "no value of the unconfirmed proposal"; `data.test.ts` never reads `IMPORT#`; DISC-6 on every page (`document.test.ts`) |
| 4 | Share on mobile | PASS-LOCAL | `SummaryResult.test.tsx` (share in the click when `canShare` accepts files), `summary.spec.ts` with stubbed `navigator.share` (e2e-full-run: passes on 4 projects). The real device share sheet is an owner manual check (OA-14) |
| 5 | Pet with no records | PASS-LOCAL | `model.test.ts` "keeps the identification and prints 'No records' in every empty section" |
| 6 | Identification first | PASS | dev us-059 "every section in the FR-177 order"; `model.test.ts` (identification first with species, breed, sex, birth date, chip, passport) |
| 7 | Vet visits period | PASS-LOCAL | `data.test.ts` (12-month default, 3-month, "all"), `model.test.ts` "only the visit of today - 2 months with the default period", future visits excluded. The 24-month step is not asserted on dev (only the default period) |
| 8 | Antiparasitics of the last 12 months only | PASS-LOCAL | `data.test.ts` (BETWEEN today - 12 months), `model.test.ts`. The dev suite seeds the 13-month record but the absence is not asserted by a named dev test |
| 9 | Vaccination validity | PASS-LOCAL | `model.test.ts` "expired on / valid until", "states no legal travel status" |
| 10 | Medication courses with DISC-5 | PASS-LOCAL | `model.test.ts` "active course with its dosage as recorded, followed by DISC-5", `document.test.ts` (DISC-5 after the courses) |
| 11 | Owner contact typed, never stored | PASS | dev us-059 (typed in the request only; the handler logs ids, sections, language, bytes, ms only: `handler.test.ts` NFR-021); `model.test.ts` |
| 12 | Language independent of the interface | PASS | dev us-059 French PDF (labels and DISC-6 footer in French); `model.test.ts`, `document.test.ts` |
| 13 | Nothing selected | PASS | dev us-059 400 `too_small` on `sections` (no rate-limit use); `SummaryPage.test.tsx` and `summary.spec.ts` (Generate disabled, reason in words) |
| 14 | Download on desktop | PASS-LOCAL | `SummaryResult.test.tsx` "download with the CL-09 file name and no Share without canShare", `summary.spec.ts`; the filename never carries the pet name (`handler.test.ts`) |
| 15 | Another user's pet | PASS | dev us-059 second account gets 404 `NOT_FOUND` (never 403); `data.test.ts` and `handler.test.ts` (404 for another user or a deleting pet). The cross-account registry on dev is ENV-BLOCKED (2 pass, 122 skipped, no user tokens), as in 008 to 010 |
| 16 | Accessible PDF | PASS-LOCAL | `document.test.ts`: structure tree with Document, H1, H2, Table, TH, L, LI; tagged; language and title; fonts embedded; PDF/UA identifier in XMP; words, not colour alone. PAC or veraPDF check is PENDING-OWNER (OA-14, SC-011-003) |

## US-070 Operations metrics

| # | Scenario | Status | Evidence |
|---|---|---|---|
| 1 | Metrics | PASS | dev us-070 "admin reads every aggregate for the current and the previous month, 8 goals in words", "no personal data in any response" (no e-mail, name, pet name, id); `metrics.test.ts` (no `@`, no fixture name); `MetricsPage.test.tsx`, `admin-metrics.spec.ts` |
| 2 | Support access | PASS | dev us-070 "support reads the metrics but gets 404 on the configuration routes (never 403)"; cross-account staff-role registry entry for `GET /v1/admin/metrics` |
| 3 | Every FR-206 aggregate is present | PASS | dev us-070 (shape, 8 goals with words); `metrics.test.ts` "counters, rates, percentiles and goals G1 to G8, parsed by MetricsResponseSchema"; aggregator and direct tests per counter; dev delta test (pet create and delete moves the metrics) |
| 4 | Rules editor access | PASS-LOCAL | `admin-metrics.spec.ts` (each role reads), `MetricsPage`/nav test "Metrics shown to support, rules-editor and admin only", registry entry. Not exercised on dev (the dev staff user holds admin and support only) |
| 5 | Owner account refused | PASS | dev us-070 "an account without a staff role gets 404 NOT_FOUND"; `metrics.test.ts`; `admin-metrics.spec.ts` (404 page, no metrics call) |
| 6 | Staff without MFA | PASS-LOCAL | Inherited from the shared admin guard in `services/api/src/admin/handler.ts` (002 FR-014, covered by earlier admin suites). **Gap (minor):** no metrics-specific no-MFA test title was found in `metrics.test.ts` or `handler.test.ts`; not exercised on dev |
| 7 | Before collection started | PASS-LOCAL | `metrics.test.ts` "months before collectedFrom answer null with reason not_collected", "before any collection"; `MetricsPage.test.tsx` info banner; `aggregator.test.ts` (`collectedFrom` written once) |
| 8 | Email disabled | PASS-LOCAL | `metrics.test.ts` "email metrics and G8 answer `email_disabled`"; in-app reminders still counted (`remindersSent.inapp`); `MetricsPage.test.tsx`. Dev has email off (0 SES sends, T058), but the exact wording is not asserted by a dev test |

## Launch activities (LA-01 to LA-12)

| # | Scenario | Status | Evidence |
|---|---|---|---|
| LA-01 | Accessibility audit | PASS-LOCAL | `a11y-audit.md`: axe 0 violations on 254 route/width/language runs (74 routes, 320 and 1280 px, FR and EN), 0 on 42 rendered emails, no overflow, no target under 24 px, no keyboard trap; PDF structure in `document.test.ts`; full Playwright run on 4 projects with 0 remaining failures (`e2e-full-run.md`). Local mocked build, Chromium only for the audit. Open: screen readers, devices, PAC/veraPDF (OA-14); accessibility statement still has placeholders (OA-2); FU7-07 and FU8-06 not re-measured |
| LA-02 | AI benchmark per allowed model | PENDING-OWNER | Run done under CD-3: 32 documents, 5 languages, Nova Lite, USD 0.0164. **Result FAIL**: precision 0.789 (gate 0.95), recall 0.241 (gate 0.85), owner-data 1 (gate 0). No record was added, T042 not applicable, so prod imports stay off. The scenario's rule "only a passing model gets a record" holds. Decision needed: OA-9 (retry after prompt changes, test Nova 2 Lite, or launch with imports disabled) |
| LA-03 | Usability protocol | PASS-LOCAL | `usability-protocol.md` (5 participants, consent FR/EN, tasks, results sheet). Sessions are PENDING-OWNER (OA-3); the test-location choice (OQ-18) is still a `[CHOICE]` |
| LA-04 | Rules verification worksheet | PENDING-OWNER | `docs/rules/2026.1-verification-worksheet.md` lists the acts and rule parameters, but the CELEX and exact EUR-Lex link columns are `[TO FILL]` (the seed has no CELEX numbers). The "EUR-Lex reference to check" part is therefore incomplete until the owner fills it (OA-4); no prod publication may happen before |
| LA-05 | Legal documents final | PASS-LOCAL | Drafts in `docs/legal/drafts/{fr,en}/` (legal notice, terms, privacy, AI disclaimer, accessibility v2), owner values marked `[[...]]`. Publication as manifest versions is blocked on OA-2 (T051) |
| LA-06 | DPIA screening and RoPA | PASS-LOCAL | `docs/compliance/record-of-processing.md` and `dpia-screening.md` exist; sign-off boxes and the "re-read the CNIL/WP248 lists" item are PENDING-OWNER (OA-11) |
| LA-07 | Restore drill | PARTIAL | DynamoDB part PASS on dev: restore to an on-demand table in 212 s (RTO 8 h), 12 of 12 sampled keys match (PROFILE and a pet META included), table and backup deleted and proved gone. **S3 version-restore part not done**: explicit KMS deny on the documents key for the administrator SSO role (deliberate control). Needs an owner decision (accept, or run it with an allowed identity). Prod drill is OA-12 |
| LA-08 | Load test | PASS | `load-test.md` (CL-22 profile on dev, 2,181 requests): reads p95 169 ms (budget 400), writes p95 238 ms (budget 800), throttles recorded (217 x 429 are the per-account write limits), FU6-11 closed (upload p95 168 ms). Findings: 41 x 5xx from the dev provisioned table (11 RCU, prod is on-demand), and DynamoDB throttles answering 500 instead of 503 (FU11-06). 10x and 50-import capacity shown by analysis |
| LA-09 | ASVS L2 review | PASS | `asvs-l2.md`: ASVS 4.0.3 L2 met, 0 High, 1 Medium (S-1, availability, blocks prod only until OA-5), 1 Low (S-2, fixed: nosniff); residuals R-01 to R-19 re-confirmed, R-13 closed. Desk review, no AWS call (SSO expired) |
| LA-10 | Email go-live preparation | PASS-LOCAL | `docs/runbooks/email-go-live.md` (163 lines). Dev proves nothing was enabled: 0 SES sends (T058). Enabling is CD-7, owner action OA-6 |
| LA-11 | Observability completion | CD-GATED | NFR-029 alarms are built behind `alarms.<name>.enabled`, all `false` on dev (0 new alarms, T058), dashboard widgets added (spec-compliance m-6). Turning prod alarms on is the owner decision CD-6 / OA-8 |
| LA-12 | Prod launch runbook | PASS-LOCAL | `docs/runbooks/prod-launch.md` (210 lines) covers the prod steps in order; no 011 task ran any of them (prod untouched, T058) |

## SC-011-009: LA evidence set

| Required artefact | Present | File |
|---|---|---|
| a11y audit | yes | `a11y-audit.md` |
| benchmark report(s), CD-3 approved | yes (FAIL result) | `benchmark-nova-lite.md`, `benchmark-set.md` |
| usability protocol | yes | `usability-protocol.md` |
| rules worksheet | yes (CELEX columns to fill) | `docs/rules/2026.1-verification-worksheet.md` |
| legal drafts | yes | `docs/legal/drafts/` |
| RoPA and DPIA screening | yes (unsigned) | `docs/compliance/` |
| restore drill, CD-4 approved | yes (S3 part not done) | `restore-drill.md`, `docs/runbooks/restore.md` |
| load test, CD-5 approved | yes | `load-test.md` |
| ASVS L2 | yes | `asvs-l2.md` |
| email go-live runbook | yes | `docs/runbooks/email-go-live.md` |
| prod launch runbook | yes | `docs/runbooks/prod-launch.md` |
| every owner action listed in plan.md | yes | plan.md OA-1 to OA-20 (below) |

SC-011-009: **met** as an artefact set.

## Other success criteria (for the traceability pass)

| SC | Status | Evidence |
|---|---|---|
| SC-011-001 | PASS-LOCAL | real renderer tests in `document.test.ts` (FR and EN, DISC-6 on every page) |
| SC-011-002 | PASS | dev, 20 requests: warm p95 1.15 s (budget 3 s), cold 2.9 s (budget 6 s) |
| SC-011-003 | PASS-LOCAL | automated structure checks; PAC/veraPDF PENDING-OWNER (OA-14) |
| SC-011-004 | PASS | dev shape and scan tests plus aggregator fixtures |
| SC-011-005 | PASS / PASS-LOCAL | summary cross-account 404 on dev (second account); staff roles 404 on config routes; full two-user registry ENV-BLOCKED (122 skipped) |
| SC-011-006 | PASS | dev: 2 Lambdas, 1 mapping, 1 queue, 0 new alarm, 0 SES sends, Bedrock only in the CD-3 window (73 calls on 2027-01-01, none since) |
| SC-011-007 | PASS with amendment | amended 2027-01-02 (`/rules` LCP exception kept, entry-chunk target withdrawn, `/app` TBT 167 ms moves to FU11-01): not met as originally written, accepted by the amendment |
| SC-011-008 | PASS-LOCAL | `bundles.md`, `check-bundles` (35 bundles clean at the wave 4 gate); reports 1.055 MB within 1.5 |
| SC-011-010 | PASS-LOCAL | axe 0 in `a11y-audit.md`; full Playwright on 4 projects with no remaining failure (`e2e-full-run.md`) |
| SC-011-011 | not part of this task | traceability pass is T050 |

## Non-PASS scenarios

| Scenario | Status | Reason | Owner |
|---|---|---|---|
| LA-02 AI benchmark | PENDING-OWNER | Nova Lite fails 3 of 5 gates; no record, prod imports stay off | OA-9 |
| LA-04 Rules worksheet | PENDING-OWNER | CELEX and EUR-Lex link columns are `[TO FILL]`; verification not done | OA-4 (worksheet completion is also a gap the technical-writer could prefill) |
| LA-07 Restore drill | PARTIAL | S3 noncurrent-version restore blocked by the documents KMS explicit deny | owner decision; OA-12 for prod |
| LA-11 Observability | CD-GATED | alarms built but OFF (CD-6) | OA-8 |

PASS-LOCAL rows that carry an owner follow-up: US-059 #4 (real share sheet) and #16 (PAC/veraPDF), LA-01 (screen readers, devices, statement), LA-03 (sessions), LA-05 (publication), LA-06 (sign-off), LA-10 (SES), LA-12 (prod run). Minor test gaps, none a failure: US-070 #6 has no metrics-specific no-MFA test; US-070 #4 (rules editor) and US-059 #7 (24-month period) are not exercised on dev.

## Findings to route (none blocks the slice)

1. **Summary route gateway throttle is rate 0.25 / burst 2** (`reports.routeThrottle`, dev and prod): intended, review finding S-1 accepted it for the MVP (`code-review.md`) so the PDF route cannot starve the account concurrency of 10. About 15 PDFs a minute for the whole service; the v1.1 trade-off is noted in `code-review.md`. No action.
2. **us-059 "21st request answers 429" is fragile** (fixed clock-hour window plus the route throttle made the first run fail; passes on re-run). Test fix, owner test-writer: start the step only when at least 2 minutes remain in the clock hour.
3. **DynamoDB throttling answers 500 instead of 503** (FU11-06, backend-developer, v1.1).
4. **Dev table read capacity (11 RCU)** throttled the last minutes of the load test; prod is on-demand. No action (cost).
5. **Spec-compliance status**: iteration 2 is CONDITIONALLY APPROVED. Its condition 2 (T046) is recorded as done in `e2e-full-run.md`; condition 1 (Lighthouse) is covered by the SC-011-007 amendment and the CI Lighthouse decision in `web-perf.md`. No iteration 3 verdict is on file: the orchestrator should record it.
6. **Cold-start comparison before and after T023 is within noise** (`dev-verification.md`); zips are 14 to 23 percent smaller. Informational.

## Owner actions pending (plan.md)

| ID | Action | Related scenario | State |
|---|---|---|---|
| OA-1 | Renew SSO, `iam/apply-iam.sh --dry-run`, then `--envs prod` (maintainer roles if T033 says so); Access Analyzer re-run | LA-12 | pending |
| OA-2 | Legal: publisher identity, contact email, review of terms, privacy, AI disclaimer, DISC wording, accessibility statement; sign off drafts (then T051) | LA-05, LA-01 | pending |
| OA-3 | Usability test, 5 first-time users on phones (location: OQ-18) | LA-03 | pending |
| OA-4 | Verify rules 2026.1 against EUR-Lex with the worksheet; MFA rules editor publishes in prod | LA-04 | pending |
| OA-5 | Lambda concurrency quota increase, then reserve doc-processor concurrency (dev 5, prod 20) | LA-09 S-1, LA-08 | pending |
| OA-6 | Domain, SES production access, DNS, enable email in prod (CD-7) | LA-10 | pending |
| OA-7 | Confirm prod AI limits and Bedrock invocation logging off | LA-12 | pending |
| OA-8 | Decide alarms (CD-6) and merge the flag flip | LA-11 | pending |
| OA-9 | Benchmark outcome: Nova Lite failed; retry, test Nova 2 Lite, or launch with imports disabled | LA-02 | **decision needed, blocks prod AI imports** |
| OA-10 | Sign the doc-processor isolation risk acceptance (ADR-0020) | LA-09 | pending |
| OA-11 | Sign RoPA and DPIA screening; confirm the AWS DPA (incl. Bedrock) | LA-06 | pending |
| OA-12 | Optional: prod restore drill (PITR to a drill table); also decide the S3 restore step | LA-07 | pending |
| OA-13 | First prod deployment per `docs/runbooks/prod-launch.md` | LA-12 | pending |
| OA-14 | Manual tests: share sheet on a phone, PAC or veraPDF on the summary PDF (FR and EN), screen reader pass on the summary and metrics pages, 44 px rule on devices, plus the earlier slices' manual items | US-059 #4 and #16, LA-01 | pending |
| OA-15 | Approve CD-8 end-of-project dev regression run (T047) | none | pending |
| OA-16 | CD-4 and CD-5 approvals | LA-07, LA-08 | done (drill and load test ran) |
| OA-17 | Product decisions: booster lead days (OQ-13), appointment email title (OQ-17), other follow-ups | none | pending |
| OA-18 | Accept the launch performance exceptions (`/rules` LCP 4,000 ms exception, `/app` TBT margin) or ask for FU11-05 / FU11-01 first | none | pending |
| OA-19 | Decide the identity for S3 document-version restores (documents KMS key denies the admin SSO role) | LA-07 S3 step | pending |
| OA-20 | Acknowledge the global summary-PDF throttle 0.25/s, burst 2 (S-1, FU11-03) | none | informational |

Dependent tasks still open: T047 (CD-8, OA-15), T051 (OA-2). T042 is not applicable (no model passed).
