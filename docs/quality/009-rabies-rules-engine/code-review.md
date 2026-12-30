# Code review: 009-rabies-rules-engine (T043, iteration 1)

Date: 2026-12-30 · Executor: code-reviewer · Scope: `git diff edabf19..220eb56` on branch `009-rabies-rules-engine` (4 commits, 378 files, +37,289 / -194). Reference-case fixtures were read for the interpretations listed below. Playwright specs were checked against [e2e-full-run.md](e2e-full-run.md) only.
Inputs: spec.md (CL-01 to CL-32), plan.md, data-model.md v1.12 (§2, §3, F-01 to F-22), contracts/openapi.yaml; [orchestrator-notes.md](orchestrator-notes.md), [iam-reconciliation.md](iam-reconciliation.md).
Requirements in scope: FR-152 to FR-157, FR-168 to FR-170, FR-200 to FR-205, US-051, US-055, US-068, US-069, NFR-004, NFR-013, NFR-023, NFR-028.
Mode: read-only. No product code changed, no AWS call, no commit, nothing left running.

## Verdict

**CHANGES_REQUESTED.** No critical or high finding. There are 2 medium findings: the 005 record view still uses a copy of the provisional classifier instead of the engine chain (CL-07), and the web does not invalidate the rabies status after an identification or import write (FR-157). There are also 10 low findings. The core is sound:
- The engine is pure and its date arithmetic is correct.
- Status precedence matches CL-05 and CL-06.
- Every `VER#` write is conditioned on `status = draft`.
- No code path stores `draft = NULL`.
- The `ClientRequestToken` is a digest of each built request in all three helpers (F-07).
- The owner and public views never copy `publishedBy*`, `by` or `byName`.

| Severity | Count |
|---|---|
| Critical / High | 0 |
| Medium | 2 (CR-01, CR-02) |
| Low | 10 (CR-03 to CR-12) |
| Info | 9 |

## Quality gates (run by the reviewer, foreground)

| Gate | Command | Result |
|---|---|---|
| Engine | `packages/rules-engine`: `npx vitest run` | 14 files, 150 tests passed (5 s) |
| API rules and rabies routes | `services/api`: `npx vitest run src/rules src/records/routes/rabies-status.test.ts src/records/health-status.test.ts` | 19 files, 252 tests passed |
| i18n param names | script: `rules.json` `check.*` placeholders (EN/FR) against the params the engine emits | all 29 rabies keys match (`identificationDate`, `vaccinationDate`, `cutoffDate`, `transitionDate`, `ageDays`, `ageWeeks`, `minAgeDays`, `birthMonth`, `validFrom`, `computedValidFrom`, `vetValidFrom`, `waitingDays`, `previousValidUntil`, `validUntil`); FR = EN |
| Web hygiene | grep of the changed web files for `style={`, `localStorage`, `sessionStorage`, `indexedDB`, `dangerouslySetInnerHTML`, `console.` | none; every external link has `rel="noopener noreferrer"` |
| Bundle sizes | `infra/cdk.out` (synth of 2026-12-30 08:11) | `api-rules` `index.mjs` 1.17 MB + map 1.14 MB; `api-records` 1.19 MB + 1.22 MB; `rules-staleness-job` 0.72 MB + 0.84 MB (Info I-7) |

The orchestrator's full run on 220eb56 is the reference for lint, typecheck and the whole suites (shared 1007, rules-engine 150, api 4093 with 2 skipped, web 1225, contract 825). The reviewer did not re-run them.

## Focus areas

