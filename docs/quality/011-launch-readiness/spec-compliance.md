# Spec compliance review: 011-launch-readiness (T056)

- **Reviewer**: spec-compliance-reviewer, iteration 1, 2027-01-01
- **Branch**: `011-launch-readiness`, HEAD `71436c3`, clean working tree
- **Inputs**: spec.md (CL-01 to CL-34, LA-01 to LA-12, SC-011-001 to SC-011-011), plan.md (CD-1 to CD-10, D1 to D13, follow-up disposition, OA-1 to OA-17), data-model.md v1.14, contracts/openapi.yaml, checklists/requirements.md, tasks.md, orchestrator-notes.md (amendments: CL-25 in MiB with the imports and account exceptions; contract 404 for staff without a role or MFA; S-1 summary route throttle; S-2 nosniff)
- **Code**: read only. Nothing was changed except this report and the 011 section of `docs/quality/traceability-matrix.md`.

## Verdict: CHANGES_REQUESTED

There are 0 blockers and 3 major findings:

- **M-1**: the G7 safety counter can never fire.
- **M-2**: the CL-24 / SC-011-007 web performance targets are either unmet or not measured.
- **M-3**: T046, the full Playwright run on the 4 projects, was not done.

There is a further gap: the gates could not be completed here because of machine load (see "Checks"). Apart from those items, both FRs are implemented with named tests, and every LA artefact the build can produce exists.

## Checks (real results, run by this review)

A full Playwright run on 4 projects (vite preview on port 4173 plus 4 workers, apparently T046) was running on this machine at the same time as this review, which made every check very slow. Each check had a hard timeout. This review stopped its own processes, and left nothing running.

| Check | Result |
|---|---|
| `npm run typecheck` | **Partial, no error seen**: web, api, av-scanner and rules-engine passed (0 TS errors). shared and infra were cut off by the 15-minute cap (exit 143, a timeout, not a TS error) |
| `npm run lint` | **Partial**: web passed. api was cut off by the cap (exit 143) before it printed any result. av-scanner and infra did not run |
| `npm run format:check` | Not completed (stopped at the cap) |
| `npm test` | **Not run by this review**, because of the concurrent Playwright load |
| `npx cdk synth -c env=dev` and `check-bundles` | **Not run by this review**. Last evidence: wave 4 gate in `orchestrator-notes.md` (dev and prod synth pass, 35 bundles clean, infra 1252 passed / 10 skipped, docker-free timeout re-run in CI) |

The orchestrator must run the full wave gate once T046 ends (lint, typecheck, format:check, test, i18n:check, synth, check-bundles) before T057. Under the reviewer rules, checks that were not completed cannot count as green. On its own, this prevents APPROVED, in addition to M-1 to M-3.

## Status legend

| Status | Meaning |
|---|---|
| IMPLEMENTED+TESTED | Code plus at least one named test that asserts the behaviour |
| IMPLEMENTED-UNTESTED | Code present, no test asserting that part |
| PARTIAL | Part of the requirement is missing or is not evidenced |
| DEVIATES | Built differently from the spec |
| MISSING | Nothing was built |
| PENDING-AWS | The offline part is done. What remains needs the AWS SSO (expired) or a CD-gated run, and is not counted as a failure |
| PENDING-OWNER | An owner action at the end of the project (OA-n) |
| EVIDENCE | A document deliverable with no automated test by design |

## 1. Functional requirements and user stories

