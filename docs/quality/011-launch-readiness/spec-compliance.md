# Spec compliance review: 011-launch-readiness (T056)

- **Reviewer**: spec-compliance-reviewer, **final pass (iteration 3)**, 2027-01-02
- **Branch**: `011-dev-verification` at `51a77cb` (main `86545cf` + T044/T054/T058 commits `4adcb00`, `51a77cb`). Uncommitted `docs/architecture/*` edits in the tree belong to T060 and were not reviewed here.
- **Inputs**: spec.md (CL-01 to CL-34 with the 2027-01-01 and 2027-01-02 amendments, LA-01 to LA-12, SC-011-001 to SC-011-011), plan.md (CD-1 to CD-10, D1 to D13, follow-up disposition, OA-1 to OA-17), data-model.md v1.14, contracts/openapi.yaml, checklists/requirements.md, tasks.md, orchestrator-notes.md, `.factory/state.json` follow-ups FU11-01 to FU11-06.
- **Evidence read**: load-test.md, dev-verification.md, restore-drill.md, benchmark-nova-lite.md, benchmark-set.md, e2e-full-run.md, web-perf.md, a11y-audit.md, asvs-l2.md, security-review.md, bundles.md, code-review.md (iteration 2 APPROVED), iam-precheck.md, iam-reconciliation.md; T054 dev acceptance (12/12), smoke 72/72.
- **Code**: read only. Only this report and the 011 section of `docs/quality/traceability-matrix.md` were changed. Nothing was run against AWS.

## Verdict: APPROVED (after the M-4 re-check, 2027-01-02)

0 blockers and 0 majors are open. All checks are green (see "Checks"). Every FR and US is IMPLEMENTED+TESTED, dev acceptance included.

The first version of this pass requested changes for M-4, the owner list being incomplete under SC-011-009, and raised minors m-11 to m-16. The coordinator fixed them in the tree, and I re-read only the places that changed:

| Finding | Verification | Status |
|---|---|---|
| M-4 (a) performance exceptions | plan.md OA-18 (line 347) covers the `/rules` 4,000 ms exception against the 2,500 ms target the owner asked for (FU11-05) and `/app` TBT 167 ms against the 150 ms margin (FU11-01). Stale lines are corrected: plan.md:118, :296, and disposition rows :163-164. spec.md CL-24 now cites OA-18, and the FU9-06 and TBT bullets carry outcome notes | CLOSED |
| M-4 (b) LA-07 S3 restore identity | plan.md OA-19 (line 348), tied to OA-12; tasks.md T043 note "S3 version-restore step blocked by the documents KMS deny, see OA-19" | CLOSED |
| M-4 (c) global summary throttle | plan.md OA-20 (line 349), informational, FU11-03 | CLOSED |
| M-4 propagation | `prod-launch.md:9` says OA-1 to OA-20, and the checklist has lines 211-213; tasks.md:28; CHK-LA-12; `qa-report.md` rows 142-144 | CLOSED |
| m-11 accessibility statement | EN and FR drafts, line 11: "Partially conformant / Partiellement conforme", pending OA-14; the `[[T034]]` placeholders are gone. The owner placeholders remain, as intended | CLOSED |
| m-12 tasks wording | T043 note added; T045 and T054 now say "404 (never 403, amended 2027-01-01)" | CLOSED |
| m-13 FU11-01 text | state.json now gives boot JS ~695 kB raw / 217 kB gzip, says the vendor split was reverted, and gives `/app` TBT 167 ms against the 150 ms margin (OA-18) | CLOSED |
| m-14 autocannon | CL-22 has a dated note (native `fetch`, autocannon not used). Removing the devDependency is left to the orchestrator | CLOSED (dependency removal: orchestrator) |
| m-15 metrics read p95 | Moved into T047 (CD-8) | DEFERRED (logged) |
| m-16 throttling 500 vs 503 | FU11-06, v1.1 | DEFERRED (logged) |

Still deferred: m-10 (T060 as-built), n-1 (orchestrator), CR-7 and CR-8 (FU11-04).

The findings table in §7 below is the record of the first version of this pass. §8 lists owner items OA-18 to OA-20, which are now in plan.md.

## Checks