| Area | Result | Evidence |
|---|---|---|
| Engine purity | PASS (CR-10 latent) | `packages/rules-engine/src`: no `Date.now`, `new Date(`, `DateTime.now`, `process.`, `console.` or random; `today` and `date` come from `RabiesContext`; `sideEffects: false`; deps `shared`, `luxon`, `zod` only |
| Date arithmetic (Luxon) | PASS | `addDays`/`shiftDate`/`daysBetween` work on UTC midnight of `YYYY-MM-DD` (`shared/time/zone.ts:26-46`): calendar days, leap years and month-end clamping by Luxon. Inclusive valid-until: `classify.ts:53` `date > validUntil` → expired, so the "valid until" day is `valid` with `daysLeft 0` (case `rab-valid-until-inclusive`). Day 21 / day 84 boundaries: `chain.ts:191`, `vaccination.ts:285` (`>=`). DST: ECH-1 works in epoch milliseconds (`echinococcus.ts:69-88`), so the elapsed hours are real hours (case `ech-dst-dublin-2027-03-29`) |
| Rule precedence (CL-05, CL-06) | PASS | `evaluate.ts`: ID-1 unknown → `unknown`/`identification`; ID-1 fail → `invalid`; no dated vaccination → `unknown`/`rabies_vaccination`; all fail RAB-1/RAB-2 → `invalid` with the latest failing rule (`:208-220`); a rule that cannot be checked → `unknown` with `identification_date`/`birth_date` (`:223-248`); then chain + `classifyRabiesStatus`: dose 1 only → `primary_dose_2`, previous without end → `previous_valid_until`, no "valid until" → `valid_until`, expired, not yet valid only when no earlier window covers D (`classify.ts:63-79`), valid. A booster during the waiting period inherits `validFrom` (OQ-11, `chain.ts:53`) |
| Reference-case interpretations | CONFIRMED (Info I-1) | see Info |
| Changed case `ver-2027-01-10-uses-2026.1` | CONFIRMED (Info I-2) | expected `valid` is right |
| Transaction helpers and `ClientRequestToken` (F-07) | PASS for correctness, duplication in CR-04 | `write.ts:68-99` (token over parts that include the fresh `auditId`), `verify.ts:248-274` (digest of the items), `transact.ts:18-52` (digest of the items). In all three, the command is built once per catalogue read, every resend reuses the same token, any rebuild gets a new one, and `IdempotentParameterMismatchException` maps to 503 |
| Data-model §3 conditions | PASS | draft create: `VER#` `attribute_not_exists(PK)` + catalogue `#cv = :cv AND (attribute_not_exists(#draft) OR attribute_type(#draft, NULL))`; update and discard: `#status = :draft AND #version = :v`; run: `#status = :draft AND #sha = :sha`; publish: `#status = :draft AND #version = :v AND #sha = :sha AND #run.#rid = :runId` + catalogue `#cv = :cv AND #draft.#vid = :id`; verify: catalogue `#cv = :cv`; every audit Put `attribute_not_exists(PK)`; `ALL_OLD` read only through `ddb-errors.ts` |
| Never `draft = NULL` (F-04) | PASS | discard and publish use `REMOVE #draft` (`write.ts:493`, `publish.ts:146`); create sets the pointer; `parseCatalogItem` accepts a legacy `NULL` as no draft |
| F-20 (404 on non-canonical ids) | PARTIAL (CR-03) | `getVersion` compares the stored `versionId` (`repository.ts:161`); get, update, discard and verify answer 404, but run and publish answer 409 `draft_not_found` |
| Owner and public views | PASS | `public-view.ts` copies titles, texts, params, citations, links, dates; `view.ts` copies citations, links, dates; `admin-view.ts:155-160` drops `lastVerified.by` and keeps `byName` for staff only |
| `ListUsersInGroup` | PASS | `staleness-job.ts:72-94` keeps the `sub` only; the response, emails and attributes are never logged |
| `ALLOW_CLOCK_OVERRIDE` | PASS | job only (`infra/lib/constructs/rules.ts:203`), `config.allowClockOverride` false in prod and refused by the schema (`infra/config/schema.ts:308`), `infra/test/rules.test.ts:150` asserts dev-only and never on `api-rules` |
| Platform `http.ts` cache-control | PASS with CR-08 | `PUBLIC_CACHE_CONTROL_PATTERN` keeps only `public, max-age=\d{1,6}`, and only the public route sets it; errors and 429 stay `no-store` |
| i18n vs engine params | PASS (CR-12 cosmetic) | the web vaccination heading takes `vaccinationDate` from the group's checks (`RabiesCheckList.tsx:63-72`). Every per-vaccination group carries RULE-RAB-1, which always has `vaccinationDate` (`vaccination.ts:258-265`), so the heading always has its date |
| Web: `If-Match`, `Idempotency-Key`, invalidation | CR-02, CR-07 | `If-Match` on update, discard and publish; `Idempotency-Key` on verify; publish and verify invalidate `rabiesKeys.all` and `publicRulesKeys.all`; records writes and pet updates invalidate `rabiesKeys.all`; identification writes and import confirmation do not |
| a11y | PASS | `aria-labelledby` sections, `role="status"` / `aria-live` on results, icon + text badges, keyboard paths covered by the Playwright specs (4 projects green) |

