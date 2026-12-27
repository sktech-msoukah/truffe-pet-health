# 007 spec-compliance review (T038, iteration 1)

- **Branch / HEAD**: `007-ai-import-review` @ `3da1d39` (base `origin/main`), clean worktree.
- **Reviewer**: spec-compliance-reviewer, 2026-12-27.
- **Inputs**: `specs/007-ai-import-review/{spec,plan,data-model,tasks}.md`, `contracts/openapi.yaml` (R-24 amendments applied), `checklists/requirements.md`, `docs/quality/007-ai-import-review/{orchestrator-notes,iam-precheck,iam-reconciliation,e2e-full-run}.md`, and the slice's code and tests.
- **Settled rulings**: R-01 to R-25 and FU7-01 to FU7-08 in `orchestrator-notes.md` are decisions. They are not raised as defects here. R-14's open point (proposal titles in English, "check in T037") is **not** settled, so it is raised as SC-007-03.

## Verdict

**CHANGES_REQUESTED**: 0 blockers, 4 majors, 3 minors.

The slice is complete and well tested. Every FR in scope has code and passing unit, depth, contract or e2e tests that carry its ID. The contract, the data model, IAM and the 008 hand-offs conform. Four items stop approval:

1. **SC-007-01**: the gated suite `tests/acceptance/imports/bedrock.acceptance.test.ts` is a T036 deliverable (T036 is ticked `[X]`), but the file does not exist. T043 cannot run without it.
2. **SC-007-02**: suppose the pet a group is assigned to is archived or deleted after submit. Confirm moves the import to `confirming` first and only then fails with 409 or 404. The import is then stuck: PATCH and DELETE are both refused while it is `confirming`. The spec says confirm answers 409 and the user reassigns the group.
3. **SC-007-03**: the server writes reminder-proposal titles in English ("Rabies booster", "… treatment"), and the web app shows them as they are. French users get English titles in their calendar (NFR-023).
4. **SC-007-04**: no server test asserts the US-046 refinement "Originals and the storage quota" (409 `storage_quota` at confirm, nothing saved).

None of these needs a contract or data-model change. SC-007-02 and SC-007-03 are small backend fixes. SC-007-01 and SC-007-04 are tests only. Once they are fixed and the targeted tests are green, iteration 2 can approve without a new full code review.

## Checks run (targeted only, per the brief)

| Check | Result |
|---|---|
| `vitest` services/api `src/imports`, `src/doc-processor/imports`, `src/doc-processor/import-originals` | 55 files, **770 passed** |
| `vitest` services/api `account/export-worker`, `account/purge-worker`, `reminders/dashboard`, `account/acceptances` | 4 files, **96 passed** |
| `vitest` packages/shared `src/imports`, `src/api/imports`, `src/legal` | 10 files, **144 passed** |
| `vitest` apps/web `src/features/imports`, `src/dashboard` | 21 files, **146 passed** |
| `vitest` tests `contract/openapi-007`, `contract/cross-account*` | 2 files, **120 passed** |
| `vitest` infra `test/imports.test.ts` | 1 file, **91 passed** |
| `npm run test:tools` (benchmark harness) and `tests/guards/no-bedrock-in-tests` | 13 passed, 3 passed |
| `npm run lint`, `npm run typecheck`, full `npm test`, `cdk synth` | **Not re-run here** (the brief allows targeted runs only). The orchestrator reports them green: lint, typecheck, shared 872, api 3509, web 1040, contract 667, infra 1040, synth OK. |
| Playwright | Not run. `e2e-full-run.md`: 4 projects, every 007 spec green after the spec fixes, no open product bug. |
| Dev acceptance (`RUN_ACCEPTANCE`) | 9 suite files written (42 tests). They run in T042 after deploy (R-25). Expected pending. |

## Hand-off and gating rulings (asked by the brief)

| Topic | Ruling | Evidence |
|---|---|---|
| **FR-047 / US-018 split** | **Conformant.** The pending-import half is built: `GET /v1/dashboard` has optional `pendingImports` (max 5) and `pendingImportsTotal`, and the card shows "Review now", the deletion date and "See all". The trip half (FR-046) stays in 010, as the feature map and spec say. | `services/api/src/reminders/dashboard.ts`, `dashboard.test.ts:447,454`; `apps/web/src/dashboard/DashboardPage.test.tsx:110,295,321`; contract `openapi-007.test.ts:1041`; e2e `import-reminders.spec.ts:216,248,260,274`; acceptance `us-018-pending.acceptance.test.ts` (T042) |
| **FR-148 / FR-149 / FR-150 → 008** | **Correctly deferred, not silently missing.** 007 delivers what 008 needs. (1) The monthly counter `QUOTA#<month>.importsCounted`: reserved at submit, released on failure in the same transaction, committed at ready (`quota.ts`, `repository.test.ts:314,734,757,864`, `scenarios/failures.test.ts` SC-007-007). (2) `PAGE#.usage` and `AISPEND#<month>` (`ai/spend.ts`, `spend.test.ts`). (3) `origin.type = 'ai-import'` with `confirmedAt` and `confirmedBy` (`confirm/origin.ts`, contract `:1001`). A reached quota answers a plain 409 `LIMIT_REACHED monthly_imports { max }` (`submit.ts:79`, `create.ts:200`, `submit.test.ts:147`). The remaining-quota UI, the reset date, the global cap pause and the "Imported with AI" label are absent, as intended. The engineering spend guard (CL-31) is not FR-149. Feature-map row 8 owns them. | as listed |
| **FR-196 to FR-199 → 008** | **Correctly deferred.** Each import pins `processor`, `modelId` and `configVersion` at submit (`submit.ts:69`, `submit.test.ts:78,170`). Allowed models, the IAM narrowing and `AI_ALLOWED_MODELS` all come from one deploy-config block (`infra/test/imports.test.ts:272,353,700-740`). The DISC-2 gate compares the stored seq with `currentVersion('disc2')` and refuses an older seq (`disc2.ts:14-28`, `disc2.test.ts:46`), so the FR-199 re-acknowledgement only needs a new manifest seq in 008. No admin model-selection code exists. | as listed |
| **Email step (OQ-1, SES off)** | **ENVIRONMENT-BLOCKED, as the spec allows, and unit-tested.** Without a sender, the worker logs `ImportEmailSkipped { reason: 'no_sender' }` before any account lookup. `opted_out` and `no_address` are covered too. The worker has no SES grant. | `worker/notify.ts:117-126`, `notify.test.ts:64,118`; `infra/test/imports.test.ts:602` |
| **Owner-gated Bedrock step (T043)** | **Expected pending, not a defect.** The extractor-mode window, the spend guard, the IAM narrowing and the contract tests on synthetic recordings (R-18) are in place. T043 still needs the gated suite file: see **SC-007-01**. | `ai/mode.test.ts`, `ai/contract/bedrock-contract.test.ts`, `infra/test/imports.test.ts:353-409` |

## Traceability matrix (007)

Status legend: `IMPLEMENTED+TESTED` means code plus a passing automated test that carries the ID or the behaviour. `acc. T042` means the dev acceptance test is written and runs after deploy. `T043` means the real-model step is owner-gated.

### Functional requirements

