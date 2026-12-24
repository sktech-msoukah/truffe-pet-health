# 004 Reminders, calendar and email: code review (T038)

- **Reviewer:** code-reviewer (opus)
- **Date:** 2026-12-24
- **Scope:** `git diff main...HEAD` (6 commits, waves 1 to 4, T002 to T037) plus the working tree (acceptance, contract and e2e tests, runbook). 245 files, +33,232 / −218.
- **Inputs:** `orchestrator-notes.md` (R-1 to R-16), `specs/004-reminders-calendar-email/data-model.md` §2.3 to §2.8, §5, §9 (F-01 to F-16), plan, tasks.
- **Not reviewed:** the label-in-name accessibility fix in progress (`NotificationBell`, `DayCell`, `CalendarItem`), as the orchestrator asked. IAM least privilege and the public unsubscribe route belong to T040; spec coverage belongs to T039.

## Verdict: CHANGES_REQUESTED

There is no blocker. Two findings are **major**:

- CR-01: the calendar shows a ghost duplicate for every rescheduled future occurrence (R-1).
- CR-02: one failing or in-flight user group stops every later slot for every user. The stop lasts up to 24 h for a failing group and 15 min for an SES timeout.

Fix CR-01 before the merge (T042). CR-02 needs a short design decision (se-architect / dynamodb-data-modeler) and then a small sender/sweep change. The orchestrator may accept it as a tracked follow-up if the owner agrees. Everything else is minor or nit.

## Quality gates run (read-only)

| Gate | Result |
|---|---|
| `vitest run src/notifications src/reminders src/identity/mail src/pets/pet-purge-worker.test.ts src/platform/ddb-reserved.test.ts` (services/api) | **33 files, 626 tests passed** (29 s) |
| Static scan of every `*Expression` literal in the 004 backend sources against the 573 reserved words (`platform/ddb-reserved.ts` list) | **0 bare reserved words** |
| `grep ScanCommand / ExecuteStatement / PartiQL` in 004 sources | **none** |
| `grep localStorage / sessionStorage / indexedDB / document.cookie` in 004 web sources | **none** |
| `grep style= / .style. / setProperty( / innerHTML` in 004 web sources | **none** |

I did not run the full typecheck, the build or `cdk synth`. The orchestrator runs them once per wave.

## Focus checklist

