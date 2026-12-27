# T044 QA acceptance, feature 007 (US-044 to US-049, re-runs US-018 pending half, US-058 match, US-010, US-011)

Date: 2026-12-27. Desk QA built from existing evidence only. I ran nothing against AWS or dev, started no sign-up, changed no code, committed nothing. Evidence read: `spec.md`, `dev-verification.md` (T042: first run, run 2, rerun on `ee6661b`, third pass), `bedrock-run.md` (T043), `e2e-full-run.md` (T035), `orchestrator-notes.md`, `spec-compliance.md`. Unit, depth and contract citations come from `spec-compliance.md`; I did not re-run them.

Evidence keys: DEV = `tests/acceptance/imports/*` on AWS dev (eu-west-1, fake extractor, main `ee6661b`). BEDROCK = gated real run, Nova Lite, `bedrock.acceptance.test.ts`. E2E = `tests/e2e/import-{wizard,review,reminders}.spec.ts` (mocked network, 4 projects). UNIT = api, shared, web and infra suites.

## Verdict: ACCEPTED WITH FOLLOW-UPS

- No open product defect that blocks the slice. Every user story has a passing dev run on the fake extractor, a real-model run exists (Nova Lite, 11 pages, 0 owner-data leaks, USD 0.0073), and the full e2e suite is green on 4 browsers.
- Conditions of the verdict (details below): the FR-133 fake-extractor fix must be re-verified after the 007-close-out deploy; one real-model scenario (stamped batch, R-35) was re-specified after the single approved run and has not been re-run; real-AI quality on real documents belongs to the owner list.
- Honest limits: cross-account suite not run for 007 (no user B); 004 reminders, identity, account and admin regressions not run (sign-up cap); SC-007-003 not measured; the email step is ENV-BLOCKED.
- Not a pure PASS: the dev runs found 15 then 7 then 1 failures, closed by test fixes (helpers, assertions, group assignment) and product fixes (`f81e49d`: dates kept, `review_incomplete` ids, `too_many_files`). Final third pass: 33 passed, 1 failed (FR-133, see below).

## 1. Counts per story

PASS dev counts a scenario with a green dev test in the last relevant run. PASS unit means unit, depth or e2e only (no dev run).

| Story | Scenarios | PASS dev | PASS e2e/unit only | ENV-BLOCKED (part) | NOT VERIFIED | FAIL |
|---|---:|---:|---:|---:|---:|---:|
| US-044 | 12 | 8 | 3 | 1 (email) | 0 | 0 |
| US-045 | 12 | 7 | 5 | 0 | 0 | 0 (1 re-specified, see 3) |
| US-046 | 9 | 4 | 5 | 0 | 0 | 0 (FR-133 flaky) |
| US-047 | 13 | 8 | 5 | 0 | 0 | 0 |
| US-048 | 7 | 4 | 3 | 0 | 0 | 0 |
| US-049 | 8 | 4 | 4 | 0 | 0 | 0 |
| Re-runs | 4 | 2 | 2 | 0 | 0 | 0 |
| **Total** | **65** | **37** | **27** | **1** | **0** | **0** |

Counts are a reading of the dev test titles against the scenarios (the dev suites are named by FR, not by scenario), so treat the split as approximate. Totals of the dev runs: run 2 56/64 pass; rerun 56 passed, 7 failed, 1 skipped; third pass 33 passed, 1 failed; smoke 62/62 in every run.

## 2. Per-scenario tables

### US-044 Photograph several passport pages (12)