| Req ID | Description | Code location | Test(s) | Status |
|---|---|---|---|---|
| FR-047 | Dashboard pending imports, "Review now", deletion date | `imports/queries.ts`, `reminders/dashboard.ts`, `apps/web/src/dashboard/DashboardPage.tsx` | `dashboard.test.ts:447,454`, `DashboardPage.test.tsx:295,321`, contract `:1041`, e2e `import-reminders.spec.ts:216-274`; acc. `us-018-pending` | IMPLEMENTED+TESTED (acc. T042) |
| FR-123 | Start points, target or new pet, 1-10 files, camera/picker, ≤ 30 pages | `shared/imports/{limits,pdf-count}.ts`, `routes/create.ts`, `ImportWizard.tsx`, worker `too_many_pages` | `limits.test.ts`, `pdf-count.test.ts`, `create.test.ts:156,200`, `ImportWizard.test.tsx:94-169`, `failures.test.ts:91`, e2e `import-wizard.spec.ts:188,243,675-725`; acc. `us-044` | IMPLEMENTED+TESTED |
| FR-124 | DISC-2 before the first import, acknowledgement and version recorded | `legal/manifest.ts`, `account/acceptances.ts`, `imports/disc2.ts`, `Disc2Dialog.tsx` | `disc2.test.ts`, `Disc2Dialog.test.tsx`, `ImportWizard.test.tsx:212,230`, contract `:966,1072,1353`, e2e `import-wizard.spec.ts:149` | IMPLEMENTED+TESTED |
| FR-125 | Vault documents as sources, never deleted | `routes/create.ts`, `worker/extract.ts`, `VaultSourcePicker.tsx`, `doc-processor/import-originals.ts` | `scenarios/pipeline.test.ts:82`, `scenarios/confirm.test.ts:211`, `import-originals.test.ts:210,234`, `VaultSourcePicker.test.tsx:41`, e2e `import-wizard.spec.ts:332` | IMPLEMENTED+TESTED |
| FR-126 | Background processing, per-import/per-file statuses, in-app + email notification | `doc-processor/imports.ts`, `trigger.ts`, `worker/*`, `status.ts`, `ImportStatus.tsx` | `doc-processor/imports.test.ts`, `scenarios/pipeline.test.ts` (claim, lease, continuation), `notify.test.ts`, `ImportStatus.test.tsx`, e2e `import-wizard.spec.ts:416,475,516` | IMPLEMENTED+TESTED (email **ENV-BLOCKED**, unit-tested) |
| FR-127 | Document type and passport section | `shared/imports/extraction.ts`, `aggregate/*`, catalogue `imports` | `extraction.test.ts`, `aggregate/index.test.ts`, fixtures; acc. `us-045` | IMPLEMENTED+TESTED (fake); real model **T043** |
| FR-128 | Extraction of identification, passport, vaccinations, antiparasitics, prescriptions, exams | `extraction.ts`, `mapping.ts`, `ai/bedrock.ts`, `aggregate/build.ts` | `extraction.test.ts`, `mapping.test.ts`, `bedrock.test.ts`, `bedrock-contract.test.ts`, `aggregate/index.test.ts` | IMPLEMENTED+TESTED (fake/recordings); real model **T043** |
| FR-129 | Owner and third-party data never extracted or stored | schema without owner fields, `aggregate/scrub.ts`, `ai/prompt.ts` | `scrub.test.ts:9`, `aggregate/index.test.ts:27,153`, `scenarios/privacy.test.ts:35,45,77`, `log-hygiene*.test.ts` | IMPLEMENTED+TESTED (SC-007-005; real model **T043**) |
| FR-130 | Confidence, source file/page, box when available | `aggregate/validate.ts`, `PageHighlight.tsx`, `FieldRow.tsx` | `PageHighlight.test.tsx`, `ReviewScreen.test.tsx:109`, contract `:371` | IMPLEMENTED+TESTED |
| FR-131 | Empty + flagged, no inference | `aggregate/normalise.ts`, `bedrock.ts` caps | `normalise.test.ts:37,55`, `aggregate/index.test.ts:32`, `bedrock.test.ts:153` | IMPLEMENTED+TESTED |
| FR-132 | Grouping per pet, assignment | `aggregate/group.ts`, `routes/patch.ts`, `GroupAssignment.tsx` | `group.test.ts:33`, `aggregate/index.test.ts:8`, `get.test.ts:94`, `patch.test.ts:97`, `ReviewScreen.test.tsx:231,244` | IMPLEMENTED+TESTED |
| FR-133 | 3 retries then failed, retry / manual entry, not counted | `ai/retry.ts`, `routes/retry.ts`, `status.ts`, `quota.ts` | `retry.test.ts`, `failures.test.ts:161-258`, `get.test.ts:86`, `retry.test.ts:103`, `ImportStatus.test.tsx:50,84`, e2e `import-wizard.spec.ts:531,617` | IMPLEMENTED+TESTED |
| FR-134 | Originals kept/linked or deleted, 30-day expiry, deletion date | `confirm/index.ts:148-163`, `doc-processor/import-originals.ts`, repository TTLs, `imports/` lifecycle | `import-originals.test.ts:161-336`, `scenarios/confirm.test.ts:165-296`, `repository.test.ts:114,163`, `get.test.ts:79`, `infra/test/constructs/buckets.test.ts:165` | IMPLEMENTED+TESTED; the CL-27 server refusal has no test (**SC-007-04**) |
| FR-135 | DMY dates, ambiguous → low | `shared/imports/dates.ts` | `dates.test.ts` | IMPLEMENTED+TESTED |
| FR-136 | Side by side / stacked toggle, highlight, zoom, grouped, editable | `ReviewScreen.tsx`, `ProposalCard.tsx`, `routes/pages.ts` | `ReviewScreen.test.tsx:57-172`, `pages.test.ts`, e2e `import-review.spec.ts:69,104,570,643` | IMPLEMENTED+TESTED |
| FR-137 | Nothing saved before confirm, "Not saved, to review" | confirm-only writers | `scenarios/privacy.test.ts:90,109` (SC-007-006), `ReviewScreen.test.tsx:57`, e2e `import-review.spec.ts:124` | IMPLEMENTED+TESTED |
| FR-138 | Accept / edit / reject, flagged fields acknowledged | `shared/imports/flags.ts`, `routes/proposal.ts` | `flags.test.ts`, `proposal.test.ts`, `ReviewScreen.test.tsx:79`, e2e `import-review.spec.ts:142,170` | IMPLEMENTED+TESTED |
| FR-139 | "Accept all remaining" only without open flags | `routes/accept-remaining.ts` | `accept-remaining.test.ts:58,70`, `ReviewScreen.test.tsx:268,286`, e2e `:279` | IMPLEMENTED+TESTED |
| FR-140 | Same validation as manual entry | `proposal-body.ts`, `review-model.ts` | `proposal-body.test.ts`, `accept-remaining.test.ts:81`, `confirm.test.ts:303,313`, e2e `:197` | IMPLEMENTED+TESTED |
| FR-141 | Duplicate flagged, skip default, add / merge | `aggregate/duplicates.ts`, `confirm/merge.ts` | `duplicates.test.ts`, `merge.test.ts`, `patch.test.ts:106,119`, `scenarios/confirm.test.ts:296,311`, e2e `:368` | IMPLEMENTED+TESTED |
| FR-142 | Pet matching, blocking mismatch, new pet only at confirm | `aggregate/pet-match.ts`, `routes/patch.ts`, `confirm/pets.ts` | `pet-match.test.ts:43`, `patch.test.ts:140,173`, `confirm.test.ts:154,331,338`, `pets.test.ts:89`, `scenarios/confirm.test.ts:330`, e2e `:392,438`, `import-wizard.spec.ts:363` | IMPLEMENTED+TESTED; an archived target pet at confirm DEVIATES (**SC-007-02**) |
| FR-143 | DISC-3 next to DISC-1; origin, user, time, edited fields | `confirm/origin.ts`, `ConfirmFooter.tsx`, `records/create.ts` | `origin.test.ts`, `confirm.test.ts:277`, `ConfirmFooter.test.tsx`, `ReviewScreen.test.tsx:306`, contract `:571,1001`, e2e `:226` | IMPLEMENTED+TESTED |
| FR-144 | Autosave, resume on another device, conflicts | `routes/proposal.ts`, `routes/patch.ts`, `hooks.ts` autosave | `repository.test.ts:940`, `patch.test.ts:187-204`, `ReviewScreen.test.tsx:210`, `hooks.test.ts`, e2e `:301,326` | IMPLEMENTED+TESTED |
| FR-145 | Discard with confirmation, vault kept | `routes/discard.ts`, worker stop check | `discard.test.ts`, `failures.test.ts:287,315`, `worker/handler.test.ts:310`, `ImportStatus.test.tsx:115,136`, e2e `import-wizard.spec.ts:588` | IMPLEMENTED+TESTED |
| FR-146 | Reminder proposals from confirmed data only; accept / edit / decline | `reminder-proposals.ts`, `routes/reminder-proposals.ts`, `ReminderProposals.tsx` | `reminder-proposals.test.ts:109-243`, `routes/reminder-proposals.test.ts:154-355`, `ReminderProposals.test.tsx`, e2e `import-reminders.spec.ts:44-154` | IMPLEMENTED+TESTED; titles not localised (**SC-007-03**, NFR-023) |
| FR-147 | Equivalent reminder within 7 days → update | `reminder-proposals.ts` (`findPendingOccurrences`), 004 series edit | `routes/reminder-proposals.test.ts:382-430`, `ReminderProposals.test.tsx:112`, e2e `:118` | IMPLEMENTED+TESTED |
| FR-214 | Same proposal confirmed more than once → one record | `importRecordKey`, `confirm/index.ts` claim/resume | `scenarios/confirm.test.ts:67,101,182,330`, `confirm.test.ts:219,227,267`, `routes/reminder-proposals.test.ts:212,222` | IMPLEMENTED+TESTED |

