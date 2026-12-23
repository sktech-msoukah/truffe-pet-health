# Spec-compliance review: 002-account-privacy-backoffice, iteration 3

- Date: 2026-12-22. Reviewer: spec-compliance-reviewer. Branch `002-account-privacy-backoffice`, HEAD `96bb408` plus the round 2 fixes in the working tree (uncommitted; read with `git status` / file reads).
- Inputs: `spec-compliance-2.md` (iteration 2), spec data-model §2.14, global `docs/architecture/data-model.md`, `data-model-review.md` (Arbitration), `packages/shared/src/model/keys.ts`, `services/api/src/account/jobs.ts`, the tests, the i18n catalogues.
- Matrix: section "002-account-privacy-backoffice" of `docs/quality/traceability-matrix.md` finalised for the review loop (T063 still does the full test-name extraction after QA).

## Verdict: APPROVED

- 0 blockers, 0 majors. M2-2, m7, m8 and n2 are resolved. n1 (inactivity/support wording of the deletion email) stays an optional nit, logged for T064 follow-up.
- One new nit (n3, documentation only), deferrable.

## Checks (run by the orchestrator, not re-run here)

| Check | Result |
|---|---|
| format, lint, typecheck | pass |
| tests | pass: api 821, web 389, shared 295 (contract 220, infra 748 unchanged since iteration 2) |
| Playwright mocked e2e | 287 passed / 3 skipped, chromium + mobile-320 (before the round 2 fixes; the fixes touch no UI flow, only unused catalogue keys) |
| `cdk synth` dev / prod | pass before the round 2 fixes; the fixes change no infra file |

## Iteration 2 findings: status

| # | Status | Evidence |
|---|---|---|
| M2-2 `LEGALNOTICE#` marker undocumented | **Resolved** | Builder `keys.legalNotice(sub, docType, seq)` → `LEGALNOTICE#<docType>#<seq4>` with segment and integer validation, `SK_PREFIX.legalNotice` (`packages/shared/src/model/keys.ts:431,521-524`). `'LegalNoticeMarker'` in `ENTITY_TYPES` (`keys.ts:93`) and `DATA_REGISTRY.LegalNoticeMarker = { location: 'user-partition', exported: false, purge: 'Query USER#<sub>' }` (`keys.ts:971`). Test `keys.test.ts:351` (key shape, `#` rejected, non-integer seq rejected, prefix, entity type, registry entry). `jobs.ts:725` uses the builder (no inline SK left). Purge fixture `purge-worker.test.ts:500` (the user's marker is deleted, another user's marker is kept, delete logged). Docs: spec `data-model.md` §2.14 (keys, `sentAt`, ~100 B, conditional put before the send, released on `failed`/`skipped`, no TTL, user-partition purge, not exported, key-only access); global `docs/architecture/data-model.md:88` (key table), `:713` (retention), `:780` (registry note). Retention decision: `data-model-review.md:34` Arbitration, "keep without TTL, life of the account, evidence of the FR-029 notice". Runtime: release on non-`sent` outcomes and on error (`jobs.ts:753-758`), tests `jobs.test.ts:482,498`. |
| m7 duplicated inactivity constants | **Resolved** | The local `INACTIVITY_MONTHS`, `WARNING_DELAY_DAYS`, `MAX_NOTICE_ATTEMPTS`, `CAMPAIGN_MAX_PER_RUN` are gone; `jobs.ts:233,244,263,310,386,607,630` read `ACCOUNT_CONSTANTS` (`packages/shared/src/account/limits.ts:41-47`). |
| m8 inactivity date fallback `UTC` | **Resolved** | Local `formatDate` removed; `jobs.ts:256` uses `emailDateTime(purgeDate, lang, profile.timeZone)`. Tests `jobs.test.ts:136` (Pacific/Auckland) and `jobs.test.ts:143` (invalid zone falls back to Europe/Paris, never UTC). |
| n1 deletion email wording for inactivity/support triggers | **Open (nit, deferred)** | Unchanged. Log as follow-up in T064. Owner: backend-developer. |
| n2 dead deletion catalogue keys | **Resolved** | `deletion` in `packages/shared/src/i18n/{fr,en}/account.json` now holds only the 16 used keys (no `submit`, `requested`, `confirmLabel`, `confirmWord`, `cancelInactivity`); FR/EN key sets identical; no remaining reference in `apps/web/src` or `tests/`. The `email.submit` / `email.requested` keys belong to the email-change flow and are used. |

## New findings

| # | Severity | Req ID | Finding → expected → location → owner |
|---|---|---|---|
| n3 | nit | FR-029 | The global key table says the marker is "built in `account/jobs.ts`" → should say "built by `keys.legalNotice`" like the other rows → `docs/architecture/data-model.md:88` → dynamodb-data-modeler (or technical-writer at T063). |

## Requirements coverage

- FR 24/24 IMPLEMENTED+TESTED (FR-019 and FR-029 caveats closed).
- US 10/10 IMPLEMENTED+TESTED at unit, component and contract level; deployed runs at T061/T062; deferred scenarios owned by 004/005/006/007/010/014 per the spec scope notes.
- NFR 15/15 with evidence: 13 IMPLEMENTED+TESTED, NFR-001 PENDING DEPLOY (T061), NFR-024 covered by the mocked Playwright run on chromium + mobile-320 (full browser matrix re-confirmed at T058 on the final tree).
- Total: 47/49 IMPLEMENTED+TESTED, 2 pending deploy / final gate (not code gaps).
- Data model: every entity written by 002 is in `data-model.md`, `ENTITY_TYPES` and `DATA_REGISTRY`, with keys from `keys.ts`. No `Scan`, no `ListUsers`.
- Contract: no change since iteration 2.
- Standards: the round 2 fixes touch no infra or IAM file; no `iam/` change needed. The marker uses the jobs role's existing `PutItem`/`DeleteItem`.

## Remaining open tasks (expected at this stage)

T055, T056 (reports exist; verify-and-mark), T058 (final gate on this tree), T061 to T064 (wave 6). Follow-ups for T064: n1, n3.

## Previous iterations

- `spec-compliance-1.md`: CHANGES_REQUESTED (1 blocker, 1 major, 7 minor).
- `spec-compliance-2.md`: CHANGES_REQUESTED (1 major M2-2, minors m7, m8, nits n1, n2).