| Check | Result | Source |
|---|---|---|
| format:check, lint, typecheck, test (coverage), test:tools, i18n:check, synth:all, check-bundles, audit | **pass** | CI `quality` job on PR #68 head (`ba74897`, merged as main `86545cf`, run 53276769637). The Deploy run of main `86545cf` is green too (53280175157) |
| e2e chromium, firefox, webkit, mobile-320 | **pass** | CI PR #66 and PR #68; `e2e-full-run.md` (T046) |
| Lighthouse CI (amended `lighthouserc.json`) | **pass** | CI `lighthouse` job on PR #66 and PR #68 |
| Branch delta after main (tools/load, 2 acceptance suites, docs) | **pass** | This review, locally, with timeouts: `vitest tools/load` 2 files / 30 tests; `tsc --noEmit` on `tests` and on `tools/load/tsconfig.json`: 0 errors; `eslint` on the two acceptance files: 0; `prettier --check` on tools/load, the acceptance files, the 011 specs and the quality docs: clean. The branch changes no infra file, so the CI synth and check-bundles still apply |
| 011 unit suites (spot re-run) | **pass** | `services/api`: src/reports, src/metrics, admin/metrics, rate-limit-modes: 9 files / 197 tests; `tests/contract/openapi-011`: 49; `packages/shared` reports/metrics schemas and catalogue: 13 |
| Dev acceptance T054 | **pass** | `dev-verification.md`: us-059 7/7 (the 429 step passed on its re-run, after a clock-hour window artefact), us-070 5/5; smoke 72/72 |

This review did not re-run the full local `npm test`, `npm run lint` or `cdk synth`, as the coordinator instructed (machine load). The CI run on the merged head is the record.

## 1. Functional requirements and user stories

| Req | Status | Evidence (code → tests) | Remainder |
|---|---|---|---|
| FR-177 | IMPLEMENTED+TESTED | `reports/{data,model,handler}.ts`, `pdf/document.ts` → `model.test.ts`, `document.test.ts`, `data.test.ts`, `handler.test.ts`, `SummaryPage.test.tsx`, `e2e/summary.spec.ts`, dev us-059 (FR-177 order, owner block typed only, 404 cross-account) | none |
| FR-178 | IMPLEMENTED+TESTED | `SummaryRequestSchema` → `reports.test.ts` (`too_small` on `sections`), French PDF on dev, UI disable test | none |
| FR-179 | IMPLEMENTED+TESTED | CL-05 guard, no `IMPORT#` grant → `document.test.ts`, `data.test.ts`, `infra/test/reports.test.ts`, dev us-059 (import in `ready_for_review` absent from the PDF) | none |
| FR-180 | IMPLEMENTED+TESTED | `SummaryResult.tsx`, `share.ts` → `SummaryResult.test.tsx`, e2e stubbed share on 4 projects | real share sheet on a phone: OA-14 |
| FR-206 | IMPLEMENTED+TESTED | `metrics/*`, `admin/metrics.ts`, `MetricsPage` → rules/aggregator/markers/direct tests, `admin/metrics.test.ts`, e2e, contract, dev us-070 (admin reads all aggregates and 8 goals; deltas after a pet create and delete; no personal data; support 404 on config; non-staff 404) | none |
| US-059 | IMPLEMENTED+TESTED | all 5 product scenarios + 11 refinements mapped (iteration 1 §2), dev 7/7 | device share, PAC/veraPDF: OA-14 |
| US-070 | IMPLEMENTED+TESTED | 2 product scenarios + 6 refinements, dev 5/5 | none |

## 2. Contract and data model

- The contract conforms. `openapi-011.test.ts` passes (49). Staff without a role or without MFA get 404, never 403. The month range is the current month plus 12. The summary route returns a binary 200 with `no-store` and nosniff. The web client parses responses with `MetricsResponseSchema`.
- The data model conforms. `METRICS#` keys go through `keys.ts`. The markers use the F-03 conditions. The 4 stream filters are deployed (dev: 1 mapping, 4 filters, settings as in the plan). AP-94 summary reads are strongly consistent, with no GSI and no `IMPORT#`. The `DOCDELETE` reconciler exists. No Scan runs on a request path.
- The G7 counter was fixed in iteration 2 (M-1) and now matches the stored shape.