### User stories, refinements and re-runs

| Req ID | Scenarios | Status |
|---|---|---|
| US-044 | First import notice, upload several files (email ENV-BLOCKED), limits, from the vault, unauthorised status; refinements: start points, new pet, acknowledged once, infected (`doc-processor/imports.test.ts:157`), password PDF (`:172`), per-file status, uploads never finished (`get.test.ts:79`, `buckets.test.ts:165`) | IMPLEMENTED+TESTED (unit/depth/e2e); acc. T042 |
| US-045 | Sections, owner ignored, confidence and source, illegible, no inferred validity, two pets, ambiguous date; refinements: unreadable, unambiguous date, impossible date, injection (`aggregate/index.test.ts:153`), other persons | IMPLEMENTED+TESTED (fake); acc. T042; real model T043, **gated suite missing (SC-007-01)** |
| US-046 | Retry then failure, originals kept or not, expiry; refinements: partial, retry failed pages, stuck 20 min, storage quota, vault never deleted | IMPLEMENTED+TESTED, except "Originals and the storage quota" server side (**SC-007-04**) |
| US-047 | Side by side, nothing saved, low-confidence acknowledgement, edit/reject, validation, DISC-3, resume, discard, double confirm; refinements: keyboard, every proposal decided, two devices, interrupted, discard while processing | IMPLEMENTED+TESTED |
| US-048 | Duplicate, chip mismatch, new pet; refinements: add anyway, confirm correction, unknown chip | IMPLEMENTED+TESTED; archived-pet edge case (**SC-007-02**) |
| US-049 | Booster, no data, past validity, declined, existing updated; refinements: edit, doses, written interval | IMPLEMENTED+TESTED; titles (**SC-007-03**) |
| RR US-018 (FR-047) | Pending-import half; trip half → 010 | IMPLEMENTED+TESTED |
| RR US-058 (FR-176) | Match from import, unknown clinic created only when ticked | IMPLEMENTED+TESTED (`vet-match.test.ts:15-45`, `confirm/contacts.test.ts:28,33`, `confirm.test.ts:186`, e2e `import-review.spec.ts:494`, acc. `us-058-match`) |
| RR US-011 (FR-024) | Purge removes import partitions and `uploads/`, `imports/` objects | IMPLEMENTED+TESTED (`purge-worker.test.ts:367,439,767-818`, `infra/test/imports.test.ts:614`) |
| RR US-010 (FR-020) | Export holds import metadata only | IMPLEMENTED+TESTED (`export-worker.test.ts` 007 block, lines ~1020-1061) |

### NFRs and success criteria

| ID | Evidence | Status |
|---|---|---|
| NFR-001 / SC-007-003 | 7 s confirm budget and 202 (`confirm.test.ts:209`); timings in T042 | PENDING (T042) |
| NFR-003 / SC-007-002 | continuation chain (`pipeline.test.ts:302,332`); timings in T042/T043 | PENDING (T042, T043) |
| NFR-008 | one worker per import, no reserved concurrency (`infra/test/imports.test.ts:112,249,572`), async configs | IMPLEMENTED+TESTED (throttles observed in T042) |
| NFR-009 | CMK via S3, TLS, file sniffing on the imports branch | IMPLEMENTED+TESTED (T039 review pending) |
| NFR-010 / SC-007-004 | cross-account registry, 14 routes (`openapi-007.test.ts:1267-1370`) | IMPLEMENTED+TESTED (dev run T042) |
| NFR-011 | scopes and route throttle (`infra/test/imports.test.ts:133`, contract `:896,1240`) | IMPLEMENTED+TESTED |
| NFR-012 | scan before preparation and AI (`doc-processor/imports.test.ts:157-182`, `buckets-scan-gate.test.ts`) | IMPLEMENTED+TESTED |
| NFR-013 | no AI credential, least privilege, `iam-reconciliation.md`: no JSON change, `apply-iam.sh` optional | IMPLEMENTED (verified) |
| NFR-014 | `log-hygiene.test.ts`, `log-hygiene-pipeline.test.ts` | IMPLEMENTED+TESTED |
| NFR-016 | fixed prompt, forced tool, caps, injection fixture | IMPLEMENTED+TESTED (real model T043) |
| NFR-017 / SC-007-009 | `eu.` profiles only, deny non-EU and direct (`infra/test/imports.test.ts:353-409`; iam-reconciliation §3) | IMPLEMENTED+TESTED |
| NFR-019 / NFR-020 | export, purge, TTLs, lifecycle | IMPLEMENTED+TESTED |
| NFR-021 / SC-007-005 | `scenarios/privacy.test.ts`, WebP without metadata (`doc-processor/imports.test.ts:123`) | IMPLEMENTED+TESTED |
| NFR-022 / NFR-024 | keyboard and axe (`ReviewScreen.test.tsx:172`, e2e `:570,643,665`), 320 px (mobile-320 project), T030 visual pass | IMPLEMENTED+TESTED |
| NFR-023 | catalogues FR/EN complete (i18n check); **server-generated English titles** | DEVIATES (**SC-007-03**) |
| NFR-026 | harness and gate (`tools/ai-benchmark/*.test.ts`, 13); the run is 011 | IMPLEMENTED+TESTED (harness) |
| NFR-027 | pinning, config hash, allow-list (`infra/test/imports.test.ts:700-740`, `submit.test.ts:170`) | IMPLEMENTED+TESTED |
| NFR-029 | correlation ids, `ImportFinished` / `ImportPageExtracted` events, Logs Insights widget (`infra/test/imports.test.ts:674`); alarms FU7-01/02 by cost rule | IMPLEMENTED; event names untested (**SC-007-06**) |
| NFR-031 / SC-007-008 | no standing cost resource (`infra/test/imports.test.ts:572`), spend guard (`spend.test.ts`); live check T042 | IMPLEMENTED+TESTED (live T042) |
| NFR-032 | contract test complete; acceptance written; matrix rows are T045 | PARTIAL (T042 run, T045 matrix: expected pending) |
| NFR-034 / SC-007-006 | deterministic ids, conditional transitions, If-Match (`scenarios/confirm.test.ts`, `pipeline.test.ts:124-189`) | IMPLEMENTED+TESTED |
| NFR-035 | staging deleted at preparation, `imports/` 30 d, originals to vault tiering | IMPLEMENTED+TESTED |
| SC-007-001 | unit/depth/e2e green; dev acceptance written | PENDING (T042) |
| SC-007-007 | `failures.test.ts` over every failure path, 128, 141 | IMPLEMENTED+TESTED |