## Findings

| Id | Severity | File:line | Owner | Finding | Fix |
|---|---|---|---|---|---|
| CR-01 | Medium | `packages/rules-engine/src/records-classification.ts:25-37`; used by `services/api/src/records/view.ts:112` | backend-developer | CL-07 requires "a thin adapter over the engine chain with the same `classifyRabies(history, record)` signature". The file is a verbatim copy of the 005 provisional rule ("latest earlier vaccination with `validUntil >= date` → booster"), now labelled `provisional: false`. It ignores RULE-RAB-1/RAB-2 (a non-counting vaccination still makes the next one a "booster"), the owner's classification of earlier records (`primary_dose_1`) and the dose-1 rule. Example: chip 2026-03-01, vaccination A 2026-02-01 (before the chip, does not count) valid until 2029-02-01, vaccination B 2026-06-01. The record view shows B as "booster (computed)", while the rabies panel (engine chain) counts B as a primary with a 21-day wait. Two screens of the same pet disagree [FR-063] [FR-153] (CL-07; 005 US-025 re-run) | Build the record classification from `classifyRabiesChain` over the counting vaccinations (`checkEligibility` + chain, or a small exported `classifyRecord(facts, recordId)` in the engine) and return that entry's `classification.value`; a non-counting record → `unknown` or its own value per CL-07. Keep the signature (pass identification and birth date through `history` context, or add an optional facts argument). Add a test with the example above and one with a `primary_dose_1` predecessor |
| CR-02 | Medium | `apps/web/src/api/pets.ts:150-153` (`invalidateDetail`, used by `usePutIdentification` `:304` and `useDeleteIdentification`); `apps/web/src/features/imports/hooks.ts:547-554` (`invalidateAfterConfirm`); `apps/web/src/api/queries.ts:15` (`staleTime 30_000`) | frontend-developer | The rabies status depends on the identification (RULE-ID-1, RULE-RAB-1) and on imported rabies vaccinations, but neither write path invalidates `rabiesKeys.all` (identification does not invalidate `dashboardKeys.all` either). With the 30 s default `staleTime`, an owner who corrects the chip date in the pet form, or confirms an imported rabies vaccination, and then opens the profile within 30 s sees the old status in the panel and on the dashboard card. The orchestrator notes asked for `rabiesKeys.all` on writes, and spec "Recompute" (FR-157, CL-14) says the change is visible in the next request [FR-157] [FR-154] | Invalidate `rabiesKeys.forPet(petId)` (or `rabiesKeys.all`) and `dashboardKeys.all` in `invalidateDetail` (identification PUT/DELETE) and `rabiesKeys.all` in `invalidateAfterConfirm`. Add hook tests in the style of the records invalidation test |
| CR-03 | Low | `services/api/src/rules/routes/run.ts:53-58`; `services/api/src/rules/routes/publish.ts:59-65` | backend-developer | F-20 and the contract (runs and publish: "404 only comes from the staff guard or a non-canonical id") need 404 for `2026.01`. `getVersion` returns `undefined` for a non-canonical id, and both routes then answer 409 `draft_not_found`. Get, update, discard and verify answer 404 (tests `get-version.test.ts:148`, `discard-draft.test.ts:139`, `verify.test.ts:317`). Run and publish have no such test [FR-202] (data-model F-20) | Before the 409, answer 404 when `rulesVersionSortKey`-canonical form ≠ path (for example a shared `canonicalVersionId(path) !== path → NotFoundError`), or reuse `missingDraft` semantics with a canonical check; add the `2027.02` test to `run.test.ts` and `publish.test.ts` |
| CR-04 | Low | `services/api/src/rules/write.ts:65-99`; `services/api/src/rules/verify.ts:248-274`; `services/api/src/rules/transact.ts:18-52` | backend-developer | There are three implementations of "send one built transaction with a stable token". They differ in attempts (`SEND_ATTEMPTS` 3, `MAX_VERIFY_RETRIES` 3 retries = 4 sends, `TRANSACTION_ATTEMPTS`), backoff (`retryBackoff` vs a local `sleep(25·2ⁿ)`), 503 details (`retryAfter: 2` only in `write.ts`) and the condition-failure contract (`write.ts` returns reasons, the others rethrow). `write.ts` also exports a second `requestToken` with a different signature from `transact.ts`. In `transact.ts:19-21` the `Uint8Array` replacer branch never runs for the `Buffer` values it receives (`resultsGz` of a run): `JSON.stringify` calls `Buffer#toJSON` first and serialises them as number arrays. The output stays deterministic, so the token is still correct, but the branch is dead. Also, `buildAuditItem` errors are mapped to 503 in `write.ts` (`auditOf`) and become 500 in verify, run and publish | Make `transact.ts` the only sender: return `{ ok } \| { reasons }` (or throw a typed cancellation) so the callers in `write.ts` and `verify.ts` keep their mapping, use one attempt constant and one backoff, include `retryAfter` in every 503, delete the two local senders and the second `requestToken`, and hash `Buffer`/`Uint8Array` by a `toJSON`-free walk (or hash the items after replacing binary attributes by their SHA-256). Keep the existing token tests and point them at the single helper |
| CR-05 | Low | `services/api/src/rules/view.ts:112` (`unknownSlot`); callers `services/api/src/rules/rabies-status.ts:173-177`, `services/api/src/records/health-status.ts:149-153` | backend-developer | CL-11: a pet whose evaluation fails gets `{ status: 'unknown', missing: ['rules_unavailable'] }`. `unknownSlot()` returns `{ status: 'unknown' }`, so the card cannot tell "rules unavailable" from "no data", and the web shows the generic unknown text [FR-154] (CL-11) | Return `{ status: 'unknown', missing: ['rules_unavailable'] }` from `unknownSlot` (the 005 shape still parses: `missing` is optional), keep the dashboard-wide fallback in `reminders/dashboard.ts` as is; adjust the two tests |
| CR-06 | Low | `services/api/src/rules/rabies-facts.ts:83` | backend-developer | `buildRabiesFacts` keeps a vaccination when `isRabies === undefined`. The health-status path passes every vaccination item, so an item without the attribute (any row written outside `records/fields.ts`) counts as rabies on the health status, while the route and the dashboard (`queryRabiesVaccinations`, `FilterExpression #isRabies = :true`) drop it. The two paths can disagree [FR-152] (CL-04) | Filter `v.isRabies === true`, as the other path does; add a test with a non-rabies item without `isRabies` |
| CR-07 | Low | `apps/web/src/admin/VerifyDialog.tsx:31`, `:63-72`; server `services/api/src/rules/verify.ts:91-107`, `:133` | frontend-developer | The `Idempotency-Key` is renewed only on success. If a first submission was written but its response was lost, and the editor changes the rule selection before submitting again, the server checks the replay on the first code of the new body only (`requestId` = sha256(sub + key), FU9-05). A new selection that starts with an already-written code answers "replay" with the old result: the success message appears and the newly added rules are not verified. One that starts with another code writes a second verification under the same key. This is the 008 CR-08 pattern [FR-203] (CL-22) | Web: renew the key when the body (sorted rule codes, source, note) differs from the last attempt; keep it for a plain resend. Optional server hardening: store a body hash in `VERIFY#` and answer 409 `idempotency_key_reused` when the key matches with a different body. Add a dialog test |
| CR-08 | Low | `services/api/src/platform/http.ts:78`, `:88-92` | backend-developer | Any route, authenticated or not, may now keep `cache-control: public, max-age=N` (N up to 999,999 s, about 11.5 days). Today only `GET /v1/public/rules` sets it, but a later handler that copies the helper onto an owner route would make private data cacheable by shared caches, and no test or lint rule catches it [NFR-013] | Honour the public policy only for routes declared `public: true` (pass the flag from `route()` to `withStandardHeaders`), cap `max-age` to a small bound (for example ≤ 3600), and add a platform test where an authenticated route that sets `public, max-age=300` gets `no-store` |
| CR-09 | Low | `services/api/src/rules/catalog.ts:266` | backend-developer | `loadContent` inflates with `gunzipSync(item.contentGz)` without `maxOutputLength`, while `repository.ts:171` caps the same content at 8 MB. The content is written by staff and capped at 300 KB compressed, so this is defence in depth on the path every owner read uses | Use the same `{ maxOutputLength: MAX_INFLATED_BYTES }` (move the constant to a shared module); test with an oversized gzip → `RulesContentInvalid('unreadable_content')` |
| CR-10 | Low (latent, 010) | `packages/rules-engine/src/travel/time.ts:17-21` (`instantMs`); `packages/rules-engine/src/dates.ts:52-56` (`elapsedHours`) | backend-developer | `DateTime.fromISO(iso, { setZone: true })` on a string without an offset (`2027-03-28T10:00`) uses the host's default zone, so the ECH-1 window depends on the Lambda or CI `TZ`. That breaks engine purity. 009 never calls it with user data, but 010 will pass `administeredAt` from the API [NFR-023] (CL-01) | Reject instants without `Z` or an offset (regex or `DateTime.fromISO(..., { zone: 'utc', setZone: true })` after checking an offset is present) and throw a `RangeError`; add a test that runs the same case under `TZ=America/New_York` and `TZ=UTC`. 010's API schema must require an offset too |
| CR-11 | Low | `services/api/src/rules/staleness-job.ts:37`, `:170-176`, `:205` | backend-developer | `DEFAULT_GROUP = STAFF_GROUPS[2]` depends on the array order (`['admin', 'support', 'rules-editor']`). CL-23 says the log is `RulesStalenessChecked { version, staleCount, recipients, written }`, but the line is emitted before the writes and has no `written`; the final outcome is only returned, never logged. The runbook cannot read "notified N editors" from the logs [FR-205] (CL-23) | Use the literal `'rules-editor'` (or the `RULES_EDITOR_GROUP` constant shared with infra); log `RulesStalenessChecked` once after the loop with `stale`, `recipients`, `written` and `failed` |
| CR-12 | Low | `apps/web/src/rules/format.ts:94-107`; key `rules:check.RULE-RAB-2.to_verify` | frontend-developer | `formatParams` formats `YYYY-MM-DD` values only, so `birthMonth` (`2025-10`) is shown raw ("Date de naissance approximative (2025-10)"), not in the user's language and format (NFR-022) | Format `YYYY-MM` values with the user's locale (month name and year, for example "octobre 2025") in `formatParams`; add a test |

