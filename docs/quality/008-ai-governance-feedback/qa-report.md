# 008 AI governance and feedback: QA acceptance report (T040)

Date: 2026-12-28 · Tester: qa-acceptance-tester · Slice: 008 (US-050, US-067, US-072 and the re-run scenarios) · Code: main 4f73756, deployed to dev.

## Verdict: ACCEPTED WITH FOLLOW-UPS

Every Gherkin scenario of the three stories has passing evidence. No product bug is open. The follow-ups below are owner or slice-011 items, none blocks the slice. Not verified against a real Bedrock call (T039 not run, owner default) and the FR-199 processor change is proven in CI only, by design.

## Method and limits

- Target for the dev rows: AWS dev (eu-west-1), run earlier by T038 (`dev-verification.md`: governance 8/8, us-072 7/7 after the test-only `staffSignIn` fix, smoke 64/64). Fake extractor, `AWS/Bedrock Invocations` 0, no standing cost added.
- This task ran nothing against AWS and created no user. The 002/007 regression suites are deferred by the owner to the end of the project (not run).
- Local re-run in this task (read-only, foreground):
  - `services/api` `npx vitest run src/ai-config src/feedback src/imports/allowance.test.ts src/imports/routes src/imports/disc2.test.ts src/admin/{ai-config,user-metadata,users}.test.ts src/scenarios/{governance,feedback}.depth.test.ts`: 32 files, 443 tests passed.
  - `packages/shared` `npx vitest run src/ai src/legal`: 4 files, 29 tests passed.
  - Web (310 tests, 43 files), infra (330) and contract (244) suites were green in the T034 review run and were not re-run here. The full 4-project Playwright run (`e2e-full-run.md`) is recorded: chromium 480, firefox 471, webkit 467, mobile-320 479 passed, 0 open failures after the fixes (the firefox `auth.spec.ts:128` race was fixed and passed 3/3).
- Status legend: PASS = verified on dev (T038) and/or by automated tests with the literal values; PASS (dev-adapted) = the literal value cannot be reproduced on dev (quota 500, cap at most USD 0.20, fake extractor) so it was proven with the adapted values plus unit/depth/e2e tests with an injected clock; NOT RUN = no evidence of a run, with the reason.
- Abbreviations: AG = `tests/acceptance/governance/ai-governance.acceptance.test.ts`; U72 = `tests/acceptance/governance/us-072.acceptance.test.ts`; GD = `services/api/src/scenarios/governance.depth.test.ts`; FD = `services/api/src/scenarios/feedback.depth.test.ts`; e2e files are under `tests/e2e/`.

## US-050 Clear limits on AI imports

| Scenario | Status | Evidence |
|---|---|---|
| Remaining quota shown (18 of 20, "2 imports left") | PASS (dev-adapted) | AG "[FR-148] Quota 20 with 18 then 20 seeded: allowance 2 left..." (dev-verification, AG 8/8); e2e import-allowance.spec "2 imports left is shown before any file is chosen"; `imports/routes/allowance.test.ts`. Dev quota 500, set to 20 and restored |
| Quota exhausted (reset date, manual entry) | PASS (dev-adapted) | AG same test (409 monthly_imports with reset date, manual record still 201); e2e "exhausted shows the reset date and Enter a record manually" |
| Global cap reached ("paused until 01/12/2026", manual entry works, in-progress imports complete) | PASS (dev-adapted) | AG "[FR-149] Cap 0 pauses AI for the main user and a second existing user ... the import in progress completes"; GD "cap reached with an import in progress: it completes, new creates and submits are refused until the next UTC month"; GD "a user other than the one who saved sees the same allowance (global pause)"; e2e "paused with a resume date, and paused without a date". The dated wording is asserted in unit/e2e with a positive cap and injected clock (dev cap 0 has no date, CL-04) |
| AI label (FR and EN "Imported with AI, confirmed by you on {date}") | PASS | AG "[FR-149] Cap raised ... record carries the Imported with AI origin data"; `OriginLine.test.tsx` (5 tests); e2e import-allowance.spec "the Imported with AI label shows on the timeline for an imported record only" |
| Remaining quota read before any upload (CL-01) | PASS | e2e "2 imports left is shown before any file is chosen"; `imports/routes/allowance.test.ts`; T038 allowance route 10 calls, median 55 ms |
| Exhausted quota blocks the server too (CL-02) | PASS (dev-adapted) | AG quota test (409 LIMIT_REACHED monthly_imports, manual vaccination 201); `routes/create.test.ts`, `submit.test.ts` |
| Lowered quota (CL-02) | PASS | GD "quota, cap and file limits take effect at once on allowance, create and submit"; AG restore step (remaining clamped at 0) |
| Draft submitted after the cap is reached (CL-04) | PASS | `routes/submit.test.ts` "[FR-149] spend at the cap: 409 ai_spend_cap with resumesOn, the draft is kept ..."; AG cap-0 then cap-raised steps; e2e "a 409 LIMIT_REACHED from create shows the same texts" |
| Retry while paused (CL-04) | PASS | `routes/retry.test.ts` "[FR-149] a failed import is refused while paused: 409 ai_spend_cap, nothing written" and the partially_completed case |
| Automatic resume at the start of the month (CL-04) | PASS | GD "cap reached ... refused until the next UTC month", "Europe/Paris on 31 December 23:30 UTC ..." (injected clock). Dev not applicable (month boundary) |
| Cap set to zero (CL-04) | PASS | AG cap-0 test (no resume date, 409 ai_spend_cap, manual works); `submit.test.ts` "a cap of 0 refuses without resumesOn"; e2e "paused without a date" |
| Label date never empty (CL-08) | PASS | `OriginLine.test.tsx` "[FR-150] [CL-08] an AI import without confirmedAt uses createdAt, never an empty date" (EN and FR) |