## 3. Launch activities LA-01 to LA-12

| LA | Status | Evidence | Owner / CD-gated remainder |
|---|---|---|---|
| LA-01 a11y (NFR-022) | IMPLEMENTED+TESTED | 254 axe runs with 0 violations, 42 emails with 0, T035 fixes; T046 full run on 4 projects, with the failures re-run green; CI e2e green on 4 projects | OA-14: screen readers, devices, PAC/veraPDF, 44 px rule. The statement draft is not yet filled (m-11) |
| LA-02 benchmark (NFR-026/027) | EVIDENCE (run done, gate FAIL) | 32 docs, 5 languages; Nova Lite: precision 0.789, recall 0.241, 1 owner-data leak, USD 0.0164 under the 0.50 cap, window closed (SSM back to `fake`, checked in T058). No real record, so **T042 does not apply**. Prod still refuses synthetic records (`config.test.ts:547`) | **OA-9**: choose the next model or launch with prod imports off |
| LA-03 usability (NFR-025) | EVIDENCE | `usability-protocol.md` | OA-3 sessions |
| LA-04 rules worksheet (NFR-028) | EVIDENCE | `docs/rules/2026.1-verification-worksheet.md` (CELEX numbers marked [TO FILL]) | OA-4 |
| LA-05 legal drafts (NFR-033) | EVIDENCE | `docs/legal/drafts/{fr,en}/*.v2.md` with `[[OQ-n]]` placeholders | OA-2; **T051 owner-blocked** |
| LA-06 RoPA + DPIA (NFR-018) | EVIDENCE | `docs/compliance/record-of-processing.md`, `dpia-screening.md` | OA-11 |
| LA-07 restore drill (NFR-007) | **PARTIAL (owner-blocked part)** | DynamoDB: backup, then restore to on-demand in 212 s; 12/12 sample checksums match; table and backup deleted, with proof. S3 noncurrent-version restore: **not done**, because the documents KMS key policy explicitly denies the admin SSO role (a deliberate control; no workaround was attempted, correctly) | **Owner decision** on the identity that restores documents (accept as untested, or run with an allowed identity). It is not in the OA list: M-4. Prod drill: OA-12 |
| LA-08 load test (NFR-008/001) | IMPLEMENTED+TESTED | Reads p95 169 ms, writes p95 238 ms, 0 cold starts in the measured phase. The 41 5xx came from dev provisioned RCU exhaustion in the last 80 s (dev only; prod is on-demand). 10x and 50-import capacity shown by analysis. FU6-11 closed (uploads p95 168 ms) | OA-5 quota (10x is tight on Lambda concurrency). FU11-06 (throttles answer 500 instead of 503) is logged for v1.1 |
| LA-09 ASVS L2 (NFR-009) | EVIDENCE (PASS) | `asvs-l2.md`, `security-review.md`: no open High | OA-10 (ADR-0020 sign-off) |
| LA-10 email go-live (NFR-030) | EVIDENCE | `docs/runbooks/email-go-live.md` | CD-7 OFF → OA-6 |
| LA-11 observability (NFR-029) | IMPLEMENTED+TESTED | 8 flagged alarm constructs, 0 deployed (dev shows 12 alarms, unchanged); Logs Insights widgets list the real event names; the CR-2 pattern is fixed | CD-6 OFF → OA-8 |
| LA-12 prod runbook | EVIDENCE | `docs/runbooks/prod-launch.md` (OA-1 to OA-14 in order); no task deploys prod | OA-13 |

## 4. Folded follow-ups (plan "Follow-up disposition")