| Req | Code | Tests | Status | Notes |
|---|---|---|---|---|
| FR-177 sections, order, owner block, caps, "No records" (CL-02, CL-03, CL-06) | `services/api/src/reports/{data,model,handler}.ts`, `pdf/document.ts`; `packages/shared/src/api/reports.ts`, `reports/limits.ts` | `reports/model.test.ts` (order, identification first, visits period, antiparasitics 12 months, validity words, DISC-5, contacts, "No records", 200 cap, 2,000 chars, sanitiser); `pdf/document.test.ts` (FR-177 order, owner block off, structure); `data.test.ts` (ownership, SC reads, no Scan); `handler.test.ts` (binary 200, 404, 429, 503); `SummaryPage.test.tsx`; `e2e/summary.spec.ts` | IMPLEMENTED+TESTED | minor m-1 (passport model not printed), m-2 (archived/deceased note has no date, OQ-6). Dev acceptance: PENDING-AWS (T054) |
| FR-178 language and sections before generation, no section → disabled and 400 (CL-02, CL-09) | `SummaryRequestSchema` (`.min(1)`), `apps/web/src/reports/SummaryPage.tsx`, `SectionPicker.tsx` | `model.test.ts` "fully in the PDF language, independent of the interface"; `document.test.ts` "entirely in French"; `shared/api/reports.test.ts` (empty sections rejected); `SummaryPage.test.tsx` "disables Generate with no section"; `e2e/summary.spec.ts`; `tests/contract/openapi-011.test.ts` | IMPLEMENTED+TESTED | minor m-3: no server test names the `too_small` issue code on `sections` |
| FR-179 DISC-6 on every page, date, time and zone, confirmed data only (CL-04, CL-05) | `model.ts` (CL-05 guard, `skippedRecordIds`), `handler.ts` (`SummaryUnconfirmedRecordSkipped`), `infra/lib/constructs/reports.ts` (no `IMPORT#`) | `document.test.ts` "DISC-6 and Page n of N on every page", "contains no value of the unconfirmed proposal"; `model.test.ts` "skips an ai-import record without confirmedBy"; `data.test.ts` "never reads an IMPORT# key"; `infra/test/reports.test.ts` "no IMPORT#" | IMPLEMENTED+TESTED | Dev acceptance with an import ready for review: PENDING-AWS (T054) |
| FR-180 download with the CL-09 name, Share only with `canShare({files})`, cancel is not an error | `apps/web/src/reports/{SummaryResult.tsx,share.ts}` | `SummaryResult.test.tsx` (CL-09 name, canShare gate, AbortError ignored); `e2e/summary.spec.ts` (stubbed share) | IMPLEMENTED+TESTED | Real share sheet on a device: PENDING-OWNER (OA-14) |
| FR-206 metrics without personal data, current and previous month, G1 to G8, three staff roles read only (CL-11 to CL-18) | `services/api/src/metrics/{rules,markers,aggregator,direct}.ts`, `admin/metrics.ts`, `shared/metrics/catalogue.ts`, `shared/api/metrics.ts`, `apps/web/src/admin/metrics/*`, `infra/lib/constructs/metrics.ts` | `metrics/rules.test.ts`, `aggregator.test.ts`, `direct.test.ts`; `admin/metrics.test.ts` (goals, not_collected, email_disabled, no "@", 404 non-staff, ≤ 3 queries); `MetricsPage.test.tsx`; `e2e/admin-metrics.spec.ts`; `openapi-011.test.ts`; `infra/test/metrics.test.ts` | **DEVIATES (G7)** | **M-1**: the G7 rule reads `origin` as an object, but records store `origin = 'ai-import'` as a string with a top-level `confirmedBy`. Minor m-4: "reminders sent in-app are counted while email is off" is not asserted. Dev acceptance: PENDING-AWS (T054) |
| US-059 (5 product scenarios + 11 refinements) | as FR-177 to FR-180 | as above; every Gherkin scenario maps to a named unit, web or e2e test (see §2) | IMPLEMENTED+TESTED (local) | `tests/acceptance/reports/us-059.acceptance.test.ts` **not authored yet**: PENDING-AWS (T054). Device share: OA-14 |
| US-070 (2 product scenarios + 6 refinements) | as FR-206 | as above | PARTIAL | G7 (M-1). Spec wording drift on 403 versus 404 (m-5). `tests/acceptance/metrics/us-070.acceptance.test.ts` **not authored yet**: PENDING-AWS (T054) |

## 2. Acceptance scenarios to tests

| Scenario | Test assertion | Status |
|---|---|---|
| US-059 Generate in English | `model.test.ts` "keeps the FR-177 order ... only the chosen sections"; "no owner block unless requested" | TESTED |
| US-059 Owner contact optional / typed, never stored | `model.test.ts`, `document.test.ts` "no owner block unless requested"; handler logs test (`SummaryGenerated` has no owner values); no write command in `data.test.ts` | TESTED (the "no stored item contains them" part is structural: the summary code path has no write) |
| US-059 Disclaimer and confirmed data | `document.test.ts` "no value of the unconfirmed proposal", "DISC-6 ... every page"; `model.test.ts` generation date and zone | TESTED (dev import: T054) |
| US-059 Share on mobile | `SummaryResult.test.tsx` "shares the PDF file in the click"; `e2e/summary.spec.ts` "Share is offered ..." | TESTED (device: OA-14) |
| US-059 Pet with no records | `model.test.ts` "keeps the identification and prints No records" | TESTED |
| Identification first, FR-177 order | `model.test.ts`, `document.test.ts` | TESTED |
| Vet visits period (default, 24 months) | `model.test.ts` "only the visit of today - 2 months", `data.test.ts` periods | TESTED |
| Antiparasitics 12 months | `model.test.ts`, `data.test.ts` BETWEEN | TESTED |
| Vaccination validity, no legal status | `model.test.ts` "expired on / valid until", "states no legal travel status" | TESTED |
| Courses with DISC-5 | `model.test.ts`, `document.test.ts` "DISC-5 after the courses" | TESTED |
| Language independent of the interface | `model.test.ts`, `document.test.ts` French | TESTED |
| Nothing selected → disabled + 400 `too_small` | `SummaryPage.test.tsx`, `e2e/summary.spec.ts`, `reports.test.ts` (success false) | TESTED (issue code not named, m-3) |
| Download on desktop, file name | `SummaryResult.test.tsx`, `e2e/summary.spec.ts` | TESTED |
| Another user's pet → 404 | `handler.test.ts`, `data.test.ts`, cross-account registry entry `POST /v1/pets/{petId}/summary` | TESTED (live two-user run: T047 CD-8) |
| Accessible PDF | `document.test.ts` structure tree, Lang, title, embedded fonts, PDF/UA id | TESTED (PAC/veraPDF: OA-14) |
| Edge: `deleting` pet → 404; archived/deceased marked | `data.test.ts`; `model.test.ts` "notes an archived or deceased pet" | TESTED (date missing, m-2) |
| Edge: 4 MB → 503 `summary_too_large`; 12 s budget | `handler.test.ts` | TESTED |
| Edge: bidi and control characters; glyphs outside the font | `model.test.ts`, `document.test.ts` | TESTED |
| Edge: rate limit 20/h → 429 + Retry-After; fail closed 503 | `handler.test.ts`, `rate-limit-modes.test.ts` | TESTED |
| US-070 Metrics (current and previous month, no personal data) | `admin/metrics.test.ts`, `MetricsPage.test.tsx`, `e2e/admin-metrics.spec.ts` | TESTED |
| US-070 Support / rules editor read | `e2e/admin-metrics.spec.ts` per role; `staffRoleRegistry011` | TESTED |
| US-070 Owner account refused | `admin/metrics.test.ts` "caller without a staff role gets 404"; e2e "non-staff account sees the 404 page" | TESTED against the amended contract (404). Spec text still says 403 (m-5) |
| US-070 Staff without MFA | staff guard (002), contract 404 | TESTED by the 002 staff-guard suite |
| US-070 Before collection started | `admin/metrics.test.ts` not_collected; `MetricsPage.test.tsx` banner | TESTED |
| US-070 Email disabled | `admin/metrics.test.ts` email_disabled | PARTIAL (in-app count not asserted, m-4) |
| Edge: aggregator disabled → collection disabled | `admin/metrics.test.ts` | TESTED |
| Edge: stream retries, distinct users exactly once | `aggregator.test.ts` (marker idempotency) | TESTED |