## US-067 Switch the AI model and tune limits

| Scenario | Status | Evidence |
|---|---|---|
| Switch the AI model (running import keeps A, new uses B, pins, audit) | PASS (dev-adapted) | AG "[FR-196] [FR-199] The next import I2 pins the new model, settings and limits; I1 keeps its pins" and "[FR-196] [FR-197] [FR-198] Switch with quota 30 ... audit entry"; GD "a switch between submit and the worker run: the import keeps model A and its settings, the next one uses B" (the race, SC-008-004). Dev: processor `fake`, synthetic approval records (`dev-synthetic-approval.md`); the real Bedrock switch (T039) was not run |
| Unapproved model | PASS | AG "[FR-197] A model without approval record is refused (nothing written)"; GD "[CL-10] an unapproved model is refused and nothing is written"; `ai-config/validate.test.ts`; e2e backoffice-ai "a model that is not approved cannot be activated" |
| Configure model settings and limits (quota 30, cap 15, model B) | PASS (dev-adapted) | AG switch test (quota 30, cap USD 0.15 dev maximum, `maxOutputTokens` 3,000); `admin/ai-config.test.ts` "quota 30 + cap 0.15 + settings: 200, version +1, history first, audit written"; the cap USD 15 value is proven only in unit tests (dev max is USD 0.20) |
| Out-of-bounds value (50 files) | PASS | AG bounds test; `validate.test.ts` "maxFiles 50 is out_of_bounds with min and max"; e2e "out-of-bounds values are refused with text" |
| No re-acknowledgement for a model change (FR-199) | PASS | AG I2 step (no acknowledgement asked after the switch); `validate.test.ts` "[FR-199] a model switch never changes the disc2 seq" |
| Re-acknowledgement safeguard (processor or region change) | PASS (CI-only proof, by design) | Cannot be run on dev (needs a product decision and a release). `packages/shared/src/ai/processor.test.ts` (3 tests, fingerprint of `id|region`; re-run here, green) and the CI invariant against the current `disc2` entry; `imports/disc2.test.ts` "[FR-199] stored seq 1 with a manifest at seq 2 gives 409 { disc2, 2 }; seq 2 passes" (re-run here, green); e2e import-allowance.spec "DISC-2 at seq 2 is an updated notice naming the region and records seq 2" (EN and FR) |
| Only the administrator configures AI (CL-11) | PASS | `admin/ai-config.test.ts` "[FR-190] [FR-197] a support-only caller gets 404" (GET and PUT); e2e backoffice-ai "only an administrator has the page: support does not see the navigation item" |
| Concurrent edits (VERSION_CONFLICT) | PASS | GD "a stale If-Match answers 409 with the current view and writes nothing"; e2e "a conflict from another administrator shows the dialog" |
| Reason required | PASS | `admin/ai-config.test.ts` "[FR-198] [FR-194] a missing reason is refused with 400 and nothing is written"; `validate.test.ts` |
| History of changes (last 20) | PASS | `admin/ai-config.test.ts` "lists the history newest first"; AG (5 saves, history rows 1 to 5 written, T038); e2e backoffice-ai "models, approval and history are shown" |
| Model removed from the deployment (CL-14) | PASS | GD "[CL-14] the active model removed from the deployed list: the deploy default is pinned, the view warns, the stored model stays" |
| Approval is recorded, not typed (CL-10) | PASS | AG configuration-view test; e2e backoffice-ai (approval column, no approve control); `infra/test/config.test.ts` (prod refuses synthetic records, T034) |
| Settings are pinned too (CL-13) | PASS | GD race test (model A and its settings kept, next import uses B); AG I1 keeps pins, I2 new settings |

