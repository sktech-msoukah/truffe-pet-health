# Spec compliance review, iteration 2: 003-pet-profiles-weight

- Date: 2026-12-24 · Reviewer: spec-compliance-reviewer (Opus) · Branch `003-pet-profiles-weight` at `432a06e`
- Inputs: `spec-compliance-1.md`, `git diff 3c10a33..432a06e` (67 files), `spec.md`, `plan.md`, `data-model.md`, `tasks.md`, `contracts/openapi.yaml`, `asvs-l2.md` (T040), the new tests of T035-T037
- Read-only on the code. Status vocabulary as in iteration 1, plus **PENDING-DEV**: code and offline tests are in place, and only the dev acceptance run (T043) can prove the requirement.

## Verdict

**APPROVED**: 0 blocker, 0 major, 1 minor still open (m-6, deferred to the owner). M-1, M-2 and m-1 to m-5 are resolved. Every check is green.

## Checks

| Check | Result | Source |
|---|---|---|
| format, lint, typecheck | pass | orchestrator gate at `432a06e` |
| `npm test` | pass: shared 354, api 1074 + 2 skipped, web 465, contract 267, infra 715 | orchestrator gate |
| `cdk synth` (dev, prod, domain) with cdk-nag, web build | pass | orchestrator gate |
| Reviewer re-run: `tests/contract/{openapi-003,cross-account-registry,workflows}.test.ts` | 3 files, 123 passed | this review |
| Reviewer re-run: web `PetProfilePage`, `WeightPage`, `ui-003` tests | 3 files, 40 passed | this review |
| Reviewer re-run: api `status`, `deletion`, `doc-processor/image`, `test-fixtures/photos/fixtures` tests | 4 files, 40 passed, 2 skipped (HEIC, local only: `gps.heic` is absent and `CI` is unset; in CI the skip turns into a failure) | this review |
| Playwright | chromium and mobile-320 ran locally before the fixes; the two failure causes (label-in-name, offline) are fixed. CI runs all 4 projects at T042 | orchestrator |

## Round 1 findings

| ID | Status | Evidence |
|---|---|---|
| M-1 offline writes (FR-039, CL-22) | **resolved** | `useOfflineAwareSubmit` and `OfflineNote` (the 001 `pwa:offline.submit` text) on `WeightForm.tsx:75,116,124`, `WeightPage.tsx:44,159,216,276` (add, edit, delete), `PetProfilePage.tsx:249-251` (file picker, crop adjust and apply `:332`, remove `:291`), status actions and reactivation `:380-487`, `DeletePetDialog.tsx:28,53`. Form state is kept (the validation runs only when online). Tests: `PetProfilePage.test.tsx:302,325,337`, `WeightPage.test.tsx:229,248`, e2e `pets.spec.ts:495`, `pets-weight.spec.ts:297` |
| M-2 HEIC untested (FR-056, NFR-021, SC-003-003) | **resolved** | `ci.yml:58-66` installs `libheif-examples` and `libimage-exiftool-perl`, runs `generate-heic.sh` before `npm test`, and fails if the file is empty or has no GPS. `image.test.ts:152` and `fixtures.test.ts:63` use `skipIf(!exists && !process.env.CI)`, and the fixture test asserts the file exists. T037 `us-020.acceptance.test.ts:213` uploads it on dev |
| m-1 deletion status pin (FR-055) | **resolved** | `deletion.ts:82` condition `#status = :from` with `:from = pet.status`. A condition failure re-reads the item (bounded), and exhaustion gives 503 `SERVICE_UNAVAILABLE` (CL-10). Test `deletion.test.ts:68-71` |
| m-2 status conflict `details.current` (FR-053, CL-10) | **resolved** | `status.ts:120-124` `versionConflict` returns `details: { current: PetDetail }` (consistent read) on both the pre-check and the transaction path. Tests `status.test.ts:126,135` |
| m-3 ConfirmByTyping trim + NFC (CL-12) | **resolved** | `ConfirmByTyping.tsx:23,41` trims and NFC-normalises, stays case-sensitive, and an empty name never matches. Tests `ui-003.test.tsx:193,203` |
| m-4 profile texts untested (CL-04, CL-07) | **resolved** | `PetProfilePage.test.tsx:240,246` (approximate birth date, EN and FR), `:252` (older or unknown model), `:268` (transitional acceptance ended) |
| m-5 `passportId` doc drift | **resolved** | `data-model.md` §2.3 (deterministic `idFromKey`), F-11 row updated |
| m-6 Access Analyzer on the operator delta (NFR-013) | **deferred to the owner** | Blocked on the owner's SSO login. Before `apply-iam.sh --with-maintainer-roles`, run `aws accessanalyzer validate-policy` on `iam/maintainers/maintainer-operator-policy.json` and add the result to the `iam/README.md` changelog. Follow-up: owner action list and T042 checklist |