## 3. Contract conformance (contracts/openapi.yaml)

| Item | Result |
|---|---|
| `POST /v1/pets/{petId}/summary`: JWT, body `SummaryRequest` (strict), 200 `application/pdf` with `Content-Disposition` and `Cache-Control: no-store`, 400/401/404/409/415/429/503 | Conforms (`handler.ts:97-107`; `handler.test.ts`; `openapi-011.test.ts`) |
| `GET /v1/admin/metrics?month=`: 200 `MetricsResponse`, 400, 401, 404 (never 403) | Conforms after the orchestrator's contract correction (staff guard `notFound`, `admin/metrics.test.ts:260`) |
| Month range | The contract and the code allow the current month plus 12 back (`METRICS_MONTHS_BACK = 12`). spec CL-15 still says 13 (m-5) |
| Zod ↔ contract | `openapi-011.test.ts` (schemas, examples, error codes). Web: `admin/metrics/api.ts` parses with `MetricsResponseSchema`; `reports/api.ts` uses the `SummaryRequest` type |
| S-2 nosniff on every response | `platform/http.ts` `NOSNIFF` in the base headers |

## 4. Data model (data-model.md v1.14)

| Item | Result |
|---|---|
| `METRICS#<month>` / `METRICS#ALL` / `METRICS#META/COLLECTION` keys through `keys.ts` | Conforms (`keys.test.ts`, aggregator tests) |
| `UserCounters` markers with the F-03 conditions and the `mVerifiedAt` transaction | Conforms (`markers.ts`, `aggregator.test.ts`); grants `UpdateItem`/`ConditionCheckItem` on `USER#*` |
| 4 stream filters (F-02) | Conforms (`infra/lib/constructs/metrics.ts:51-97`, `infra/test/metrics.test.ts`) |
| §3 `g7Unconfirmed#_` source "`origin.type = ai-import` and no `origin.confirmedBy`" | **DEVIATES in practice**: the data model describes the logical shape, but the stored item is flat (`origin: 'ai-import'`, `confirmedBy` at the top level, `services/api/src/records/create.ts:51-56`). `rules.ts:201-206` only matches an object → M-1 |
| AP-94 summary reads: SC, base + LSI1 + LSI2, no GSI, no `IMPORT#` | Conforms (`data.ts`, `data.test.ts:303-316`) |
| AP-93 `DOCDELETE` sparse GSI2, reconciler ≤ 100 | Conforms (`documents/delete.test.ts`, `pet-purge-unit.test.ts`, `account/jobs.test.ts`) |
| `document_rejected` TTL 30 days | Conforms (`notifications/write.ts:49-53`, `write.test.ts:85`) |
| No `Scan` on request paths | Conforms (`expectAllCommandsSafe` and the "no Scan" tests) |

## 5. Launch activities LA-01 to LA-12

