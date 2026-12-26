# 005 code review (T033)

- **Scope**: `git diff b6eff9a..HEAD` on branch `005-health-records-dashboard` (HEAD `1c96c2b`): 319 files, +42,089 / -266. Backend (`services/api/src/{records,reminders,notifications}`), shared (`packages/shared/src/{api,records,time,model}`), web (`apps/web/src/{records,dashboard,calendar,pets,components/ui}`), infra (`api-stack.ts`, `check-bundles.mjs`).
- **Read first**: tasks.md global rules, plan.md, data-model.md §10.9 (A1-A12), spec.md CL-09, orchestrator-notes.md R-1..R-23. Settled decisions were not reopened.
- **Reviewer**: code-reviewer (opus). Read-only on code. Nothing was committed, and nothing was left running.
- **Date**: 2026-12-26

## Verdict: **APPROVED** (with follow-ups)

There are no blockers and no majors. I found four minor defects and three nits. Each one was checked by code trace against the emulated or real DynamoDB conditions, and none breaks a requirement on the normal path. The two dose-chain minors are narrow race windows (milliseconds). The re-seed gap in `stopCourse` deviates from the CL-09 text, but it heals on the next course write or dose mark. They can land as follow-ups before T037, or right after it at the orchestrator's choice.

## Verification runs (targeted, bounded)

| Run | Result |
|---|---|
| `services/api`: `vitest run src/records src/reminders src/notifications/scenarios/doses.test.ts src/notifications/sender.test.ts src/notifications/materialise.test.ts` | 845 / 845 passed, 0 failed |
| `services/api`: doses, doses-chain, courses, dose-races, course-lifecycle, update, log-hygiene, sweep-handler (first pass) | 178 / 178 passed |
| `apps/web`: `form-model.test.ts`, `DoseList.test.tsx` | 17 / 17 passed |
| `check-bundles` markers in the existing `infra/cdk.out` (synth of 2026-12-25 17:21) | `records.hooks-registered` present in the api-records bundle; `notifications.dose-chain-hook` present in the sweep bundles. CI runs `check-bundles.mjs` again after synth (ci.yml:83) |

## Checklist (T033)

| Item | Result | Evidence |
|---|---|---|
| Condition-failure items only via `platform/ddb-errors.ts` | OK | Every `TransactionCanceledException` and `ConditionalCheckFailed` item is read through `cancellationReasons` / `conditionFailedItem` (doses.ts:48-52, occurrences.ts, courses.ts:318, appointments.ts:220, repository.ts:272). There are no direct `.CancellationReasons` or `.Item` reads outside the test fakes. |
| Reserved words / `expectAllCommandsSafe` | OK | All 35 new or extended backend test files that touch DynamoDB call it (templates, no-interpretation and reminders/view are pure). See nit N-1 for the literal reading of the rule. |
| No `Scan` | OK | No `ScanCommand` in the slice. IAM actions have no Scan (api-stack.ts:211-224). |
| No deny caching | OK | `loadOwnedPet` is consistent by default (ownership.ts:39). Record reads use `ConsistentRead: true` (repository.ts:63, 213). |
| Id26 ids | OK | `RecordIdParamsSchema = { petId: Id26Schema, recordId: Id26Schema }` (shared/api/records.ts:183). No strict ULID check anywhere. |
| Idempotency and two-step healing | OK | Record ids and series ids derive from the key (create.ts:124; courses.ts:88 and R-14). A replay re-runs step 2 from the **stored** record (courses.ts:286-293). `createDoseSeries` replay heals the entry (doses.ts:397-410). `planAppointment` skips step 2 when the record is no longer planned (appointments.ts:155). Delete runs series first and the record last (delete.ts:61-90). Tests: `two-step-replay.test.ts`. |
| Dose chain conditions (A3-A7) | OK, two minor races (M-1, M-2) | Chain step `currentSeq = :k AND #state = :active` (doses.ts:508). Course edits `sourceRecordId = :rid` and never the series version (doses.ts:837, 913, 941, 1068-1076). `currentSeq = :k` on cut and replace. One re-read in `runCourseTx` (doses.ts:681-700). A7 re-dispatch in `markDose` (occurrences.ts:671-675). A4: one clock read shared by `nextDoseSeq` and `buildDoseEntryItem`. A12 consistent LSI1 (doses.ts:1608). |
| 004 regressions (reminders, notifications, calendar) | OK | `managed_by_record` guards on snooze/unsnooze (dose), done/skip (appointment), reschedule and edit (all managed), cancel and delete series (series.ts:773, 851). An `internal` bypass is used only by the record layer, and the 004 routes never pass it (series-routes.ts:107-127). The calendar keeps `kind: 'reminder'` for 004 series. The 004 test suites are green. |
| Explicit registrations, check-bundles markers, `sideEffects: false` | OK | `registerRecordHooks()` + `initRateLimitDeps()` at load (records/handler.ts:85-86). `registerDoseChain()` at load (sweep-handler.ts:28). Markers in `REQUIRED_MARKERS` (check-bundles.mjs:35-36) and present in the synthesized bundles. |
| One-argument Lambda handlers | OK | `withPlatform(httpRouter(routes))` (records/handler.ts:310, reminders/handler.ts:32). Clocks are injected through inputs, not as a handler parameter. |
| No inline styles, no new browser storage | OK | No `style=`, `.style.` or `setProperty(` in new web sources. The only `sessionStorage` hit is `.clear()` in a test. `storage-inventory.test.ts` is unchanged. |
| Log hygiene (CL-21) | OK | Every new log line carries ids, categories, counts, outcome codes and `err.name` only. Timeline logs counts and never `q` (timeline.ts:232). `log-hygiene.test.ts` is green. |