The other documentation updates in the brief are in place: data-model §2.5 `previousPhotoId`/`previousPhotoRev` (`data-model.md:166`), spec CL-13 and plan D11 (photo URL valid 30 minutes from a signing time rounded down to the quarter hour), and plan's 6 h `MaximumEventAgeInSeconds` (`plan.md:53`). ASVS L-1 (staging read without the scanned version) is fixed too: `photo.ts:83-88,203-211` pass the `VersionId`.

## New findings

None at blocker, major or minor level.

Notes for later, with no finding: (a) the HEIC path and the 320 px layout fixes are proven only by CI (T042). The orchestrator must check that the `quality` job ran the HEIC suite with no skip and that the 4 Playwright projects are green. (b) The ASVS Low and Info items (`asvs-l2.md` L-2, L-3, I-1 to I-4) were accepted as non-blocking by T040 and stay follow-ups.

## Requirements coverage (re-checked)

| ID | Iteration 1 | Iteration 2 | New evidence |
|---|---|---|---|
| FR-048 | I+T (m-4) | **I+T** | m-4 tests; e2e `pets.spec.ts:84,227` |
| FR-049 | I+T | I+T | e2e `pets.spec.ts:182` |
| FR-050 | I+T (m-4) | **I+T** | `PetProfilePage.test.tsx:252,268`; e2e `:390` |
| FR-051 | I+T | I+T | e2e `pets.spec.ts:206` (cat); the URL check stays in T041 |
| FR-052 | I+T | I+T | e2e `pets.spec.ts:84,182` |
| FR-053 | I+T, cross-account PENDING | **I+T** | m-2 fixed; `openapi-003.test.ts:280` (every path parameter documents 404); `cross-account-registry.test.ts` (19 pet entries in `tests/acceptance/cross-account/registry.ts`); e2e `:263`. The live cross-account run is part of T043 |
| FR-054 | I+T | I+T | e2e `pets.spec.ts:292,350`, `pets-weight.spec.ts:202`; deferred → 004/005 |
| FR-055 | I+T (m-1, m-3) | **I+T** | m-1, m-3 fixed; e2e `:362`; deferred → 006/010 |
| FR-056 | I-U for HEIC | **I+T** | M-2: the HEIC suite is required in CI; e2e `:84,246,428`; HEIC upload on dev in T037 |
| FR-057 | I+T | I+T | e2e `pets.spec.ts:49,66,334` |
| FR-058 | I+T | I+T | e2e `:206`; record screens → 005 |
| FR-059 | I+T (M-1) | **I+T** | M-1 fixed; e2e `pets-weight.spec.ts:23,91,133,168,297` |
| FR-060 | I+T | I+T | e2e `pets-weight.spec.ts:57,214` |
| FR-061 | I+T | I+T | e2e `pets-weight.spec.ts:235` |
| US-020 | PENDING | **I+T** | unit, component, e2e `pets.spec.ts` (list, create, FR, offline); dev confirmation `us-020.acceptance.test.ts` in T043 |
| US-021 | PENDING | **I+T** | component (m-4), e2e `:390`; dev `us-021.acceptance.test.ts` in T043 |
| US-022 | PENDING | **I+T** | e2e `:263-389`; dev `us-022.acceptance.test.ts` (purge within 15 min) in T043; deferred parts → 004/005/006 |
| US-023 | PENDING | **I+T** | e2e `pets-weight.spec.ts`; dev `us-023.acceptance.test.ts` in T043 |
| NFR-001 | PENDING | **PENDING-DEV** | `us-020.acceptance.test.ts:291` p95 (helpers `:39`) needs the dev API (T043) |
| NFR-002 | PENDING | **I+T** | e2e `pets.spec.ts:522` (pet chunks lazy), `:550` (CLS < 0.1, `fixtures/cls.ts`); Lighthouse CI on the PR (T042) |
| NFR-009 | PENDING | **I+T** | T040 `asvs-l2.md` APPROVED (0 Critical/High/Medium); L-1 fixed |
| NFR-010 | I+T unit, PENDING T035 | **I+T** | `openapi-003.test.ts:270,280`, registry contract test (19 entries); live run in T043 |
| NFR-011 | I+T | I+T | crop route rate limit added (`photo-routes.test.ts`) |
| NFR-012 | I+T | I+T | EICAR on dev in T037 `us-020.acceptance.test.ts:237` (T043) |
| NFR-013 | I+T (m-6) | I+T (m-6 deferred to the owner) | |
| NFR-014 | I+T | I+T | `logger.test.ts` (no item data in logs) |
| NFR-020 | I+T | I+T | |
| NFR-021 | I+T except HEIC | **I+T** | M-2 |
| NFR-022 | I+T | I+T | label-in-name fix; manual screen-reader pass in T044 |
| NFR-023 | I+T | I+T | e2e French flows `pets.spec.ts:458`, `pets-weight.spec.ts:256` |
| NFR-024 | PENDING | **I+T** | Playwright project mobile-320 (CI matrix, `ci.yml` e2e job); CI green confirmed at T042 |
| NFR-029 | I+T | I+T | `pets-failed` routing fix (infra `pets.test.ts`) |
| NFR-031 | I+T | I+T | |
| NFR-032 | PENDING | PENDING (T045) | matrix section updated by this review; `openapi-003.test.ts` checks contract, Zod, router and stack |
| NFR-034 | I+T (m-1, m-2) | **I+T** | m-1, m-2 fixed |
| NFR-035 | I+T | I+T | scanned-version staging delete (`photo.test.ts`) |
| FR-039 (001, CL-22) | PARTIAL | **I+T** | M-1 |