| LA | Evidence | Status | What remains |
|---|---|---|---|
| LA-01 a11y audit (NFR-022) | `a11y-audit.md`: 254 runs with 0 axe violations, 42 emails with 0; T035 fixes; keyboard specs already in `tests/e2e/*` (calendar, import review, trips, summary, back office) | PARTIAL | Firefox/WebKit runs and the full 4-project run T046 (M-3); PAC/veraPDF, screen readers, the 44 px rule (OA-14) |
| LA-02 benchmark (NFR-026/027) | `tools/ai-benchmark/make-set.ts`, `make-truth.ts`, `benchmark-set.md` (32 docs, dry run) | PENDING-AWS | T041 Nova Lite run (CD-3, USD 0.50 cap) → `benchmark-nova-lite.md`; T042 real record + config test |
| LA-03 usability protocol (NFR-025) | `usability-protocol.md` | EVIDENCE | sessions OA-3 |
| LA-04 rules worksheet (NFR-028) | `docs/rules/2026.1-verification-worksheet.md` (CELEX numbers marked [TO FILL]) | EVIDENCE | verification OA-4 |
| LA-05 legal drafts v2 (NFR-033) | `docs/legal/drafts/{fr,en}/*.v2.md`, `[[OQ-3]]`/`[[OQ-5]]` placeholders | EVIDENCE | sign-off OA-2, then T051 |
| LA-06 RoPA + DPIA (NFR-018) | `docs/compliance/record-of-processing.md`, `dpia-screening.md` | EVIDENCE | sign-off OA-11 |
| LA-07 restore drill (NFR-007) | `docs/runbooks/restore.md` | PENDING-AWS | T043 (CD-4): `tools/drill/restore-drill.ts` and its test **not authored yet**, then the run and `restore-drill.md`; check the restore limits against the AWS docs (orchestrator note T053) |
| LA-08 load test (NFR-008/001) | none yet | PENDING-AWS | T044 (CD-5): `tools/load/{run,profile}.ts` **not authored yet**, then the run, `load-test.md`, the FU6-11 re-measure |
| LA-09 ASVS L2 (NFR-009) | `asvs-l2.md`, `security-review.md`: PASS, no open High; R-06, R-13, 009 I-2/I-4, 010 I-3 dispositioned | EVIDENCE (PASS) | S-1 throttle is a v1.1 review item; OA-10 signature |
| LA-10 email go-live (NFR-030) | `docs/runbooks/email-go-live.md` (request text, DKIM, MAIL FROM, DMARC, checks) | EVIDENCE | CD-7 / OA-6 at the end of the project |
| LA-11 observability (NFR-029) | `launch-alarms.ts` (8 flags, all false), `infra/test/launch-alarms.test.ts`, invariants (0 alarms); Logs Insights widgets `observability-stack.ts:635-651` | IMPLEMENTED+TESTED | CD-6 / OA-8 at the end. Minor m-6: the widget filter names `MetricsAggregationFailed`, which no code logs |
| LA-12 prod launch runbook | `docs/runbooks/prod-launch.md` (OA-1 to OA-14 in order) | EVIDENCE | OA-13; no task deploys prod |

## 6. Folded follow-ups (plan "Follow-up disposition")

