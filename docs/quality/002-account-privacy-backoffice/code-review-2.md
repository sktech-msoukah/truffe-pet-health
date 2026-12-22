# Code review 2: 002-account-privacy-backoffice

- **Branch**: `002-account-privacy-backoffice`, HEAD `96bb408` (review round 1 fixes). Diff read: `git diff HEAD~1` (production code under `services/api`, `apps/web`, `packages/shared`, `infra`, plus the new unit tests for the fixes).
- **Gates**: the full suite was not run (the orchestrator did, all green). I ran one check myself: a throw-away `vite build` of `apps/web` into `.tmp/` (removed afterwards). The output holds no `legalMaterialUpdate` or `deletionConfirmation` string, so the `email` namespace is out of the browser bundle (m9).
- No code changed by this review.

## Verdict: APPROVED

Both majors are fixed and correct. 8 of the 10 minors are fully resolved, and the other two (m3, m8) are resolved for the risk that mattered. The fixes add no blocker or major. The new findings below are nits and documentation follow-ups that can go with the next feature.

---

## Round-1 findings

| # | Status | Evidence |
|---|---|---|
| M1 deletion email promises a cancellation | **Resolved** | `{fr,en}/email.json` `deletionConfirmation`: "account deleted, cannot be used, data erased within 30 days, backups within 35 days, cannot be undone", and "if this was not you, contact support". This matches FR-024 (immediate disable, 30 d / 35 d) and FR-025 (a confirmation email). `deletion.ts` sends `params: {}`, and `DELETION_NOTICE_DAYS` and the UTC `formatDate` are gone. `account.json` `deletion.warning` is aligned. `templates.test.ts` asserts 30/35 and no "annul"/"cancel". See nit N4 about the wording for the inactivity trigger. |
| M2 campaign re-walks a finished bucket | **Resolved** | `jobs.ts:701`: a finished page saves `buckets[b + 1] ?? bucket` with `lastKey` removed. A stop at the top of the next iteration resumes at *b+1* from its start, which is correct. On the last bucket it saves the same bucket and then sets `completedAt` with no stop check in between. The new test covers the stop at a bucket end. The per-user marker (m3) makes the watermark an optimisation anyway. |
| m1 reauth lockout counter deleted | **Resolved** | `reauth.ts:152-162`: `SET failedAttempts = failedAttempts - 1` with `failedAttempts > 0 AND attribute_not_exists(lockedUntil)`, and only `ConditionalCheckFailedException` is ignored. Alternating a wrong code (+1) and a request with no code (+1 then -1) now gains +1 per wrong code, so the FR-008 lockout bounds TOTP guesses. The update cannot create an item (the condition fails on a missing item). Checked against `triggers/lockout.ts`: an expired lock is reset by pre-auth (`REMOVE lockedUntil`) before this runs, so the decrement still applies. Edge case (accepted): when the no-code call is itself the 5th attempt, pre-auth has already set `lockedUntil`, so no decrement happens and the user is locked. That is fail-safe. A concurrent attempt can make the decrement cancel another request's increment instead of its own, which is harmless. |
| m2 presign prefix check | **Resolved** | `exports.ts:292-295` checks `exports/${sub}/` and logs `ExportKeyMismatch` with no key. |
| m3 campaign: users who move bucket | **Mostly resolved** | A conditional `USER#<sub>/LEGALNOTICE#<type>#<seq>` marker (`jobs.ts:738-761`) stops a second email when a user moves bucket, and also covers retries and crashes. Still open (nit N1): a campaign that runs into month M+1 never visits `INACTIVE#<M+1>`, so a user who signs in during that month before their old bucket was walked is never told. |
| m4 campaign pacing | **Resolved** | `ctx.sleep(CAMPAIGN_PACE_MS = 350)` after every examined user. That is about 2.9 users/s, so about 2.9 strongly consistent RCU and about 2.9 WCU for the marker on the base table (11 RCU / 8 WCU in dev). The 8 min budget allows about 1,370 users per run, under the 15 min Lambda timeout. The code comment says "3 RCU dev limit", but the base table has 11 (3 is GSI2). Fix the comment (N5). |
| m5 export gate stuck after a failed put | **Resolved** | A failed `EXPORT#` put calls `releaseGate()` (best effort, logged) and rethrows. On an invoke failure, `Promise.allSettled([update, releaseGate()])` releases the gate even when the item update fails. In that case the item stays `pending` until the stuck-export sweep (24 h), and `requestExport` does not refuse a new request when one is pending, so the user can retry. Nit N3: the rejected update result is not logged. |
| m6 deletion of a missing PROFILE | **Resolved (code)** | `attribute_exists(PK) AND #status <> :deleting`, plus `ReturnValuesOnConditionCheckFailure: ALL_OLD` (line 160). With ALL_OLD, an existing `deleting` profile comes back with `Item` and maps to `already_deleting`, and a missing one maps to `NotFound`. The branch is now reachable and correct. The DynamoDB Local / acceptance check I asked for is not in the diff. Leave it to test-writer when DynamoDB Local is set up (it is not blocking). |
| m7 UTC dates in emails | **Resolved** | New `email-date.ts` (`emailDateTime`, profile zone with an `Europe/Paris` fallback, invalid zone caught), used by the export-ready email and the legal campaign. The deletion email no longer has a date. The inactivity warning keeps its own zone-aware `formatDate`. Consolidating it is optional. |
| m8 hidden MFA field on drift | **Partially resolved (acceptable)** | Server: `deletion-route.ts` sends `details.reason = 'mfa_code_required'`. Client: `DeleteAccount.tsx` shows the code field, an error message and focus, and has a test. Not done: `repairProfileMfa(sub, true)` on the server and session invalidation on the client. After a reload, the user gets one extra round trip before the field appears again. It is not blocking, since the user is no longer stuck. |
| m9 `email` namespace in the web bundle | **Resolved** | `webResources` / `WEB_NAMESPACES` are used by `i18n/index.ts` and `ConfigErrorScreen.tsx`, and `resources` = web + email for the API. `sideEffects: false` plus the build check above confirm the email catalogues are dropped. Only tests still import `resources`, which is fine. The CI size budget I suggested was not added (optional). |
| m10 least privilege | **Resolved (code)** | (a) `states:DescribeExecution` removed on api-account and api-admin. (b) `kms:ViaService = s3.<region>.amazonaws.com` added. (c) purge `s3:ListBucket` removed. (d) `SYS#*` removed from `ADMIN_LEADING_KEYS`. Follow-up: confirm that `iam-reconciliation.md` and data-model CL-17 / §3 no longer list `SYS#` for api-admin (se-architect, documentation only). |
| n1 acceptances 404 | **Resolved**, apart from one point | Missing profile gives 409 `TERMS_ACCEPTANCE_REQUIRED` (`consents_missing`), and a non-active profile gives 401. The `TransactionCanceledException` to 401 mapping was not added (a rare race that ends in a 500). |
| n2 every 409 seen as a version conflict | **Resolved** | Only `VERSION_CONFLICT` or 412. |
| n3 relative and fragment links dropped | **Resolved** | `SAFE_URL` allows `/path` (not `//`) and `#`, and those links render with the router `Link`. |
| n4 export README | **Resolved** | Accents fixed, and the text now says "l'archive reste disponible 7 jours dans l'application". |
| n5 `EXPORT_READY` audit | **Resolved** | `{ bestEffort: true }`. |
| n6 `setLanguage` failure in preferences | **Deferred, I agree** | Impact: one 500 followed by a 409 on retry. The profile is the source of truth for emails and the UI, and the Cognito `locale` only feeds Cognito-sent messages. The only cost is UX on a rare Cognito failure. Fix it when preferences are next touched. |