| Focus point | Result | Evidence |
|---|---|---|
| ddb-errors usage | Pass | Every read of a condition-failure item goes through `platform/ddb-errors.ts`: `sweep.ts:152` (`conditionFailedItem`, lease `ALL_OLD`), `write.ts:108` (`cancellationReasons`), `series.ts` replay, `occurrences.ts:620-626`, `centre.ts`, `pet-purge-worker.ts`. The remaining `error.name === 'ConditionalCheckFailedException'` tests (`sender.ts:221`, `sweep.ts:151/184/204`, `materialise.ts:405/563`, `ses-events.ts:125`, `unsubscribe.ts:73`) only test the name and read no item, which is correct. Nit CR-14 |
| Reserved words aliased | Pass | `#status`, `#state`, `#slot`, `#tz` (`timeZone`), `#localTime`, `#name`, `#lang`, `#version`, `#reason`, `#at`, `#kind`, `#channels`, `#attempts`, `#outcomes` everywhere (`sender.ts:297-304, 361-366, 479-480, 635-645, 713-714`, `series.ts:440`, `occurrences.ts:610-611`). Static scan clean. 23 of the 27 notification and reminder test files call `expectAllCommandsSafe`. The 4 that do not (`view.test.ts`, `listeners/pet-status.test.ts`, `templates.test.ts`, `unsubscribe-token.test.ts`) send no DynamoDB command of their own |
| No Scan | Pass | Only `GetItem`, `BatchGetItem`, `Query`, `Put/Update`, `TransactWrite`, `BatchWrite` on documented keys |
| No deny caching | Pass | Every refusal comes from a fresh read: the override cap is a `ConsistentRead` COUNT (`occurrences.ts:234-262`), the META check sits in the transaction (`occurrences.ts:182-200`), the pet ownership and active check is a `ConditionCheck` (`series.ts:437-445`), and the sender re-reads the profile, the entries, the occurrences, the series and the pets with SC (`sender.ts:291-306, 247-278`). The only module cache is the HMAC subkey (5 min, `secrets.ts`), which is not a decision. The calendar reads the owner context with `consistent: false` (`calendar.ts:123`), but only for the time zone; nothing is refused from it |
| Id26 | Pass | `notificationIdAt` (`packages/shared/src/model/keys.ts:359`): 10 Crockford time characters plus 16 Crockford characters of SHA-256 (80 bits), deterministic on `(at, dedupeKey)`. The dedupe keys follow data-model §2.5: `<entrySK>#<slot>` (`sender.ts:824`), `export#<exportId>` (`export-worker.ts`), `security#<event>#<eventId>` (`security.ts:46`). The hand-written SHA-256 is checked against `node:crypto` in `keys.test.ts:760-769`. Nit CR-13 |
| Idempotency: done | Pass | `doneKey = base64url(sha256(sub#key))[0..22]` (`occurrences.ts:265`), compared in constant time (`occurrences.ts:267-272`), replay at `:442` and `:551`. The client uses one key per submission and reuses it on retry (`apps/web/src/api/reminders.ts:79-95`, `DetailPanel.tsx:106`) |
| Idempotency: create | Pass | `seriesId = idFromKey(sub, 'reminder', key)`, `attribute_not_exists(PK)`, the replay reason wins (`series.ts:381, 457-460`), and the replay re-syncs the entries so a crash after the commit heals |
| Idempotency: sweep | Pass, see CR-02 and CR-03 | The lease is conditioned on `leaseUntil < now`, `advance` on `lastSlot = :old AND leaseOwner = :me`, and `release` on the owner (`sweep.ts:123-206`). A slot is never advanced past an unfinished group (`sweep.ts:348`) |
| Idempotency: sender markers | Pass, see CR-04 and CR-05 | The `attribute_not_exists` put, the `failed → sending` condition `attempts < 3`, finalising from `entrySks` and the F-08 guard on every entry write all match §2.4 (`sender.ts:337, 495-590, 992-1032`) |
| No inline styles | Pass | none found |
| No new browser storage | Pass | none found; the calendar filter is stored server-side (`CALFILTER`) |
| Logs: no PII, no emails | Pass | 004 logs carry counts, ids, `errorName` and slot strings only: `SweepRun`, `SenderGroup`, `SweepGroupFailed`, `StuckSending` (`slot`), `EntriesReplaced` (pet, series and seq ids), `SesEventProcessed` (reason and counts; recipients are HMAC-hashed), `EmailRemindersUnsubscribed` (no fields). The mailer logs `template`/`label` and `errorName`, never `to` or the SES message text (`mailer.ts:130-141`). `skipReason`, `notes` and titles are never logged |

## Focus reviews

### Sweep and sender against data-model §9

| Finding | Status in code |
|---|---|
| F-05 (a) failed-email retry | Implemented. `requeue` moves only `GSI2PK/GSI2SK` and `retrySlot`; `slot` is kept and the `#status = :pending AND #slot = :slot` guard stays (`sender.ts:389-423`). The retry run groups by the planned slot (`eff`) and takes `failed → sending` on the planned marker (`sender.ts:763-767, 911-918`). The retry stops after 3 attempts or when the slot is more than 24 h old (`sender.ts:986-988`) |
| F-05 (b) page split | Implemented. The open group is carried across GSI2 pages and flushed on a user change or at the end of the walk (`sweep.ts:236-292`). A budget stop happens before a group is flushed, so a group is never split |
| F-06 answered vs unknown | Implemented. `answeredBySes` = an `$metadata.httpStatusCode >= 400` is present (`mailer.ts:25-29`); a timeout or abort leaves `sending` (`sender.ts:974-983`); a `sent`/`skipped` marker with pending entries is finalised from `entrySks` without SES (`sender.ts:1005-1016`). See CR-04 |
| F-08 overwrite race | Implemented on `finalise`, `requeue` and `moveEntry` (`sender.ts:337, 360, 400, 439`). A failed guard counts as `replanned` and leaves the new plan alone |
| F-09 pacing and grouped writes | Implemented. `groupPace` runs before every group and `sendPace` before every SES call (`sender.ts:628, 956`); in-app delivery is one grouped transaction of ≤ 99 puts plus `COUNTERS` (`write.ts:125-175`) |
| Lease and watermark (§2.8) | Matches. The lease is 270 s, the budget 240 s and the Lambda timeout 290 s, and the schedule runs every 300 s, so runs do not overlap. The held-lease backlog check reads `ALL_OLD` (`sweep.ts:302-305`). A lost lease raises `LeaseLostError` after the `finally` release |

### Calendar projection (R-1)

Confirmed. See CR-01 for the severity and the fix.

### R-11 (first-sweep seeding)

Confirmed. See CR-03. The impact is low. The fix is one `if_not_exists` in the lease update, so I recommend doing it now.

### Mailer `deliver()` (R-8)

