# Security review: 005-health-records-dashboard (T035)

Date: 2026-12-26 · Requirements: NFR-009, NFR-010, NFR-013, NFR-014 (also FR-073, CL-02, CL-08, CL-09, CL-10, CL-21, R-16) · Executor: aws-iam-security-engineer · Scope: `git diff b6eff9a..HEAD` (branch `005-health-records-dashboard` at 1c96c2b)

## Verdict: CHANGES_REQUESTED

The access control, the query construction, the rendering, the logs and the `api-records` grant are sound. One finding blocks the merge: **S-1**, a missing IAM action on the `notification-sweep` role. That role now runs the 005 dose chain, and one branch of the chain needs `dynamodb:ConditionCheckItem`, which the role does not have. The fix is one line in CDK. The boundary already allows the action, so no `apply-iam.sh` run and no re-bootstrap are needed. S-2 to S-4 are Low and do not block the merge. Fix them in this PR or record them as follow-ups.

| ID | Severity | Blocking | Topic | Owner |
|---|---|---|---|---|
| S-1 | Medium | yes | Sweep role lacks `dynamodb:ConditionCheckItem` for the dose chain `check` variant | aws-infrastructure-engineer (+ aws-iam-security-engineer for the changelog) |
| S-2 | Low | no | Free texts (`notes`, `reason`, `stopReason`, complete `notes`) accept control characters (CL-02). The appointment series title copies `reason` with its line breaks into emails | backend-developer |
| S-3 | Low (product) | no | Appointment reminder emails carry the visit `reason` (series title, CL-10). Email is on by default | se-architect (owner decision) |
| S-4 | Low | no | Cross-account registry gaps: the dose and appointment detail read, unsnooze, appointment snooze and the series routes on managed series | test-writer |
| I-1 to I-4 | Info | no | Hardening notes | see below |

## S-1 (Medium, blocking): the dose chain step fails with AccessDenied on its `check` variant

- **Where**: `infra/lib/constructs/reminders.ts:121-133` (the sweep grant: Get, BatchGet, Query, Put, Update, Delete, BatchWrite; the comment on line 131 lists the per-item actions of `TransactWriteItems` as "Put/Update/Delete" and leaves out ConditionCheck). The code path is in `services/api/src/reminders/doses.ts:525` (`moveChain`): when the Put of the next dose occurrence fails because a pending one already exists, the retry swaps it for `checkPendingOcc` (`doses.ts:283-292`, a `ConditionCheck`). `advanceDoseChain` is called by `notifications/sender.ts` (`registerDoseChain`) inside the `notification-sweep` Lambda.
- **Evidence**: the synthesized `RemindersSweepFunctionServiceRoleDefaultPolicy` (cdk.out Dev-Workflows) has no `dynamodb:ConditionCheckItem`. `api-reminders` and `api-records` both have it. DynamoDB authorizes each item of a `TransactWriteItems` call with its own action (`PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem`). If one item is denied, the whole call fails with `AccessDeniedException`.
- **Failure scenario**: the series is at `currentSeq = k`, and a pending `OCC k+1` already exists (a state the engine handles on purpose: "an existing pending next becomes a ConditionCheck"). The sweep processes the entry of dose k. `moveChain` attempt 1 fails on the Put and retries with the ConditionCheck. That attempt fails with AccessDenied, the sender logs `DoseChainAdvanced { outcome: 'error' }`, and the chain stays at k. No further dose notifications go out for that course until the owner's next course action or dose mark re-seeds it. For a medication course, that is a silent loss of the dose reminders (FR-072). The unit tests use the in-memory table, which ignores IAM, so they cannot catch this. The T027 reconciliation said the sweep IAM was "identical" to 004 and closed the question. That conclusion was wrong for the new code path.
- **Fix**: add `'dynamodb:ConditionCheckItem'` to the sweep `allow(...)` list in `infra/lib/constructs/reminders.ts` and correct the comment to "Put/Update/Delete/ConditionCheck". Add an assertion in `infra/test/stacks/workflows-stack.test.ts` (or the reminders construct test) that the sweep policy contains `dynamodb:ConditionCheckItem`. Both env boundaries already allow `dynamodb:*Item` on `table/truffe-pet-health-<env>-*`, and CFN part 4 does not change. Add a changelog row to `iam/README.md` that says "no apply needed".
- **Owner**: aws-infrastructure-engineer (CDK + test); aws-iam-security-engineer (README changelog row, and a correction note in iam-reconciliation.md).