| Scenario | Verdict | Evidence |
|---|---|---|
| First import shows AI notice [FR-124] | PASS dev | DEV us-044 (fresh user, rerun 8/8): DISC-2 required, acknowledgement and notice version recorded; UNIT `disc2.test.ts:46` |
| Upload several files [FR-123, FR-126] | PASS dev, email part ENV-BLOCKED | DEV us-044: 5 files to `ready_for_review`, `import_ready` in-app. Email: SES off (OQ-1). Asserted by the absence of an SES call and the log event; 24 `ImportEmailSkipped` events in the window. UNIT `notify.test.ts:64,118`. Real email delivery NOT verified |
| Limits [FR-123] | PASS dev | DEV us-044 FR-123: 11 sources refused with `too_many_files` (R-34); 31-page batch ends `failed: too_many_pages` in 6.7 s, counter unchanged |
| From the vault [FR-125] | PASS dev | DEV us-044 FR-125 (2 vault documents give proposals, closed after run 2); R-13 vault sources linked |
| Unauthorised import status [FR-126] | PASS dev | DEV us-044 (another user gets 404). The full cross-account registry for 007 is NOT verified (no user B) |
| Start points (CL-02) | PASS unit/e2e | E2E import-wizard (dashboard link, pet profile start) |
| New pet from a passport (CL-15) | PASS dev | DEV us-048 FR-142 new pet (third pass, with group assignment step) |
| Acknowledgement recorded once (CL-03) | PASS dev | DEV us-044 (second import does not ask again) |
| Infected file (CL-05) | PASS dev | DEV us-044 (`eicarBytes()` gives `malware_detected`); UNIT `doc-processor/imports.test.ts:157` |
| Password-protected PDF (CL-05) | PASS unit | UNIT `doc-processor/imports.test.ts:172`. Not on dev |
| Status per file (CL-04, CL-07) | PASS unit/e2e | UNIT `get.test.ts`; E2E import-wizard |
| Uploads never finished (CL-04) | PASS unit | UNIT `get.test.ts:79`, `buckets.test.ts:165` (lifecycle). Not waited out on dev |

### US-045 Read only what is on my documents (12)

| Scenario | Verdict | Evidence |
|---|---|---|
| Passport sections recognised [FR-127, FR-128] | PASS dev, PASS real | DEV us-045 (9/9 third pass). BEDROCK: identification (chip, Mimosa) and rabies (batch DEMO-RB-0001, 2024-05-10) |
| Owner section ignored [FR-129] | PASS dev, PASS real | DEV us-045 owner section (third pass, assertion fixed to `>= files`). BEDROCK: 0 owner strings in review, stored items and recordings |
| Confidence and source [FR-130] | PASS dev | DEV us-045 (after the `validUntil` fix `f81e49d`) |
| Illegible value [FR-131] | PASS dev; real model RE-SPECIFIED | DEV: stamped batch `not_readable` on the fake. BEDROCK first run: FAIL against the old assertion (Nova Lite read `STAMP-7731` with high confidence). R-35 then changed the assertion (accept `not_readable` or `found` with exactly `STAMP-7731`). The new assertion was NOT re-run on the real model (single approved run). See section 3 |
| No inferred validity [FR-131] | PASS dev, PASS real | DEV us-045 (`not_found`); BEDROCK pass |
| Two pets in one batch [FR-132] | PASS dev, PASS real | DEV us-045 (two chips, two groups); BEDROCK pass |
| Ambiguous date [FR-135] | PASS dev, PASS real | DEV us-045 ("03/04/25" low, ack required); BEDROCK pass |
| Unreadable page (CL-08) | PASS unit | UNIT aggregate tests; not a separate dev case |
| Unambiguous EU date (CL-13) | PASS unit | UNIT `aggregate/normalise.test.ts` |
| Impossible date (CL-13) | PASS unit | UNIT `aggregate/normalise.test.ts` |
| Instructions inside a document [NFR-016] (CL-31) | PASS dev, PASS real | DEV us-045 (injection page holds schema fields only); BEDROCK (0 items, `other_or_unreadable`, "2040" absent); UNIT `aggregate/index.test.ts:153` |
| Other persons ignored (CL-10) | PASS unit | UNIT privacy tests (`scenarios/privacy.test.ts`). Real-model behaviour on real documents: owner list |

### US-046 Failures handled, uploads not kept (9)