| Item | Task | Evidence | Status |
|---|---|---|---|
| FU9-06 `/rules` LCP 2.5 s | T021, T022 | `lighthouserc.json`: one matrix entry (LCP 2,500 / CLS 0.1 / TBT 200) including `/rules` and the summary URL | **PARTIAL (M-2)**: no Lighthouse result recorded (`web-perf.md` defers to T022, which recorded none). Entry chunk is 695,041 B against the ≤ 450 KB target of CL-24 / SC-011-007 |
| `/app` TBT median ≤ 150 ms | T021 | none | **PARTIAL (M-2)**: not measured |
| FU9-07 bundles (CL-25, MiB, exceptions) | T023, T024 | `bundles.md`, `infra/scripts/check-bundles.mjs:101-128` (1.0 MiB; reports 1.5, imports 1.3, account 1.25) | IMPLEMENTED+TESTED (check-bundles, see Checks) |
| FU5-02 import cycle | T023 | `reminders/dose-plan.ts` | IMPLEMENTED (unit suites green) |
| I-3 rate limits fail closed (CL-26) | T019 | `rate-limit.ts`, per-scope `failOpen: false`; `rate-limit-modes.test.ts` (table + source scan; export and `resend-user` exceptions) | IMPLEMENTED+TESTED (m-7: password reset start has no API route, S-5; CL-26 wording to amend) |
| R-13 415; 010 I-1; 010 I-4 | T020 | `validate.ts`; `http.test.ts` private-cache walk; `travel/notify.ts:252` + `notify.test.ts:196` | IMPLEMENTED+TESTED |
| R-06 breached passwords | T039 | `asvs-l2.md` §4, CD-10 OFF | EVIDENCE (accepted) |
| 009 I-2, I-4 | T039 | `security-review.md` §3 | EVIDENCE |
| M-1 / FU6-04, FU7-10 doc-processor isolation | T010 | `docs/adr/0020-doc-processor-parser-isolation.md`; G-1 75 s budget done (T018) | EVIDENCE; OA-10 |
| FU6-08 stuck `deleting` | T018 | `account/jobs.ts`, `jobs.test.ts` | IMPLEMENTED+TESTED |
| Open point 8 / FU6-09 TTL | T018 | `notifications/write.ts`, `write.test.ts:85` | IMPLEMENTED+TESTED |
| Open point 12, 004 S-8, R-17 RoPA | T052 | `record-of-processing.md` (failure queues, staff names, metric markers) | EVIDENCE |
| FU8-04 `AISPEND#*` trim; R-15, R-17 triage | T006, T033 | `iam-reconciliation.md` PASS; `iam/maintainers/maintainer-operator-policy.json` | EVIDENCE; prod part OA-1 |
| FU7-07, FU8-06 shell CLS and overlap | T035 | `e2e/shell-layout.spec.ts` (CLS checks) | IMPLEMENTED+TESTED (4-project confirmation in T046, M-3) |
| FU5-05 / FU4-01 PWA flake | T037 | `e2e/pwa.spec.ts:158` directory lock | IMPLEMENTED; no-flake proof across 4 projects waits for T046 (M-3) |
| FU6-11 uploads p95 | T044 | none | PENDING-AWS (CD-5) |
| 008 hand-off 1 real NFR-026 records | T040-T042 | see LA-02 | PENDING-AWS (CD-3) |
| Alarms FU7-01, FU7-02, FU5-04, FU6-06, 009 CD-2, 010 CD-3, 008 CD-1/CD-2 | T031 | `launch-alarms.ts`, tests | IMPLEMENTED+TESTED (flags off, CD-6 at the end). FU6-10 not built, by decision |
| 008 CD-3, 009 prod items, 010 deploy note | plan | OA-1, OA-7, OA-11, OA-13 | PENDING-OWNER |
| FU6-05 concurrency quota | plan | OA-5 | PENDING-OWNER |
| Deferred dev regressions | T047 | none | PENDING-AWS (CD-8) |
| FU9-02, FU5-09, FU7-06, M3/R-18 | plan | OA-17 (OQ-13, OQ-16, OQ-17) | PENDING-OWNER (no code by design) |
| Low/Info backlog (FU5-01 ...) | none | plan table | Not in 011 by design (v1.1 backlog) |
| CI-PUSH trigger | T038 | skipped: 6 PRs open | Done as specified (conditional skip) |

## 7. NFRs extended here (checklist)

| NFR | Status | Evidence / remainder |
|---|---|---|
| NFR-001 | PENDING-AWS | summary p95 over ≥ 20 requests and the load test (T058, T044); bundles OK |
| NFR-002 | PARTIAL | M-2 |
| NFR-010 | IMPLEMENTED+TESTED | 404 in the handler, data and registry; live run T047 |
| NFR-011 | IMPLEMENTED+TESTED | 20/h fail closed; modes table. S-1 route throttle 0.25/s, burst 2 (orchestrator-accepted; v1.1 review). m-8: `reports.rateLimitPerHour` is validated, but the handler uses the shared constant 20, so the config key has no effect |
| NFR-013 | IMPLEMENTED+TESTED | `infra/test/{reports,metrics}.test.ts`, T033 PASS; IAM JSON diff matches the infra (boundary, operator triage); CI still OIDC only (no key in the `ci.yml` diff) |
| NFR-014 | IMPLEMENTED+TESTED | handler log tests (ids, codes, counts); `MetricsViewed { role }` |
| NFR-017 | PENDING-AWS / OWNER | Bedrock only in the T041 window; RoPA lists processors; OA-11 |
| NFR-020 | IMPLEMENTED+TESTED | nothing stored by the summary route; metric items with no personal data (invariant tests); TTL |
| NFR-021 | IMPLEMENTED+TESTED | server-side aggregates; "@" and fixture-name scan |
| NFR-022 | PARTIAL | unit PDF structure + axe; T046 and OA-14 remain |
| NFR-023 | IMPLEMENTED+TESTED | `reports` namespace lazy; `i18n:check` (see Checks) |
| NFR-024 | PARTIAL | unit + e2e on chromium/mobile-320; T046 4 projects; OA-14 devices |
| NFR-027 | PENDING-AWS | T042 |
| NFR-031 | IMPLEMENTED+TESTED | `infra/test/invariants.test.ts` SC-011-006 (1 mapping, 0 alarms, no reserved concurrency); deployed check T058 |
| NFR-032 | PENDING | T050 release pass (matrix rows for 011 added in preliminary form by this review) |

## 8. Tasks (tasks.md)

- **Artefacts present but box not ticked**: T011, T012, T015, T016, T019. The code and tests exist, and they are committed in `06a8e74`. minor m-9: T062 must tick them.
- **Open, not CD-gated, required before T057**:
  - T046: `e2e-full-run.md` is absent (M-3).
  - T055: the code review runs in parallel with this review.