### Tests (owner test-writer, folded into the findings above)

- CR-03 needs the `2027.02` cases on run and publish.
- The orchestrator notes list two untested paths, and both are still untested: `RulesInvariantBroken` (draft create, `write.ts:303-311`; publish, `publish.ts:228-237`) and `RulesCatalogTooLarge` (`publish.ts:130-137`). Add one test each: an item that exists outside `usedVersions` → 503 + log, and a catalogue over 200 KB after pruning → 503 + log. This is **Low**, and the owner is the test-writer.

## Info (no action required)

- **I-1 (reference-case interpretations, confirmed against the spec).**
  - Worst item wins for the travel `overall` (`travel/evaluate.ts:23-37`): consistent with FR-169 and the 010 hand-off. 010 confirms the wording.
  - ECH-1 statuses: recorded by a vet in the window → `pass`; by the owner → `action_needed`; recorded but outside the window after its last day → `fail`; nothing recorded → `action_needed` even after the window (orchestrator note for 010).
  - NB-1 with 6 animals → `action_needed`: the product rule says "at most 5 (exception conditions exist)", so it is a warning, not a fail.
  - Tattoo before the cut-off → `valid` + `toVerify: ['RULE-ID-1']`: CL-05 makes ID-1 `to_verify`, and CL-06 has no status for it, so the status comes from the vaccinations.
  - Late booster → primary: CL-05 RAB-4 "given after `prev.validUntil` → treated as a new primary", and CL-07 for an owner `booster` (`overriddenByRule`).