## US-072 Report a misread value

| Scenario | Status | Evidence |
|---|---|---|
| Report extraction problem (field, description, allow page) | PASS | U72 "Report a problem with the page permission (30 days) and without it ..."; `feedback/import-ref.test.ts`; e2e feedback.spec "the permission box is off by default; the report carries the import reference and allowPage" |
| Support sees page only with permission (until resolve or 30 days) | PASS | U72 "Detail without a page (no permission), page URL with permission, page refused without it, audit entries"; FD "allowed until 30 days after the report (strict), refused after"; `feedback/routes/page.test.ts` |
| Text too long (2,500 > 2,000) | PASS | U72 "2,500 characters are refused (400 too_big, maximum 2,000)"; `FeedbackDialog.test.tsx` "2,500 characters show The limit is 2,000 characters"; e2e feedback.spec |
| Send feedback from any signed-in screen (CL-17) | PASS | U72 feedback create/replay; e2e feedback.spec "the entry is in the signed-in footer and menu ... sent once with an idempotency key"; e2e backoffice-feedback "feedback can be sent from the back office" |
| Page permission off by default (CL-18) | PASS | e2e feedback.spec (box not ticked); `ReportProblemDialog.test.tsx` |
| Report on another user's import (CL-29) | PASS (unit) | `routes/create.test.ts` "another user's import is 404 and nothing is written"; `import-ref.test.ts`. No live two-user run: the cross-account acceptance file ran only its 2 registry tests on dev (105 skipped, no tokens, as in 006/007) |
| Permission ends after 30 days (CL-21) | PASS (injected clock) | FD (strict boundary, refused after, audited) ; `page.test.ts` "resolved or past 30 days: 404 page_permission_ended"; dev asserted the stored `pagePermissionUntil` (U72) |
| Resolving ends the permission and starts the 12 months (CL-22) | PASS | U72 "Resolve: resolved, expiresAt is set (12 months), the page permission ends, audit entry, replay 200" (R-3 live proof of the resolve transaction); FD "after resolve the page is refused at once" |
| Rules editor reads rule errors only (CL-20) | PASS | U72 "The inbox shows rule errors only, other categories and the page are 404"; `list.test.ts`, `get.test.ts`, `resolve.test.ts`; e2e backoffice-feedback "a rules editor sees rule errors only" |
| Admin without the support role (CL-21) | PASS | U72 "Admin reads a report with a permission but has no page (404), and can resolve it"; `page.test.ts` admin 404; e2e "an administrator without the support role ... no View page" |
| Page no longer exists (CL-21) | PASS | FD "a page that no longer exists is page_unavailable and nothing is audited"; `page.test.ts`; e2e refusal-reason text |
| Feedback rate limit (11th in an hour) | PASS (unit and e2e) | `routes/create.test.ts` "[NFR-011] over 10 per hour per account: 429 with Retry-After, nothing written"; e2e feedback.spec "a 429 shows the rate-limit text"; `FeedbackDialog.test.tsx`. Not exercised live on dev (would burn the shared rate budget) |
| Every staff action on feedback is audited (CL-23) | PASS | U72 (feedback.viewed, feedback.page_viewed, feedback.resolved read through the audit API); FD (each URL has one audit entry, lost audit write gives 503); `get.test.ts`, `resolve.test.ts` |

## Re-run scenarios of earlier slices