## Specific checks requested

- **Dialog keyframes** (`settings.css:137-146`): correct, and it fixes a real bug. The dialog is a native `<dialog>` centred with `margin: auto`, with no `top/left: 50%`. The old `translate(-50%, -50%)` frames, held by `animation-fill-mode: both`, pushed the dialog off-centre to the top-left. `scale(0.97)` to `none` keeps it centred, and reduced motion still turns the animation off.
- **Inactivity warning `skipped` changed to `retry`** (`jobs.ts:275`): correct, because a notice that was never sent must not start the 30-day clock. Side effect: in an environment with no SES sender, inactivity deletions never get scheduled (the attempts counter is not increased either). That is intended. It should be documented in the dev runbook so that nobody expects FR-215 to run end to end in dev without a sender.

## New findings introduced by the fixes

### Nit / follow-up

- **N1** `jobs.ts campaignBuckets` (m3 remainder): a campaign still running in month M+1 never visits `INACTIVE#<M+1>`. With the marker in place, the cheap fix is to build the bucket list up to `ctx.today` instead of `startedAt` on every run, since re-visits are now harmless. (backend-developer)
- **N2** `LEGALNOTICE#` marker (`jobs.ts:741-753`), model and lifecycle:
  - *Idempotency*: correct. A conditional put happens before the send. The marker is released on `failed` or `skipped` and on exceptions, so it is at-most-once per user and campaign. A crash between the put and the send leaves the user un-notified, which is acceptable for a notice. The job IAM has `PutItem`/`DeleteItem` on the main table.
  - *Cleanup*: the purge's `user-partition` unit deletes everything under `USER#<sub>`, so markers go with the account (verified in `purge-worker.ts purgePartition`). The export ignores it (not in `DATA_REGISTRY`), which is fine because it is system metadata.
  - *TTL*: none. That means one item of about 100 bytes per user per material campaign, kept for the life of the account. The storage is negligible, and the item also serves as evidence that the notice was sent (FR-029). Either keep it on purpose or add `expiresAt = completedAt + 3 y` to match the evidence retention. Decide and record it.
  - *Docs*: the new entity `LegalNoticeMarker` (USER partition, SK `LEGALNOTICE#<type>#<seq>`) is not in `data-model.md` or `DATA_REGISTRY`. The cross-account registry contract test did not catch it. Add it to the data model (dynamodb-data-modeler) and register it as `purge: user-partition, export: no`.
- **N3** `exports.ts` invoke-failure path: `Promise.allSettled` drops a rejected item update without a log. Log `ExportFailMarkFailed` (name only) so that the orphan `pending` item can be traced. (backend-developer)
- **N4** `deletionConfirmation` copy: the same template goes out for the `inactivity` and `support` triggers. For inactivity, "If you did not request this, contact support" fits poorly, because the user was warned and did not request anything. Consider a short variant (`deletionConfirmationInactivity`), or wording such as "If you did not expect this...". Optionally add a sentence saying the address can be used again for a new account (FR-025, second half). (backend-developer + copy)
- **N5** `jobs.ts:60` comment "inside the 3 RCU dev limit": the base table has 11 RCU in dev, and 3 is the GSI2 figure. Correct the comment. (backend-developer)
- **N6** `DeleteAccount.tsx`: on `mfa_code_required`, also invalidate the session/account query, and on the server call `repairProfileMfa(sub, true)` (the remainder of m8). (frontend-developer, backend-developer)

## Summary

Verdict **APPROVED**. M1 and M2 are resolved, minors 8/10 resolved and 2 mostly resolved, nits 5/6 resolved and n6 deferred (agreed). There are 6 new nits and documentation items (N1-N6), none blocking.