## S-2 (Low): control characters are accepted in free texts, and the appointment title keeps line breaks

- **Where**: `packages/shared/src/api/records.ts:162-163` (`freeText` and `NotesText` check the length only), used by `reason` (line 381), `StopCourseInputSchema.reason` (line 534), `CompleteAppointmentInputSchema.reason`/`notes` (line 542 and below) and every `notes`. The schema-level `DosageTextSchema` (line 345) also checks the length only. The service refuses control characters in `dosageText` (`services/api/src/records/courses.ts:254, 388`), but nothing does the same for the other free texts. The appointment series title snapshot is `reason` (`services/api/src/records/appointments.ts:79-88`, trimmed but with internal line breaks kept). The 004 `ReminderTitleSchema` (`packages/shared/src/api/reminders.ts:115-125`) refuses control characters in every other series title.
- **Probe** (tsx against the shared schemas): `notes: 'a\u0000\u001b[31mb'`, `reason: 'a\u0007'`, stop `reason: '\u0000'` and complete `notes: '\u0000'` are all **ACCEPTED**. CL-02 says free texts "contain no control characters (issue `invalid_characters`)".
- **Scenario**: (a) NUL, ESC or bidi-control bytes are stored and later come back in exports (003/011), future PDFs (007) and CloudWatch or CLI views of raw items when an operator inspects a record (terminal escape injection on an operator console). (b) A planned visit with `reason = "Bilan\nOpen in Truffe: https://example.invalid"` becomes the series title, and the plain-text part of the reminder email (`services/api/src/notifications/templates.ts:219`) renders it as a separate, link-looking line. Today only the owner can do this, to their own inbox (self-injection), but the same field will be filled by AI import (007) from third-party documents. The HTML part is escaped (`escapeHtml`) and React renders text only, so there is no XSS.
- **Fix**: give `freeText` the same control-character rule as `lineText`, with `\n` and `\r` allowed (`/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/`, issue `invalid_characters`). Move the dosage check into `DosageTextSchema` so the contract and the shared schema match the service. In `appointmentTitle`, collapse whitespace runs (`/\s+/gu` to one space) before truncating, so the series title keeps the 004 single-line invariant. Add unit cases in `packages/shared/src/api/records.test.ts` and `appointments.test.ts`.
- **Owner**: backend-developer.

## S-3 (Low, product decision): the visit reason travels in appointment emails

- **Where**: CL-10 sets the appointment series title to "`reason` or the visit-type label". Appointment series default to `channels ['inapp', 'email']`. The reminder email body shows the title (`templates.ts:219`, 248).
- **Scenario**: the owner types "Biopsie masse abdominale (suspicion tumeur)" as the reason of a planned visit. With no further action, that text is sent by email (`reason` is ≤ 500 characters, truncated to 120 in the title) and sits in the mail provider's storage and on lock-screen previews. The brief asked to confirm that emails carry no notes, conditions or vet names. That holds: `reason` is none of these. But it is health free text of the same sensitivity as notes. This follows the spec, so it is not a code defect.
- **Fix (pick one, owner decision)**: keep it as specified and say so in the privacy notice. Or use the visit-type label as the series title and keep `reason` on the record only. Or use the label in the email only (needs a separate email-title field).
- **Owner**: se-architect (spec change if the owner chooses a different behaviour), then backend-developer.