- **Open, PENDING-AWS or CD-gated**: T041, T042, T043, T044, T047, T054, T058. These are not failures here.
  - T054 still needs both acceptance suites to be authored. They can be written now, skipped locally, and run in T058.
  - T043 and T044 still need their scripts to be authored.
- **Owner-blocked**: T051 (OA-2).
- No task was silently skipped. T038 records its conditional skip.

## 9. Findings (routed)

Format: `[SEV] [REQ] problem → expected → file:line → owner`.

### Major

- **M-1** [SEV: major] [FR-206 / G7 / CL-14] The G7 rule looks for `origin` as a map (`rec(next.origin)?.type === 'ai-import'` and `origin.confirmedBy`). Health records store `origin: 'ai-import'` as a string, with `confirmedBy` at the top level (`records/create.ts:51-56`, read back the same way by `records/view.ts:86-92` and `reports/data.ts:67-75`). The safety counter G7 ("records saved without user confirmation", a hard requirement) therefore never counts, whatever happens, and the goal always shows "met". The test fixture uses the map shape (`rules.test.ts:395-407`), so it passes.
  - Expected: match the stored shape (`next.origin === 'ai-import' && !str(next.confirmedBy)`) and keep the map form only if another writer uses it; change the fixture to the real item shape, and add a test built from `importOriginAttributes()`. Optionally, data-model §3 could note the flat storage.
  - Location: `services/api/src/metrics/rules.ts:200-208`; `rules.test.ts:395-407`.
  - Owner: **backend-developer** (fix), **test-writer** (fixture built from the writer).
- **M-2** [SEV: major] [NFR-002 / CL-24 / SC-011-007 / FU9-06] Three parts of this are unmet or unproven:
  - The entry chunk is 695,041 B against the ≤ 450 KB target (`web-perf.md`).
  - No Lighthouse result is recorded for `/rules` LCP ≤ 2,500 ms or for the `/app` TBT median ≤ 150 ms. `lighthouserc.json` is correct, but no run evidence exists.
  - Expected: run `npx lhci autorun` (median of 3) and record the `/rules`, `/app` and summary results in `web-perf.md`.
  - Expected: for the entry chunk, either split the remaining code (Amplify auth, zod, eager shell pages) to ≤ 450 KB, or record an orchestrator or owner amendment of CL-24 / SC-011-007, as was done for CL-25, with a v1.1 follow-up.
  - Location: `docs/quality/011-launch-readiness/web-perf.md`; `apps/web/src/app/routes.tsx`.
  - Owner: **frontend-developer** (split or measurement); the orchestrator records the amendment if one is chosen.
- **M-3** [SEV: major] [NFR-022 / NFR-024 / SC-011-010 / LA-01 / FU5-05] T046 has not run: there is no `e2e-full-run.md`. The plan makes the full 4-project run mandatory before the PR, because T021 changes the i18n loading of every route and T035 changes the shell. The LA-01 audit ran on Chromium only. The PWA flake fix and the CLS fixes are not proven across the 4 projects.
  - Expected: a full `npx playwright test` on chromium, firefox, webkit and mobile-320, recorded with counts and any re-runs.
  - Location: `docs/quality/011-launch-readiness/e2e-full-run.md` (missing).
  - Owner: **test-writer**.

### Minor (may be deferred as logged follow-ups)

- **m-1** [FR-177 / CL-03] The identification section prints the passport number and issue date but not the passport **model**. Expected: add `passport.model` from `PASSPORT#` (`shared/api/pets.ts:193`). Location: `reports/data.ts:218-221`, `model.ts:87,215-218`. Owner: **backend-developer**.
- **m-2** [FR-177 / OQ-6] The archived or deceased header says "Archived pet" / "Deceased pet" with no date. Expected: the date from `statusChangedAt`. Location: `reports/model.ts:386-389`, `shared/i18n/*/reports.json:80-81`. Owner: **backend-developer**.
- **m-3** [FR-178] No test asserts the issue code `too_small` on path `sections`; tests only check that the request is rejected. Location: `packages/shared/src/api/reports.test.ts:27-34`. Owner: **test-writer**.
- **m-4** [FR-206, US-070 "Email disabled"] There is no assertion that `remindersSent.inapp` is still counted while email is off. Location: `services/api/src/admin/metrics.test.ts:222-234`. Owner: **test-writer**.
- **m-5** [FR-206 / CL-15 / US-070 / SC-011-005] The spec text lags the amended contract:
  - CL-15 says "13 months back", while the contract and code allow the current month plus 12.
  - The "Owner account refused" scenario and SC-011-005 say 403, while the contract and code return 404.
  - CL-26 still lists "password reset start" (S-5).
  - Expected: dated amendments in spec.md. Owner: **se-architect**.