**Coverage**:
- FRs: 27/27 have code and passing tests. 25 are clean IMPLEMENTED+TESTED. FR-142 has an edge case that DEVIATES (SC-007-02), FR-146 DEVIATES on the language of the titles (SC-007-03), and FR-134 has one untested refinement (SC-007-04). None is MISSING.
- User stories and re-runs: 6/6 USs and 4/4 re-runs are covered at unit, depth and e2e level, and acceptance is written.
- NFRs: 25 rows. 19 are IMPLEMENTED or IMPLEMENTED+TESTED and need no follow-up. NFR-001 and NFR-003 are PENDING on dev runs, NFR-032 is PARTIAL (expected), NFR-023 DEVIATES, and NFR-029 has a minor gap.

## Contract conformance

**Conformant.** `tests/contract/openapi-007.test.ts` passes. It checks:
- Every component schema is mirrored both ways, and the comparator can detect drift.
- The 14 operations match the router (`handler.ts`) and the CDK route table (`infra/lib/constructs/imports.ts:64-79`). Every route is authenticated, with no security override.
- 404 is documented on every foreign-id route. If-Match and Idempotency-Key are required, and the success statuses are right (discard 204, confirm 200/202 with Retry-After).
- The issue codes, reasons, limits and rate scopes match. Each of R-24 C01 to C07 has its own assertion.
- The additive 005 changes (Origin, DashboardResponse) and the `disc2` acceptance body are covered.

The web client parses every response with the shared schemas (`apps/web/src/features/imports/api.ts:11-36`). The 007 contract is the first one to list `idempotency_key_reused`. The 006 contract gap is FU7-08, a doc-only follow-up.

## Data model conformance

**Conformant.**
- The keys match data-model.md: `IMPORT#<id>` with `FILE#`, `META`, `PAGE#<fileId>#<page3>`, `PROP#<group>#<type>#<id>` and `RPROP#<id>`; GSI1 `USER#<sub>` / `IMPORT#<createdAt>#<id>`; `QUOTA#<month>` and `AISPEND#<month>` (`packages/shared/src/model/keys.ts:652-704,763,850-868,982`).
- The registry, export and purge entries are in place (`keys.ts:1322-1340`).
- No source file in `services/api/src` uses a DynamoDB `Scan`. CDK tests assert that neither role has `Scan` (`infra/test/imports.test.ts:178,307`).
- The R-14 `interval { unit, every }` shape and the R-16 META group shape are accepted rulings.

## Tasks

- T001 to T036 are `[X]`. Their artifacts exist (fixtures, recordings for 3 models, smoke test, check-bundles markers, `/app/imports` in `lighthouserc.json`, `tools/imports/*.sh`, benchmark harness, `ImportComingSoon` deleted) with one exception: **T036's gated suite `bedrock.acceptance.test.ts` is missing** (SC-007-01).
- T037 to T047 are open, as expected: T037 and T039 are parallel reviews, and T040 to T047 come after the merge.

## Standards

- Every 007 route uses the JWT authorizer (`infra/test/imports.test.ts:118`, contract `:1154`). Ownership is checked in the handlers: META is read strongly consistent, and another owner, a missing import or an expired import all answer 404 (`repository.test.ts:163`, every route test).
- No secrets: the only `AKIA…` strings are the fake test keys in `check-bundles.mjs:178` and `scenarios/world.ts:296`.
- IAM: the T006 operator policy change and the README changelog are in place. The reconciliation says no app-role JSON change is needed and `apply-iam.sh` is optional (R-06).
- CI: still OIDC only (no access-key input in the workflows). The `test:tools` step was added (R-19).

## Findings

### SC-007-01 [SEV: major] [US-045] [NFR-016] [T036]: the gated real-Bedrock suite is missing

- **What**: T036 is `[X]`, but its deliverable `tests/acceptance/imports/bedrock.acceptance.test.ts` does not exist. spec.md US-045 "Independent Test" names it, and T043 runs only this file. The guard `tests/guards/no-bedrock-in-tests.test.ts:26-27` allow-lists it, and `us-045.acceptance.test.ts:31` and `helpers.ts:195` refer to it. Without it, the owner-gated step cannot run even once the window is open.
- **Expected**: the file exists and skips unless `RUN_BEDROCK=1` **and** the dev window is open (read-only SSM check, the same helper as `helpers.ts:155`). It allows ≤ 3 imports and ≤ 12 pages per model, re-runs the US-045 scenarios on the committed fixtures, and asserts 0 owner strings (`tests/fixtures/imports/owner-strings.ts`) and the injection outcome. It records responses into `services/api/src/imports/ai/contract/recordings/<model>/` with placeholders, and records tokens and cost from `PAGE#.usage`. It never opens the window itself. It must stay excluded from CI (no workflow sets `RUN_BEDROCK`, R-23).
- **Fix**: write the file now. It is inert in CI and on default dev runs. Then the guard's allow-list matches a real file.
- **Owner**: test-writer.

### SC-007-02 [SEV: major] [FR-142] [CL-15] [CL-33] [spec Edge Cases]: an archived or deleted target pet traps the import in `confirming`

