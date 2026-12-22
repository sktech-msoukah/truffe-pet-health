# Spec-compliance review: 002-account-privacy-backoffice, iteration 2

- Date: 2026-12-22. Reviewer: spec-compliance-reviewer. Branch `002-account-privacy-backoffice`, HEAD `96bb408` (wave 5 tests plus review round 1 fixes). Diff read: `git diff HEAD~1`.
- Inputs: `spec-compliance-1.md` (iteration 1), `code-review-2.md` (sibling review, same HEAD), spec.md, data-model.md, contracts (001 and 002), tasks.md, and the code.
- Matrix: section "002-account-privacy-backoffice" of `docs/quality/traceability-matrix.md` (updated, still provisional until T063).

## Verdict: CHANGES_REQUESTED

- 0 blockers. 1 major (new, M2-2): the `LEGALNOTICE#` marker items added by the round 1 fix are not in the data model, the entity registry or `keys.ts`. The fix is small and mechanical.
- Every iteration 1 finding is resolved except m7 (still open, minor, deferrable).
- 1 new minor (m8) and 2 nits.

## Checks

| Check | Result |
|---|---|
| format, lint, typecheck | pass (run by the orchestrator after the fixes; the lint blocker B1 and warning m1 are gone) |
| tests | pass: api 818, web 389, shared 294, contract 220, infra 748 (orchestrator) |
| `cdk synth` dev / prod | pass (orchestrator) |
| Playwright mocked e2e | running at the time of this review (T058); not counted here |

This review did not run the suites again. It is read-only on code.

## Iteration 1 findings: status

| # | Status | Evidence |
|---|---|---|
| B1 lint errors | **Resolved** | Orchestrator lint run clean. |
| M1 email dates in UTC (FR-019, CL-07) | **Resolved** | New `services/api/src/account/email-date.ts` (`emailDateTime`: profile zone, invalid or missing zone falls back to `Europe/Paris`). Used by `export-worker.ts:500` (exportReady) and `jobs.ts:769` (legalMaterialUpdate). The deletion confirmation no longer carries a date (`deletion.ts:236` `params: {}`). Tests: `email-date.test.ts:7,12`, `jobs.test.ts:489` (Pacific/Auckland, 20:00 UTC shows as 02 Dec 09:00). The other account emails already used the profile zone: email change (`email-change.ts:158`), password (`password.ts:72`), MFA (`mfa.ts:119`), post-confirmation, inactivity warning (`jobs.ts:268`). The inactivity fallback is still `UTC`, see m8. |
| m1 ExportSection hook warning | **Resolved** | Lint clean. |
| m2 acceptances missing profile | **Resolved** | `acceptances.ts:48-51`: missing profile → 409 `TERMS_ACCEPTANCE_REQUIRED` `details.reason = consents_missing`; non-active → 401. `acceptances.test.ts:141` asserts the exact status, code and reason, and that no transaction is written. Matches the contract (`TermsAcceptanceRequired`). |
| m3 `STAFF_MFA_REQUIRED` in the 001 contract | **Resolved** | `specs/001-identity-access-i18n-pwa/contracts/openapi.yaml:378`: the `disableMfa` 409 description now lists `STAFF_MFA_REQUIRED` ("added by 002"). The contract tests stay green (220). |
| m4 inactivity `skipped` counted as delivered | **Resolved** | `jobs.ts:275-277`: a `skipped` send returns `retry` before any write, so the notice attempts counter is not increased, `PURGEDUE#` is not set and no audit entry is written. The month stays blocked in the watermark (`jobs.ts:351`). Test `jobs.test.ts:150` asserts `scheduled: 0, retry: 1`, no audit and no `ACTIVITY` update. Consequence (intended, CL-13): an environment with no email sender never schedules inactivity deletions. Record it in the runbook (T060). |
| m5 FR-106 assertion (US-008) | **Resolved** | `deletion.test.ts:239` and `export-worker.test.ts:192` (`[US-008] [FR-017]`, `notify.emailReminders = false`, email still sent). |
| m6 delivered tasks still unticked | **Resolved** | T002, T006 to T010 and T045 are now `[X]`. Open: T055, T056 (reports exist; verify-and-mark), T058, T060 to T064, as expected. |
| m7 duplicated inactivity constants | **Open (minor, deferrable)** | `jobs.ts:53-60` still defines `INACTIVITY_MONTHS`, `WARNING_DELAY_DAYS`, `MAX_NOTICE_ATTEMPTS`, `CAMPAIGN_MAX_PER_RUN` next to `ACCOUNT_CONSTANTS`. |

