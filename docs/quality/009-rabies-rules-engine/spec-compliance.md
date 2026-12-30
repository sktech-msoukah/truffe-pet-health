# 009 rabies validity and versioned rules engine: spec compliance review (T044), iteration 1

Reviewer: spec-compliance-reviewer · Date: 2026-12-30 · Branch `009-rabies-rules-engine`, commit `220eb56` (base `edabf19`).
Inputs: `specs/009-rabies-rules-engine/{spec.md, plan.md, data-model.md v1.1, contracts/openapi.yaml (with the T040 edits), tasks.md, checklists/requirements.md}`, the roles matrix (spec "Roles and permissions"), the `aws-stack-standards` skill, `docs/quality/009-rabies-rules-engine/{orchestrator-notes.md, iam-precheck.md, iam-reconciliation.md, e2e-full-run.md}`, the 68 reference cases in `packages/rules-engine/fixtures/reference-cases/`, the seed `packages/rules-engine/seed/eu-internal-2026.1.json` and `docs/rules/eu-internal-2026.1-sources.md`.

Scope note: the review covers the committed state `220eb56`. The working tree had only documentation changes made by others while this review ran (`orchestrator-notes.md`, `tasks.md` T045 ticked, an untracked `security-review.md`), and no application code change. This review changed no application code.

Orchestrator decisions taken as given (checked for consistency, not re-opened): data-model F-05 (the run is one 3-item transaction), F-06 (publish refuses a run made by another engine version, as `run_required`), CD-1 staleness schedule ON (owner, 2026-12-29), CD-2 alarm OFF, BUG-T038-1 (status date capped at today + 5 years; the FR-204 2099 scenario is proved by the depth test with a 2095 clock, and on dev by the overview `scheduled` and the public `upcoming`), and us-068 removing `MT` and `IE`.

Pending by plan, not defects: T048 dev run (acceptance suites, SC-009-002 timings, SC-009-006 deployed-stack check, 005 us-018 and us-025 re-runs), T049 QA, T050 traceability matrix rows, T051 as-built notes, T052 checklist marking. T043 code review runs in parallel.

## Verdict

**CHANGES_REQUESTED.** 0 blockers, 2 majors, 7 minors. Every check that was run passes.

- **SC-M1**: the US-068 refinement "Engine compatibility" does not reach the editor. The server refuses as the spec says, but the only reachable refusal (409 `engine_incompatible` on the **run**, added by T040 and BUG-T038-2) is shown in the web app as the generic "The run failed. Try again.". The text "This rules version needs a software update" is only mapped in `PublishDialog`, and publish cannot be reached for such a draft. Because of F-06 it answers `run_required` there.
- **SC-M2**: T039 (visual and accessibility pass at 320, 768, 1,024 px and desktop, reduced motion, CLS, screenshots) is still open. T044 depends on it (T035 to T042), and T047 depends on it through T043 to T045. There is no `docs/quality/009-rabies-rules-engine/visual/`.

The engine, the services, the infra, the IAM and the contract match the spec closely. Every Gherkin value of US-051 and US-055 is a reference case (table below), the seed is unpublishable and invents nothing, the roles matrix holds (rules-editor and admin allowed, support-only 404), and the cost rules hold (one schedule, no alarm, metric filter, queue, state machine, stream consumer or concurrency setting; no Bedrock or SES).

## Checks

| Check | Source | Result |
|---|---|---|
| typecheck | reviewer: `npm run typecheck` (all workspaces, `220eb56`) | **pass** (exit 0) |
| lint | orchestrator full run on `220eb56` (not re-run, because of the machine-load rule: about 450 s) | **pass** |
| tests: rules-engine | reviewer: `packages/rules-engine` `npx vitest run` | **pass**: 14 files, 150 tests (68 reference cases against the seed, the 50-case runner set 48 / 2 / 3) |
| tests: API (009 scope) | reviewer: `services/api` `npx vitest run src/rules src/records/routes/rabies-status.test.ts src/records/health-status.test.ts src/reminders/dashboard.test.ts src/scenarios/rules.depth.test.ts src/scenarios/rabies.depth.test.ts src/admin/me.test.ts` | **pass**: 330 tests |
| tests: contract | reviewer: `tests` `npx vitest run --config vitest.contract.config.ts contract/openapi-009.test.ts` | **pass**: 74 tests |
| tests: full | orchestrator on `220eb56`: shared 1007, rules-engine 150, api 4093 (2 skipped), web 1225, contract 825 | **pass** |
| Playwright full suite, 4 projects | `e2e-full-run.md` (T041) | **pass** (chromium 534, firefox 526, webkit 521 with 1 classified environment flake, mobile-320 533; the three 009 specs 54/54 after the T022 follow-up) |
| synth | orchestrator: `npx cdk synth -c env=dev` and prod clean; `check-bundles` 31/31 | **pass** |

## Reference cases against the Gherkin (CL-20, SC-009-001)

68 fixtures (48 rabies, 20 travel), 4 more than the plan's 64. All pass against the seed in CI (`runner.test.ts`, `rabies/cases.test.ts`, `travel/evaluate.test.ts`). They are bundled into `api-rules` through `services/api/src/rules/reference-cases.generated.ts`, and a sync test (`reference-cases.test.ts`) guards that copy.