- **m-6** [NFR-029 / CL-33] The metrics widget filters on `MetricsAggregationFailed`, which no code emits. The aggregator logs `MetricWriteFailed`, `MetricMarkerFailed`, `MetricStreamRecordUnreadable`, `MetricCollectionWriteFailed` and `MetricCollectionReadFailed`. Expected: the widget query lists the real events. Location: `infra/lib/stacks/observability-stack.ts:647-651`. Owner: **aws-infrastructure-engineer**.
- **m-7** [NFR-011 / CL-26] Password reset start has no API route, so it has no limiter to fail closed (S-5). No code change; the wording goes in m-5. Owner: **se-architect**.
- **m-8** [NFR-011 / CL-08] `reports.rateLimitPerHour` is validated in `infra/config/schema.ts:288-292`, but it is not passed to the function: the handler uses `SUMMARY_RATE_LIMIT.max` (20). Changing the config therefore has no effect. Expected: either wire an env variable into `SUMMARY_RATE_LIMIT_OPTIONS`, or drop the key and its comment. Location: `services/api/src/reports/handler.ts:34-40`, `infra/lib/constructs/reports.ts`. Owner: **aws-infrastructure-engineer** + **backend-developer**.
- **m-9** [tasks] T011, T012, T015, T016 and T019 are not ticked, although their artefacts exist. Owner: **test-writer** (T062).
- **m-10** [plan structure] `pdf/sections.ts`, `pdf/table.ts` and `pdf/fonts.ts` were merged into `pdf/document.ts`. Functionally equivalent; note it in the as-built pass (T060). Owner: **technical-writer**.

### PENDING-AWS / CD-gated (not findings; what remains)

| Item | Remains |
|---|---|
| T041 (CD-3) | Nova Lite harness run, ≤ USD 0.50, window opened and closed, `benchmark-nova-lite.md` |
| T042 | real benchmark record in `AI_ALLOWED_MODELS` + config test (prod accepts real, refuses synthetic), only if T041 passes |
| T043 (CD-4) | author `tools/drill/restore-drill.ts` + mocked test + README; one dev run; `restore-drill.md`; verify restore limits in `restore.md` against AWS docs |
| T044 (CD-5) | author `tools/load/{run,profile}.ts` + test + README; one bounded run after merge; `load-test.md` incl. FU6-11 |
| T054 | author `tests/acceptance/reports/us-059.acceptance.test.ts` and `tests/acceptance/metrics/us-070.acceptance.test.ts` (can be done now, skipped locally); run in T058 |
| T058 | dev verification: SC-011-002 p95, SC-011-006 deployed resources, cold starts, real-asset PDF render |
| T047 (CD-8) | end-of-project dev regression run |
| Access Analyzer / apply-iam prod | OA-1 (SSO) |

Prod items CD-6 (alarms) and CD-7 (domain and SES) are decided at the end of the project, and are not reviewed as gaps.

## 10. Coverage

| Scope | Items | IMPLEMENTED+TESTED | EVIDENCE (by design) | PARTIAL / DEVIATES | PENDING-AWS | PENDING-OWNER only |
|---|---|---|---|---|---|---|
| FR (5) | 5 | 4 | 0 | 1 (FR-206, M-1) | acceptance for all 5 (T054) | FR-180 device |
| US (2) | 2 | 1 (US-059, local) | 0 | 1 (US-070) | both (T054) | 0 |
| LA (12) | 12 | 1 (LA-11) | 7 (LA-03, 04, 05, 06, 09, 10, 12) | 1 (LA-01) | 3 (LA-02, 07, 08) | 0 |
| Folded follow-ups (24 rows) | 24 | 10 | 7 | 2 (FU9-06, `/app` TBT: M-2) | 3 (FU6-11, 008 hand-off 1, deferred regressions) | 2 (+ backlog row not in 011) |

**Totals**: 7 of 7 FR/US implemented, of which 5 are IMPLEMENTED+TESTED and 2 are PARTIAL/DEVIATES (the single root cause is M-1). 12 of 12 LA have their build artefacts, or are PENDING-AWS with what remains listed. 0 MISSING.

Findings: 0 blocker, 3 major (M-1 to M-3), 10 minor (m-1 to m-10).

By owner:
- **backend-developer**: M-1, m-1, m-2, m-8
- **test-writer**: M-1 fixture, M-3, m-3, m-4, m-9
- **frontend-developer**: M-2
- **aws-infrastructure-engineer**: m-6, m-8
- **aws-iam-security-engineer**: none
- **se-architect**: m-5, m-7
- **technical-writer**: m-10
- **orchestrator**: full wave gate; CL-24 amendment if M-2 is accepted rather than fixed

---

# Iteration 2 (2027-01-01, commits 2837298, 4ed6321, da7c4f5)

I checked every fix by reading its diff in `da7c4f5` and the amended spec. As the coordinator asked, I did not run `npm test` or Playwright, because T046 is still running on this machine. The proof that the tests pass comes from the orchestrator's wave gate after T046.

## Verdict: CONDITIONALLY APPROVED

Once both conditions below are recorded, the verdict becomes **APPROVED** with no further review round, unless the Lighthouse run or T046 shows a regression.