## Points the orchestrator asked about

1. **FR-019, all account emails in the profile zone**: compliant (see M1 above). Only the inactivity warning keeps its own formatter, with a `UTC` fallback (m8). Sign-up always stores a zone, so the fallback is a corner case.
2. **FR-024 / FR-025, deletion copy**:
   - Email (`{fr,en}/email.json` `deletionConfirmation`): "account deleted, can no longer be used, data erased within 30 days, backups within 35 days, cannot be undone". There is no date and no offer to cancel. `templates.test.ts` `[FR-025]` asserts 30/35 and no "annul"/"cancel" in both languages.
   - UI (`{fr,en}/account.json` `deletion.warning`, shown by `DeleteAccount.tsx:124`): "permanent, cannot be cancelled, disabled immediately, 30 days / 35 days". The dialog says "This cannot be undone". The deleted page offers re-sign-up with the same address (FR-025, second half).
   - Compliant. Nits n1 and n2 below.
3. **Inactivity warning does not advance on a skipped send**: compliant (m4 above).
4. **`POST /v1/me/acceptances` 409 `consents_missing`**: compliant (m2 above).
5. **`STAFF_MFA_REQUIRED` documented in the 001 contract**: compliant (m3 above).
6. **`LEGALNOTICE#` marker items** (`jobs.ts:741-753`, `USER#<sub>` / `LEGALNOTICE#<type>#<seq>`, `entityType: 'LegalNoticeMarker'`, attribute `sentAt`, no TTL):
   - **data-model.md**: not covered. Neither the 002 data model (§2, §5.4, §11 registry) nor `docs/architecture/data-model.md` mentions it. Only the campaign `JobWatermark` is documented.
   - **Registry (export/purge)**: not covered. `LegalNoticeMarker` is not in `ENTITY_TYPES` or `DATA_REGISTRY` (`packages/shared/src/model/keys.ts`). The `keys.test.ts:322` invariant ("every ENTITY_TYPES entry is in DATA_REGISTRY") cannot catch it, because the type was never added to `ENTITY_TYPES`. The SK is built inline (`jobs.ts:743`), not by a `keys.ts` builder.
     - Export: `export-worker.ts:167` groups items by the registry plan, so unknown types are silently dropped. The marker is not exported. That is acceptable (system metadata), but it should be declared, not a side effect.
   - **Purge (user partition)**: covered at runtime. The `user-partition` unit empties the whole `USER#<sub>` partition with `PROFILE` last (`purge-worker.ts:138-161,395`), so markers go with the account. No test names the marker in a purge fixture.
   - → **M2-2 (major)**.

## New findings