| Item | Status | Evidence / note |
|---|---|---|
| FU9-06 `/rules` LCP 2.5 s | **DEVIATES by dated amendment** (CL-24 and SC-011-007, 2027-01-02) | CI main 3,632 ms. The vendor split made TBT worse and was reverted. The 4,000 ms exception stays until the prerender (FU11-05, logged). NFR-002 itself names the dashboard, which passes. The owner set FU9-06 on 2026-12-30, so this relaxation must reach the owner list: M-4 |
| `/app` TBT median ≤ 150 ms | **DEVIATES by amendment** | 167 ms on main (budget 200 ms passes). The margin moved to FU11-01, but the FU11-01 text still describes the reverted vendor split and does not name the TBT margin (m-13) |
| Entry chunk ≤ 450 KB | Withdrawn by amendment | entry 695 KB (−22.6 % against 010) |
| FU9-07 bundles | IMPLEMENTED+TESTED | check-bundles in CI (MiB budgets, documented exceptions; FU11-02 logged); deployed zips 14 to 23 % smaller |
| FU5-02 import cycle | IMPLEMENTED | `reminders/dose-plan.ts` |
| I-3 fail-closed limits | IMPLEMENTED+TESTED | `rate-limit-modes.test.ts`; dev 429 with `Retry-After` |
| R-13 415, 010 I-1, I-4 | IMPLEMENTED+TESTED | T020 tests |
| R-06 breached passwords | EVIDENCE (accepted) | CD-10 OFF |
| 009 I-2, I-4 | EVIDENCE | `security-review.md` §3 |
| M-1 / FU6-04, FU7-10 isolation | EVIDENCE | ADR-0020; OA-10 |
| FU6-08 stuck `deleting` | IMPLEMENTED+TESTED | `account/jobs.test.ts` |
| Open point 8 / FU6-09 TTL | IMPLEMENTED+TESTED | `notifications/write.test.ts` |
| Open point 12, 004 S-8, R-17 RoPA | EVIDENCE | RoPA lists the failure queues, staff names and metric markers |
| FU8-04, R-15, R-17 IAM | EVIDENCE (PASS) | `iam-reconciliation.md`; prod apply OA-1 |
| FU7-07, FU8-06 shell | IMPLEMENTED+TESTED | `shell-layout.spec.ts`, 4 projects green |
| FU5-05 / FU4-01 PWA flake | IMPLEMENTED+TESTED | 4-project run with no PWA failure |
| FU6-11 uploads p95 | **CLOSED** | 168 ms (LA-08) |
| 008 hand-off 1 real NFR-026 records | Owner-gated | Nova Lite failed, so no record; OA-9 |
| Alarms FU7-01, FU7-02, FU5-04, FU6-06, 009 CD-2, 010 CD-3, 008 CD-1/CD-2 | IMPLEMENTED+TESTED behind flags | CD-6 OFF; FU6-10 not built, by decision |
| 008 CD-3, 009 prod items, 010 deploy note | OWNER | OA-1, OA-7, OA-11, OA-13 |
| FU6-05 concurrency quota | OWNER | OA-5 (LA-08 shows it matters at 10x) |
| Deferred dev regressions | CD-gated | **T047 (CD-8), pending at the end of the project**. This includes the two-user cross-account run: 122 skipped, ENV-BLOCKED |
| FU9-02, FU5-09, FU7-06, M3/R-18 | OWNER | OA-17 |
| Low/Info backlog | not in 011 by design | v1.1 |
| CI-PUSH trigger | done as specified | T038 skipped (6 PRs open) |

## 5. NFR checklist (extended here)

NFR-001 (summary warm p95 1.15 s, cold 2.9 s: SC-011-002 met; load budgets met; metrics read p95 not measured, m-15) · NFR-002 (amended budgets pass in CI) · NFR-010 (unit + dev 404; live two-user run: T047) · NFR-011 (20/h fail closed; dev 429; global route throttle 0.25/s burst 2, FU11-03) · NFR-013 (IAM PASS; OA-1) · NFR-014, NFR-020, NFR-021, NFR-023 (IMPLEMENTED+TESTED) · NFR-017 (Bedrock only in the CD-3 window: 73 calls on 2027-01-01 and none since; OA-11) · NFR-022, NFR-024 (4-project e2e; OA-14) · NFR-027 (no real record; the prod-refuses-synthetic test passes) · NFR-031 (SC-011-006 met on dev: 2 Lambdas, 1 mapping, 1 queue, 0 new alarms, 0 SES) · NFR-032 (T050 pending, after T059).

## 6. Tasks

- Open as expected: T056 (this review), T059, T050, T060, T061, T062 (release tail), **T042 (not applicable: no model passed)**, **T047 (CD-8, end of project)**, **T051 (owner-blocked, OA-2)**.
- T043 is ticked, but its S3 part was not done (m-12). T044, T054 and T058 are done and have their evidence.
- No task was silently skipped.