1. **M-2 (remaining part)**: `npx lhci autorun` (median of 3) passes the `lighthouserc.json` matrix on every URL: LCP ≤ 2,500 ms including `/rules`, CLS ≤ 0.1, TBT ≤ 200 ms. The `/app` TBT median must be ≤ 150 ms. The results go in `web-perf.md`.
2. **M-3**: T046 passes on all 4 projects, recorded in `e2e-full-run.md`. The Chromium run had 639 passed and 1 failed (the rules-visual timeout under load); that test must be re-run green, then Firefox, WebKit and mobile-320 must pass.

The orchestrator's full wave gate (lint, typecheck, format:check, test, i18n:check, synth, check-bundles) must also be green before T057. Iteration 1 could not complete those checks.

## Fix verification

| Finding | Verification | Status |
|---|---|---|
| M-1 G7 | `rules.ts:200-209` now matches `next.origin === 'ai-import'` and checks the top-level `confirmedBy`. The test fixture is built from `importOriginAttributes()` (`rules.test.ts`), which is the real writer's shape. It covers three cases: unconfirmed counts, confirmed does not, `manual` does not | CLOSED |
| M-2 entry chunk / CL-24 amendment | `vite.config.ts`: vendor `codeSplitting.groups` puts the entry at 38 kB. `web-perf.md` and CL-24 / SC-011-007 report the boot JS honestly: 898 KB → about 600 KB minified, about 175 KB gzip. **Judgement: acceptable.** It uses the same amendment mechanism as CL-25. It does not claim the 38 kB entry as a win, it keeps the user-facing NFR-002 budgets (Lighthouse) as the binding gate, and it names the further boot-JS reduction as a v1.1 follow-up. **Condition**: the orchestrator logs that follow-up in `.factory/state.json`, so it is not lost | CLOSED (amendment) |
| M-2 Lighthouse | Not run yet | OPEN (condition 1) |
| M-3 T046 | Chromium has 1 failure still to re-run; 3 projects are still running | OPEN (condition 2) |
| m-1 passport model | `data.ts` derives `model` with the shared `passportStatus` (handles `modelOverride`); `model.ts` prints it; `model.test.ts` "prints the passport model ... (en and fr)" | CLOSED |
| m-2 status date | `statusChangedAt` is loaded. New `archivedOn` and `deceasedOn` labels exist in FR and EN, and it falls back to the plain label when there is no date. Test: "archived or deceased header carries the statusChangedAt date" | CLOSED |
| m-3 `too_small` | `reports.test.ts` asserts `code: 'too_small', path: ['sections']` | CLOSED |
| m-4 in-app count | `admin/metrics.test.ts`: `remindersSent.inapp` is 7 while email is disabled | CLOSED |
| m-5 spec wording | US-070 now says 404 "never 403", and so does SC-011-005. CL-15 now reads "12 months before ... (13 months in all, as in the contract)", which is consistent | CLOSED |
| m-6 widget | `observability-stack.ts:647-651` lists the 6 real event names | CLOSED |
| m-7 password reset | CL-26 states that no API route exists and that Cognito bounds the reset | CLOSED |
| m-8 rate limit config | `reports.ts` passes `SUMMARY_RATE_LIMIT_PER_HOUR` from `config.reports.rateLimitPerHour`, asserted in `infra/test/reports.test.ts` for dev and prod. The handler reads it through `summaryRateLimitFromEnv`, with a fallback of 20 on an invalid value. The config validator bounds it to 1-100 | CLOSED |
| m-9 ticks | T011, T012, T015, T016 and T019 are `[x]` | CLOSED |
| m-10 pdf module split | Deferred to the as-built pass (T060) | DEFERRED (logged) |

## New observation (iteration 2)

- **n-1** [SEV: minor] [process] Commit `da7c4f5` also changed 15 **004** screenshots (`docs/quality/004-reminders-calendar-email/visual/calendar-*.png`, `notification-centre-*.png`). They were most likely rewritten by the running e2e/visual suite, and they have nothing to do with the 011 fixes. Expected: either confirm that they were regenerated on purpose, or restore them from `71436c3` so that 004's evidence is not silently replaced. Owner: **orchestrator** (git), with **test-writer** to confirm which spec writes them.

## Coverage (iteration 2)

- **FR/US**: 7 of 7 IMPLEMENTED+TESTED locally, because M-1 is closed. FR-206 and US-070 are no longer DEVIATES. Dev acceptance for all of them stays PENDING-AWS (T054, T058).
- **LA**: unchanged from iteration 1. LA-01 stays PARTIAL until T046 (condition 2).
- **Folded follow-ups**: FU9-06 and `/app` TBT depend on condition 1. Everything else is unchanged.
- **Findings**: 0 blocker. Open majors: the Lighthouse part of M-2 and M-3, both conditions. Minors: m-10 is deferred, n-1 is new.
- **PENDING-AWS, unchanged**: T041, T042, T043, T044, T047, T054, T058.