| # | Severity | Req ID | Finding → expected → location → owner |
|---|---|---|---|
| M2-2 | major | FR-029, FR-020, FR-024 (registry invariant PFR-021, data-model conformance) | **What is wrong**: the round 1 fix added a new entity in the user partition (`LegalNoticeMarker`, SK `LEGALNOTICE#<docType>#<seq>`) that is outside `data-model.md`, `ENTITY_TYPES`/`DATA_REGISTRY` and `keys.ts`. Its export behaviour (excluded) and purge behaviour (user-partition) are implicit, and the retention is undecided (no TTL; it also serves as FR-029 evidence that the notice was sent). **Expected**: (a) dynamodb-data-modeler: add the entity to the 002 `data-model.md` (keys, attributes `sentAt`, write pattern = conditional put before the send and delete on a failed or skipped send, retention decision: life of the account, or `expiresAt` = campaign end + 3 years; the item size and WCU row of 002-F) and to `docs/architecture/data-model.md`. (b) backend-developer: add `'LegalNoticeMarker'` to `ENTITY_TYPES`, a `DATA_REGISTRY` entry `{ location: 'user-partition', exported: false, purge: 'Query USER#<sub>' }`, a `keys.legalNoticeMarker(sub, docType, seq)` builder plus an `SK_PREFIX` entry with a `keys.test.ts` case, use it in `jobs.ts:741-753`, and add the marker to one `purge-worker.test.ts` user-partition fixture. **Location**: `services/api/src/account/jobs.ts:741-753`, `packages/shared/src/model/keys.ts` (`ENTITY_TYPES`, `DATA_REGISTRY`), `specs/002-account-privacy-backoffice/data-model.md`. **Owner**: dynamodb-data-modeler (docs), then backend-developer (code; haiku is enough). |
| m8 | minor | FR-019 (FR-016 fallback) | **What is wrong**: the inactivity warning formats with its own `formatDate` and falls back to `UTC` when the profile has no valid zone (`jobs.ts:124-128,268-272`). The other emails fall back to `Europe/Paris`. **Expected**: use `emailDateTime(purgeDate, lang, profile.timeZone)` and remove the local `formatDate`. **Owner**: backend-developer (haiku). |
| m7 | minor | FR-215 | Carried over from iteration 1 (see above). **Owner**: backend-developer (haiku). |
| n1 | nit | FR-025 | The same `deletionConfirmation` text goes out for the `inactivity` and `support` triggers. "If you did not request this, contact support" fits poorly for inactivity (same as code-review-2 N4). Optional variant or neutral wording. **Owner**: backend-developer. |
| n2 | nit | NFR-023 | Unused catalogue keys from the old flow: `account.deletion.submit`, `deletion.requested`, `deletion.confirmLabel`/`confirmWord`, `deletion.cancelInactivity` (`{fr,en}/account.json:115-121`). None of them promises a cancellation of a user deletion, but they are dead text. Remove them. **Owner**: frontend-developer (haiku). |

## Requirements coverage (updated)

- FR 24/24 IMPLEMENTED+TESTED. FR-019 moves from DEVIATES to IMPLEMENTED+TESTED (m8 is a fallback corner case).
- US 10/10 IMPLEMENTED+TESTED at unit, component and contract level. US-008 moves from PARTIAL. The deployed runs are T061/T062, and the deferred scenarios belong to 004/005/006/007/010/014 as the scope notes say.
- NFR 15/15 have evidence. NFR-001 is pending deploy (T061). NFR-024 is pending the Playwright run (T058).
- Data model: one undocumented entity (M2-2). Everything else is unchanged from iteration 1: keys from `keys.ts`, no `Scan`, no `ListUsers`.
- Contract: no drift. The 002 contract change is a description fix. The 001 `disableMfa` 409 is now documented.
- Standards: the round 1 IAM changes in `infra/lib/stacks/api-stack.ts` and `constructs/account.ts` remove permissions (no `states:DescribeExecution`, a `kms:ViaService` condition, no purge `s3:ListBucket`, no `SYS#*` LeadingKey) and add none, so no `iam/` JSON change is required. Follow-up (se-architect, documentation): remove `SYS#` for api-admin from `iam-reconciliation.md` and data-model CL-17 if it is still listed. The marker writes use the jobs role's existing `PutItem`/`DeleteItem` on the main table.

## Approval path

Fix M2-2 (documentation plus registry and key builder, no behaviour change), then this review can approve in iteration 3 once the gates stay green. m7, m8, n1 and n2 can go in the same pass or be logged as follow-ups (T064).

## Previous iteration

`spec-compliance-1.md`: CHANGES_REQUESTED (1 blocker, 1 major, 7 minor). All resolved except m7.