## 7. Findings (final pass)

Format: `[SEV] [REQ] problem → expected → location → owner`.

| ID | Sev | Requirement | Finding and evidence | Expected | Owner |
|---|---|---|---|---|---|
| **M-4** | major | SC-011-009, CL-24 (2nd amendment), LA-07, NFR-011 | The plan.md owner list (OA-1 to OA-17) and `docs/runbooks/prod-launch.md` do not carry three owner decisions produced by the evidence: (a) `/rules` LCP stays at a 4,000 ms exception, although the owner asked for 2,500 ms (FU9-06, 2026-12-30), and the `/app` TBT margin is not met. CL-24 itself says "Owner informed at the end-of-project review (OA list)", but no OA exists for it. (b) The LA-07 S3 document-version restore was blocked by the documents KMS key deny, and the restoring identity is undecided (`restore-drill.md`; only `restore.md:170,190` mentions it). (c) The summary route's global gateway throttle is 0.25/s, burst 2, shared by all users; `dev-verification.md` finding 1 says "Confirm with the owner" (FU11-03) | Add OA-18 (accept the `/rules` exception until FU11-05 and the `/app` TBT 167 ms, or fund the prerender before launch), OA-19 (decide the identity for documents restores, or accept the untested S3 step; tie it to OA-12), and OA-20 (confirm the summary throttle, or raise it in config after OA-5). Add them to the prod-launch runbook checklist. Also correct plan.md line 118 and line 296 ("`/rules` Lighthouse budget restored", "remove the `/rules` exception") and the follow-up disposition rows for FU9-06 and `/app` TBT | technical-writer (plan.md, prod-launch.md); orchestrator to confirm the wording |
| m-11 | minor | LA-01, OQ-20, NFR-033 | `docs/legal/drafts/{en,fr}/accessibility.v2.md:3,11,15` still say "T034 has no final result" and keep `[[T034 ...]]` placeholders, although T034 is done (0 axe violations; manual checks pending) | Fill the statement from `a11y-audit.md`: "partially conformant" until OA-14, with the list of pending manual checks. The owner placeholders stay | technical-writer |
| m-12 | minor | tasks.md | T043 is `[x]`, but its S3 step was not done. T045 and T054 still say "403" for staff on configuration routes (amended to 404; the tests assert 404) | T062: annotate T043 as "DynamoDB part done; S3 part owner-blocked (M-4 b)", and reword T045 and T054 to 404 | test-writer (T062) |
| m-13 | minor | SC-011-007, state file | FU11-01 reads "Boot JS ~600 kB ... after the vendor split". The split was reverted (boot JS is back to the 695 KB entry), and the `/app` TBT ≤ 150 ms margin that SC-011-007 moves to FU11-01 is not named | Reword FU11-01 with the real figures (entry 695 KB; `/app` TBT 167 ms on main, target ≤ 150 ms) | orchestrator (`.factory/state.json`) |
| m-14 | minor | CL-22, dependency hygiene | The root devDependency `autocannon` 9.0.0 (T002) is unused. `tools/load` uses native `fetch` (README:46), and CL-22 still names autocannon | Remove the devDependency (the orchestrator installs and removes packages) and add a dated note to CL-22 | orchestrator; se-architect (CL-22 note) |
| m-15 | minor | NFR-001, plan "Performance Goals", CHK-NFR-001 | There is no dev measurement of `GET /v1/admin/metrics` p95 ≤ 400 ms. The load profile and T058 do not include it | Add ≥ 20 timed metrics reads to the T047 (CD-8) run, or to a later dev check, and record the p95 | integration-tester |
| m-16 | minor | NFR-011 / error model | DynamoDB throttling answers 500 instead of 503 with `Retry-After` (LA-08). It is already logged as FU11-06 (v1.1), and is listed here only for traceability | none in 011 | backend-developer (v1.1) |

Still open from earlier rounds, deferred: m-10 (pdf module split, T060 as-built), n-1 (004 screenshots in `da7c4f5`; orchestrator), CR-7 and CR-8 (FU11-04).

## 8. Items recorded as owner-side or CD-gated (not failures)