- **I-2 (`ver-2027-01-10-uses-2026.1`).** Vaccination 2026-03-01, valid from 2026-03-22, valid until 2027-02-28, status date 2027-01-10: `valid` is the only correct answer, so the T014 change is right. The note's reason ("CL-06 inclusive valid-until") does not apply: the date is 49 days before the end, so the original `expired` was a fixture error, not a boundary case. The inclusive boundary is covered by `rab-valid-until-inclusive` and `rab-day-after-valid-until-expired`.
- **I-3.** The staleness "today" of results is Europe/Paris (`rabies-status.ts:23`), while CL-09 says "today in the owner's zone". This differs by at most one day at midnight for non-Paris owners. Align the spec text or the code when 010 adds the travel results.
- **I-4.** The dashboard slots read `birthDate` from the GSI1 pets-list copy (EC), and CL-04 says all facts are strongly consistent. A birth-date change reaches the dashboard after GSI propagation (sub-second). The route and the health status read `META` SC. Acceptable, but worth a sentence in the data model.
- **I-5.** `chain.ts:48-56` decides continuity from the immediately previous counting vaccination only. Example: an owner-marked short primary inside a longer earlier window makes a later booster a new primary, even though the earlier window still covers it. CL-05 says "the previous window", so this matches the spec. Record it for the rules editor if a real case appears.
- **I-6.** `verify.ts` `SET #ver.#v` needs the `verification` map to exist. Draft creation always writes `verification: {}`, so this is safe today. A catalogue created by any other path would fail with `ValidationException` (→ 500).
- **I-7 (bundle).** `api-rules` is 1.17 MB of JS + 1.14 MB of source map, the same order as `api-records` (1.19 + 1.22 MB). The 68 fixtures are ~250 KB of raw JSON before minification, so they are not what makes the bundle large. The "~3.3 MB" in the notes and in `check-bundles.mjs:69` is the asset folder. `check-bundles` has no size gate. The cold start is comparable to the other API functions. T048 should record the measured init duration (SC-009-002).
- **I-8.** The public `not_published` answer is cached 5 minutes (`max-age=300`), so the first publication can take up to 5 minutes to appear on `/rules` (orchestrator note). The runbook says so.
- **I-9.** FU9-04 (overlay pruning above 64 KB) and FU9-05 (replay on the first rule code) are implemented as the data model accepts. FU9-05 is the root of CR-07.