## Recent fixes reviewed

| Fix | Assessment |
|---|---|
| Dialog bubbled close/cancel guard (Dialog.tsx:70-79) | Correct. React dispatches the non-delegated `cancel`/`close` of a nested `<dialog>` through the React tree, so the `target === currentTarget` guard is the right test. The nested dialog's own `onCancel` still calls `preventDefault`. The backdrop guard was already target-based. Covered by e2e only (courses.spec.ts:390). See nit N-3. |
| R-16 nullable patch (shared/api/records.ts:174, 433-513; form-model.ts:283-289) | Correct. `clearable()` = `.nullable().optional()` on optional fields only. Required fields and create bodies are unchanged. `refineNotEmpty` counts `null` as a change. The server removes `null`/`''` (fields.ts:63), `zone` follows `time` (fields.ts:104-105), and `collectIssues` runs on the **merged** record, so a required `time` or vet on a vet-administered antiparasitic cannot be cleared. `rabiesClassification` was already nullable. The known edge (clearing `since` keeps the old sort date) is a recorded follow-up. |
| `markDose` re-seed on a stale chain (occurrences.ts:618-645) | Correct. A `later_today` dose triggers `reseedDoseChain` (healCurrent false). A move (`reseeded`/`ended`/`superseded`) reloads the context and re-classifies once (attempt 1). `current`/`inactive` fall through to `dose_not_current`. Errors are logged by name only, and the mark never fails because of the re-seed. |
| `updateDoseSeries` post re-read (doses.ts:949-969) | Correct for the race it targets (chain committed before the edit's post step). One residual window remains (M-2). |

## Findings

### Blockers

None.

### Majors

None.

### Minors

#### M-1 `stopCourse` does not re-seed, and the stop's series update is not conditioned on `currentSeq`, so a chain step that commits during a stop leaves one dose reminder after the stop date

- **Where**: services/api/src/reminders/doses.ts:934-946 (active, non-cut branch of `updateDoseSeries`, condition `sourceRecordId = :rid AND ownerId = :sub`); services/api/src/records/courses.ts:609-642 (`stopCourse`: no `reseedQuietly`, unlike `updateCourse` at courses.ts:479, 534).
- **Failure scenario (code trace)**: course 08:00 / 20:00. At 20:00 the sweep processes dose k (today 20:00). `advanceDoseChain` reads the series (old `courseEnd`), picks k+1 = tomorrow 08:00, and is about to commit `moveChain` (doses.ts:609-629). At the same moment the owner taps Stop with `stoppedOn = today`. `endDoseSeries` → `updateDoseSeries` reads `currentSeq = k`. `doseSlotOf(after, k)` is still inside the course, so there is no cut, and the condition has no `currentSeq`. Both transactions commit: the series is `active`, `currentSeq = k+1`, `courseEnd = today`, and occurrence k+1 is `pending` with its entry (put from the pre-stop series, doses.ts:639-647). Tomorrow at 08:00 the sender finds the series `active` and the occurrence `pending` (sender.ts:877), so it **sends a dose notification for a stopped course** (email too when `doseEmails`). The hook then ends the series. `stopCourse` runs no re-seed afterwards, which would have ended it at once (`slotK === null` → stale, doses.ts:1196-1198). This also departs from CL-09 ("every course write and dose mark re-seeds a stale chain"). The same gap leaves a stale chain un-healed after a stop during a sweep outage. `updateCourse` shortenings re-seed, so they are healed.
- **Proposed fix**: (a) in the active, non-cut branch of `updateDoseSeries`, when `patch.courseEnd` shortens the course, add `#state = :active AND currentSeq = :k` to the condition. `runCourseTx` then re-reads and rebuilds, and the rebuild takes the cut branch for k+1. (b) Call `reseedQuietly({ ..., series })` after `settleCourseTx` in `stopCourse`, as `updateCourse` does. Add a `dose-races` scenario: chain step commits between the stop's read and write, and no entry or pending occurrence remains after `stoppedOn`.
- **Owner**: backend-developer.

#### M-2 A dose-email preference change can miss the next dose entry when a chain step commits after the post re-read

- **Where**: services/api/src/reminders/doses.ts:949-969 (post re-read) with doses.ts:609-647 (`advanceDoseChain` builds the next entry from the series it read **before** its transaction; `moveChain` has no version condition, doses.ts:508). The sender uses the entry's own `channels` (sender.ts:291, 1027).
- **Failure scenario (code trace)**: the owner switches `doseEmails` off. The chain step has already read the series (channels `inapp,email`) but not yet committed. The edit commits (`channels = inapp`), and its post step re-reads the series. It still sees `currentSeq = k`, so the fix-up is skipped. The chain then commits and puts the k+1 entry with `channels = {inapp,email}`. The next dose sends **one email after the owner disabled dose emails**. Turning emails on misses one email the same way. `closeCurrentDose` is not affected, because its series version condition loses to the edit.
- **Proposed fix**: (preferred, one place) in the sender, for a dose entry, intersect `entry.channels` with the series `channels`. The series is already batch-read in step 3 (sender.ts:850-854): add `channels` to that projection. Alternative: in `advanceDoseChain`/`reseedDoseChain`, build the next entry from a fresh `getSeriesItem` after the commit.
- **Owner**: backend-developer.

#### M-3 R-15 (open for T033): editing `reason` (or `visitType` without a reason) of a planned visit leaves the appointment series and occurrence title stale

- **Where**: services/api/src/records/appointments.ts:265, 289-291 (`moved` only looks at `date`/`time`; otherwise only the record is updated). The title snapshot comes from `appointmentTitle` (appointments.ts:79-89).
- **Failure scenario**: an appointment planned with reason "Vaccin rage" is corrected to "Contrôle dentaire". The calendar item, the occurrence detail and the reminder notification and email (`title` param, sender.ts:893) still say "Vaccin rage" until the appointment is completed or cancelled. Clearing the reason (`reason: null`, R-16) also keeps the old reason in the reminder.
- **Decision for R-15**: fix in 005 (low cost). When the merged title differs from the stored series title, add a series `SET #title` (condition `sourceRecordId = :rid AND #state = :active`) and an occurrence `SET #title` (`#state = :pending`) to the `writeWithAppointment` transaction, reusing its retry. Pending entries need no change, because the sender reads the title from the occurrence.
- **Owner**: backend-developer.

#### M-4 "Skipped" on a dose with a stale `If-Match` answers 409 instead of re-dispatching, unlike "Given" (A7)

- **Where**: services/api/src/reminders/occurrences.ts:615-617 together with `etagVersionOf` (occurrences.ts:176-181: a projected dose has version 0).
- **Failure scenario (code trace)**: the dose list is loaded at 07:55 (dose k stored, version 1). At 08:00 the sender sends dose k and the chain deletes the pending k (`deletePendingOcc`, doses.ts:522), so k becomes projected (etag 0). At 08:05 the owner taps "Skipped" on k with `If-Match: 1`. `assertVersion` throws 409 `VERSION_CONFLICT` before any classification. "Given" on the same dose succeeds through the past-dose path (`dose-races.test.ts:117`). The UI shows "doseConflict" and refreshes, and a second tap works. This is inconsistent with A7 ("done/skip ... re-reads once and re-dispatches") at the moment owners usually act, right after the dose notification.
- **Proposed fix**: for a dose, accept `expectedVersion` when it matches the stored version, or when the dose is now projected (`ctx.occ === undefined`) and the client's version was the version of the stored pending dose that the chain removed. Simpler: for dose skips, skip `assertVersion` when `ctx.occ === undefined`. `markPastDose` is already protected by `attribute_not_exists`, so a concurrent mark still gets 409 with the stored dose. Add a dose-races case.
- **Owner**: backend-developer.

### Nits

- **N-1** Global rule "every attribute name in every DynamoDB expression goes through `ExpressionAttributeNames`": the dose engine and record layer still use some raw names that are not reserved words, e.g. `currentSeq`, `ownerId`, `sourceRecordId`, `GSI1PK`, `GSI1SK`, `LSI1SK` (doses.ts:507-508, 837, 913, 1103; occurrences.ts:225 inherited from 004). `expectAllCommandsSafe` passes, so this is safe today. Aliasing them would make the rule literal and future-proof. Owner: backend-developer (opportunistic).
- **N-2** R-12 import cycle `notifications/materialise.ts` ↔ `reminders/doses.ts`: both sides use the other only inside functions (ESM live bindings), and tsc, tests and esbuild are fine. **Decision**: acceptable for 005. Follow-up: move `buildDoseEntryItem` (and `doseSendOf`) to a leaf `reminders/dose-entry.ts` that depends on `materialise.ts` types only. Owner: backend-developer.
- **N-3** The Dialog nested close/cancel guard (Dialog.tsx:70-79) is covered only by Playwright (courses.spec.ts:390). A small unit test that dispatches a `close`/`cancel` event on a child `<dialog>` would pin the guard. Owner: frontend-developer.

## Settled items confirmed (not reopened)

- R-17: a single `ConflictDialog` (records/components/ConflictDialog.tsx) is used by RecordFormPage, StopCourseDialog and CompleteAppointmentDialog. `FormConflictDialog` is gone.
- R-18: calendar and dashboard "Took place" navigate to the record with `state.completeAppointment` (DetailPanel.tsx:171-175, QuickActions.tsx:166-172).
- R-1/R-9/A11: `api-records` grant on table + LSI1 + LSI2 + GSI1, with actions identical to api-reminders (BatchGetItem for A10, BatchWriteItem for the reused 004 delete loop), and no Scan (api-stack.ts:972-984).
- R-10: create and update extensions are wired by `registerRecordHooks()`.

## Return summary

Verdict **APPROVED**. Findings: M-1 minor (doses.ts:934-946, courses.ts:609-642), M-2 minor (doses.ts:949-969 / 609-647), M-3 minor (appointments.ts:265, 289-291; R-15), M-4 minor (occurrences.ts:615-617), N-1 nit (doses.ts:507-508 et al.), N-2 nit (materialise.ts:39 ↔ doses.ts:58-63; R-12), N-3 nit (Dialog.tsx:70-79).