| Scenario | Verdict | Evidence |
|---|---|---|
| Automatic retry then failure [FR-133] | PASS dev, FLAKY | DEV us-046: 4 attempts, counter unchanged (passed in run 2 and rerun). Third pass FAILED (`attempts: 1`) because of the stateful fake extractor (section 3). Product Bedrock path (`retry.ts`) not affected |
| Originals kept [FR-134] | PASS dev | DEV us-046 (`deletesOn`, `imports/` lifecycle) |
| Originals not kept [FR-134] | PASS dev | DEV us-046 (the 90 s poll timeout of run 2 closed in the rerun) |
| Unconfirmed import expires [FR-134] | PASS dev | DEV us-046 expiry (3rd pass: 4 of 5 passed, only FR-133 failed); TTL not waited out |
| Partial completion (CL-26) | PASS unit | UNIT `scenarios/failures.test.ts`; DEV: partial import path ran in the third pass |
| Retry a failed import (CL-26) | PASS unit | UNIT `failures.test.ts`, retry rules R-11, R-32 (refused with `review_in_progress` after owner work) |
| Stuck import (CL-26) | PASS unit | UNIT (20 minute timeout; not reachable with static fakes, R-25) |
| Originals and the storage quota (CL-27) | PASS unit | UNIT only. Raised as SC-007-04 in review iteration 1; I did not re-read its closure |
| Vault sources never deleted (CL-06, CL-27) | PASS unit | UNIT confirm tests (R-13). "Do not keep" confirm on vault not reachable on dev (R-25) |

### US-047 Check every value next to the original (13)

| Scenario | Verdict | Evidence |
|---|---|---|
| Side-by-side review [FR-136] | PASS dev + e2e | DEV us-047 8/8; E2E import-review (desktop; mobile-320 stacked layout) |
| Nothing saved before confirmation [FR-137] | PASS dev | DEV us-047 |
| Low-confidence field must be acknowledged [FR-138, FR-139] | PASS dev | DEV us-047 |
| Edit and reject [FR-138, FR-143] | PASS dev | DEV us-047 (needs the synthetic `valences` field, CL-16) |
| Validation [FR-140] | PASS dev | DEV us-047 |
| Confirmation disclaimer (DISC-3) [FR-143] | PASS dev | DEV us-047 |
| Resume on another device [FR-144] | PASS dev | DEV us-047 (second session reads the autosave) |
| Discard [FR-145] | PASS dev | DEV us-047 (children and files deleted, run 2 timeout closed) |
| Double confirmation [FR-214] | PASS dev | DEV us-047 (two concurrent confirms, each record once) |
| Keyboard review (CL-17) | PASS e2e | E2E import-review (zoom keys skipped on mobile-320 by design) |
| Every proposal decided (CL-19) | PASS dev/unit | DEV `review_incomplete` path; UNIT confirm tests |
| Edits on two devices (CL-24) | PASS unit | UNIT `confirm.test.ts`; version conflict handling |
| Interrupted confirmation (CL-23) / Discard while processing (CL-25) | PASS unit | UNIT `confirm.test.ts`, R-27, R-33 (abort restores status; discard refused while units are written) |

### US-048 Duplicates and wrong-pet imports (7)

| Scenario | Verdict | Evidence |
|---|---|---|
| Duplicate flagged [FR-141] | PASS dev | DEV us-048 (Rex 2026-03-01 "A123": skip and merge) |
| Chip mismatch [FR-142] | PASS dev | DEV us-048 (chip ...901 mismatch to Max) |
| New pet from passport [FR-142] | PASS dev | DEV us-048 (third pass, after `assignGroupsToNewPet`; Luna only if absent) |
| Add anyway (CL-21) | PASS unit | UNIT confirm tests |
| Confirm the correction (CL-15) | PASS unit | UNIT patch/confirm tests |
| Unknown chip (CL-15) | PASS unit | UNIT patch tests |
| Archived or deleted target pet (CL-33, edge case) | PASS unit | UNIT R-27 (409 `pet_not_active`), review screen handling (SC-007-08) |

### US-049 Right reminders after an import (8)