## Regressions 003 / 005 / 007

- 005 record view: `provisional` is now `false` for both sources (`records/view.ts:110-117`). The computed value still comes from the old rule (CR-01).
- 005 health status and dashboard: the slot widens additively (`RabiesSlotSchema` fields optional), so 005 clients keep parsing. Per-pet failure is isolated (CR-05 for the shape).
- 005/007 booster proposal (FR-156): T033 added the invariant test that both paths use `[60, 30, 7]` (FU9-03).
- 003 identification: the engine reads `IDENT` SC (`rabies-facts.ts` `getIdentification`, `batchGetIdentifications` with `UnprocessedKeys` retries). The web cache gap is CR-02.

## Routing summary

| Owner | Findings |
|---|---|
| backend-developer | CR-01, CR-03, CR-04, CR-05, CR-06, CR-08, CR-09, CR-10, CR-11 |
| frontend-developer | CR-02, CR-07, CR-12 |
| test-writer | the `RulesInvariantBroken` and `RulesCatalogTooLarge` tests; the CR-03 run/publish `2027.02` tests (with the backend fix) |
| aws-infrastructure-engineer | none (I-7: optional bundle size gate in `check-bundles.mjs` if the owner wants one) |
| technical-writer | none (I-2 wording in the orchestrator notes; I-3 and I-4 sentences in spec/data model if the owner agrees) |

Merge rule: fix CR-01 and CR-02 before T047. The low findings may be fixed in the same pass or carried in the PR body with an explicit note. CR-10 must be fixed before 010 uses the travel kinds with API data.

---

# Round 2 (2026-12-30)

Scope: `git diff 220eb56..4094ed9` (1 commit, "review round 1", 166 files, +2,422 / -434), checked against CR-01 to CR-12 above and the security review's L-1, L-2, I-1 and I-5, plus the new code those fixes added. The rules are the same as round 1: read-only, no AWS call, no commit, nothing left running.

## Verdict

**APPROVED.** All 12 findings and the four security items are fixed, each with a test. The new code has one new low finding (R2-01) and two info notes. None of them blocks T047; R2-01 can be fixed in the same pass or carried in the PR body.

## Gates re-run by the reviewer (foreground, on 4094ed9)

| Gate | Command | Result |
|---|---|---|
| Engine | `packages/rules-engine`: `npx vitest run` | 15 files, 163 tests passed |
| API | `services/api`: `npx vitest run src/rules src/records/view.test.ts src/records/view-classification.test.ts src/records/health-status.test.ts src/records/routes/rabies-status.test.ts src/platform/http.test.ts src/platform/middleware/index.test.ts src/reminders/dashboard.test.ts` | 25 files, 348 tests passed |
| Web | `npm test -w @truffe-pet-health/web -- src/admin/VerifyDialog.test.tsx src/admin/RulesRunResults.test.tsx src/api/pets.test.ts src/rules/format.test.ts src/features/imports/hooks.test.ts --testTimeout=40000 --maxWorkers=2` | 5 files, 38 tests passed |