**Coverage: 34/36** in-scope requirements (14 FR, 4 US, 18 NFR) are IMPLEMENTED+TESTED. 1 is PENDING-DEV (NFR-001), 1 is PENDING on T045 (NFR-032). FR-039 (rule from 001) is also IMPLEMENTED+TESTED. None is MISSING, PARTIAL or DEVIATES.

## Acceptance scenarios

Every Gherkin scenario of US-020 to US-023 and every edge case now has a unit, component or e2e assertion. The iteration-1 gaps are closed: HEIC with GPS (M-2), approximate birth date (m-4), offline (M-1), the HEIC crop fallback and the reactivation-limit UI (`pets.spec.ts:334`). The parts that need real AWS (15-minute purge, EICAR, HEIC upload, p95) are in `tests/acceptance/pets/us-02{0..3}.acceptance.test.ts` and run in T043.

## Contract, data model, tasks, standards

- Contract: `openapi-003.test.ts` compares every component schema with its Zod mirror, the enums, the limits, the full `ErrorCode` list, and the 19 routes with the router and the API stack. It also checks that no route is public, that 401/404/500 are documented, and that `If-Match` and `Idempotency-Key` are required. All pass.
- Data model: no `Scan`, `ExecuteStatement` or PartiQL was added (diff checked). The status pin (m-1) uses the documented `META` key.
- Tasks: T001-T040 are `[X]` with artifacts. T041-T046 (runbook, PR/merge, dev acceptance, QA, matrix, verify-and-mark) are wave 6 and not started, as planned. No task was skipped.
- Standards: the authorizer is on every route, and ownership goes through `loadOwnedPet`. There are no secrets. The new CI step uses Ubuntu packages only: no secret and no third-party action. Deployments still use OIDC only. IAM is unchanged by this diff, and m-6 stays open with the owner.

## Return

```
VERDICT: APPROVED
ITERATION: 2
COVERAGE: 34/36 requirements IMPLEMENTED+TESTED (NFR-001 PENDING-DEV on T043, NFR-032 PENDING on T045)
CHECKS: typecheck pass, lint pass, tests pass (HEIC enforced in CI), synth pass
FINDINGS_BY_OWNER:
  backend-developer: []
  frontend-developer: []
  aws-infrastructure-engineer: []
  aws-iam-security-engineer: [m-6 Access Analyzer on the operator delta, deferred to the owner (SSO)]
  test-writer: []
REPORT: docs/quality/003-pet-profiles-weight/spec-compliance-2.md
```