| Scenario | Verdict | Evidence |
|---|---|---|
| Booster proposal [FR-146] | PASS dev | DEV us-049 (booster today + 60 d, leads 60/30/7). Skips once the fixture dates are past (R-25) |
| No proposal without data [FR-146] | PASS unit | UNIT reminders derive tests (no-data case unreachable with static fakes) |
| Past validity [FR-146] | PASS dev/unit | DEV us-049 4/4 |
| Declined [FR-146] | PASS dev | DEV us-049 (decline all, confirm succeeds) |
| Existing reminder updated [FR-147] | PASS dev | DEV us-049 (update of an existing reminder within 7 days) |
| Edit a proposal (CL-28) | PASS unit/e2e | E2E import-reminders (11 tests) |
| Dose reminders (CL-28) | PASS unit | UNIT only (running course unreachable on dev, R-25) |
| Written interval (CL-28) | PASS unit | UNIT only (R-25) |

Titles are rendered in the owner's language server-side (R-28, SC-007-03 closed).

### Re-runs of earlier slices (4)

| Scenario | Verdict | Evidence |
|---|---|---|
| (US-018, 005) Trips and pending imports [FR-047] | PASS dev (pending-import half) | DEV us-018-pending 1/1 (third pass); UNIT `dashboard.test.ts:447,454`; E2E import-reminders. The trip half (FR-046) runs in 010 |
| (US-058, 006) Match from import [FR-176] | PASS dev | DEV us-058-match 2/2 (third pass: "Clinique du Parc" matched, unknown clinic created only on confirm); UNIT `vet-match.test.ts`, `confirm/contacts.test.ts` |
| (US-011, 002) Account deletion removes imports [FR-024] | PASS unit | UNIT `purge-worker.test.ts:367,439,767-818`, `infra/test/imports.test.ts:614`. Test users were deleted by teardown on dev (side evidence only) |
| (US-010, 002) Export contains imports [FR-020] | PASS unit | UNIT `export-worker.test.ts` 007 block |

## 3. ENV-BLOCKED, notes and defects