| Gherkin value (spec) | Reference case(s) | Match |
|---|---|---|
| US-051 Background: born 2025-10-01, chip 2026-01-10, primary 2026-03-01 valid until 2027-02-28: "not yet valid, valid from 22/03/2026" on 2026-03-21 | `rab-us051-not-yet-valid-2026-03-21` (validFrom 2026-03-22) | yes |
| … "valid until 28/02/2027, 92 days left" on 2026-11-28 | `rab-us051-valid-92-days-2026-11-28` (daysLeft 92, version 2026.1 `effective`) | yes |
| … explanation: chip before vaccination, age 21 weeks, 21-day wait passed | `rab-us051-checks-explanation` (RAB-1 pass, RAB-2 `ageWeeks 21`, RAB-3 pass with computedValidFrom 2026-03-22) | yes |
| Vaccination before chip (chip 2026-03-05, vaccination 2026-03-01) → invalid RULE-RAB-1, see the vet | `rab-before-chip` (`failedRule RULE-RAB-1`, `discuss_with_vet`, counts false) | yes |
| Too young (born 2026-01-01, vaccinated 2026-03-01) → invalid RULE-RAB-2 | `rab-too-young` (ageDays 59) | yes |
| Approximate birth "October 2025" → age "to verify" | `rab-approx-birth-to-verify` (`2025-10`, to_verify) | yes |
| Booster on time 2027-02-20 valid until 2028-02-20: status on 2027-02-21 "valid", no wait | `rab-booster-on-time` (validFrom kept 2026-03-22, RAB-4 pass) | yes |
| Late booster 2027-03-05: 2027-03-01 to 2027-03-25 "expired" then "not yet valid, valid from 26/03/2027" | `rab-late-booster-expired-2027-03-04`, `rab-late-booster-not-yet-valid-2027-03-25`, `rab-day-after-valid-until-expired` (2027-03-01) | yes |
| Vet-written valid-from 2026-03-25 vs computed 2026-03-22: both shown, 25/03 used | `rab-vet-valid-from-later` | yes |
| Missing valid-until → unknown with the passport prompt, no duration | `rab-missing-valid-until` (`valid_until`, `enter_valid_until`, RAB-5 unknown) | yes |
| Chosen date 2027-03-10 → "expired on 28/02/2027" + version used | `rab-chosen-date-2027-03-10-expired` | yes |
| Expired: 2027-03-01 expired; 2027-02-28 valid, 0 days | `rab-day-after-valid-until-expired`, `rab-valid-until-inclusive` | yes |
| No identification → unknown `identification`, "Add the identification" | `rab-no-identification` | yes |
| Tattoo 2012-05-01 → invalid RULE-ID-1 | `rab-tattoo-after-cutoff-invalid` (cut-off 2011-07-03) | yes |
| No rabies vaccination → "Add a vaccination", "Import a passport" | `rab-no-vaccination` | yes |
| 2026-01-05 before chip "does not count", then valid 92 days on 2026-11-28 | `rab-invalid-then-valid` | yes |
| 2026-02-20 marked "primary, dose 1 of 2" → "classification set by you" | `rab-dose1-without-dose2` (2026-02-20, source `user`) | yes |
| No version published → unknown, "Rules being verified" | `ver-none-published-rules-unavailable` | yes |
| US-055 Version by date: 2026.1 (2026-04-22) / 2027.1 (2027-06-01); 2027-07-10 → 2027.1; 2027-01-10 → 2026.1 | `ver-2027-07-10-uses-2027.1`, `ver-2027-01-10-uses-2026.1` (catalogue fixture `two-versions.json` with exactly these dates); `select.test.ts` | yes (rabies form; the trip form is selection on the entry date, re-run by 010) |
| Date before every version (2026-03-21) → current, labelled fallback | `ver-before-all-current-fallback` | yes |
| Stale: RULE-ECH-1 13 months | `stale-ech-1-13-months-travel` | yes |
| Stale: RULE-RAB-3 13 months warns, 11 months does not | `stale-13-months-warning` (2026-03-15 vs today 2027-04-15), `stale-11-months-no-warning`, plus `stale-12-months-exact-boundary`, `stale-missing-date` | yes |
| NFR-028 boundaries: day 21, 84 days, 24 h, 120 h, direct movement, 2028-01-01 passport, DST, leap year, approximate birth | `rab-day-20/21-*`, `rab-age-83/84-*`, `ech-24h-exact-pass`, `ech-120h-exact-pass`, `ech-121h-fail`, `ech-22h-before-fail`, `ech-direct-fi-to-no-exempt`, `psp-legacy-before-2028-pass`, `psp-legacy-2028-02-01-fail`, `ech-dst-dublin-2027-03-29`, `rab-leap-year-valid-from-0229`, `rab-leap-birth-0229-age-84`, `rab-approx-birth-*` | yes; leap birth uses 2028-02-29, not the spec's literal 2024-02-29 (**SC-m5**) |

The interpretations the test-writer encoded (T013 note) agree with the spec: a tattoo before the cut-off is `valid` + `toVerify` (CL-05, OQ-12); a late booster is a new primary (CL-05 RAB-4, CL-07); `ver-2027-01-10-uses-2026.1` is `valid` (valid-until inclusive, CL-06 and OQ-5). The travel interpretations (worst item wins, NB-1 six animals `action_needed`) are owned by 010 (spec scope note), and 010 must confirm them.

## Traceability table (requirement → code → passing test)

Status vocabulary: `IMPLEMENTED+TESTED` · `IMPLEMENTED-UNTESTED` · `PARTIAL` · `MISSING` · `DEVIATES`. "Pending" names evidence that the plan schedules for later (T048 dev run, T049 QA, T050 matrix). Pending evidence is not counted as missing.

### Functional requirements