- **What**: the spec says "a target pet archived after submit: the group must be reassigned before confirm (confirm answers 409 with the same reason)". CL-33 adds "a deleted target pet makes confirm answer 409 and the user reassigns". In the code:
  - `preflight` (`services/api/src/imports/confirm/index.ts:104-163`) checks decisions, groups, validation, pet capacity and storage, but not that each assigned pet is still owned and `active`.
  - `buildValidationEnv` (`services/api/src/imports/review-model.ts:130-136`) catches any `loadOwnedPet` error and carries on.
  - `startConfirm` (`confirm/index.ts:380`) then writes `confirming`. The first record unit fails in `commitRecord` with 409 `pet_not_active` (`records/create.ts:142-146`), or with 404 when the pet is `deleting` or gone (`platform/ownership.ts:42-44`).
  - From then on, every confirm re-post fails again, `PATCH` answers 409 `import_confirming` (`routes/patch.ts:47`), and `DELETE` is refused for `confirming` (`routes/discard.ts:45`). The user can neither reassign nor discard. Records of units processed before the failing one may already be saved.
  - Found by code reading. No test covers it: `confirm/pets.test.ts:89` covers only the active-pets limit.
- **Expected**: before `startConfirm`, for every group with accepted proposals and an existing-pet assignment (target, `assign_other` or `confirm_correction`), call `loadOwnedPet(sub, petId, { consistent: true, requireActive: true })`. An archived pet answers 409 `RESOURCE_READ_ONLY { reason: 'pet_not_active' }`, and a pet that is gone or `deleting` answers 404 on the group (or 409, per the spec wording), with nothing written and the status unchanged. Then `PATCH /v1/imports/{id}` can reassign the group. Optionally, a resume on `confirming` that hits `pet_not_active` could fall back to the stored pre-confirm status, but the preflight check alone closes the common path.
- **Fix**: add the check in `preflight`. Add route tests in `routes/confirm.test.ts`: the target is archived after submit → 409, META still `ready_for_review`, no record; reassign then confirm → 200. Add the same for a deleted pet.
- **Owner**: backend-developer (code), test-writer (tests).

### SC-007-03 [SEV: major] [NFR-023] [FR-146] [CL-28]: reminder-proposal titles are generated in English

- **What**: `services/api/src/imports/reminder-proposals.ts:259-262` writes the titles "Rabies booster", "Vaccine booster" and "<valences> booster", and `:329` writes "Antiparasitic treatment" and "<product> treatment", in English for every user. `apps/web/src/features/imports/ReminderProposals.tsx:112` renders `proposal.title` as it is. On accept, the title goes into the 004 series unless the owner edits it. A French user (the primary market) therefore sees English text on the reminders screen and in the calendar. NFR-023 says "all user-facing strings MUST be externalised". R-14 left this "open for review (check in T037)", so it is not a settled ruling. CL-28 quotes English literals only as examples.
- **Expected**: titles in the owner's language, as for the 005 linked-series titles, which the client builds from the catalogue. The `fr/imports.json` catalogue already has the kind labels (`"booster": "Rappel de vaccin"`, `"doses": "Rappels de prises"`).
- **Fix**: in `deriveReminderProposals`, read the owner's language (the same source as the email language, R-15) and build the titles from a small fr/en server table. Alternatively, store `titleKey` + params and let the client render them, defaulting the editable title field from the catalogue. Update `tests/acceptance/imports/us-049.acceptance.test.ts:111,138` (they match `/rabies booster/i`) and the e2e mocks if needed.
- **Owner**: backend-developer (option 1) or frontend-developer (option 2), plus se-architect (amend CL-28 to cite catalogue keys).

### SC-007-04 [SEV: major] [FR-134] [FR-120] [US-046 "Originals and the storage quota"] [CL-27]: the server refusal at confirm is untested

- **What**: `confirm/index.ts:148-163` refuses `keepOriginals` when `used + Σ sizes > quota` with 409 `LIMIT_REACHED storage_quota`, before `startConfirm`, so nothing is saved. No server test exercises it: `routes/confirm.test.ts:17` mocks `getStorageUsage` with a 1e12 quota for the whole file, and the depth scenarios never fill the vault. Only the client reaction is tested (`ReviewScreen.test.tsx:341`, e2e `import-review.spec.ts:464`). The Gherkin clause "nothing is saved until I choose" has no assertion.
- **Expected**: a route test where the quota is exceeded with keep → 409 with `usedBytes`, `quotaBytes` and `requestedBytes`, META status unchanged (not `confirming`), and no record. The same import confirmed with `keepOriginals: false` → 200. A vault-only import is not refused.
- **Fix**: add 2 or 3 cases to `services/api/src/imports/routes/confirm.test.ts`.
- **Owner**: test-writer (model: haiku is enough).

### SC-007-05 [SEV: minor] [FR-039 edge case]: offline writes are disabled only in the wizard

- **What**: the spec edge case says "Offline: every write control of the wizard and the review is disabled with the 001 explanation". Only `ImportWizard.tsx:299` uses `useOfflineAwareSubmit`. The review (`ReviewScreen.tsx`, `ProposalCard`, `ConfirmFooter`), the status screen (Retry, Discard) and `ReminderProposals.tsx` send the request and show the generic `saveFailed` alert (`ReviewScreen.tsx:615-616`). No data is lost, and no test covers offline in `features/imports`.
- **Fix**: wrap these actions with `useOfflineAwareSubmit`, plus one component test per screen.
- **Owner**: frontend-developer. Can be deferred as a follow-up task (FU7-09).

### SC-007-06 [SEV: minor] [NFR-029]: the import log event names are not asserted

- **What**: `ImportPageExtracted` (`worker/extract.ts:216`) and `ImportFinished` (`worker/handler.ts:139`) drive the Logs Insights widget and the deferred FU7-01 alarm. No test asserts their names or fields (`outcome`, `attempts`), so a rename would silently break the operator dashboard.
- **Fix**: add assertions in `worker/extract.test.ts` and `worker/handler.test.ts` (log spy), and keep the widget query string in `infra/test/imports.test.ts:674` in step.
- **Owner**: test-writer. Can be deferred.

### SC-007-07 [SEV: minor] spec text alignment (no behaviour change)

- CL-28: replace the English literal titles with catalogue keys once SC-007-03 is fixed.
- The spec Edge Cases line on archived target pets: keep it as is. It is right, and the code must follow it (SC-007-02).
- The traceability matrix has no 007 rows yet. That is T045 (technical-writer, after T044) and is expected pending. This review did not edit `docs/quality/traceability-matrix.md`, to avoid overlapping T045.
- **Owner**: se-architect (CL-28), technical-writer (T045).

## Return

```
VERDICT: CHANGES_REQUESTED
ITERATION: 1
COVERAGE: 25/27 FRs clean IMPLEMENTED+TESTED (27/27 implemented and tested; FR-142 edge case DEVIATES, FR-146 titles DEVIATE, FR-134 one refinement untested); 6/6 US + 4/4 re-runs at unit/depth/e2e; dev acceptance written, runs in T042
CHECKS: typecheck pass (reported, not re-run), lint pass (reported, not re-run), tests pass (targeted: api 770 + 96, shared 144, web 146, contract 120, infra 91, tools 13, guard 3), synth pass (reported, not re-run)
FINDINGS_BY_OWNER:
  backend-developer: [SC-007-02 major, SC-007-03 major]
  frontend-developer: [SC-007-05 minor; SC-007-03 if the client-side option is chosen]
  aws-infrastructure-engineer: []
  aws-iam-security-engineer: []
  test-writer: [SC-007-01 major, SC-007-04 major, SC-007-02 tests, SC-007-06 minor]
  se-architect: [SC-007-07 minor]
REPORT: docs/quality/007-ai-import-review/spec-compliance.md
```