The orchestrator's full run on 4094ed9 is the reference for lint, typecheck, format and the whole suites. Its single timing flake (`records/scenarios/doses-dst.test.ts` under load, 8/8 when run alone) is not in code this slice changed.

## Fix verification

| Id | Status | Evidence |
|---|---|---|
| CR-01 | Fixed | `records-classification.ts` is now a thin adapter: earlier vaccinations are filtered by `checkEligibility(...).counts`, then `classifyRabiesChain` runs over them plus the record, with the owner's values of earlier records, `validFrom` and `waitingDays`. A record that does not count itself gives `unknown`. `records/view.ts` gets the inputs from `loadRecordClassificationInputs` (META, IDENT, the LSI2 rabies history, and the rules in force today). When the rules are unavailable, `context: null` gives `{ value: 'unknown', source: 'computed' }`. `view-classification.test.ts` covers the round-1 example (a vaccination before the chip does not make the next one a booster), a `primary_dose_1` predecessor, and rules unavailable. See R2-01 |
| CR-02 | Fixed | `api/pets.ts` `invalidateRabies` (`rabiesKeys.forPet(petId)` + `dashboardKeys.all`) runs on identification PUT and DELETE. `invalidateAfterConfirm` adds `rabiesKeys.all`. Tested in `pets.test.ts` and `hooks.test.ts` |
| CR-03 | Fixed | `common.ts` `assertCanonicalVersionId` (`String(Number(n)) !== n` → 404) is called first in `run.ts` and `publish.ts`. Tested with `2027.02` in `run.test.ts` and `publish.test.ts` |
| CR-04 | Fixed | `transact.ts` is the single sender (`trySendTransaction` returns `{ ok } \| { ok: false, reasons, error }`; `sendTransaction` rethrows). There is one attempt constant (`TRANSACTION_ATTEMPTS`), one jittered backoff, and every 503 carries `retryAfter: 2`; `IdempotentParameterMismatchException` → 503. `write.ts` and `verify.ts` lost their local senders, `setVerifySleep` and the second `requestToken`. `plain()` turns every `Uint8Array`/`Buffer` into base64 before `JSON.stringify`, so the token hashes binaries as base64. `transact.test.ts` (114 lines) covers the token stability per build, a new token on rebuild, Buffer/Uint8Array equivalence, retries and the 503 shape. F-07 still holds. Residual: Info R2-I-2 |
| CR-05 | Fixed | `unknownSlot()` is `{ status: 'unknown', missing: ['rules_unavailable'] }`; the dashboard and health-status tests are updated |
| CR-06 | Fixed | `buildRabiesFacts` keeps `isRabies === true` only; tested |
| CR-07 | Fixed | `VerifyDialog.tsx` renews the key in an effect on `[selected, source, note]`, so a plain resend keeps the key and any change gets a new one. Tested |
| CR-08 / security I-1 | Fixed | The route chain sets `context.publicRoute` (`platform-route-kind` middleware). `decorateResponse` passes it to `withStandardHeaders`, which keeps `public, max-age=N` only when `publicRoute === true` and N ≤ 3600 (`PUBLIC_CACHE_MAX_SECONDS`), and uses `no-store` otherwise. The success path and `onError` both use the flag. `middleware/index.test.ts`: an authenticated route that sets `public, max-age=300` answers `no-store`; a public route over 3600 s answers `no-store` |
| CR-09 / security I-5 | Fixed | `MAX_INFLATED_BYTES` (8 MB) is shared from `catalog.ts`; `loadContent` uses `maxOutputLength`, so an oversized gzip → `unreadable_content`. Tested |
| CR-10 | Fixed | `dates.ts` `parseInstant` requires `Z` or an offset (`RangeError` otherwise) and is used by `elapsedHours`, `localDateOfInstant` and `travel/time.ts` `instantMs`. Tests in `dates.test.ts` and `time.test.ts`. All stored instants (`toISOString`) and the fixtures carry an offset |
| CR-11 | Fixed | `DEFAULT_GROUP = 'rules-editor' satisfies (typeof STAFF_GROUPS)[number]`. `RulesStalenessChecked` is logged once after the loop with `stale`, `recipients`, `written` and `failed` (and on the no-recipient path with `written: 0`). Tested |
| CR-12 | Fixed | `format.ts` formats `YYYY-MM` with `Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' })` and a no-break space; tested FR/EN |
| Security L-1 | Fixed | `SourceSchema` (`sanitiseFeedbackText`, trims, then counts 3-200 code points) is used by `LastVerifiedSchema.source` and `VerificationRequest.source`. Tests: bidi override, NUL, emoji length |
| Security L-2 | Fixed | `countryZones` refines keys with `isCountryOrTerritory` (`unknown_country` on the key path) and caps entries at `countryZonesMax` 300. Tested. The seed and the dev `2026.1` only use valid codes, so `loadContent` of the published version is unaffected |
| `tests` follow-up (RulesInvariantBroken, RulesCatalogTooLarge) | Fixed | `publish.test.ts` (+55) and `create-draft.test.ts` cover both 503 paths and their log lines |