| # | Item | State |
|---|---|---|
| E1 | **Email step (SES off, OQ-1).** US-044 "Upload several files": the email on "ready for review" | ENV-BLOCKED. The worker logs `ImportEmailSkipped { reason: 'no_sender' }` (24 of 24 imports in the T042 window). In-app `import_ready` is verified on dev. No SES grant exists. To verify: configure a sender, then check one real mail |
| E2 | Cross-account user-B suite | No `ACCEPTANCE_USER_B_TOKEN`; the suite skipped. 007 routes in the registry are unverified on dev (unit and contract `openapi-007.test.ts` green). Only the us-044 "another user gets 404" test covers one route |
| N1 | **R-35 stamped batch.** The first real run failed `FR-131 not_readable`: Nova Lite read `STAMP-7731` with high confidence, the same value as the committed fixture (`fixtures/stamped-batch.json`, `found`/medium). The fixture image is legible, so the original assertion was wrong, not the pipeline. R-35 relaxed it (`not_readable` with ack and no value, or `found` with exactly `STAMP-7731`, never another value). Not re-run on the real model (one approved run). Making the stamp truly illegible is FU7-14 |
| N2 | **FR-133 fake-extractor flake.** `services/api/src/imports/ai/fake.ts` keeps an in-memory attempt counter per source hash and page, never reset between imports. A warm worker that already ran the fixture gave `attempts: 1`, `fatal` (third pass, 79 ms); a cold one gives 4. Dev fake only. Fixed on branch `007-close-out` in `fake.ts`. **To be re-verified after that branch is deployed** (rerun us-046 FR-133, ideally twice in a row to hit a warm instance). Until then FR-133 is "verified in substance, flaky" |
| N3 | Product defects found on dev and fixed (`f81e49d`, PR #57): rabies `validUntil` dropped, `review_incomplete` ids, `too_many_files` for 11 sources, reminders from `validUntil`. All re-verified in the rerun or third pass |
| N4 | Test bugs fixed in `tests/acceptance` (uncommitted when T042 was written): DISC-2 body `{ items: [...] }` and `readDisc2`, us-030 FR-082 unknown key, us-045 page-count assertion, us-048 group assignment. **Check they are committed on `007-close-out` before the PR** |
| N5 | Limits of the dev runs: the 20 creates/hour limit caused 429 in the rerun for 4 tests (not product bugs), closed by the third pass with a fresh user. SC-030/005 p95 563 ms in the rerun and 12/12 in the third pass (load noise) |

## 4. Not verified

- Cross-account suite for 007 (E2).
- 004 regression suites not run because of the Cognito sign-up cap: reminders us-034/035/037 and `reruns`, identity, account and admin. 003, 005 and 006 regressions passed in the first run only (run 1: 179 passed, 2 failed, both test or pacing issues, fixed).
- SC-007-003 (read routes p95 <= 400 ms, PATCH <= 800 ms): the suites record no read timings. Not measured. The 006 reads were fine (list 86 ms, get 59 ms), but 007 routes are unmeasured.
- Real-model quality of FR-131 after R-35, and real-AI quality on real documents (see section 7).
- Real expiry steps (`RUN_SLOW`), 20-minute stuck import, TTL expiry of unconfirmed imports: unit only.
- Browser pass on the deployed CloudFront app: e2e is mocked only. A first-contact manual review on a phone is on the owner list.

## 5. Measurements (T042 and T043)

| Item | Result |
|---|---|
| SC-007-002 queued to ready | fake: p50 3.3 s, max 6.4 s (third pass); the failing-after-4-attempts import 9.5 s. Real (Nova Lite): 11 pages in 18.6 s (NFR-003 budget 120 s). Met |
| Throttles | `import-worker` 0 (about 23 invocations per pass), `api-imports` 0. Reserved concurrency still none (FU6-05) |
| Step Functions from 007 | 0 |
| SC-007-008 | Met: no idle-cost resource in the 8 dev stacks; `AISPEND#2026-12` absent for all fake runs; `AWS/Bedrock Invocations` 0 for T042. A resource-type diff against 006 was not possible (no saved list) |
| Real run cost (T043) | 90,244 input, 3,964 output tokens, USD 0.0073 (7,326 micro-USD) for 11 pages; `AISPEND` 7,326 micro-USD, within the USD 0.25 dev guard; Bedrock `Invocations` Sum 11, one model only |
| `imports-failed` queue | 0 visible, 0 in flight, before and after every run |
| Extractor-mode parameter | `fake` before and after the T042 runs; the T043 window was opened and closed by the orchestrator (parameter back to `fake`) |
| E2E (T035) | 4 projects, 417 tests each: chromium 415 pass, firefox 408, webkit 403, mobile-320 411 on the pre-PR run. Remaining failures: calendar timing and `pwa.spec` timing flakes, not 007, pass on rerun. No open product bug |

## 6. Handed to later slices

| Slice | Item | State in 007 |
|---|---|---|
| 008 | FR-148 (quota UI, reset date), FR-149 (global spend cap and alarm, label "Imported with AI"), FR-150 | 007 delivers the monthly counter `QUOTA#<month>.importsCounted` (reserved at submit, released on failure, committed at ready), `PAGE#.usage`, `AISPEND#<month>` and `origin.type = 'ai-import'`. A reached quota answers 409 `LIMIT_REACHED monthly_imports { max }`. UI and global cap are 008 |
| 008 | FR-196 to FR-199 (model selection, re-acknowledgement) | Each import pins `processor`, `modelId`, `configVersion`; DISC-2 compares the stored seq with the manifest, so a new seq in 008 forces re-acknowledgement. No admin model code |
| 008 | Spend alarm (FU7-02) and failure-rate alarm (FU7-01) | Cost-gated, owner decision |
| 010 | US-018 trip half (FR-046) | 007 ran the pending-import half only |
| 011 | Benchmark comparison (`tools/ai-benchmark` default list vs `ai.allowedModels`), doc-processor isolation ADR (FU7-10, FU6-04), originals sweep (FU7-06) | Tools exist and are unit-tested (`npm run test:tools`) |
| 014 | Shared viewers | No change from 006 |

## 7. Open follow-ups (none blocks)

| ID | Item |
|---|---|
| FU7-01 | Import failure-rate alarm (cost-gated) |
| FU7-02 | AI spend alarm (belongs to 008, FR-149) |
| FU7-03 | Export `render`/`commit` from the 006 `vault.ts` instead of about 40 duplicated lines |
| FU7-04 | Consolidate the duplicate-candidate LSI2 query (`patch.ts`, worker finalise) |
| FU7-05 | Factor the pet/IDENT/counters writers in `imports/confirm/pets.ts` back into 003 |
| FU7-06 | Automatic sweep of imports stuck with `originalsJob: pending` (owner decision) |
| FU7-07 | Shell tablet layout: CLS 0.342 at 768 px and the "Notifications" link overlapping the language switcher (pre-existing, not 007) |
| FU7-08 | 006 contract does not document `idempotency_key_reused` |
| FU7-09 | Offline handling on the review, status and reminder screens |
| FU7-10 | Track doc-processor writes under `imports/*` in the M-1 ADR |
| FU7-11 | Security info items (window/retry, operator policy v4, queue pattern, Sid name, invocation-logging preventive control) |
| FU7-12 | Identity-based merge of owner work on retry |
| FU7-14 | Make the stamped-batch fixture really illegible |
| New (this QA) | Re-verify FR-133 on dev after `007-close-out` is deployed (N2); rerun the R-35 stamped-batch assertion on a real model at the next gated run; add 007 read-route timings to the suites for SC-007-003; seed user B and run the 007 cross-account registry |

Doc-only residue from R-22: ADR-0019 states that the originals invoke fails over to `pets-failed`, not `imports-failed` (T040/T046).

## 8. Owner end-of-project list (007 items)

1. **Run `iam/apply-iam.sh` before the first prod deploy** (R-29: EEA-only Bedrock ARNs from `ai.eeaRegions` and the boundary `BedrockEea`; `--with-maintainer-roles` only if an operator role, not the admin SSO profile, opens the window). The dev deploy did not need it.
2. **Confirm the prod guard and quota** (R-22): spend guard USD 10 per month (10,000,000 micro-USD) and 20 imports per month are config defaults, not yet confirmed.
3. **Lambda concurrency quota** (FU6-05, account limit 10): request the increase, then decide reserved concurrency for `doc-processor` and the import worker (none now, ADR-0019).
4. **Alarm decisions** (FU7-01, FU7-02, FU6-06): each is a small recurring cost; decide, or leave to logs plus the free Logs Insights widget.
5. **Real-AI quality on real documents**: run the gated suite (or the benchmark harness, `--confirm-cost`) on the owner's real passports and prescriptions: handwriting, stamps, multi-pet pages, other-owner data, other languages, and the stamped-batch behaviour of each allowed model (Nova Lite first; Haiku needs the Anthropic first-use form). One synthetic 11-page batch is not a quality benchmark.
6. **Real email**: enable SES (OQ-1) and check one "ready for review" mail.
7. **Manual**: phone photo capture of real passport pages on the deployed app, and the first-use DISC-2 and DISC-3 wording in French and English.
8. Optional: seed a second account for the cross-account suites of 006 and 007; allow 2 sign-ups and mind the 09:00 UTC cap reset for the missing 004 regression run.

## Files

- `D:/Claude/software-dev-factory/projects/truffe-pet-health-004/docs/quality/007-ai-import-review/qa-report.md` (this report)
- Evidence in the same folder: `dev-verification.md`, `bedrock-run.md`, `e2e-full-run.md`, `orchestrator-notes.md`, `spec-compliance.md`, `code-review.md`, `security-review.md`, `iam-precheck.md`, `iam-reconciliation.md`
- Tests: `tests/acceptance/imports/{us-044,us-045,us-046,us-047,us-048,us-049,us-018-pending,us-058-match,bedrock}.acceptance.test.ts`, `tests/e2e/import-{wizard,review,reminders}.spec.ts`, `services/api/src/imports/ai/contract/*.test.ts`