---

## Iteration 2 (fix commit 4324301)

**Scope**: re-check of SC-007-01 to SC-007-07 against `git show 4324301`, rulings R-26 to R-31 and FU7-09 to FU7-11, plus a spot check of FR-133/FR-134/FR-142/FR-143/FR-146/FR-214 (retry and confirm) and NFR-017. Code was only read. No install, no AWS or Bedrock call.

**Targeted runs on 4324301** (all green):
- `services/api`: `routes/confirm.test.ts`, `routes/retry.test.ts`, `reminder-proposals.test.ts`, `worker/handler.test.ts`, `worker/extract.test.ts`, `worker/finalise.test.ts`, `scenarios/failures.test.ts`, `repository.test.ts`: 8 files, 206 passed.
- `infra`: `test/imports.test.ts`: 95 passed.
- `tests`: `guards/no-bedrock-in-tests.test.ts`: 3 passed. `acceptance/imports/bedrock.acceptance.test.ts` without the env flags: 1 file and 10 tests skipped, as intended.
- typecheck, lint, full suites and `cdk synth`: reported green on 4324301 by the orchestrator. Not re-run here.

### Status of the iteration 1 findings

| ID | Sev | Status | Evidence |
|---|---|---|---|
| SC-007-01 | major | **FIXED** | `tests/acceptance/imports/bedrock.acceptance.test.ts` exists. It has two gates: `isAcceptanceEnabled()` (RUN_ACCEPTANCE=1) and `RUN_BEDROCK === '1'`. It also has a window gate: it reads `extractor-mode` through `readExtractorMode`, skips with a message when the window is closed, and never opens or closes the window. It runs 1 import (`MAX_IMPORTS = 3`) of 11 pages (`MAX_PAGES = 12`; R-31 lets 11 pages stand in for the 10-page NFR-003 batch). It asserts the 120 s budget, the US-045 outcomes (identification, rabies, owner page, not_readable batch, not_found validity, two chips, low-confidence date), the injection outcome (schema fields only, no "2040"), 0 `OWNER_STRINGS` in the review, in stored items and in recordings, and tokens and cost from `PAGE#.usage`. It checks the spend counter against the parsed dev guard. It writes redacted `real-*.json` recordings and never overwrites the synthetic T033 files. No workflow sets `RUN_BEDROCK` (grep `.github/`), and the guard allow-list now matches a real file. Closing the window stays a T043 executor step, as tasks.md says. |
| SC-007-02 | major | **FIXED (server)**, but the client was not adapted: see **SC-007-08** | `confirm/index.ts` `assertPetsUsable` runs in `preflight` before `startConfirm`. It checks every group that has accepted proposals and resolves its pet through `groupPetId` (assignment, `matchedPetId` or target). Archived, `deleting` and missing pets all answer 409 `RESOURCE_READ_ONLY {reason:'pet_not_active', groupId}` (CL-33). Tests in `routes/confirm.test.ts:376-407`: archived → 409 with `startConfirm` not called and nothing written; missing or `deleting` → 409, then 200 once reassigned; all-rejected group → 200. R-27 adds an abort for mid-confirm permanent failures: `abortConfirm` with `confirming → ready_for_review` in `status.ts`, tested at `confirm.test.ts:445`, while an infrastructure error stays `confirming` (`:460`). PATCH and DELETE are reachable again after the 409. |
| SC-007-03 | major | **FIXED** | `reminder-proposals.ts` reads `PROFILE.language` (default `fr`, `isSupportedLang`) and renders `reminders.titleRabies/titleVaccine/titleBooster/titleAntiparasitic/titleTreatment` from the shared catalogue with `intl-messageformat` (declared in `services/api/package.json`). The new keys are in both `en` and `fr` `imports.json`. No English literal title is left. Dose courses use the medication name, as CL-28 says. Tests at `reminder-proposals.test.ts:418-449` cover French titles, the `fr` fallback and the generic titles. `us-049.acceptance.test.ts` was updated. |
| SC-007-04 | major | **FIXED** | `routes/confirm.test.ts:409-435`: keep over quota → 409 `LIMIT_REACHED storage_quota` with `usedBytes`, `quotaBytes` and `requestedBytes`, `startConfirm` not called and no META update. `keepOriginals: false` → 200. A vault-only import with keep → 200. |
| SC-007-05 | minor | **TRACKED** as FU7-09 (orchestrator-notes). Accepted as a deferral. | n/a |
| SC-007-06 | minor | **FIXED** | `worker/handler.test.ts:423-460` captures stdout and asserts `ImportPageExtracted` (`importId`, `page`, `outcome`, `attempts`, `durationMs`, `fileId`) and `ImportFinished` (`status`, `files`, `filesFailed`, `pagesDone`, `pagesFailed`, `continuation`, `proposals`, `durationMs`). |
| SC-007-07 | minor | **FIXED** (CL-28) / T045 expected pending | spec.md CL-28 now cites the catalogue keys, the server-side render and the `fr` default. The global traceability matrix is still T045 (technical-writer) and was not edited here. |

### Regression spot check

- **FR-133 retry**: `routes/retry.ts` ends stale `uploading`/`checking` files after the 10 min grace (CR-007-01), and a resend while `queued`/`processing` answers the current view (CR-007-14). R-26 merges keep owner work on a `partially_completed` retry (`finalise.ts`, `finalise.test.ts`). `retry.test.ts` and `failures.test.ts` are green. No conflict with CL-26.
- **FR-143 / FR-214 / NFR-034 confirm**: the order and the deterministic ids are unchanged. `originalsJob` is written atomically with `confirmed`, and a replay without the marker re-invokes (`confirm.test.ts:438`). The 202 budget and the resume tests are still green.
- **FR-134 / FR-146 / FR-147**: unchanged apart from the titles. Equivalence and lead tests are green.
- **NFR-017**: `EEA_BEDROCK_REGIONS` is a closed enum in `infra/config/schema.ts` (6 EEA regions, no eu-west-2 or eu-central-2). `AI_EEA_REGIONS` in `shared.ts` gives one foundation-model ARN per model and region and no `eu-*` wildcard (`constructs/imports.ts`). The dev and prod boundaries use the same list (R-29). The owner runs `apply-iam.sh` before prod (R-29, PR body). `infra/test/imports.test.ts` is green (95).

### New findings

#### SC-007-08 [SEV: major] [FR-142] [CL-33] [spec Edge Cases]: the review screen does not handle the new 409 `pet_not_active`, so the user is told to "try again" in a loop