| Req | Code | Passing tests (this run or the orchestrator full run) | Pending | Status |
|---|---|---|---|---|
| FR-152 status for any date, 5 values, version for that date (CL-05, CL-06, CL-08, CL-10) | `packages/rules-engine/src/rabies/{evaluate,chain,vaccination,identification}.ts`, `select.ts`; `services/api/src/rules/{rabies-status,rabies-facts,catalog,view}.ts`; `services/api/src/records/routes/rabies-status.ts` (owner check, then range 2000-01-01 to today + 5 y in the owner's zone) | `rab-*` and `ver-*` cases, `rabies/evaluate.test.ts`, `records/routes/rabies-status.test.ts`, `scenarios/rabies.depth.test.ts` ("valid after the 21-day wait", "expired … chosen date, the range and the default date"), `openapi-009` | T048 us-051 | IMPLEMENTED+TESTED |
| FR-153 ID-1, RAB-1 to RAB-5 in date order; failing RAB-1/2 do not count; approximate birth "to verify"; both valid-from dates, the later used (CL-05, CL-07) | `rabies/{chain,classify,vaccination}.ts`, `records-classification.ts` (005 classifier moved, `provisional: false`; the shared module is deleted) | the 48 rabies cases, `chain.test.ts`, `classify.test.ts`, `records-classification.test.ts`, `records/view.test.ts`, depth "booster on time … late booster restarts the wait", "vet-written valid-from" | T048 | IMPLEMENTED+TESTED |
| FR-154 profile and dashboard: status, valid until, days left, per-rule explanation with dates, legal basis, version, DISC-4 (CL-11, CL-12) | `apps/web/src/rules/{RabiesPanel,RabiesCheckList,Disc4,StaleWarning}.tsx`, `dashboard/components/PetCard.tsx`, `reminders/dashboard.ts`, `records/health-status.ts`, `shared/api/records.ts` (slot widened, additive) | `RabiesPanel.test.tsx`, `Disc4.test.tsx`, `PetCard.test.tsx`, `dashboard.test.ts`, `health-status.test.ts`, depth "Rex valid until 28/02/2027 … the card and the health status", e2e `rabies-status.spec.ts` (4 projects) | T048 | IMPLEMENTED+TESTED |
| FR-155 no valid-until → unknown + passport prompt, no duration (CL-06) | engine `missing: ['valid_until']`, i18n `rules.missing.valid_until` + `valid_until_note` | `rab-missing-valid-until`, `RabiesPanel.test.tsx`, depth "[FR-155]", e2e | T048 | IMPLEMENTED+TESTED |
| FR-156 booster reminder 60/30/7 on the manual and import paths (CL-13) | 005 `records/valences.ts`, 007 `imports/reminder-proposals.ts` (no 009 code) | T033 tests in `records/create.test.ts`, `imports/reminder-proposals.test.ts`, `shared/records/valences.test.ts` (invariant `RABIES_BOOSTER_LEADS` = `defaultBoosterLeadDays(['rabies'])`), FU9-01 web test | T048 us-051 "Booster reminder proposed" | IMPLEMENTED+TESTED |
| FR-157 recompute on identification, birth date, records, new version (CL-14) | computed on read with strongly consistent pet reads; catalogue cache ≤ 10 s; content cache by checksum; no `rabiesSnapshot` | `rabies-status.test.ts` (chip corrected → next read changes), depth "each correction moves the status on the next call", "[CL-14] [FR-204] … after the 10 s catalogue cache", `catalog.test.ts` | T048 | IMPLEMENTED+TESTED (web cache note **SC-m2**) |
| FR-168 public "Rules and sources" FR/EN, no sign-in, drafts never shown (CL-15) | `rules/routes/public.ts`, `rules/public-view.ts` (no `by`, `byName`, `publishedBy*`, `sub`), infra public route without an authorizer and with a 5 / 10 throttle; web `rules/PublicRulesPage.tsx`, footer, landing and DISC-4 links, `lighthouserc.json` `/rules` | `routes/public.test.ts`, `log-hygiene.test.ts`, `PublicRulesPage.test.tsx`, `Footer.test.tsx`, `infra/test/rules.test.ts` ("the public one has no authorizer", throttle), `openapi-009`, e2e `public-rules.spec.ts`, smoke `rules.smoke.test.ts` | T048 us-055 | IMPLEMENTED+TESTED |
| FR-169 latest published with effectiveFrom ≤ date; fallback labelled; version returned (CL-08) | `select.ts`, `catalog.ts` `selectForDate`, `RulesUsedSchema` | `ver-*` cases, `select.test.ts`, `catalog.test.ts`, depth "[CL-08] [FR-169]", "a version scheduled for later" | T048; trips re-run by 010 | IMPLEMENTED+TESTED |
| FR-170 rule used verified > 12 months → warning (CL-09) | `staleness.ts` (oldest, overlay max, calendar months), `StaleWarning.tsx` (with the stale rule's link) | `stale-*` cases, `staleness.test.ts`, depth "a rule verified 13 months ago warns, one verified 11 months ago does not; marking it … clears the warning", `RabiesPanel.test.tsx`, e2e | none | IMPLEMENTED+TESTED |
| FR-200 draft from the latest version, edit every listed field within bounds; non-editors refused (CL-17, CL-18, CL-25) | `shared/rules/version.ts` (strict schema, bounds, countries, zones, typography), `rules/routes/{create-draft,update-draft,discard-draft}.ts`, `draft-content.ts` (server-set `lastVerified.by`/`byName`, 413, `no_changes`), `write.ts`; web `admin/RulesDraftEditor.tsx` | `shared/rules/version.test.ts`, `create-draft.test.ts` (seed `2026.1` without `lastVerified`, 409 `draft_exists`), `update-draft.test.ts` (400 bounds, 409 conflict with current, 413), `discard-draft.test.ts`, depth "[CL-18] out-of-bounds …", "[CL-17] [CL-18] one draft at a time …", "[CL-25] an admin …", `RulesDraftEditor.test.tsx`, e2e `backoffice-rules.spec.ts` | T048 us-068 | IMPLEMENTED+TESTED |
| FR-201 run cases: passed / failed / differs; failures need an audited justification; run on current content (CL-20, CL-21) | `cases/runner.ts`, `rules/{run,publish}.ts`, `routes/{run,publish}.ts` (4 gates in the CL-21 order, F-06 engine-version check in gate 1); web `RulesRunResults.tsx`, `PublishDialog.tsx` | `runner.test.ts` (exactly 48 / 2 / 3 on the 50-case set), `run.test.ts`, `publish.test.ts` (each gate, audit `details.justification`, `withFailures`), depth "stale run …, wrong run id, stale If-Match and an engine major the deploy does not know", "first draft … run_required, then not_verified per rule, then publishable", `RulesRunResults.test.tsx`, `PublishDialog.test.tsx` | T048 us-068 | **PARTIAL**: server IMPLEMENTED+TESTED; the engine-compatibility refusal is not shown to the editor (**SC-M1**) |
| FR-202 published immutable, superseded only, history viewable (CL-19) | every update conditioned `#status = :draft`; `routes/{overview,get-version}.ts` (derived `state`); web `RulesOverview.tsx`, `RulesVersionView.tsx` | `update-draft.test.ts` (409 `version_published`), `publish.test.ts` (second publish 409), depth "PUT, DELETE, run, publish and re-create on a published version are refused; the stored items do not move" (SC-009-003), `overview.test.ts`, `RulesOverview.test.tsx` | T048 (PUT on dev `2026.1`) | IMPLEMENTED+TESTED |
| FR-203 mark re-verified with source and name, no new content (CL-22) | `rules/verify.ts` (editor zone today, `VERIFY#` × n + overlay + audit), `routes/verify.ts` (`Idempotency-Key`, `not_in_force`); web `VerifyDialog.tsx` | `routes/verify.test.ts` (24), depth "[FR-203] … the stored version is byte-identical", "only the version in force can be marked", `VerifyDialog.test.tsx` | T048 us-069 | IMPLEMENTED+TESTED |
| FR-204 publication re-evaluates rabies statuses (≤ 10 s) and signals 010 (CL-24) | computed on read + 10 s cache; `RulesVersionPublished` log; main table stream `NEW_AND_OLD_IMAGES` already exists (`infra/lib/constructs/tables.ts:103`) for 010's consumer | depth "[FR-204] [FR-157] Rex status for 2099-12-31 … (clock in 2095)", "[CL-14] [FR-204] … after the 10 s catalogue cache" | T048 (overview `scheduled`, public `upcoming`); trip half re-run by 010 | IMPLEMENTED+TESTED (rabies half) |
| FR-205 in-app notice to rules editors at 6 months, one per stale set (CL-23, CD-1) | `rules/staleness-job.ts` (deterministic id, paging, `RulesStaleNoRecipient`), CD-1 schedule behind `rules.stalenessSchedule.enabled` (dev and prod true); web notification centre `rules_stale` | `staleness-job.test.ts`, depth "a rule last verified 6 months ago: one notification per editor, a re-run writes nothing, a second rule falling due writes a new one", "fresh dates write nothing …", `infra/test/rules.test.ts` (CD-1 schedule; flag off → no schedule) | T048 (job invoked once, writes nothing) | IMPLEMENTED+TESTED |

### User stories

| Req | Product scenarios + refinements | Offline evidence (passing) | Pending | Status |
|---|---|---|---|---|
| US-051 | 10 + 11 | reference cases (table above), `rabies-status.test.ts`, `rabies.depth.test.ts` (19), `RabiesPanel`/`PetCard` tests, e2e `rabies-status.spec.ts` | T048 (us-051 suite), T049 | IMPLEMENTED+TESTED offline. Note **SC-m1** (the two booster scenarios are absent from the dev suite) |
| US-055 | 3 + 5 | `ver-*`, `stale-*` cases, `public.test.ts`, depth selection and staleness tests, `PublicRulesPage.test.tsx`, e2e `public-rules.spec.ts` | T048, T049; trip form re-run by 010 | IMPLEMENTED+TESTED offline |
| US-068 | 5 + 11 | `runner.test.ts` (48 / 2 / 3), draft, run and publish route tests, `rules.depth.test.ts` (23), editor, run, publish and overview component tests, e2e `backoffice-rules.spec.ts` | T048 (us-068 suite with `MT`/`IE` removed, publication at 2099-12-31), T049; trip half of "Re-evaluation" re-run by 010 | **PARTIAL** (**SC-M1**: "Engine compatibility" refinement) |
| US-069 | 2 + 6 | `verify.test.ts`, `staleness-job.test.ts`, depth verify and staleness tests, `VerifyDialog.test.tsx`, notification centre test | T048 (us-069 suite), T049 | IMPLEMENTED+TESTED offline |

Dev-adapted values in T042 match the spec dev notes and CL-32: Background dates passed with `?date=`; chip correction through the 003 identification `PUT`; `-dev-` table guard (`helpers.ts:99`); one staff sign-up per run; reuse of the main user and "Rex"; at most one publication per run, always `effectiveFrom = 2099-12-31` (`FUTURE_EFFECTIVE`, `spendFuturePublication`); no read for 2099-12-31 (BUG-T038-1); us-068 removes `MT` and `IE` and checks the counts against a local engine run; mark-verified with the synthetic source; the staleness job invoked once with the real clock.

### Re-run scenarios

| Req | Evidence (passing) | Pending | Status |
|---|---|---|---|
| RR 005 US-018 "Pet cards" (computed rabies value, CL-11) | `dashboard.test.ts`, `PetCard.test.tsx`, depth "Rex valid until 28/02/2027 on 2026-11-28", e2e full suite | T048 005 us-018 suite | IMPLEMENTED+TESTED |
| RR 005 US-024 booster proposal 60/30/7 (FR-065 with FR-156) | T033 tests, us-051 acceptance "Booster reminder proposed" (written) | T048 | IMPLEMENTED+TESTED |
| RR 005 US-025 classification with the engine, "classification set by you" (CL-07) | `records-classification.test.ts`, `records/view.test.ts` (`provisional: false`), `RabiesPanel.test.tsx`, depth "[FR-153] [FR-063]" | T048 005 us-025 suite | IMPLEMENTED+TESTED |
| RR 007 US-049 import booster proposal (FR-146 with FR-156) | `imports/reminder-proposals.test.ts` (T033) | none | IMPLEMENTED+TESTED |
| RR 002 US-066 the 6 `rules.*` staff actions audited (CL-26) | `governance/audit-actions.ts` (6 actions), every write transaction holds its audit item (`write.test.ts`, route tests), depth "every RULES# write has exactly one audit entry" | T048 audit reads | IMPLEMENTED+TESTED |

### Non-functional requirements

| Req | Evidence | Status |
|---|---|---|
| NFR-001 | admin and public route timings | pending by plan (T048); not counted |
| NFR-004 | depth "20 pets: one catalogue read, one content read, one BatchGetItem and one LSI2 query per pet; under a second of handler time", "150 rabies records … under a second" | IMPLEMENTED+TESTED offline (SC-009-002 timings in T048) |
| NFR-010 | `rabies-status.test.ts` (another user's pet → 404), depth "reads of … another owner", cross-account registry (rabies route + 8 admin routes), depth "a token that still says rules-editor after the group was removed … get 404", `overview.test.ts` (support-only → 404) | IMPLEMENTED+TESTED (live cross-account run in T048) |
| NFR-011 | rate scopes `rules-admin-write-sub` 60/h and `rules-run-sub` 30/h (`shared/rules/limits.ts:49-50`); 429 tests on create, update, discard, run and verify; public route throttle in `infra/test/rules.test.ts` | IMPLEMENTED+TESTED (publish 429 untested, **SC-m6**) |
| NFR-013 | `infra/test/rules.test.ts` (exact statements, LeadingKeys `RULES#*`/`RATE#*`, `USER#*` GetItem only, `ListUsersInGroup` on the job only, boundary), `iam-reconciliation.md` PASS, T045 security review APPROVED | IMPLEMENTED+TESTED |
| NFR-014 | audit in each transaction, `log-hygiene.test.ts`, depth log hygiene test | IMPLEMENTED+TESTED |
| NFR-021 | public view without names (`public.test.ts`), no third-party tool | IMPLEMENTED+TESTED |
| NFR-022 | axe in the T011 and T027 to T031 component tests; T041 keyboard-only paths and axe at 320 px and desktop in FR and EN | **PARTIAL**: T039 (768 / 1,024 px, reduced motion, CLS, screenshots) not done (**SC-M2**) |
| NFR-023 | i18n completeness (`npm run i18n:check`), FR typography normalised at save and on the seed (`seed.test.ts`), leap-year, month-end and DST cases | IMPLEMENTED+TESTED |
| NFR-024 | full Playwright on 4 projects green (`e2e-full-run.md`) | **PARTIAL**: T039 widths and screenshots pending (**SC-M2**) |
| NFR-028 | 68 cases (≥ 48), every listed boundary, legal basis per rule in the seed, staleness job, mark verified, runbook `docs/runbooks/rules.md` | IMPLEMENTED+TESTED |
| NFR-031 | `infra/test/rules.test.ts` "counts equal the 008 baseline plus exactly one schedule; no concurrency setting; no new queue, table, key or bucket", "flag off: neither the schedule nor its role" | IMPLEMENTED+TESTED offline (deployed-stack check in T048) |
| NFR-032 | this table, `openapi-009.test.ts`; the matrix rows are T050 | pending by plan (T050); not counted |

### Legal content and owner gates

| Item | Evidence | Status |
|---|---|---|
| CHK-LEGAL-01 seed copies the product definition, no `lastVerified`, unpublishable | seed: effectiveFrom 2026-04-22, engineMajor 1, 12 rules, waitingDays 21, minAgeDays 84, 24-120 h, territories FI IE MT NO GB-NIR, tattoo cut-off 2011-07-03, transition 2026-04-22, legacy until 2028-01-01, maxAnimals 5, 29 destinations, 1 national note; 0 `lastVerified`; `seed.test.ts`; depth "first draft from the bundled content … not_verified per rule"; CL-31 invariant with `pets/rule-params.ts` | met |
| CHK-LEGAL-02 sources document | `docs/rules/eu-internal-2026.1-sources.md`: every value and link "to verify" (25 hits), the OQ-4, OQ-5, OQ-6, OQ-11 and OQ-12 readings; the EUR-Lex and EU pet-travel URLs were written from memory (T012 note) and are marked "to verify" | met |
| CHK-LEGAL-03 no prod publication by any task | `-dev-` guard in every acceptance suite; runbook first prod publication checklist (011 hand-off); prod `apply-iam.sh --envs prod` is an open owner action (iam-reconciliation) | met |

### Success criteria

| SC | Evidence | Status |
|---|---|---|
| SC-009-001 | 68/68 cases in CI | met |
| SC-009-002 | none yet | pending (T048) |
| SC-009-003 | depth, all write paths on a published item | met |
| SC-009-004 | depth "after the 10 s catalogue cache", 2095 clock test | met |
| SC-009-005 | publish and run route tests, depth gate tests | met (see SC-M1 for the editor message) |
| SC-009-006 | synth assertion; no Bedrock or SES import | offline part met; deployed part pending (T048) |
| SC-009-007 | i18n complete, component axe, e2e axe and keyboard | partly met; T039 pending (SC-M2) |
| SC-009-008 | `e2e-full-run.md` | met |

## Contract, data model, tasks and standards

- **Contract**: the 10 operations (rabies status, public rules, 8 admin), their `x-staff-roles`, the T040 edits (409 `draft_not_found` on run and publish; `engine_incompatible` on run; `LastVerified.by` never returned; `invalid_date` and `duplicate_id` issue codes) match the routers, the CDK route table and the shared Zod schemas (`openapi-009.test.ts`, 74 green). The web clients parse with the shared schemas (`apps/web/src/rules/api.ts`, `admin/api-rules.ts`).
- **Data model**: keys `RULES#<packId>` / `CATALOG`, `VER#`, `VERIFY#`, `RUN#` as in data-model v1.1. F-05 (the run as a 3-item transaction) and F-06 (`latestRun.engineVersion`, mismatch → `run_required`) are implemented (`routes/publish.ts` gate 1) and consistent with the spec, with no new error code. No `ScanCommand` in `rules/`, `records/` or `reminders/dashboard.ts`. No `rabiesSnapshot` write. The global data model is at v1.12 and the ADR-0007 amendment is written.
- **Roles matrix**: `/v1/admin/rules*` requires `rules-editor` or `admin` with MFA (staff guard). Support-only, non-staff and staff without MFA get 404 (depth, overview test). `capabilities.rulesCatalog` (`admin/me.ts:24`) drives the "Rules" entry. The public route has no authorizer. The rabies route is owner-only. Staff never read pet data (`api-rules` has no pet-partition grant).
- **Tasks**: T001 to T038, T040 to T042, T045 (worktree) and T046 are `[X]` and their artifacts exist. **T039 is open** (SC-M2). T043 runs in parallel. T047 to T052 come later. The runner-count set is built in `runner.test.ts` from the fixtures rather than stored as `fixtures/runner-counts/` (plan wording). It proves the same 48 / 2 / 3, so this is informational only.
- **Standards**: the JWT authorizer is on every non-public route (`infra/test/rules.test.ts`), with ownership and role checks in the handlers. There are no secrets in the code. The boundary is on all 41 dev and 38 prod roles. IAM JSON changed only in T008 (`ListUsersInGroup` in the boundary, applied to dev; **prod is an open owner action**). CI/CD is unchanged and OIDC only. The `check-bundles` markers are in place (31/31). There is no stack deviation.
- **Cost constraints**: one `AWS::Scheduler::Schedule` (CD-1, ON by the owner). No alarm (CD-2 OFF), metric filter, queue, state machine, event source mapping or concurrency setting (synth assertion). Only a Logs Insights widget is added. There is no Bedrock and no SES.

## Findings

Format: `[SEV] [REQ] what is wrong → expected → file:line → owner`.

### Major

- **SC-M1** `[SEV: major] [FR-201] [US-068 "Engine compatibility"] [CL-21]` For a draft whose `engineMajor` is not the deployed one, the run answers 409 `RESOURCE_READ_ONLY { reason: 'engine_incompatible' }`, as T040 and BUG-T038-2 decided. The publication then always answers `run_required` at gate 1, because F-06 means no run exists on the content (depth test `rules.depth.test.ts:456-469`). So the only refusal the editor can actually hit is the run's. The run panel shows it as the generic `rules:admin.run.error` "The run failed. Try again.", and the scenario's text "this rules version needs a software update" never appears. The mapping exists only in `PublishDialog.tsx:68`, which the editor cannot reach for such a draft. The server side is correct. → In `RulesRunPanel`, map a run error with `reason = engine_incompatible` to `errors:reason.engineIncompatible` ("This rules version needs a software update.") and do not offer "try again". Optionally map `draft_not_found` and `RATE_LIMITED` too. Add a `RulesRunResults.test.tsx` case (run → 409 `engine_incompatible` → the text is shown, publish stays disabled), and add the step to `backoffice-rules.spec.ts`. → `apps/web/src/admin/RulesRunResults.tsx:99,144`; `apps/web/src/admin/api-rules.ts:219` → owner: **frontend-developer**
- **SC-M2** `[SEV: major] [NFR-022] [NFR-024] [SC-009-007] [tasks]` T039 (the visual and accessibility pass at 320, 768, 1,024 px and desktop on the rabies panel with its 5 statuses, the dashboard card, the public page and the 6 back-office screens and dialogs, plus reduced motion, CLS of the card and panel, and screenshots) is still `[ ]`, and there is no `docs/quality/009-rabies-rules-engine/visual/`. T044 depends on T035 to T042, and T047 depends on T043 to T045, so the PR gate is incomplete. The component axe tests and the 4-project Playwright run cover 320 px and desktop only. → Run T039 and record the screenshots, the CLS figures and any fixes. Re-run the 009 component tests if CSS changes. → `specs/009-rabies-rules-engine/tasks.md:91` → owner: **nextjs-ui-designer**

### Minor (can be deferred as follow-ups)

- **SC-m1** `[SEV: minor] [US-051 "Booster on time keeps validity", "Late booster restarts the wait"] [CL-32]` The dev acceptance suite has no test for the two booster product scenarios, although the spec dev note says the records are seeded with "the vaccinations of 2026-03-01 and the boosters". The literal values are proven in CI (`rab-booster-on-time`, `rab-late-booster-*`, depth `rabies.depth.test.ts:187`), so this is an acceptance gap only. → Add both scenarios to `us-051.acceptance.test.ts`: a booster 2027-02-20 valid until 2028-02-20 → `valid` on 2027-02-21, and, on a second pet, a booster 2027-03-05 → `expired` on 2027-03-04 and `not_yet_valid` (2027-03-26) on 2027-03-25. Do it before T048 runs. → `tests/acceptance/rules/us-051.acceptance.test.ts:212` → owner: **test-writer**
- **SC-m2** `[SEV: minor] [FR-157] [CL-14]` `usePutIdentification` and `useDeleteIdentification` call `invalidateDetail`, which does not invalidate `rabiesKeys.all` or the dashboard. Today the pet form also calls `updatePet` first (`setDetail` invalidates `rabiesKeys.all`), so the panel refetches after the chip correction. That works by ordering, not by design. A future identification-only save path would show a cached status for up to the 30 s `staleTime`, and the dashboard card is never invalidated by a pet or identification change. → Invalidate `rabiesKeys.all` and `dashboardKeys.all` in the identification mutations (and in `setDetail` for the dashboard). Add a hook test. → `apps/web/src/api/pets.ts:150-153,305-307` → owner: **frontend-developer**
- **SC-m3** `[SEV: minor] [NFR-032] [traceability]` 32 reference cases tag `"NFR-28"` (and some `"NFR-23"`, `"CL-5"`, `"CL-7"`, `"CL-8"`, `"CL-9"`) instead of the canonical `NFR-028`, `NFR-023`, `CL-05`… An ID search in T050 will miss them. The case schema accepts 1 to 3 digits. → Normalise the tags and tighten the regex to `^(FR|US|NFR)-\d{3}$|^(CL|OQ)-\d{2}$`. Regenerate `reference-cases.generated.ts` if needed. → `packages/rules-engine/src/cases/schema.ts:356`; `packages/rules-engine/fixtures/reference-cases/*.json` → owner: **test-writer**
- **SC-m4** `[SEV: minor] [spec text] [FR-169] [FR-204] [CL-26]` The spec text is inconsistent with decisions already taken: (a) the US-055 dev note still says "the status for 2099-12-31 must name that version", which contradicts BUG-T038-1 (the note was added only under the US-068 FR-204 scenario). (b) The checklist evidence CHK-FR-169 "T042 (2099-12-31 version)" and CHK-FR-204 "T042 (2099-12-31 read)" no longer describe T042. (c) The re-run table says "009 adds 7 staff actions", where CL-26, the Key Entities and the code have 6. → Align the three texts with BUG-T038-1 (overview `scheduled`, public `upcoming`, depth 2095 clock) and with 6 actions. → `specs/009-rabies-rules-engine/spec.md:268,430`; `checklists/requirements.md:14,20` → owner: **se-architect** (spec text)
- **SC-m5** `[SEV: minor] [NFR-023] [Edge Cases "Leap year"]` The spec edge case gives the literal "a birth on 2024-02-29 gives 84 days on 2024-05-23", but `rab-leap-birth-0229-age-84` uses 2028-02-29 / 2028-05-23. The arithmetic is the same, but the spec value is not a case. → Add or rename a case with the 2024 literal (chip in 2024, vaccination 2024-05-23). → `packages/rules-engine/fixtures/reference-cases/rab-leap-birth-0229-age-84.json` → owner: **test-writer**
- **SC-m6** `[SEV: minor] [NFR-011] [CL-27]` The publish route declares `RULES_ADMIN_WRITE_RATE_LIMIT` (`routes/publish.ts`), but `publish.test.ts` has no 429 case. The other 5 admin write and run routes each have one. → Add the 429 `RATE_LIMITED` + `Retry-After` case. → `services/api/src/rules/routes/publish.test.ts` → owner: **test-writer**
- **SC-m7** `[SEV: minor] [CL-10] [Edge Cases "archived pet"]` No test asserts that an archived pet's status is still answered for the owner, or that a `deleting` pet answers 404, on the rabies route. The code is right: `loadOwnedPet` without `requireActive` (`platform/ownership.ts:43-46`). → Add both cases to `rabies-status.test.ts`. → `services/api/src/records/routes/rabies-status.test.ts` → owner: **test-writer**

### Informational (no action for this iteration)

- I-1: `ALLOW_CLOCK_OVERRIDE=true` is set on the dev `rules-staleness-job`, while the US-069 dev note says no clock override is available on dev. The acceptance suite does not use it (`helpers.ts:590-594`). It is absent from prod (iam-reconciliation, infra test). This is the 004 and 006 job pattern, so no change is needed. A future spec edit could say "not used" instead of "not available".
- I-2: prod still needs `bash iam/apply-iam.sh --envs prod` (`ListUsersInGroup` in the boundary) before the first 009 prod deploy (owner, iam-reconciliation). Without it, the prod job fails closed.
- I-3: the public `not_published` answer is cached 5 minutes (`max-age=300`), so a first publication can take up to 5 minutes to appear on the public page. This is consistent with CL-15.
- I-4: the travel interpretations encoded in the reference cases (worst item wins, NB-1 six animals `action_needed`, ECH-1 "no treatment recorded" stays `action_needed` after the window, TRV-2 passport presence only) are for 010 to confirm in its own acceptance.
- I-5: `docs/quality/traceability-matrix.md` has no 009 rows yet (T050, after T049). This table is its input, so the reviewer did not edit the matrix in iteration 1. The checklist items stay unticked until T052.

## Coverage

- Requirements: 15 FR + 4 US + 5 re-runs + 13 NFR = 37. **31/37 are IMPLEMENTED+TESTED.**
  - 4 are PARTIAL: FR-201 and US-068 (SC-M1), NFR-022 and NFR-024 (SC-M2).
  - 2 are pending by plan and not counted as defects: NFR-001 (T048) and NFR-032 (T050).
  - There are no MISSING, no IMPLEMENTED-UNTESTED and no DEVIATES items.
  - Once SC-M1 and SC-M2 are fixed, the count becomes 35/37, with the last 2 waiting on T048 and T050.
- Legal content gates: 3/3 met.
- Success criteria: 5/8 met offline (001, 003, 004, 005, 008). SC-009-007 is partly met (T039). SC-009-002 and the deployed part of SC-009-006 are pending (T048).

## FINDINGS_BY_OWNER

- backend-developer: none
- frontend-developer: SC-M1 (major), SC-m2
- nextjs-ui-designer: SC-M2 (major)
- aws-infrastructure-engineer: none
- aws-iam-security-engineer: none (prod `apply-iam.sh` is an owner action, I-2)
- test-writer: SC-m1, SC-m3, SC-m5, SC-m6, SC-m7
- se-architect (spec text): SC-m4

---

## Iteration 2 (commit `4094ed9`, diff `220eb56..4094ed9`)

Reviewer: spec-compliance-reviewer · Date: 2026-12-30. Read-only: no application code changed, no commit.

### Verdict

**APPROVED.** 0 blockers, 0 majors, 1 new minor (SC-m8, spec text only). Both majors and all 7 minors of iteration 1 are closed. The code-review fixes CR-01, CR-03, CR-05 and CR-11 agree with the spec.

### Checks

| Check | Source | Result |
|---|---|---|
| lint, typecheck, format | orchestrator full run on `4094ed9` | **pass** |
| tests: full | orchestrator on `4094ed9`: shared 1010, rules-engine 163, api 4124 (+1 timing flake that passes alone), web 1230, contract 825 | **pass** |
| tests: rules-engine | reviewer: `packages/rules-engine` `npx vitest run` | **pass**: 15 files, 163 tests (69 reference cases) |
| tests: API (009 scope + CR-01) | reviewer: `services/api` `src/rules`, `records/routes/rabies-status`, `records/view`, `records/view-classification`, `records/health-status`, `reminders/dashboard`, both depth suites | **pass**: 25 files, 364 tests |
| tests: web (fixed areas) | reviewer: `apps/web` `admin/RulesRunResults`, `api/pets`, `admin/VerifyDialog`, `src/rules` | **pass**: 8 files, 50 tests |
| synth | not re-run by the reviewer; there is no infra change in the diff | n/a (iteration 1 clean) |

### Iteration 1 findings

| Finding | Fix in `4094ed9` | Status |
|---|---|---|
| SC-M1 engine compatibility message | `RulesRunResults.tsx`: a run error with `reason = engine_incompatible` shows `errors:reason.engineIncompatible` ("This rules version needs a software update."), not the generic retry text. `api-rules.ts` `useRunRules` refreshes the overview (engine version) on that error. New component test in `RulesRunResults.test.tsx`; new e2e step in `backoffice-rules.spec.ts` ("SC-M1 … without "try again"", with publish still disabled); screenshots `admin-run-engine-incompatible-en-{320,1280}.png` | **closed** |
| SC-M2 T039 visual pass | T039 `[X]`. `tests/e2e/rules-visual.a11y.spec.ts` checks every screen in the task at 320, 768, 1,024 and 1,280 px: no horizontal scroll, 0 axe violations, targets ≥ 44 px, reduced motion, CLS ≤ 0.1. `visual/README.md` lists 10 rows. 21 px link targets were fixed with `.rules-target`, and `rules.css` is now loaded on the lazy public and admin chunks. 36 EN screenshots at 320 and 1,280 px are committed. FR, 768 and 1,024 px were checked by the same assertions without committed shots. Firefox and WebKit stay covered by the 4-project Playwright run | **closed** (the committed subset is a documented choice) |
| SC-m1 booster scenarios on dev | `us-051.acceptance.test.ts:258-298`: "Booster on time keeps validity" and "Late booster restarts the wait", including the transition day (expired on 03-01 and 03-04, `not_yet_valid` with `validFrom` 26/03 on 03-05 and 03-25). The 2027 dates are shifted one year back because the 005 API refuses future dates (`date_in_future`) | **closed** (see SC-m8 for the spec note) |
| SC-m2 identification invalidation | `api/pets.ts`: `usePutIdentification` and `useDeleteIdentification` invalidate `rabiesKeys.forPet(petId)` and `dashboardKeys.all` (hook tests in `pets.test.ts`) | **closed** |
| SC-m3 requirement tags | `cases/schema.ts:356` now allows only `^((FR\|US\|NFR)-\d{3}\|CL-\d{2}\|OQ-\d{1,2})$`. 0 non-canonical tags remain in the 69 fixtures. `reference-cases.generated.ts` was regenerated | **closed** |
| SC-m4 spec text | `spec.md:268` (US-055 dev note: `scheduled` / `upcoming`, 2095 depth clock), `spec.md:430` (6 actions), `checklists/requirements.md` CHK-FR-169 and CHK-FR-204 | **closed** |
| SC-m5 leap literal | `rab-leap-birth-2024-0229-age-84.json` (birth 2024-02-29, chip 2024-03-05, vaccination 2024-05-23 → RAB-2 pass, ageDays 84). 69 cases | **closed** |
| SC-m6 publish 429 | `publish.test.ts` "[NFR-011] [SC-m6] over 60 writes per hour … 429 RATE_LIMITED with Retry-After, nothing published" | **closed** |
| SC-m7 archived and deleting pet | `rabies-status.test.ts` "[SC-m7] … archived pet … still answered", "[SC-m7] [CL-10] a pet being deleted is 404" | **closed** |

### Code-review fixes checked against the spec

- **CR-01** (record classification through the engine, FR-063, FR-153, CL-07): `classifyRabies(history, record, context?)` keeps the 005 signature (the context argument is optional) and `provisional: false`. It is now a thin adapter over `classifyRabiesChain`, which is what CL-07 asks for. A vaccination that fails RAB-1 or RAB-2 is `unknown` and is ignored as a predecessor (CL-05 "does not count"). A `primary_dose_1` predecessor and the waiting period are taken into account. The owner's value still wins (`source: 'user'`). `records/view.ts` loads the engine inputs (`loadRecordClassificationInputs`: META, IDENT, rabies history, rules in force today). When the rules cannot be used, it answers `unknown`, never a guess (CL-08, CL-11). This matches the spec. Consequence for QA: in prod, until the first publication (OQ-14), a rabies record without an owner value shows the computed classification "unknown". The 005 us-025 re-run on dev (T048) passes because dev has `2026.1` published. T049 should note this (I-6).
- **CR-05** (CL-11): `unknownSlot()` is now `{ status: 'unknown', missing: ['rules_unavailable'] }`, as CL-11 states for an isolated evaluation failure. It still parses as the 005 payload, because every new field is optional. Dashboard and health-status tests were updated.
- **CR-03** (data-model F-20, contract): `assertCanonicalVersionId` on run and publish gives 404 for a non-canonical id such as `2027.02`. 409 `draft_not_found` stays for a canonical id with no open draft. This is exactly the contract text from T040 ("404 only comes from the staff guard or a non-canonical id"). Covered by `publish.test.ts` "[FR-202] [CR-03]" and `run.test.ts`.
- **CR-11** (CL-23): `RulesStalenessChecked` is logged once after the writes, with `packId`, `versionId`, `stale`, `recipients`, `written` (and `failed`). With no recipient it is logged after `RulesStaleNoRecipient`, with `written: 0`. These are the CL-23 fields (`version`, `staleCount`, `recipients`, `written`, under the code's names) and contain no personal data (CL-30). The group is referenced by name (`'rules-editor'`), not by its index. A partial failure still throws so the scheduler retries, which is safe because the writes are idempotent (deterministic ids).
- Other changes in the diff: the transaction helper consolidation (`transact.ts`, `write.ts`, `verify.ts`), the security-review L-1/L-2 hardening (`version.ts` and `limits.ts`: source sanitising and `countryZones` keys and size), and the date and time helpers (`dates.ts`, `travel/time.ts`). These change no specified behaviour, and the contract test stays green (825).

### New finding

- **SC-m8** `[SEV: minor] [US-051] [CL-32] [spec text]` The dev acceptance runs the two booster scenarios one year earlier than the Gherkin: boosters on 2026-02-20 and 2026-03-05, "valid from 26/03/2026", on a pet born 2024-06-01 with a chip on 2025-01-10 and a primary on 2025-03-01. The 005 API refuses future vaccination dates (`date_in_future`). The test says so (`us-051.acceptance.test.ts:49,258`), but the US-051 dev note still says "the literal dates of the Gherkin are asserted on dev". The literal 2027 values are proven in CI (`rab-booster-on-time`, `rab-late-booster-*`, depth). → Add one sentence to the US-051 dev note recording the one-year shift and why. → `specs/009-rabies-rules-engine/spec.md:209` → owner: **se-architect** (spec text)

### Informational

- I-6: the CR-01 consequence above, for T049 and the 011 launch check. Before the first prod publication, a computed rabies classification in the record view is "unknown". This is consistent with OQ-14 and CL-08.
- I-7: the "Classification set by you" dev test patches the record to `primary_single`, not "primary, dose 1 of 2" on 2026-02-20 as in the Gherkin. The literal is proven by `rab-dose1-without-dose2`, and the assertion (source `user`) is the one the scenario needs. No action.
- I-1 to I-5 of iteration 1 are unchanged. Prod `apply-iam.sh --envs prod` is still an owner action.

### Coverage (iteration 2)

- Requirements: **35/37 IMPLEMENTED+TESTED.** FR-201, US-068, NFR-022 and NFR-024 are now IMPLEMENTED+TESTED. NFR-001 (T048) and NFR-032 (T050) remain pending by plan and are not counted as defects. There are no PARTIAL, MISSING, IMPLEMENTED-UNTESTED or DEVIATES items.
- Reference cases: 69, all passing, every Gherkin and edge-case value included.
- Success criteria: 6/8 met offline (001, 003, 004, 005, 007, 008). SC-009-002 and the deployed part of SC-009-006 are pending (T048).

### FINDINGS_BY_OWNER (iteration 2)

- backend-developer: none
- frontend-developer: none
- nextjs-ui-designer: none
- aws-infrastructure-engineer: none
- aws-iam-security-engineer: none
- test-writer: none
- se-architect (spec text): SC-m8 (minor, may be deferred)
