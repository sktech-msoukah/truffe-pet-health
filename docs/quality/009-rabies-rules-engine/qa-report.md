# 009 Rabies rules engine: QA acceptance (T049)

Date: 2026-12-30 · Tester: qa-acceptance-tester · Slice: 009 (US-051, US-055, US-068, US-069 and the re-run scenarios) · Code: main 188d943, deployed to dev.
(T049 in `tasks.md` names `qa-report.md`; this file follows the owner's instruction and the 008 reference, `docs/quality/008-ai-governance-feedback/qa-report.md`.)

## Verdicts

| Story | Verdict |
|---|---|
| US-051 Rabies validity and until when | ACCEPTED WITH FOLLOW-UPS (one dev test re-run deferred, test bug; 2 booster scenarios dev-adapted) |
| US-055 See the rules, legal basis, last checked | ACCEPTED WITH FOLLOW-UPS (trip form of "Version by date" handed to 010) |
| US-068 Publish a new rules version | ACCEPTED WITH FOLLOW-UPS (trip half of "Re-evaluation" handed to 010; literal 48/2/3 is engine-only) |
| US-069 Record a re-check, staleness reminder | ACCEPTED (6-month boundary and dedupe are engine/depth proofs by design) |

Overall: ACCEPTED WITH FOLLOW-UPS. No product bug is open. Nothing is REJECTED. Not verified against AWS for the engine-only rows (flagged below); the dev rows come from the T048 run.

## Method and limits

This task ran no new dev run, created no user and wrote nothing to AWS. Evidence:

- **Dev run (T048, `dev-verification.md`)**: `acceptance/rules` 45 of 46 pass, smoke 67/67, cross-account 2 (114 skipped, no tokens), SC-009-002 warm p95 107 ms (with miss 303 ms), SC-009-006 met (one new schedule, 0 Bedrock, 0 SES).
- **Re-run here, foreground**:
  - `packages/rules-engine` `npx vitest run`: 15 files, 163 tests passed (2.7 s). The 69 reference case fixtures (`fixtures/reference-cases/*.json`, counted: 69) run in `rabies/cases.test.ts`, `travel/evaluate.test.ts` and `cases/runner.test.ts`.
  - `services/api` `npx vitest run src/scenarios`: 4 files, 68 tests passed (rules 23, rabies 19, plus the 008 governance and feedback depth files).
- **Read-only dev GET** `GET /v1/public/rules?lang=en` (dev API `q45q0d0j7l`, no token): HTTP 200, `current` = 2026.1 (effectiveFrom 2026-04-22, published 2026-12-30T12:52:05Z), `upcoming` = 2026.2 (effectiveFrom 2099-12-31). No e-mail, sub or `@` in the body. This confirms the deployed state recorded by T048.
- **Recorded, not re-run here**: Playwright full run (`e2e-full-run.md`: chromium 542, firefox 531, webkit 527, mobile-320 545 passed; 4 timing flakes pass alone), visual and a11y pass (`visual/README.md`, 0 axe violations, 44 px targets, 320 px), code review APPROVED (round 2), security review APPROVED, spec compliance APPROVED (round 2; SC-M1 engine-compatibility message fixed and closed).
- Legend: PASS = verified on dev (T048) and/or automated tests with literal values; PASS (dev-adapted) = dev uses adapted dates or values, literal values proven in engine/depth tests; ENGINE-ONLY = cannot run on dev by design, proven with the injected clock or fixtures; DEFERRED = test bug fixed, not re-run on dev; HAND-OFF = owned by 010 or 011.
- Abbreviations: U51/U55/U68/U69 = `tests/acceptance/rules/us-0xx.acceptance.test.ts`; RD = `services/api/src/scenarios/rules.depth.test.ts`; AD = `.../rabies.depth.test.ts`; RUN = `packages/rules-engine/src/cases/runner.test.ts`; case ids are fixture names in `packages/rules-engine/fixtures/reference-cases/`.

## US-051 Rabies validity and until when

| Scenario | Status | Evidence |
|---|---|---|
| Valid after the 21-day wait (not yet valid, valid from 22/03/2026 on 2026-03-21; valid until 28/02/2027, 92 days on 2026-11-28; explanation; legal basis, version, DISC-4) | PASS | U51 "Valid after the 21-day wait ..." (dev, explicit `?date=`); AD "valid after the 21-day wait ..."; cases `rab-us051-not-yet-valid-2026-03-21`, `rab-us051-valid-92-days-2026-11-28`, `rab-us051-checks-explanation`, `rab-day-20-not-yet-valid`, `rab-day-21-valid` |
| Vaccination before chip (RULE-RAB-1, see the vet) | PASS | U51 "Recompute and vaccination before chip" and "Vaccination before the chip alone"; AD "vaccination before the chip"; case `rab-before-chip`, `rab-chip-same-day-pass` |
| Too young (RULE-RAB-2) | PASS | U51 "Too young ..."; AD; cases `rab-too-young`, `rab-age-83-days-fail`, `rab-age-84-days-pass`, leap cases |
| Approximate birth date ("to verify") | PASS | U51 "Approximate birth date"; cases `rab-approx-birth-to-verify`, `rab-approx-birth-certain-fail` |
| Booster on time keeps validity (2027-02-20 to 2028-02-20, valid on 2027-02-21) | PASS (dev-adapted) + ENGINE-ONLY literal | Dev runs it one year earlier (2026 dates) because 005 refuses future vaccination dates: U51 "Booster on time ...". The literal 2027 values: case `rab-booster-on-time`, AD "a booster on time keeps validity" |
| Late booster restarts the wait (expired 2027-03-01 to 03-04, then not yet valid, valid from 26/03/2027) | PASS (dev-adapted) + ENGINE-ONLY literal | Dev 2026 dates incl. the transition day (U51 "Late booster restarts the wait"). Literal: cases `rab-late-booster-expired-2027-03-04`, `rab-late-booster-not-yet-valid-2027-03-25`, `rab-user-booster-after-expiry-primary` |
| Vet-written valid-from differs (25/03/2026 used, both shown) | PASS | U51 "Vet-written valid-from differs"; AD; cases `rab-vet-valid-from-later`, `rab-vet-valid-from-earlier-ignored` |
| Missing valid-until (unknown, prompt, no duration assumed) | PASS | U51 "Missing valid-until"; AD "[FR-155]"; cases `rab-missing-valid-until`, `rab-previous-without-valid-until-unknown` |
| Booster reminder proposed (60, 30, 7) | PASS | U51 "Booster reminder proposed [FR-156]" (defaults 60/30/7 and a saved reminder with those leads); 005 and 007 unit tests with the invariant that pins 007's constant to the same values (FU9-03) |
| Recompute (chip date corrected, next read changes) | PASS | U51 "Recompute and vaccination before chip" (corrected and restored); AD "each correction moves the status on the next call" (chip, birth, record, identification) |
| Status for a chosen date (2027-03-10 "expired on 28/02/2027", version shown) | PASS | U51 "Expired with the end date and the status for a chosen date"; case `rab-chosen-date-2027-03-10-expired` |
| Expired with the end date (0 days left on 2027-02-28; expired on 2027-03-01) | PASS | U51 same test; AD "[CL-06] [CL-10]"; cases `rab-valid-until-inclusive`, `rab-day-after-valid-until-expired` |
| No identification recorded | PASS | U51 "No identification"; cases `rab-no-identification`, `rab-no-ident-date` |
| Tattoo after the cut-off (RULE-ID-1) | PASS | U51 "Tattoo after the cut-off"; cases `rab-tattoo-after-cutoff-invalid`, `rab-tattoo-before-cutoff-to-verify` |
| No rabies vaccination | PASS | U51 "No rabies vaccination" (actions Add a vaccination, Import a passport); case `rab-no-vaccination` |
| A later valid vaccination after an invalid one | PASS | U51 "A later valid vaccination after an invalid one"; case `rab-invalid-then-valid` |
| Classification set by you in the explanation | DEFERRED (test bug, not a product defect) | The dev test expected `primary_single`; the engine view value is `primary` (`packages/rules-engine/src/rabies/chain.ts:113`; contract enum `packages/shared/src/api/rules.ts:99`). The `source: 'user'` attribution was correct, so FR-063 holds. Test fixed in `us-051.acceptance.test.ts`, not re-run on dev (needs 2 sign-ups, cap reached). Corroborating proof that passes: AD "[FR-153] [FR-063] the classification the owner set is shown as 'set by you'"; case `rab-user-booster-no-previous`. Re-run at the end-of-project regression pass |
| Rules not published yet ("Rules being verified", nothing computed) | PASS (depth) + dev smoke | AD "nothing published ... every card is unknown"; case `ver-none-published-rules-unavailable`; RD "[CL-08] nothing published is unknown". Dev already has a published baseline so the empty state cannot be reproduced there |
| Dashboard card ("valid until 28/02/2027 (92 days left)", link) | PASS | U51 "Dashboard card and health status ..."; AD "[FR-154] [CL-11]"; e2e `rabies-status.spec.ts` card; visual `card-en-*.png`. 005 US-018 "Pet cards" regression on dev: NOT RUN (needs a 3rd sign-up), deferred; depth test and e2e cover the rabies slot |
| Another user's pet answers 404 | PASS | U51 "Another user's pet answers 404"; AD "[NFR-010] [CL-33]" (status, health status, dashboard, no leak); cross-account registry entries 2/2 on dev (live two-user run needs tokens, skipped as in 006 to 008) |

Counts: 11 Gherkin + 9 refinements = 20 scenarios. 18 PASS (2 with the booster dev adaptation), 1 PASS by depth only (rules not published), 1 DEFERRED (test bug). 0 REJECTED.

Re-runs: 005 US-024 and 007 US-049 booster proposal PASS (unit and depth, see above). 005 US-018 and US-025 on dev DEFERRED (sign-up cap, same one-process command as US-051 per `dev-verification.md`). The spec asks for 2027-dated booster values on dev only through the engine: the 2026 shift is spec-sanctioned (US-051 dev notes).

## US-055 See the rules, their legal basis and when they were checked

| Scenario | Status | Evidence |
|---|---|---|
| Public rules page, signed out, every rule with legal basis, dates, links | PASS | U55 "[FR-168] Public rules page: signed out, in French ..."; live GET today: 200, no auth header, current 2026.1, upcoming 2026.2; e2e `public-rules.spec.ts` (no authorization header); visual `public-rules-en-*.png` |
| Version by date for a trip (2027.1 on 2027-07-10, 2026.1 on 2027-01-10, recorded with the result) | ENGINE-ONLY (rabies form) + HAND-OFF to 010 (trip form) | The literal 2026.1 (2026-04-22) and 2027.1 (2027-06-01) dates run in cases `ver-2027-07-10-uses-2027.1` and `ver-2027-01-10-uses-2026.1` (catalogue fixture `two-versions.json`, valid-until inclusive: 2027-01-10 is 49 days before 2027-02-28) and `select.test.ts`. Selection is by entry date; "recorded with the result" for a saved trip belongs to 010 FR-164. Not a gap in 009 |
| Stale rules warning (RULE-ECH-1, 13 months) | ENGINE-ONLY | Cases `stale-ech-1-13-months-travel`, `stale-13-months-warning`, `stale-12-months-exact-boundary`, `stale-11-months-no-warning`, `stale-missing-date` (injected clock). The travel result using ECH-1 is a 010 trip surface; the rule-level flag is proven here |
| Version by date for a rabies status | PASS (dev-adapted) + ENGINE-ONLY literal | Dev: U55 "[FR-169] Version by date ..." and "later published version is upcoming" (today names 2026.1; 2026.2 is `upcoming`, live GET confirms); the 2099-12-31 status read is impossible on dev (cap today + 5 years, BUG-T038-1, accepted). Literal 2027.1 values: the two `ver-2027-*` cases, RD "a version scheduled for later" |
| Date before every version (current version, labelled) | PASS | U55 "a date before every version uses the current version, labelled as a fallback"; case `ver-before-all-current-fallback`; RD "[CL-08]" |
| Stale rule on a rabies result (13 months warns, 11 months does not) | ENGINE-ONLY + PASS (dev, fresh dates) | RD "a rule verified 13 months ago warns, one verified 11 months ago does not; marking it moves the date and clears the warning"; cases `stale-*`; on dev U69 asserts no warning after the fresh mark |
| Drafts are never public | PASS | U55 "[FR-200] Drafts are never public"; live GET shows only published versions |
| Page in both languages and on a phone | PASS | U55 "The same page in English ... no editor name, e-mail or sub"; e2e `public-rules.spec.ts` (EN and FR, keyboard, focus); visual 320 px EN and FR, 0 axe, no horizontal scroll |

Counts: 3 + 5 = 8 scenarios, 0 REJECTED. 1 HAND-OFF (trip form), 2 ENGINE-ONLY literal values.

## US-068 Publish a new rules version when the law changes

| Scenario | Status | Evidence |
|---|---|---|
| Draft and edit (territory list, legal basis, FR/EN texts; not visible to users) | PASS (dev-adapted) | U68 "Edit the echinococcus territories (without MT and IE) ..." (draft saved at the next version, not public); RD editor flow |
| Reference cases: 48 passed, 2 failed, 3 differ; publish refused without justification, accepted with | PASS (dev-adapted) + ENGINE-ONLY literal | Literal counts: RUN "the 50-case set of CL-20" gives total 50, passed 48, failed 2, differs 3 (re-run green here). Dev: U68 "Reference cases" asserts counts equal the same local engine run (`passed + failed = total`, `failed >= 1`, `differs >= 1`, failing cases are the echinococcus ones) with MT and IE removed; U68 "Publish without a justification is refused ... with one, published, scheduled for 2099-12-31, justification audit-logged" |
| Immutable (PUT on published 2026.1 refused, offered a new draft) | PASS | U68 "Immutable" (409 read only, version unchanged); RD "PUT, DELETE, run, publish and re-create on a published version are refused" |
| Re-evaluation: rabies half | PASS (dev-adapted) + ENGINE-ONLY | See the "2099-12-31" row below |
| Re-evaluation: trip half (upcoming trips re-evaluated, users notified) | HAND-OFF to 010 | Trips and `trip-reevaluator` are 010 (FR-164). 009 delivers the signal (`RulesCatalog` stream change, `RulesVersionPublished` log; table stream `NEW_AND_OLD_IMAGES` already exists, spec-compliance FR-204 row). Re-run by 010, recorded in the traceability matrix |
| Non-editor (support only is refused) | PASS | U68 "Non-editor: with the support role only ... 404, public page stays open"; RD "staff access: 404 for everyone else, on the 8 admin routes" and "a token that still says rules-editor after the group was removed"; e2e `backoffice-rules.spec.ts` |
| One draft at a time (409 with the existing draft) | PASS | U68 "Create the draft ... a second draft answers 409"; RD "[CL-17]" |
| First draft from the bundled content (no last-verified date) | PASS | RD "first draft from the bundled content has no last-verified date: run_required, then not_verified per rule, then publishable"; dev baseline created and published from it by T048 |
| Out-of-bounds or unknown values refused (400 days, "ZZ") | PASS | U68 "Out-of-bounds or unknown values ..."; RD "[CL-18]" |
| Concurrent edits (409 with the current draft) | PASS | U68 "Concurrent edits"; RD "[CL-17] [CL-18]"; e2e conflict dialog |
| Cases must run on the saved content | PASS | U68 "Cases must run on the saved content ... (run_required)"; RD "stale run (content edited after the run)" |
| Unverified rule blocks publication (`not_verified`) | PASS | U68 "Unverified rule blocks publication"; RD gate tests |
| Engine compatibility ("needs a software update") | PASS (dev-adapted) | U68 "Engine compatibility: a draft needing another engine major cannot be run"; RD stale run / engine major case; run answers 409 `engine_incompatible`, text shown by `RulesRunResults.tsx` (SC-M1, closed in spec-compliance round 2), e2e `admin-run-engine-incompatible-en-*.png`. A real mismatched-major deploy was not exercised |
| Version history (status in force, scheduled, superseded; read-only) | PASS | U68 "Version history: ... new version scheduled, baseline in force, each readable read-only"; `admin-overview-en-*.png`; live GET lists 2026.2 as upcoming |
| Rabies statuses re-evaluated on publication (2099-12-31, within 10 s) | ENGINE-ONLY (the read) + PASS (dev, the publication) | `?date=2099-12-31` answers 400 on dev (cap, BUG-T038-1, spec dev note). Proof: RD "[FR-204] [FR-157] Rex status for 2099-12-31 used 2026.1 ... (clock in 2095)" and "[CL-14] a publication made by another container is visible after the 10 s catalogue cache". Dev: U68 publishes 2026.2 at 2099-12-31 (scheduled in the overview; live GET confirms `upcoming`). The 10 s bound on AWS itself is not measured (depth test only): flagged |
| Admin may edit rules, support may not | PASS | U68 "Admin may open, draft and discard rules (the publication is not repeated: one per run)"; RD "an admin without any other group opens, drafts, runs and publishes"; support 404 (row above) |
| Every rules staff action is audited | PASS | U68 "Audit: draft created, updated, cases run and version published ..." (discard covered in the admin step); RD "every RULES# write has exactly one audit entry"; 002 US-066 regression PASS (audit action list, `platform/audit.test.ts`) |

Counts: 5 + 11 = 16 scenarios (the "Re-evaluation" scenario counted once, split in two rows). 0 REJECTED. 1 HAND-OFF (trip half).

## US-069 Record a re-check and be reminded when rules get old

| Scenario | Status | Evidence |
|---|---|---|
| Mark verified (today, my name, source, no new version) | PASS | U69 "[FR-203] Mark RULE-RAB-3 verified"; RD "marking rules verified writes the catalogue overlay and history only: the stored version is byte-identical" |
| Staleness reminder (6 months, editors notified) | ENGINE-ONLY (notification) + PASS (dev, job runs) | RD "a rule last verified 6 months ago: one notification per editor ..." (injected clock, fake Cognito group). Dev: U69 "[FR-205] Staleness job: invoked once, runs, reports the stale set, writes nothing when no rule is stale". Dev did not use `ALLOW_CLOCK_OVERRIDE` (set only on dev, never prod) |
| Mark several rules at once (one audit entry lists 3) | PASS | U69 "Mark several rules at once ... one audit entry lists the three; the same key replays with 200" |
| Only the version in force can be marked | PASS | U69 "Only the version in force ... (409 not_in_force)"; RD "a superseded version and a draft are refused" |
| The new date reaches the results (no stale warning, DISC-4 oldest date) | PASS | U69 "The new date reaches the results and the public page"; RD staleness test |
| One notice per stale set, not one per day | ENGINE-ONLY | RD "one notification per editor, a re-run writes nothing, a second rule falling due writes a new one"; "[invariant 8, 9]" (job writes only editor notifications and counters) |
| Who is notified (rules-editor group, in app, link) | ENGINE-ONLY | RD "fresh dates write nothing; ... no member is logged and writes nothing"; e2e `backoffice-rules.spec.ts` (`rules_stale` notification). The CD-1 schedule exists on dev (1 new schedule, ENABLED), the job not triggered by the schedule during the run |
| Public page shows dates, not names | PASS | U69 (same test as above, dates, never names); U55 EN test; live GET contains no e-mail, sub or `@` |

Counts: 2 + 6 = 8 scenarios, 0 REJECTED.

## Success criteria and NFR checks

- SC-009-001 (100 % of the reference cases, boundaries): met, 69 fixtures green (163 engine tests).
- SC-009-002 / NFR-004 (rabies-status latency): warm p95 107 ms, with miss 303 ms, one cold start 1.68 s (T048). The depth test measures 20 pets and 150 records under 1 s. The Lighthouse `/rules` LCP exception (3.4 s against 2.5 s, FU9-06, budget raised to 4,000 ms by the owner) stays open for 011.
- SC-009-006 (no standing cost, no Bedrock or SES): met, one new Scheduler schedule (CD-1 ON), 0 Bedrock, 0 SES.
- NFR-010 (isolation), NFR-013, NFR-014: cross-account entries 2/2, security review APPROVED, IAM reconciliation PASS. Live two-user cross-account run (114 skipped for lack of tokens) remains deferred as in 006 to 008.
- NFR-022 / NFR-024 (a11y, 320 px): visual README and e2e a11y specs, 0 axe violations. Chromium engines only for the screenshots.

## Hand-offs

**To 010 (travel):**
1. Trip half of FR-204: upcoming trips re-evaluated and users notified when a version is published (`trip-reevaluator` consuming the `RulesCatalog` stream change).
2. US-055 "Version by date" for a trip (entry 2027-07-10 uses 2027.1, 2027-01-10 uses 2026.1) and "recorded with the result" (FR-164). The engine selection is proven by `ver-*` cases.
3. FR-169 travel kinds: acceptance of the 20 travel reference cases and their interpretations (worst item wins; NB-1 six animals `action_needed`; ECH-1 "no treatment recorded" stays `action_needed` after the window; TRV-2 checks passport presence only), plus the `rules:check.<code>.<reason>` i18n keys.
4. The stale warning (FR-170) on a travel result using RULE-ECH-1.

**To 011 / owner:**
1. OQ-2: legal verification of the initial content (sources written from memory, all "to verify") before the first prod publication. Dev content is synthetic ("DEV ACCEPTANCE (synthetic)") and must never reach prod.
2. CD-2 (job-failure alarm) stays OFF; owner decision. CD-1 is ON (confirmed 2026-12-29).
3. Prod: run `apply-iam.sh --envs prod` before the first 009 prod deploy (boundary `ListUsersInGroup`); `ALLOW_CLOCK_OVERRIDE` must not be set in prod; first prod publication by an MFA-enabled rules editor.
4. FU9-06 Lighthouse `/rules` LCP (restore 2,500 ms after route-level i18n splitting); FU9-02 non-rabies booster leads (005 [30, 7] against 007 [7, 0]); staff identities kept in global rules items after account deletion (record of processing, data-model open point 12).

## Open items

1. **Deferred dev re-run (test bug, not a product defect)**: `us-051` "Classification set by you" plus 005 `us-018` and `us-025`, in one process at 2 sign-ups, at the end-of-project regression pass. Command per `dev-verification.md`: `acceptance/rules/us-051 acceptance/records/us-018* acceptance/records/us-025*`.
2. The 10 s re-evaluation bound and the 2099-12-31 read are proven by depth tests with injected clocks, not on AWS.
3. The 009 dev data (`2026.1`, `2026.2` at 2099-12-31, synthetic verification) is immutable. No further 2099-12-31 publication without the owner's agreement.
4. Firefox and WebKit screenshots were not part of the visual pass; the four e2e timing flakes pass alone and CI is the deciding run.

## Test-side findings

One test bug (value `primary_single` against the view value `primary`), fixed in the test, not re-run. No product or spec defect found. Nothing routed to backend-developer or frontend-developer. Nothing was left running, no commit made.