- **What**: after the SC-007-02 fix, an archived, deleted or missing target pet always answers 409 `RESOURCE_READ_ONLY {reason:'pet_not_active', groupId}`. `apps/web/src/features/imports/ReviewScreen.tsx:95-102` (`confirmErrorOf`) still maps only `status === 404` to `petMissing`, so this 409 falls through to `failed`. The user then sees "The records could not be saved. Nothing is lost: try again." (`imports.json` `confirm.failed`), and trying again gives the same 409 every time. The reassignment message (`confirm.petMissing`: "Assign the group to another pet", `ConfirmFooter.tsx:122`) can no longer be reached. No web test covers the confirm 404 or 409 pet path. The spec's flow is that the user is told and reassigns the group. The server now allows this, but the UI never asks for it. If a mid-confirm abort happened (R-27), the cached review still shows `confirming` until it is refetched.
- **Expected**: map `RESOURCE_READ_ONLY` with `details.reason === 'pet_not_active'` (and keep 404) to the reassignment message. Name or highlight the group from `details.groupId` if possible, and say "archived or deleted" in the message (fr/en). Invalidate the review query on this error so a server-side abort to `ready_for_review` re-enables editing. Add a `ReviewScreen.test.tsx` case: confirm rejects with 409 `pet_not_active` → the reassignment alert is shown, not `confirm.failed`.
- **File**: `apps/web/src/features/imports/ReviewScreen.tsx:95-102`, `packages/shared/src/i18n/{en,fr}/imports.json:362`.
- **Owner**: frontend-developer (a small fix plus one test, Sonnet).

#### SC-007-09 [SEV: minor] [CL-23] [R-27]: `abortConfirm` always restores `ready_for_review`

- **What**: `repository.ts:2016` sets `ready_for_review` even when the import was `partially_completed` before `confirming`. After a rare mid-confirm permanent failure, the partial-import notice (`ImportStatus.tsx:140`) is gone.
- **Expected**: store the pre-confirm status at `startConfirm` and restore it on abort, or derive "partial" from the file states.
- **Owner**: backend-developer. Can be deferred: log it as FU7-12.

#### SC-007-10 [SEV: minor] [contract]: the confirm description does not list the 409 `pet_not_active`

- **What**: `contracts/openapi.yaml:335-341` lists `review_incomplete`, `storage_quota` and `active_pets`, but not the new `RESOURCE_READ_ONLY {reason:'pet_not_active', groupId}`. The schema is generic (`Conflict`), so nothing breaks.
- **Owner**: se-architect (one line). Can be deferred with SC-007-09.

### Updated matrix rows (007, iteration 2)

| Req ID | Description | Feature | Code location | Test(s) | Status |
|---|---|---|---|---|---|
| FR-134 | Originals kept/linked or deleted, 30-day expiry, storage refusal at confirm | 007 | `confirm/index.ts` preflight, `doc-processor/import-originals.ts` | `routes/confirm.test.ts:409-435` (SC-007-04), `import-originals.test.ts`, `scenarios/confirm.test.ts` | IMPLEMENTED+TESTED |
| FR-142 | Pet matching, mismatch, new pet at confirm; archived/deleted target → 409 and reassign | 007 | `confirm/index.ts` `assertPetsUsable`, `abortConfirm`, `status.ts` | `routes/confirm.test.ts:376-407,445,460` | PARTIAL: server IMPLEMENTED+TESTED, client handling of the 409 missing (**SC-007-08**) |
| FR-146 | Reminder proposals from confirmed data, localised titles | 007 | `reminder-proposals.ts` `titleOf` | `reminder-proposals.test.ts:418-449`, `us-049.acceptance.test.ts` | IMPLEMENTED+TESTED |
| FR-133 | Retry, stale files, owner work kept | 007 | `routes/retry.ts`, `worker/finalise.ts` | `retry.test.ts`, `finalise.test.ts`, `scenarios/failures.test.ts` | IMPLEMENTED+TESTED |
| FR-214 | Idempotent confirm, originals job replay | 007 | `confirm/index.ts`, `repository.ts` `finishConfirm` | `routes/confirm.test.ts:233-273,438` | IMPLEMENTED+TESTED |
| US-045 | Real-model gated scenarios | 007 | `tests/acceptance/imports/bedrock.acceptance.test.ts` | the same file (gated, runs in T043) | IMPLEMENTED; real run PENDING (T043, owner-gated) |
| NFR-017 | EEA-only Bedrock | 007 | `infra/config/schema.ts`, `shared.ts`, `constructs/imports.ts`, `iam/cdk/app-permissions-boundary-*.json` | `infra/test/imports.test.ts` | IMPLEMENTED+TESTED (boundary apply: owner, before prod) |
| NFR-023 | Externalised strings, including server-generated titles | 007 | `reminder-proposals.ts`, `i18n/{en,fr}/imports.json` | `reminder-proposals.test.ts:418-449` | IMPLEMENTED+TESTED |
| NFR-029 | Operator log events | 007 | `worker/extract.ts`, `worker/handler.ts` | `worker/handler.test.ts:423-460`, `infra/test/imports.test.ts` | IMPLEMENTED+TESTED |

### Return (iteration 2)

```
VERDICT: CHANGES_REQUESTED
ITERATION: 2
COVERAGE: 26/27 FRs clean IMPLEMENTED+TESTED (FR-142 PARTIAL: client side of the 409, SC-007-08); SC-007-01..04 and 06..07 fixed, 05 tracked (FU7-09)
CHECKS: typecheck pass (reported), lint pass (reported), tests pass (targeted: api 206, infra 95, guard 3, bedrock suite skipped as gated), synth pass (reported)
FINDINGS_BY_OWNER:
  backend-developer: [SC-007-09 minor, deferrable as FU7-12]
  frontend-developer: [SC-007-08 major]
  aws-infrastructure-engineer: []
  aws-iam-security-engineer: []
  test-writer: [SC-007-08 web test, if not written by frontend-developer]
  se-architect: [SC-007-10 minor, deferrable]
REPORT: docs/quality/007-ai-import-review/spec-compliance.md (Iteration 2)
```

Iteration 3 can approve once SC-007-08 is fixed and `ReviewScreen.test.tsx` is green. No new server or full review is needed.

---

## Iteration 3 (fix commit 728022b)

**Scope**: SC-007-08, SC-007-09 and SC-007-10 against `git show 728022b`, plus rulings R-32 and R-33 checked against spec.md (FR-133, FR-142, FR-143, FR-145, CL-23, CL-25, CL-26, CL-33). Code was only read. No install, no AWS or Bedrock call.

**Targeted runs on 728022b** (all green):
- `apps/web`: `ReviewScreen.test.tsx` and `ImportStatus.test.tsx`: 2 files, 31 passed.
- `services/api`: `routes/retry.test.ts`, `routes/confirm.test.ts`, `routes/discard.test.ts`, `routes/proposal.test.ts` and `repository.test.ts`: 5 files, 141 passed.
- `tests`: `contract/openapi-007.test.ts`: 104 passed.
- typecheck, lint, full suites and `cdk synth`: reported green on 728022b by the orchestrator. Not re-run here.

### Status of the iteration 2 findings