## New code checked

- **Visual pass.** `.rules-target` (`inline-flex`, `min-height: var(--target-min)` = 44 px) is on the stand-alone links of the panel actions, DISC-4, the public page, the overview, the version view and the editor. `rules.css` is now imported by every screen that uses the class (`RulesDraftEditor`, `RulesOverview`, `RulesVersionView`, `PublicRulesPage`; the panel already had it). `RulesLink` passes `className` through. The new `rules-visual.a11y.spec.ts` covers the targets and the axe pass [NFR-022] [NFR-024].
- **`RulesRunResults` and `engine_incompatible`.** A 409 `engine_incompatible` shows `errors:reason.engineIncompatible` ("needs a software update", FR/EN present), and the other errors keep `admin.run.error`. `useRunRules` refreshes the overview on that reason, so the engine version shown is current. Tested.
- **Spec, tasks and acceptance edits.** The US-068 dev note now matches BUG-T038-1, and "7 → 6 staff actions" matches CL-26. `us-051.acceptance.test.ts` adds the booster-chain scenarios with past dates; `rabies-status.test.ts` adds archived pets (200) and a pet being deleted (404, no detail).

## Findings (round 2)

| Id | Severity | File:line | Owner | Finding | Fix |
|---|---|---|---|---|---|
| R2-01 | Low | `services/api/src/rules/rabies-status.ts` `loadRecordClassificationInputs`; `services/api/src/records/view.ts:184-190` | backend-developer | Only the rules part of the classification inputs fails safe. A failure of `loadOwnedPet` (META) or `loadRabiesFacts` (IDENT GetItem, LSI2 query) propagates and fails the whole record view. Before round 2 only the LSI2 query could fail here; META and IDENT are new failure points. This matters most on the create and update responses, where the write is already done when the view is built: the client gets a 5xx after a successful write and must replay. The route handlers also already ran `loadOwnedPet(auth.sub, path.petId)` (`records/handler.ts:126`, `:168`), so the META read is a second SC `GetItem` on every rabies record view without an owner value (2 extra reads with IDENT) [FR-063] (CL-07, CL-11) | Wrap the facts read in the same try/catch and return `context: null` (→ `unknown`, logged `RabiesEvaluationFailed { scope: 'record_classification' }`). Let the caller pass the `META` it already holds (`options.pet`, as `computeRabiesStatus` does) so only IDENT is read. Add a test where IDENT throws: the record view answers 200 with `rabiesClassification.value = 'unknown'` |

## Info (round 2, no action required)

- **R2-I-1.** The record classification uses the rules version in force **today** (its `minAgeDays`, `waitingDays`), not the version in force on the record's date, while the panel uses the version for the status date. Both are 84 and 21 in every version so far. If a later version changes them, the record view and a historical status could differ; note it for 010/011.
- **R2-I-2 (CR-04 residual).** `buildAuditItem` input errors (`AuditWriteError`) still map to 503 in `write.ts` (`auditOf`) and to 500 in `verify.ts`, `run.ts` and `publish.ts`. They are programmer errors (unknown action, empty correlation id), unreachable with valid routes. Align them when one of those files is next touched.
- **R2-I-3.** `records/view.ts` now imports `rules/rabies-status.ts` (catalogue, engine). `documents/view.ts` imports `records/view.ts` for title helpers only, so the `api-documents` bundle may now carry the engine module and its load-time marker. This is a size question only. T051 can compare the asset sizes after the next synth.

## Routing summary (round 2)

| Owner | Findings |
|---|---|
| backend-developer | R2-01 (low) |
| frontend-developer, aws-infrastructure-engineer, test-writer, technical-writer | none |

Merge rule: no blocker for T047. Fix R2-01 in this pass or list it in the PR body as a carried low finding.