`send()` behaves as before:

- `send()` is `deliver()` reduced to its `outcome` (`mailer.ts:221-227`).
- A config failure still gives `'failed'`; `NO_SENDER` and `NOT_ALLOW_LISTED` still give `'skipped'`.
- The same logs and metrics are emitted, and the timeout and abort signal are unchanged.

The template request type is still accepted, and all 8 `send()` call sites are unchanged: `account/deletion.ts:231`, `email-change.ts:153`, `export-worker.ts:493`, `jobs.ts:257/810`, `admin/users.ts:323`, `mfa.ts:116`, `password.ts:68`. The changed lines in those files only add `notifySecurityEvent`, which is best effort and never fails the request (`security.ts:39-60`). `getMailer` and `getDetailedMailer` share one instance. `EMAIL_TEMPLATE_NAMES` excludes the 004 groups (`templates.ts:13-23`). Nit CR-12 (log and metric names).

### ESM bundle risks

- `ESM_REQUIRE_BANNER` (`infra/lib/constructs/app-function.ts:70-80`) defines `require` (createRequire), `__filename` and `__dirname`. The new sweep, `ses-events` and `api-reminders` functions are `AppFunction`s, so they inherit it.
- No 004 source uses `__dirname`, `__filename`, `createRequire` or `require(`.
- `infra/scripts/check-bundles.mjs` imports every synthesized `.mjs` asset in a clean Node ESM child process (fake credentials, dead endpoints, template env values) and checks that the handler export is a function. So it **would catch** what broke 003: `__dirname` or `require` read at init, a top-level throw, or a native module that fails to load.
- It **would not catch** a CJS global or a dynamic `require` of an external module reached only inside the handler at invocation time. It also checks only the last synth in `infra/cdk.out` (`synth:all` runs dev, prod and domain into the same folder). See CR-11.

## Findings