| Scenario | Status | Evidence |
|---|---|---|
| 002 US-066 every staff action is audited (four new actions) | PASS | AG audit entry `ai_config.updated`; U72 feedback.* entries; `platform/audit.test.ts` (46 actions) |
| 002 US-065 support sees quota usage (CL-28, owner-zone month, config limit) | PASS | `admin/user-metadata.test.ts` "[FR-148] [CL-28] a Europe/Paris user on 2026-11-30T23:30Z reads QUOTA#2026-12" and "the limit comes from the runtime configuration"; GD pacific/Paris month cases |
| 002 US-065 reset of the monthly quota hits the 007 counter month | PASS | `admin/users.test.ts` "[FR-192] [CL-28] quota-reset hits the owner-zone month"; GD "a reset of the owner quota is visible at once"; AG restore step uses the support reset on dev |
| 007 US-044 Limits (configured file/page limits within FR-123) | PASS (unit and depth) | GD "quota, cap and file limits take effect at once"; `routes/create.test.ts`; code-review CR-02 fix (as-built 409 import_pages, spec CL-12 updated) |
| 007 US-044 DISC-2 before first import, naming the region | PASS | `imports/disc2.test.ts`; e2e import-allowance.spec DISC-2 seq 2 (EN and FR) |

Counts: 12 + 12 + 12 + 5 = 41 scenarios; 0 REJECTED, 0 NOT RUN as a scenario. Rows with the CI-only or unit-only proof for part of the value are flagged above (FR-199 processor change, cap USD 15, 30 days/12 months/month boundaries, 11th feedback, foreign-import 404).

## Success criteria and NFR checks

- SC-008-006 (no standing cost, no Bedrock): met on dev (resource types identical before and after, AISPEND unchanged at 7326 micro-USD, Bedrock Invocations 0).
- SC-008-007/008 (a11y, 4-project e2e): recorded in `e2e-full-run.md`; T029 axe specs included in the run.
- NFR-014 (audit), NFR-013 (no credentials, least privilege): `security-review.md` APPROVED, `iam-reconciliation.md` PASS (68/68 simulations dev and prod), R-3 live proof for both the config and the resolve transactions.
- NFR-026 (approval): a recorded fact only; the benchmark run is not part of 008.

## Hand-offs to slice 011 and the owner (follow-ups)

1. **NFR-026 real approval records.** Dev models carry synthetic records only; prod refuses synthetic and Haiku has none. 011 must run the 30-document benchmark and add real `benchmark` records (`docs/quality/011-launch-readiness/`) to the deploy config before any prod model is activatable. Until then prod uses the default model "Not benchmarked yet" (007 CD-1).
2. **CD-1 and CD-2 alarms** (AI spend 80 % and AI failure rate over 10 %, NFR-029): default OFF. Only the free parts exist (`AiSpendThresholdCrossed` log event, back office gauge, Logs Insights widget). Owner decision needed to add the two CloudWatch alarms.
3. **CD-3 prod limits confirmation.** The prod values (quota 20, cap default USD 10, cap maximum USD 20, engineering guard USD 25) are defaults awaiting the owner's explicit confirmation before the first prod deploy.
4. **CD-4 / T039** live Bedrock switch run: not run (owner default). The model switch is proven with the fake extractor only. Not verified against a real Bedrock call.
5. **FU8-03 rate limiter fails open** on DynamoDB errors (feedback create and admin AI config included; security I-2). Review in 011.
6. **FU8-06 shell CLS** (header height changes when the session resolves, about 0.05 locally, larger with CI fonts, pre-existing 001 shell). Separate shell ticket; the 008 CLS test measures after the shell settles.
7. Smaller items: FU8-01 (`AuditWriteFailed` logged for every 503 on those routes), FU8-02 (pin the seeded permission end date in `backoffice-feedback.spec.ts:121`), FU8-04 (api-admin `AISPEND#*` write permission broader than needed), FU8-05 (web counter counts characters the server strips).
8. **Housekeeping.** `CONFIG#ai/CURRENT` remains on dev at version 5 with values equal to the deploy defaults (the suite cannot delete it; optional manual delete). Live dev IAM boundary is v5; run `iam/apply-iam.sh` before the first prod deploy (carried from 007, nothing new for 008).
9. **Deferred by the owner:** 002 and 007 regression suites (end of project); live two-user cross-account run for the 008 routes (needs tokens, same state as 006/007).

## Test-side findings

One test bug, already fixed and verified by the rerun: `staffSignIn` reused a TOTP code in the same 30 s window (`tests/acceptance/governance/helpers.ts`). No product or spec defect found; no routing to backend-developer or frontend-developer.