Dose emails (the FR-073 check): `sender.ts` reads the series with the projection `PK, SK, state, status, name, title, dueDate, dueTime, snoozedUntil, ownerId, kind, dosageText`. The email item carries `petName`, `title` (= the medication, a single line), `dueDate`, `dueTime` and `dosageText`, and DISC-5 is added once per email. The subject names the medication and the pet, never the dosage. The dosage goes into ICU as an argument value (never as a pattern) and is escaped in the HTML. Prescriber, notes, route, conditions, vet and clinic are not read. **Compliant with FR-073 and CL-09.**

## S-4 (Low): cross-account registry gaps on managed occurrences and series

- **Where**: `tests/acceptance/cross-account/registry.ts:301-357` (the `?kind=dose` / `?kind=appointment` entries).
- **Gap**: the most sensitive read has no entry: `GET /v1/occurrences/{id}` of a dose or appointment returns `record { title, dosageText }`. Also missing: `DELETE …/snooze` on both kinds, `POST …/snooze?kind=appointment` (allowed to the owner, so it is a real write path), and the 004 series routes (`GET/PATCH/DELETE /v1/reminders/{seriesId}`, `…/cancel`) with a dose or appointment `seriesId` (the series view carries `dosageText`). The server path is shared with the 004 entries (`loadContext` checks the series and occurrence `ownerId` before any branch, `occurrences.ts:123-152`), so this is a coverage gap, not a known hole.
- **Fix**: add these entries with `expectedStatus: 404`, plus `doseSeriesId`/`appointmentSeriesId` in `ACCEPTANCE_RESOURCE_IDS`. Keep the `openapi-005` registry-shape test green.
- **Owner**: test-writer.

## Info (no action required)

- **I-1** `services/api/src/records/repository.ts:134-150` `buildRecordItem` spreads `...input.attributes` **after** `PK`, `SK`, `entityType`, `ownerId`, `petId` and `recordId`. Today the attributes come only from fixed allow-lists (`STORED_FIELDS`, `CONDITION_FIELDS`, the course fields), so nothing can override identity fields. Spreading the attributes first would make that impossible by construction (backend-developer, any time).
- **I-2** Edits, deletes, stops and appointment actions check `pet.status === 'active'` with a strongly consistent read, then write with a record-only condition (`RECORD_CONDITION`, `repository.ts:307`). A pet marked deceased in the same millisecond can accept one last edit. The data is the owner's own and the window is tiny. Create (`putRecord`) and the 004 occurrence writes do carry the META ConditionCheck. Accepted.
- **I-3** In-app notification items copy `dosageText` into `params` (CL-09). The copy keeps the old text after a course edit or delete until the notification TTL. Account deletion purges it. This is data minimisation only.
- **I-4** `RECORDS_TABLE_ACTIONS = REMINDERS_TABLE_ACTIONS` (`infra/lib/stacks/api-stack.ts`): a future change to the reminders list silently changes `api-records`. The `api-stack.test.ts` assertions pin the records statement, which is enough.

## What was checked and passed

### Access control (NFR-010)

| Route | Guard | Result |
|---|---|---|
| `GET /records`, `GET /health-status` | `loadOwnedPet` (consistent; another owner, missing or `deleting` = 404); the timeline reads only `PK = PET#<petId>`; the cursor is HMAC-signed and bound to `sub`, pet, normalised filters and partition | pass |
| `POST /records` | `loadOwnedPet` + TransactWrite `ConditionCheck META ownerId = :sub AND status = active`; `recordId = idFromKey(sub, …)`, so no cross-owner collision; a replay compares `ownerId` | pass |
| `GET/PATCH/DELETE /records/{id}`, `/stop`, `/complete`, `/cancel`, `/doses` | `loadOwnedPet` (`requireActive` on writes: deceased or rehomed = 409 `pet_not_active`, reads allowed) + `getOwnedRecordItem` (key `PET#<petId>/REC#<recordId>`, so a record of another pet of the same owner is 404; checks `ownerId` and `entityType`); writes conditioned on `ownerId = :sub AND version`; a failed condition with a foreign or missing item = 404 | pass |
| `GET /v1/dashboard` | GSI1 on `USER#<sub>` only, plus an `ownerId === sub` filter and active pets only | pass |
| 004 occurrence routes, dose and appointment branches | `loadContext` checks the series and occurrence `ownerId` before any `managed_by_record` (409) branch, so another owner gets 404 first; snooze, reschedule and edit are refused on managed kinds; done and skip on appointments are refused; dose marks call `assertWritable` (pet active) before any write | pass |
| API Gateway | the 11 routes synthesize with `AuthorizationType: JWT` and an authorizer id | pass |