| ID | Sev | Status | Evidence |
|---|---|---|---|
| SC-007-08 | major | **FIXED** | `ReviewScreen.tsx` `confirmErrorOf` maps 409 `RESOURCE_READ_ONLY {reason:'pet_not_active'}` to `petMissing` and keeps the 404 mapping. On `petMissing`, `doConfirm` refetches the review and stores `details.groupId`. An effect then scrolls to the `section[data-group-id]` (now `tabIndex=-1`) and focuses it. The en and fr `confirm.petMissing` text now says "archived or no longer exists". The new `ReviewScreen.test.tsx` case "[US-048] [FR-142] [CL-33] a 409 pet_not_active…" asserts the reassignment text, that `could not be saved` is absent, that the review is fetched again, that `[data-group-id="g1"]` has focus, and that axe is clean. It also adds `proposal_written` on autosave, and `ImportStatus.test.tsx` adds `review_in_progress` on retry and `import_partially_confirmed` on discard. |
| SC-007-09 | minor | **FIXED** | `startConfirm` stores `preConfirmStatus`. `confirmImport` passes `restoreTo` (either `partially_completed` or `ready_for_review`) and `partial` (any `confirmState = done`) to `abortConfirm`. `status.ts` adds `confirming → partially_completed`. Tests in `confirm.test.ts` cover the restore to partial with `partialConfirm` set, the restore to ready without the flag, and the pet that was already created not being counted again. |
| SC-007-10 | minor | **FIXED** | `openapi.yaml`: confirm describes `pet_not_active` with `groupId`, the abort and the R-33 effects. Discard lists `import_partially_confirmed` and retry lists `review_in_progress`. The `details.reason` enum and its description gain `review_in_progress`, `import_partially_confirmed` and `proposal_written`. `IMPORT_READ_ONLY_REASONS` in `packages/shared/src/errors.ts` matches. `openapi-007.test.ts` asserts the sorted enum. |

### R-32 / R-33 against spec.md

- **R-32 (retry refused after owner work), FR-133 and CL-26**: CL-26 already allows retry of `partially_completed` only "with no decision yet". R-32 widens "decision" to any owner work: edits, acknowledgements, `useDocumentValue`, any PATCH (`version > 1`), a non-automatic group assignment or a resolved mismatch. It also changes the refusal reason from `import_not_retryable` to the new `review_in_progress`. FR-133 is still met, because the user can retry before review or switch to manual entry. The rule is stricter than the CL-26 text, though, and the reason is new. **spec.md needs a clarification line** (proposed CL-37 below). `view.ts` sets `hasDecision = hasOwnerWork`, so Retry is hidden in the same cases.
- **R-33 (abort restores the prior status; discard and PATCH refused after written units)**:
  - FR-143 and CL-23: the order, the deterministic ids and the resume are unchanged. CL-23 does not describe an abort out of `confirming` at all (R-27, now R-33), so spec.md should say so.
  - **FR-145 and CL-25**: CL-25 says DELETE "is allowed in every status except `confirming` and `confirmed`". R-33 refuses it on `ready_for_review` or `partially_completed` when `partialConfirm = true`. **This changes spec behaviour.** It is a reasonable change, since records already written point at the import. FR-145 ("allow discarding an entire import") still holds for every import with no written record. A clarification is needed.
  - CL-33 ("a deleted target pet makes confirm answer 409 and the user reassigns"): this now holds end to end, on the server and on the web.
  - FR-142 and CL-15 (active-pets limit): excluding pets this import already created matches the intent (a pet is counted once).

### New findings

#### SC-007-11 [SEV: minor] [CL-25] [CL-26] [CL-23]: spec.md does not record R-32 and R-33

- **What**: the code and the contract now differ from the CL-25 text (discard refused after a partial confirm) and the CL-26 text (the "no decision" rule is wider and has a new 409 reason). CL-23 does not mention the abort.
- **Expected**: add CL-37 (text below) and a pointer in CL-23, CL-25 and CL-26, for example "(see CL-37)".
- **Owner**: se-architect (doc only). It does not block approval.

#### SC-007-12 [SEV: minor] [FR-145] [R-33]: `actions` still offers `discard` on a partially confirmed import

- **What**: `importActions` in `status.ts` does not read `partialConfirm`. After a partial abort, the status screen still shows "Discard the import", and the server then answers 409 `import_partially_confirmed`. The UI handles this with the `readOnly.import_partially_confirmed` message and a refetch (tested), so the user is not stuck. The button just leads to a refusal.
- **Expected**: leave `discard` out of `actions` when `partialConfirm === true`, and add a `status.test.ts` case.
- **Owner**: backend-developer. Can be deferred: log it as FU7-13.

### Proposed spec.md clarification (append to the Clarifications table)

```
| CL-37 | **Retry after review work and aborted confirmations** (review loop rulings R-32, R-33). (a) `POST /retry` on `partially_completed` is refused with 409 `RESOURCE_READ_ONLY { reason: 'review_in_progress' }`, nothing written, once the owner has worked on the review: any proposal edited, acknowledged, decided, patched (duplicate action, "use the document value", vet contact choice), any group assigned to a pet other than the automatic one, or any resolved mismatch. Retry is then hidden; the owner confirms what was read and imports the failed pages again in a new import. This replaces "with no decision yet" in CL-26. (b) If a unit fails for good during the confirm (target pet archived, deleted or missing; invalid data), the import leaves `confirming` and returns to its status before the confirm (`ready_for_review` or `partially_completed`) with the 409 or 404, so the owner can fix it and confirm again (CL-23, CL-33). (c) Once at least one record was written by such a confirm (`partialConfirm`): DELETE is refused with 409 `import_partially_confirmed` (an exception to CL-25), a PATCH of a written proposal is refused with 409 `proposal_written`, and pets this import already created are not counted again against the active-pets limit (CL-15). | FR-133, FR-142, FR-143, FR-145, FR-214 |
```

### Updated matrix rows (007, iteration 3)

| Req ID | Description | Feature | Code location | Test(s) | Status |
|---|---|---|---|---|---|
| FR-142 | Pet matching, mismatch, new pet at confirm; archived/deleted target → 409 and reassign | 007 | `confirm/index.ts` `assertPetsUsable`, `abortConfirm`; `ReviewScreen.tsx` `confirmErrorOf` | `routes/confirm.test.ts` (R-27/R-33 cases), `ReviewScreen.test.tsx` pet_not_active case | IMPLEMENTED+TESTED |
| FR-133 | Retry, stale files, retry refused after owner work (R-32) | 007 | `routes/retry.ts`, `owner-work.ts`, `view.ts` | `retry.test.ts` (R-32, CR-007-19, CR-007-21), `ImportStatus.test.tsx` review_in_progress | IMPLEMENTED+TESTED (spec text: SC-007-11) |
| FR-145 | Discard; refused after a partial confirm (R-33) | 007 | `routes/discard.ts`, `repository.ts` `beginDiscard` | `discard.test.ts`, `ImportStatus.test.tsx` import_partially_confirmed | IMPLEMENTED+TESTED (spec text: SC-007-11; actions: SC-007-12) |
| FR-143 / FR-214 | Confirm order, idempotency, abort to the prior status | 007 | `confirm/index.ts`, `repository.ts` `startConfirm`/`abortConfirm` | `routes/confirm.test.ts`, `repository.test.ts` | IMPLEMENTED+TESTED |

### Return (iteration 3)

```
VERDICT: APPROVED
ITERATION: 3
COVERAGE: 27/27 FRs IMPLEMENTED+TESTED (US-045 real-model run pending T043, owner-gated; FU7-09 deferred)
CHECKS: typecheck pass (reported), lint pass (reported), tests pass (targeted: web 31, api 141, contract 104; full suites reported green), synth pass (reported)
FINDINGS_BY_OWNER:
  backend-developer: [SC-007-12 minor, deferrable as FU7-13]
  frontend-developer: []
  aws-infrastructure-engineer: []
  aws-iam-security-engineer: []
  test-writer: []
  se-architect: [SC-007-11 minor: add CL-37 to spec.md]
REPORT: docs/quality/007-ai-import-review/spec-compliance.md (Iteration 3)
```