| Item | Kind | What remains |
|---|---|---|
| OA-1 | owner (SSO) | `apply-iam.sh --envs prod`, maintainer roles, Access Analyzer / simulate for 007 to 011 |
| OA-2 → T051 | owner-blocked | publisher identity and contact (OQ-3, OQ-5), legal review and sign-off; then promote the drafts |
| OA-3 | owner | 5 moderated usability sessions (NFR-025) |
| OA-4 | owner | EUR-Lex verification of rules 2026.1 (A-05), then the first prod publication by an MFA rules editor |
| OA-5 | owner (free) | Lambda concurrency quota increase (FU6-05; LA-08 shows 10x is tight) |
| OA-6 / CD-7 OFF | CD decision, end of project | domain, SES production access, DNS, email enablement (NFR-030) |
| OA-7 | owner | confirm prod AI limits; Bedrock invocation logging off |
| OA-8 / CD-6 OFF | CD decision, end of project | flip the approved alarm flags (recommended: AI failure rate, AI spend 80 %, SES reputation with CD-7) |
| OA-9 (CD-3 done) | owner | Nova Lite failed NFR-026; choose Nova 2 Lite or Haiku 4.5 runs, or launch with prod imports off. **T042 not applicable** |
| OA-10 | owner | ADR-0020 risk acceptance (doc-processor option B) |
| OA-11 | owner | sign the RoPA and DPIA screening; confirm the AWS DPA incl. Bedrock |
| OA-12 | owner (optional) | prod restore drill |
| OA-13 | owner | first prod deployment per `prod-launch.md` (the orchestrator never deploys prod) |
| OA-14 | owner | manual tests: share sheet on a phone, PAC/veraPDF, screen readers, devices, 44 px rule, and the 001 to 010 manual items |
| OA-15 / CD-8 → **T047** | CD-gated, end of project | dev regression run incl. the two-user cross-account run (122 skipped, ENV-BLOCKED) |
| OA-16 | done | CD-4 and CD-5 approved and run (T043, T044) |
| OA-17 | owner | product decisions FU9-02, FU5-09, FU7-06, M3/R-18, "Truffe" trademark (A-17) |
| CD-9 OFF, CD-10 OFF | decided | no backup changes; residual R-06 accepted |
| OA-18 to OA-20 (added for M-4) | owner | `/rules` LCP exception and `/app` TBT margin (FU11-05, FU11-01); identity for documents restores (LA-07 S3 step); global summary throttle (FU11-03) |

## 9. Coverage

| Scope | Items | IMPLEMENTED+TESTED | EVIDENCE | PARTIAL / DEVIATES (amended) | Owner / CD-gated only |
|---|---|---|---|---|---|
| FR | 5 | 5 | 0 | 0 | device share (OA-14) |
| US | 2 | 2 | 0 | 0 | 0 |
| LA | 12 | 3 (LA-01, LA-08, LA-11) | 8 (LA-02 to LA-06, LA-09, LA-10, LA-12) | 1 (LA-07, S3 step owner-blocked) | all owner remainders in §8 |
| Folded follow-ups | 24 rows | 12 | 7 | 2 (FU9-06, `/app` TBT: dated amendments + FU11-05 / FU11-01) | 3 (008 hand-off 1 → OA-9, deferred regressions → T047, FU6-05 → OA-5) |

**COVERAGE: 7/7 FR+US IMPLEMENTED+TESTED (dev acceptance included).** 12 of 12 LA have their build artefacts and their AWS runs where approved. 0 MISSING.

By owner:
- **technical-writer**: M-4, m-11
- **test-writer**: m-12
- **orchestrator**: m-13, m-14 (and it confirms the M-4 wording)
- **se-architect**: m-14 (CL-22 note)
- **integration-tester**: m-15
- **backend-developer**: m-16 (FU11-06, v1.1)
- **frontend-developer**: none new (FU11-01, FU11-05 v1.1)
- **aws-infrastructure-engineer**: none new (FU11-03 v1.1)
- **aws-iam-security-engineer**: none

---

# History (earlier iterations, unchanged)

## Iteration 1 (2027-01-01)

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

## Iteration 2 (2027-01-01, commits 2837298, 4ed6321, da7c4f5)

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