| ID | Severity | File:line | Finding | Fix | Owner |
|---|---|---|---|---|---|
| CR-01 | **major** | `services/api/src/reminders/calendar.ts:174-197`; `occurrences.ts:588-630` (`materialise`) | **R-1 confirmed.** `materialisedSeqs` is built only from the occurrence items whose `dueDate` falls in `[from, to]` (the GSI1 agenda range). A projected occurrence (seq > `currentSeq`) that was materialised with a new `dueDate` outside the range (reschedule, `this` override) is projected again at its original date. The user sees a ghost duplicate. Acting on the ghost hits `attribute_not_exists` and gets a 409 or acts on the real item. It is visible in every month and week view after a common action (moving a future vaccine date), so it is more than cosmetic. [FR-083, FR-088] | **Preferred (needs dynamodb-data-modeler sign-off):** keep `materialisedSeqs` (NS, ≤ 50 by the F-11 cap) on the series item. Change the series `ConditionCheck` in `materialise()` into an `Update` with `ADD materialisedSeqs :seq` and the same condition (`#version = :v AND #state = :active`). Do **not** bump `version`, so the If-Match of other projected occurrences still holds. The cost is about the same (a ConditionCheck is already billed as a write, plus 1 GSI1 WCU). The calendar unions `series.materialisedSeqs` into the set (`calendar.ts:191`). Seqs ≤ `currentSeq` are ignored, so no pruning is needed; split/`following` carries or drops the set. **Alternative (no model change):** for each listed series with an override, one `Query PK=PET#, SK BETWEEN OCC#<sid>#<currentSeq+1> AND OCC#<sid>#999999` with `ProjectionExpression seq` (the pattern of `assertOverrideCapacity`), at ≤ 50 items, about 1 RCU each. Add a calendar test: reschedule seq 3 from February to April, read February, and seq 3 must not appear | backend-developer (+ dynamodb-data-modeler for the attribute) |
| CR-02 | **major** | `services/api/src/notifications/sweep.ts:338-352` (`break` at `:348`); `sender.ts:974-983, 1017-1024` | **Head-of-line blocking.** The slot stops at the first group that throws or reports `in_flight`, and so do **all later slots** for every user. The watermark is a single `lastSlot`, so that part is by design, but the effects are large. (a) A persistent per-group error (a malformed entry or occurrence ref, a profile value that `computeSend` rejects, a bug) stops all notifications until the slot leaves the 24 h window (`sweep.ts:318-322`). Then every entry of the window is processed in one burst, and the entries of the poisoned slot are lost. (b) One SES timeout (2 s, `SES_TIMEOUT_MS`) leaves a `sending` marker, and every user waits 15 min until it turns `stuck`. The CD-2 alarm fires in both cases, so this is an availability and timeliness issue (NFR-006, CL-18 "within the slot") rather than silent loss | Do not hold the global watermark for one user. **(a)** On a group error, the sweep calls a small sender helper that re-queues that group's pending entries to `nextSlotAfter(now + 5 min × 2^k)` through `GSI2PK` only (the F-05 mechanism, `requeue`), counted in a new `groupFailures` attribute. After 3 failures or at 24 h the entries become `skipped: SENDER_ERROR`. Then the slot advances. **(b)** On an unknown SES outcome, re-queue the entries to the slot 15 minutes later instead of `in_flight`. There the existing `sending` rule turns them `stuck` (alarm, never resent) without holding anyone else. Keep `in_flight` only for a marker that another live run holds. Needs a short note in data-model §5.4 (se-architect or dynamodb-data-modeler), then the code and tests (`sweep.test.ts`: a poison group in slot N does not stop slot N+1) | backend-developer (design: dynamodb-data-modeler) |
| CR-03 | minor | `sweep.ts:318-322`, `sweep.ts:168-172` | **R-11 confirmed.** With no `lastSlot`, the run seeds `from = slotFloor(now − 5 min)` in memory only. If that first run fails or holds its first slot, nothing is written, and the next run seeds again from **its** previous slot, so the first slot is skipped for good. This happens once per environment and only for entries due in the first 5-10 minutes after the first deploy | Persist the seed when the lease is taken: add `lastSlot = if_not_exists(lastSlot, :seed)` to the lease `UpdateExpression` (`sweep.ts:131`), and drop the `attribute_not_exists(lastSlot)` branch of `advance`. `ALL_NEW` already returns it. This is the "seed only after a successful slot" behaviour R-11 asks for. Update test `sweep.test.ts:88` | backend-developer |
| CR-04 | minor | `sender.ts:1019`, `sender.ts:571` | The 15-minute `StuckSending` age is measured from `marker.at` (creation). `retryMarker` (`failed → sending`) updates `updatedAt` but not `at`. A retry attempt (about 10 or 15 min after `at`) whose outcome is unknown is therefore declared stuck at the next run, not 15 min later. The alarm fires early and the slot advances early. The email is still never resent, so NFR-006 holds | Measure from `updatedAt ?? at` (project `updatedAt` in `readMarker`, `sender.ts:479`) | backend-developer |
| CR-05 | minor | `sender.ts:647-652`; `sender.ts:1007-1014` | **Early delivery on a stale GSI2 read.** The sender keeps every SC-read entry that is `pending` and not expired, whatever its current slot. Suppose an entry is moved to a future slot by AP-21 or `replaceEntries` between the sweep's eventually consistent GSI2 query and the sender's BatchGet. It is then delivered now (its `computedWith` already matches, so it is not stale), with `eff` = the future slot. The marker `SENT#<future>#email` is created early, and at that future slot the user's other entries find a `sent` marker that does not list them. They are settled `skipped:NOT_PENDING` (`:1014`) and their email is lost. The window is short (GSI propagation, usually under a second), so the likelihood is low | Project `retrySlot` and drop entries whose `(retrySlot ?? slot) > slotFloor(now)` (the sweep only queries slots ≤ the current one). Optionally, in `handleExisting`, give the `other` entries their own email when the marker is `sent` and the slot is still current, instead of `NOT_PENDING` | backend-developer |
| CR-06 | minor | `infra/lib/constructs/reminders.ts:160` | **R-13 still open.** The sweep schedule role trust has `aws:SourceAccount` but no `aws:SourceArn` (`arn:aws:scheduler:eu-west-1:<acct>:schedule/truffe-pet-health-<env>-jobs/*`). Confused-deputy hardening only | Add `ArnLike aws:SourceArn` beside `aws:SourceAccount`, plus a template assertion in `infra/test/constructs/reminders.test.ts`. T040 tracks it too | aws-infrastructure-engineer |
| CR-07 | minor | `services/api/src/identity/mail/mailer.ts:179` (`allowList.size > 0 && …`) | **R-14:** an empty dev allow-list means "send to everyone". Today nothing is sent (no SES identity), but once SES is enabled in dev, every dev account would receive reminder emails | For T040: either set `EMAIL_ALLOW_LIST` in `infra/config/dev.ts` before the dev SES identity exists, or give the mailer an `emptyAllowListMeans: 'nobody'` option for dev | aws-infrastructure-engineer (decision in T040) |
| CR-08 | minor | `services/api/src/reminders/occurrences.ts:234-262` | The 50-override cap is a COUNT query outside the transaction. Two concurrent materialisations at 49 can both pass and reach 51. F-11 accepts the COUNT design, and the split transaction has margin (55 items, ≤ 100), so the only effect is a cap that is slightly soft | Accept, or move to a counter on the series once CR-01 (preferred option) adds `materialisedSeqs`: the condition `size(materialisedSeqs) < :cap` in the same `Update` makes the cap exact at no extra cost | backend-developer |
| CR-09 | minor | `sender.ts:1005-1015` | `handleExisting` on a `skipped` marker passes `marker.reason ?? skipReason`. When the marker is `skipped: TEST_CAPTURE` (dev test mode on a real slot), a later real run for that user and slot finalises the real entries as `skipped:TEST_CAPTURE`. This is dev only: the test mode is gated by `ALLOW_CLOCK_OVERRIDE`, and an infra test asserts it is absent in prod | Document in the runbook that test mode consumes the slot for that user, or write test-mode markers under a distinct SK (`SENT#<slot>#email-test`) | backend-developer |
| CR-10 | nit | `sweep.ts:249-251` | A `stuck` group never sets `held`, so the slot advances. That is right, because the email is never resent. But the entries stay pending with their `GSI2*` in a slot that will not be read again and disappear at TTL (+30 d), and nothing records them as `skipped` | Optional: once stuck, finalise the entries as `skipped: SES_UNKNOWN` (keep the marker `sending` as evidence) so the entry state matches reality for NFR-006 debugging | backend-developer |
| CR-11 | nit | `infra/scripts/check-bundles.mjs:142`, `.github/workflows/ci.yml:73-83` | The check runs once on `infra/cdk.out` after `synth:all`, which writes dev, prod and domain into the same folder, so only the last synth (dev + domain) is checked. Bundles are the same code, but prod-only environment values are never imported. Import-only, so lazy `require`/`__dirname` on an invocation path is not covered (the banner makes both defined anyway) | Synth each variant to its own `--output` and pass each to the script, or document the limit in the script header | aws-infrastructure-engineer |
| CR-12 | nit | `services/api/src/identity/mail/mailer.ts:131, 138, 214` | Reminder emails are logged and counted as `SecurityEmailSent/Skipped/Failed`. The platform runbook queries (`platform-foundation.md:939, 1100`) and any dashboard on those names now mix in reminder traffic (from another log group, but the same metric namespace) | Emit `event: 'ReminderEmail*'` (or a `category` dimension) when the request is a `RenderedEmailRequest` | backend-developer |
| CR-13 | nit | `packages/shared/src/model/keys.ts:283-350` | About 70 lines of hand-written SHA-256 in the shared package (library-first rule). It is correct (cross-checked with `node:crypto` in tests) and there is probably a reason (it runs in the browser too, without WebCrypto async) | Consider `@noble/hashes/sha2` (audited, sync, isomorphic, tree-shakable) and delete the local copy | backend-developer |
| CR-14 | nit | `sweep.ts:151, 184, 204`, `materialise.ts:404-406, 562-566`, `sender.ts:219-221`, `unsubscribe.ts:73`, `ses-events.ts:125` | Five local copies of "is this a `ConditionalCheckFailedException`" in three styles | Add `isConditionalCheckFailed(err)` to `platform/ddb-errors.ts` and use it | backend-developer |