### Input validation

- Every body, query and path uses `z.strictObject` (`ownerId`, `status` on a visit patch and `__proto__` are refused with `unrecognized_keys`).
- R-16 probe: `null` on `name`, `date`, `dosageText`, `valences`, `administeredBy`, `visitType`, `schedule`, `end`, `status`, `conditionType` and `doseEmails` is refused; `''` or blank on `medication`, `dosageText` and `name` is refused (`required`). Only optional fields are clearable (`product`, `notes`, `route`, `rabiesClassification`, …). A planned visit with `time: null` is refused by `plannedIssues`, and echinococcus `time`/`vetName`/`clinic` are re-checked on the merged record.
- DynamoDB expressions: every attribute name goes through `ExpressionAttributeNames`, and update names come from fixed allow-lists, never from body keys. The search runs `contains(#searchText, :wN)` with bound values (≤ 50 words from `q` ≤ 100), so `"`, `)`, `OR` and `%` are plain data. No Scan, no PartiQL.
- Rendering: no `dangerouslySetInnerHTML` in `apps/web/src`; the dosage is rendered through `<UserText>` (React text); the API client uses `encodeURIComponent` on ids and `URLSearchParams` on queries. Emails: `escapeHtml` on every interpolation, and the dosage is an ICU argument value.

### Logs (CL-21, NFR-014)

- Every `logger.*` call in `records/*`, `reminders/{doses,dashboard,occurrences}` and `notifications/{materialise,sender}` carries ids, categories, counts, outcomes and `errorName` only.
- The error handler logs 5xx errors through `sanitizeError` (drops `Item`, `Attributes` and `CancellationReasons[].Item`) and 4xx errors as code and status only. The timeline logs never include `q` or the cursor.
- `services/api/src/records/log-hygiene.test.ts` passes.

### Least privilege of `api-records`

- Role (synthesized, dev): trusted by `lambda.amazonaws.com`, env boundary attached, `AWSLambdaBasicExecutionRole`. Grants: X-Ray `PutT*`; 8 item actions (no Scan, no PartiQL) on the table plus the literal `index/GSI1`, `index/LSI1` and `index/LSI2`; `ssm:GetParameter` on the two HMAC keys. The `email-hmac-key` is justified: the write rate limit derives the `rate-subject` subkey from it (`platform/secrets.ts`). Env holds only `MAIN_TABLE_NAME`, `APP_ENV` and the Powertools settings: no `USER_POOL_ID` and no audit table.
- The T027 reconciliation holds for `api-records`, CFN parts 1 to 4, deploy and maintainers. Its sweep conclusion is corrected by S-1.

## Validation run

- Access Analyzer `validate-policy` (profile `AdministratorAccess-704031302855`, eu-west-1, read-only): the synthesized `api-records` policy (resolved ARNs) gave **0 findings**. `iam/cdk/app-permissions-boundary-dev.json` and `-prod.json` (placeholders rendered) gave **0 findings**. Nothing was applied, and no `*-prod-*` resource was touched.
- Targeted tests (bounded): `services/api` `log-hygiene`, `handler`, `notifications/templates` and `notifications/scenarios/doses`: 4 files, 76 tests passed. `tests` contract `openapi-005` and `cross-account-registry`: 2 files, 167 tests passed.
- Schema probe: a scratch tsx script outside the repository, results quoted in S-2 and in the R-16 section. Nothing was left running, and no repository file other than this report changed.