## Positive observations

- Sweep and sender follow data-model §2.4, §2.8 and §5.4 to §5.5 closely, and the module headers say which spec rules each block implements.
- The F-08 guard is applied to every write of an entry, and a failed guard is counted (`replanned`) rather than treated as an error.
- `deliver()` is additive and typed as a discriminated union, so callers cannot ignore `answered`.
- The reserved-word guard (`platform/ddb-reserved.ts` + `expectAllCommandsSafe`) is wired into 23 of the 27 notification and reminder test files (and the touched 001-003 suites) and turns the 003 lesson into a test failure.
- `check-bundles.mjs` is a solid answer to the 003 incident: isolated child process per bundle, no AWS reachable, and a timeout on hangs.
- The web side has no inline styles and no browser storage, and it uses one idempotency key per submission with reuse on retry.

## Routing summary

| Owner | Findings |
|---|---|
| backend-developer | CR-01 (with dynamodb-data-modeler), CR-02 (design note first), CR-03, CR-04, CR-05, CR-08, CR-09, CR-10, CR-12, CR-13, CR-14 |
| aws-infrastructure-engineer | CR-06, CR-07 (decision in T040), CR-11 |
| test-writer | the tests named in CR-01, CR-02, CR-03 and CR-05, if backend-developer does not add them with the fix |
| frontend-developer | none |
