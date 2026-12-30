# Security review: 009-rabies-rules-engine (T045)

Date: 2026-12-30 · Executor: aws-iam-security-engineer · Requirements: NFR-009, NFR-010, NFR-013, NFR-014, NFR-021 (FR-168, FR-200 to FR-205, CL-10, CL-14, CL-15, CL-18, CL-22, CL-25, CL-26, CL-30, OQ-13)

Inputs: spec.md, plan.md, data-model.md, contracts/openapi.yaml; [iam-precheck.md](iam-precheck.md), [iam-reconciliation.md](iam-reconciliation.md) (PASS, residuals R-1 to R-3, observation O-2), [orchestrator-notes.md](orchestrator-notes.md); code in `services/api/src/rules/**`, `services/api/src/records/routes/rabies-status.ts`, `services/api/src/platform/{http.ts,audit.ts,middleware/{index,staff-guard,rate-limit}.ts}`, `packages/shared/src/{rules/{limits,version}.ts,api/rules.ts,feedback/limits.ts}`, `packages/rules-engine/package.json`, `apps/web/src/{rules,admin}/*`, `infra/lib/constructs/rules.ts`, `infra/lib/stacks/{api-stack,web-stack}.ts`, `infra/config/{schema,shared,dev,prod}.ts`.

Mode: read-only. No product code change, no commit. **AWS: offline.** The `AdministratorAccess-704031302855` SSO token had expired (`Token has expired and refresh failed`), so no AWS call was made; the IAM part relies on the T037 synthesized-policy reconciliation (offline simulation, 65 / 65 per env). Nothing applied, no `*-prod-*` resource read.

## Verdict

**APPROVED.** No critical, high or medium finding. 2 low findings (input hygiene, none blocks the PR) and 7 informational notes. R-1, R-2, O-2 are confirmed as accepted; R-3 is confirmed by the synthesized assembly and the `infra/test/rules.test.ts` assertion.

| Severity | Count |
|---|---|
| Critical / High / Medium | 0 |
| Low | 2 (L-1, L-2) |
| Info | 7 (I-1 to I-7) |

Unit tests run (from `services/api`, foreground): `vitest run src/rules src/platform/http.test.ts src/platform/middleware/staff-guard.test.ts src/records/routes`. Result: **256 tests passed**, including the per-route `[CL-25]` 404 cases, `public.test.ts` (no `by`/`byName`/`publishedBy*`/`createdBy`/`updatedBy` in the raw body) and `staleness-job.test.ts` (email attributes in the fixture, `asOf` ignored without the flag).

## 1. Access control on the 8 admin routes

| Route | Roles (`staff.roles`) | Rate limit | Result |
|---|---|---|---|
| `GET /v1/admin/rules` | rules-editor, admin (`overview.ts:15`) | `admin-read-sub` (shared staff read budget) | PASS |
| `GET /v1/admin/rules/versions/{version}` | rules-editor, admin (`get-version.ts:23`) | `admin-read-sub` | PASS |
| `POST /v1/admin/rules/drafts` | rules-editor, admin (`create-draft.ts:60`) | `rules-admin-write-sub` 60/h | PASS |
| `PUT /v1/admin/rules/drafts/{version}` | rules-editor, admin (`update-draft.ts:33`) | 60/h | PASS |
| `DELETE /v1/admin/rules/drafts/{version}` | rules-editor, admin (`discard-draft.ts:18`) | 60/h | PASS |
| `POST …/drafts/{version}/runs` | rules-editor, admin (`run.ts:46`) | `rules-run-sub` 30/h | PASS |
| `POST …/drafts/{version}/publish` | rules-editor, admin (`publish.ts:51`) | 60/h | PASS |
| `POST …/versions/{version}/verifications` | rules-editor, admin (`verify.ts:19`) | 60/h | PASS |

- All 8 import `RULES_STAFF_ROLES = ['rules-editor', 'admin']` (`rules/common.ts:12`); `support` is not in the list.
- Middleware order (`platform/middleware/index.ts:167-178`): auth context, session guard, **staff guard**, then validation, then rate limit. A non-staff caller therefore gets the plain 404 before any 400 or 429, so neither validation errors nor `Retry-After` reveal the route.
- Staff guard (`staff-guard.ts:98-136`, 002, unchanged): the token's `cognito:groups` must hold a route role **and** a live `AdminGetUser` + `AdminListGroupsForUser` must confirm the group and `SOFTWARE_TOKEN_MFA`. Results: support-only 404, non-staff 404, no TOTP 404 (`mfa not enabled`), token role revoked in Cognito 404 (`role not confirmed by cognito`), Cognito error 404. Each route test has a `[CL-25]` case (support, non-staff, stale token role); the no-MFA case is covered once in `staff-guard.test.ts` for the shared middleware (I-6).
- Path ids are `RulesVersionIdSchema` (`^[0-9]{4}\.[0-9]{1,4}$`); bodies are strict objects.
- IAM (T037): `api-rules` reaches only `RULES#*` and `RATE#*` items (Get/Put/Update/Delete/Query), `USER#*` `GetItem` (editor name), audit `PutItem`, the 2 staff-guard Cognito reads and the email HMAC key. No Scan, Batch*, index or `ListUsersInGroup`. PASS.

## 2. Public route `GET /v1/public/rules`

| Control | Evidence | Result |
|---|---|---|
| No auth, no user data | `route({ public: true, schemas: { query: PublicRulesQuerySchema } })` (`routes/public.ts:54-56`); query is `lang` only (`fr`/`en`, strict). No `USER#` read in the path | PASS |
| No draft | Selection goes through `selectForDate`, which reads `catalog.published` only (`catalog.ts:314-320`); `upcoming` is also taken from `catalog.published` (`public.ts:29-46`) | PASS |
| No editor name, sub, `by`, `byName`, source | `toPublicVersion` copies titles, texts, params, citations, links, `lastVerifiedOn` and `stale` only (`public-view.ts:24-56`). The response is parsed by `PublicRulesSchema` (strict objects at every level, `api/rules.ts:170-220`), so an extra field would fail the response rather than leak. `public.test.ts:105-117` seeds a `byName` and asserts the raw body has none of `by`, `byName`, `publishedBy`, `publishedByName`, `createdBy`, `updatedBy`. `lastVerified.source` is not copied | PASS |
| Throttle | Stage route setting rate 5 / burst 10 (`infra/config/shared.ts:95`, `PUBLIC_RULES_THROTTLE`, same value dev and prod), `AuthorizationType NONE` by spec (T037) | PASS (I-4) |
| Cache headers | 200 only: `public, max-age=300` (`public.ts:26,50-52`). Errors and the 503 of `guarded()` keep `no-store` | PASS |
| Logs | `RulesPublicServed { correlationId, lang, status }` | PASS |
| Shared function (O-2) | The route runs in `api-rules` with the staff write grants; IAM cannot separate them. Isolation is the router (exact method + path) and the per-route staff guard. The public handler never calls a write helper. Accepted at plan level | Accepted |

## 3. Platform `http.ts` cache-control change

`withStandardHeaders` now keeps a handler-set `cache-control` only when it matches `^public, max-age=\d{1,6}$`; anything else is replaced by `no-store` (`platform/http.ts:78-92`). Checks:

- Only `rules/routes/public.ts` sets a public value (grep over `services/api/src`, tests excluded); every other setter writes `no-store`. `json()` and the error paths always start from `no-store`.
- The API is **not** behind CloudFront (`web-stack.ts:176-190`: S3 origin only, behaviours `/config*` and `/assets/*`), so there is no shared edge cache that could store an authenticated response under a public key. The only caches are the browser and any forward proxy.
- An authenticated route could only become cacheable if its handler set a public header on purpose. Today none does. Hardening in I-1.

Result: **cannot cache an authenticated response as built.** PASS.

## 4. Draft content and staff text input

| Field | Handling | Result |
|---|---|---|
| Rule texts, titles, citations, link labels, national notes (FR and EN) | `plainText` (`version.ts:106-113`): `sanitiseFeedbackText` (CR/CRLF to LF, `\p{Cc}` removed except LF/TAB, lone surrogates to U+FFFD, `\p{Cf}` removed except ZWJ: this is the 008 L-2 fix), then `<` and `>` refused (`invalid_characters`), then 1-2,000 **code points**; both languages required; French typography applied to `fr` only (idempotent, NBSP only) | PASS |
| Links (`rules[].links`, `nationalNotes[].link`, `coverage.notCoveredLink`) | `HttpsUrlSchema` (`version.ts:136-148`): ≤ 500 chars, WHATWG `URL`, `https:` only, no username or password, non-empty host. At most 10 per rule | PASS |
| `reason` (draft update), `justification` (publish), `note` (verification) | `staffText(min, max)` (`api/rules.ts:310-333`): same sanitiser, then length in code points (reason 0-500, justification 10-1,000, note 0-500) | PASS |
| `source` (content `lastVerified.source` and the verification request) | `z.string().trim().min(3).max(200)` only (`version.ts:157`, `api/rules.ts:360`) | **L-1** |
| `lastVerified.by` / `byName` on input | Accepted by the schema but always discarded: `stampLastVerified` rebuilds `lastVerified` from `date` + `source` and stamps the editor's `sub` and profile name from the server, or keeps the stored stamp when unchanged (`draft-content.ts:72-100`). The admin view strips `by` (`admin-view.ts:155`) | PASS |
| Params, dates, countries | Per-code strict param schemas with integer bounds, dates inside 2000-01-01 to 2100-12-31, `lastVerified.date <= today`, countries from `COUNTRY_CODES` + `GB-NIR`, zones checked with `IANAZone.isValidZone` | PASS |
| `countryZones` keys | `z.record(z.string(), z.string().max(64))`: keys are free strings, count unbounded (`version.ts:313`) | **L-2** |
| Size cap | `packContent` gzips the canonical JSON (level 9) and throws `PayloadTooLargeError` (413 `PAYLOAD_TOO_LARGE`) above 300 KB (`draft-content.ts:31-43`). The raw request is bounded first by the Lambda 6 MB payload limit | PASS |
| Prototype keys | Checked: zod 4 `z.record` drops a `__proto__` key (output keys `['a']`, prototype unchanged, scratch test), so `RulesMapSchema` and `countryZones` cannot be polluted | PASS |
| Strict schemas | Every request body is a strict object (`DraftCreate`, `DraftUpdate`, `PublishRequest`, `VerificationRequest`); `ruleCodes` is a de-duplicated enum array of 1-12 | PASS |
| Stored content re-validated | `loadContent` checks the catalogue checksum, recomputes SHA-256 of the canonical JSON, and re-parses with `RulesVersionContentSchema` (`catalog.ts:262-272`), so a stored non-https link is refused (503) and never served | PASS (I-5) |
| Rendering | No `dangerouslySetInnerHTML`, `innerHTML` or markdown in `apps/web/src/{rules,admin}` for the rules screens (grep). Links are `<a href>` with `rel="noopener noreferrer"` (`PublicRulesPage.tsx:27`, `RabiesPanel.tsx:147`, `StaleWarning.tsx:27`, `RulesVersionView.tsx:77`); texts and `source` are React text nodes | PASS |

## 5. Rate limits

- Writes `rules-admin-write-sub` 60/h, runs `rules-run-sub` 30/h, reads the shared `admin-read-sub` budget, all keyed by `sub` and applied after the staff guard (`rules/rate-limits.ts`, `packages/shared/src/rules/limits.ts:46-54`).
- The public route has no per-caller counter (no `RATE#` write by anonymous callers); API Gateway throttles it at 5 / 10.
- **Fail-open (008 I-2 carry-over):** `rateLimit` lets the request through on a DynamoDB error unless `failOpen: false` (`platform/middleware/rate-limit.ts:121-123,148-155`). The rules scopes use the default. Accepted for availability: only MFA-verified staff reach these counters, and the stage throttle is the backstop (I-3).

## 6. Audit completeness and append-only

| Operation | Transaction | Audit action | Details | Result |
|---|---|---|---|---|
| Draft create | `TransactWriteItems` main + audit, deterministic `ClientRequestToken` (`write.ts:76-80,199,293`) | `rules.draft_created` | ids, `basedOn`, diff names | PASS |
| Draft update | same (`write.ts:353-411`) | `rules.draft_updated` | changed sections and rule codes only (`diffContent`, names only, CL-26), `reason` in the audit `reason` field | PASS |
| Draft discard | same (`write.ts:465-510`) | `rules.draft_discarded` | ids | PASS |
| Publish | one transaction: `VER#` update, catalogue update pinned by `catalogVersion`, audit Put (`publish.ts:170-215`) | `rules.version_published` | run id, counts, `justification` only with failures (`publish.ts:98-108`) | PASS |
| Verify | one transaction: `VERIFY#` Puts, catalogue overlay, audit Put (`verify.ts:201-250`) | `rules.verified` | `ruleCodes`, `source`, `note` | PASS (L-1) |
| Run | 3-item transaction with `attribute_not_exists` on the `RUN#` (`run.ts:93-147`) | run audit item | counts | PASS |

- Every audit Put has `ConditionExpression: attribute_not_exists(PK)`; `buildAuditItem` refuses an unknown action or actor and a too-long reason before anything is written (503).
- Append-only is enforced by IAM: the boundary `AuditAppendOnly` explicit deny on `UpdateItem`/`DeleteItem`/`BatchWriteItem` on the audit table, and no role in either env holds them (T037 script over all roles; simulated `ExplicitlyDenied` for `api-rules`, the job and `api-reminders`).
- R-3: no ConditionCheck entries are used; each entry is authorised by its own item action with `LeadingKeys`. The dev acceptance run (T048) is the live proof, as in 008.

## 7. Log hygiene (NFR-014, NFR-021, CL-30)

- Every rules log line carries ids, codes, counts, reasons and error classes only: `RulesDraftCreated { versionId, basedOn }`, `RulesDraftDiscarded`, `RulesVersionRead`, `RulesVerified { versionId, ruleCodes, count }`, `RulesVerifyReplay`, `RulesVerifyConflict`, `RulesInvariantBroken`, `RulesCatalogTooLarge`, `RulesContentInvalid { versionId, reason }`, `RulesUnavailable { errorName, versionId?, reason? }`, `RulesPublicServed`, `RulesEditorProfileUnavailable { errorName }`, `RabiesEvaluationFailed { petId | scope, error }`. No content, text, link, editor name, sub, justification, note, reason or source (grep of `logger.*` in `rules/`, `records/routes/rabies-status.ts`, `reminders/dashboard.ts`).
- `editorDisplayName` swallows read errors and never logs the name (`editor-name.ts`).
- Platform defaults unchanged: no event logging, 4xx `{ errorCode, statusCode }`, access logs with the route template.

## 8. Staleness job (`rules-staleness-job`)

- **`ListUsersInGroup` response:** `listGroupSubs` reads only the `sub` attribute of each user into a `Set` and returns the array; `Users`, emails and other attributes are neither logged nor stored (`staleness-job.ts:73-95`). Logs hold `packId`, `versionId`, counts and `errorName` only. The notification items get `sub` as their partition, plus fixed type, title key, params (rule codes and dates) and link. PASS (R-1 accepted).
- **Clock override:** `asOf` is used only when `process.env.ALLOW_CLOCK_OVERRIDE === 'true'` (`staleness-job.ts:127-131`). The construct sets the variable only when `config.allowClockOverride` (`rules.ts:203`); dev `true`, prod `false` (`config/dev.ts:54`, `config/prod.ts:50`), and the config schema refuses `true` for prod (`schema.ts:308-313`). T037: absent from all 8 prod templates and absent from `api-rules` in dev. `api-rules` has no override at all (`setRulesClock` is test-only). Test `staleness-job.test.ts:215-222` proves `asOf` is ignored without the flag. PASS (I-7).
- **NotificationWrite reach (R-2, accepted):** the role may `PutItem`/`UpdateItem` any item of any `USER#*` partition (IAM cannot narrow to SK prefixes together with arbitrary partitions). The code writes only through the 004 `writeNotification` (Put `NOTIF` with `attribute_not_exists` + Update `COUNTERS`). The job takes no user input (scheduler event, `asOf` dev-only), so the reach is only usable by code change. No `GetItem`, `DeleteItem` or `PET#` access.
- Schedule role: invoke on the job ARN only, trust pinned by `aws:SourceAccount` and the schedule-group ARN (T037).

## 9. Rabies route ownership (`GET /v1/pets/{petId}/rabies-status`)

`loadOwnedPet(auth.sub, petId)` (strongly consistent) runs first: another owner's pet and a missing pet are the same 404 (no oracle), then the `date` bound (2000-01-01 to today + 5 years in the owner's zone, 400 `out_of_range`), then the engine on read; nothing is stored; `no-store` by default (`records/routes/rabies-status.ts:23-39`). The response (`RabiesStatusSchema`, strict) carries rule codes, i18n keys, dates, numbers, citations and links; `RuleCheck.params` values are strings ≤ 40, numbers or booleans, never free text; no editor field. The dashboard slots are computed only for the caller's pets. PASS.

## 10. Dependencies and bundle

- **No new external package.** The new workspace `@truffe-pet-health/rules-engine` depends on `@truffe-pet-health/shared`, `luxon` 3.7.2 (already in the lockfile at the base commit) and `zod` ^4 (already used); devDependency `@types/luxon` 3.7.6. The lockfile adds only the workspace link.
- The 68 reference cases are bundled as static JSON imports (`reference-cases.generated.ts`, generated by `services/api/scripts/generate-reference-cases.mjs`, a unit test checks the list matches the fixtures) and parsed with the engine's strict schema once per container; an invalid fixture throws. They are test data with synthetic pets, no personal data. The seed is the same: synthetic content with sources "to verify".
- `npm audit --omit=dev`: 6 moderate, all from `archiver` 7 (direct dependency of `services/api` since before 009, fix is a major bump). Not introduced by 009; recorded for the deps health workflow.
- The `api-rules` bundle is about 3.3 MB (orchestrator notes); size and cold start are a performance item for code review, not a security one.

## 11. Findings

| Id | Severity | File:line | Owner | Finding and fix |
|---|---|---|---|---|
| L-1 | Low | `packages/shared/src/rules/version.ts:157`; `packages/shared/src/api/rules.ts:360` | backend-developer | `source` (content `lastVerified.source` and `VerificationRequest.source`) is only trimmed and length-checked in UTF-16 units. Every other staff text of the slice (`reason`, `justification`, `note`, all localised texts) goes through `sanitiseFeedbackText` and a code-point count. `source` is stored in `VER#` content, `VERIFY#` history and the audit `details.source`, and shown in the back office, so control, bidi and zero-width characters can reach audit records and render misleadingly (same class as 008 L-2 and L-3). It is not exposed publicly and React renders it as text, so there is no injection. Fix: use `staffText(L.sourceMin, L.sourceMax)` for the verification request, and the same transform in `LastVerifiedSchema.source`; add unit cases (bidi override, NUL, 200 code points of emoji) |
| L-2 | Low | `packages/shared/src/rules/version.ts:313` | backend-developer | `countryZones` accepts any string key and any number of entries. Only destinations must have a zone; extra keys are stored and served to the back office, and a very large map is bounded only by the 300 KB gzip cap and the 6 MB Lambda payload (each value runs `IANAZone.isValidZone`). Staff-only, rate-limited, so impact is limited to clutter and CPU on one request. Fix: validate keys with `isCountryOrTerritory` (issue `unknown_country`) and cap the entry count (for example 300, like `coverage`); add unit cases |
| I-1 | Info | `services/api/src/platform/http.ts:78-92` | backend-developer (optional) | The public cache policy is honoured for any handler that sets it, not only for `public: true` routes. Today only `rules/routes/public.ts` sets it and the API has no CloudFront cache, so an authenticated response cannot be cached at the edge. Hardening: have `route()` reset `cache-control` to `no-store` when `public !== true`, or a unit test that walks every route table and asserts that only public routes can emit `public, max-age` |
| I-2 | Info | `infra/lib/constructs/rules.ts`; `services/api/src/rules/handler.ts` | none (accepted O-2) | The public route shares `api-rules` and its staff write grants; separation is the router and the staff guard. Splitting the public read into its own function (`GetItem RULES#` only) would be the IAM-level fix if 011 hardening wants it |
| I-3 | Info | `services/api/src/platform/middleware/rate-limit.ts:121-123,148-155` | none (platform design, 008 I-2) | The rules write and run limits fail open on a DynamoDB error. Accepted (MFA staff only, stage throttle backstop). Carry to the 011 hardening review together with 008 I-2 |
| I-4 | Info | `infra/config/shared.ts:95` | none | The 5 / 10 route throttle is one shared bucket for all anonymous callers: a single client at 5 req/s can make the public page answer 429 for everyone. The 300 s browser cache only helps repeat visits by the same client. Acceptable for the MVP; a CloudFront behaviour with a 300 s cache in front of the route (011) would remove it |
| I-5 | Info | `services/api/src/rules/catalog.ts:266` | backend-developer (optional) | `gunzipSync(item.contentGz)` has no `maxOutputLength`. Only `api-rules` can write `VER#` items, and it writes ≤ 300 KB gzip of validated JSON, so a decompression bomb needs a write to `RULES#` outside the code. Hardening: `gunzipSync(buf, { maxOutputLength: 4 * 1024 * 1024 })` and map the error to `RulesContentInvalid` |
| I-6 | Info | `services/api/src/rules/routes/*.test.ts` | test-writer (optional) | The per-route `[CL-25]` tests cover support-only, non-staff and a revoked role (stale token group); no-MFA is covered once for the shared middleware in `platform/middleware/staff-guard.test.ts`. That is enough because all 8 routes use the same `staff` option; one table-driven test over the 8 routes with `mfaEnabled: false` would close it per route. A revoked role is honoured from a cached positive check for at most 60 s (002 design, `STAFF_CACHE_TTL_MS`) |
| I-7 | Info | `services/api/src/rules/staleness-job.ts:127-131` | none | On dev with the flag, an invalid `asOf` gives `Invalid Date` and the job fails instead of falling back to the clock. Only callers with `lambda:InvokeFunction` on the dev job can send it; no security impact |

## 12. Residuals and observations

| Id | Status after T045 |
|---|---|
| R-1 | Accepted. `ListUsersInGroup` held only by the job; only `sub` is kept, nothing logged (section 8) |
| R-2 | Accepted. `NotificationWrite` reaches any `USER#*` item with Put/Update; the job writes only through `writeNotification` and takes no user input |
| R-3 | Confirmed on synth (one holder of `ListUsersInGroup` per env, asserted by `infra/test/rules.test.ts`); the live `TransactWriteItems` + `LeadingKeys` proof is the T048 dev run |
| O-2 | Accepted (I-2) |

## 13. Owner actions

1. **Prod (open since T008):** `bash iam/apply-iam.sh --profile <admin-profile> --envs prod` before the first 009 prod deploy (`ListUsersInGroup` in the prod boundary). List it in the T047 PR body.
2. Optional, once the SSO session is renewed (`aws sso login --profile AdministratorAccess-704031302855`): the read-only Access Analyzer and v7 read-back commands in [iam-reconciliation.md](iam-reconciliation.md) section 6.
3. Carried from 008: `archiver` moderate advisories (major bump) for the deps health workflow.

## Round 2 (re-check on 4094ed9)

Date: 2026-12-30 · Scope: `git diff 220eb56..4094ed9` (review round 1 fixes). Read-only and offline (SSO token still expired). No commit, nothing left running.

Tests run (foreground): `services/api` `vitest run src/rules src/platform/http.test.ts src/platform/middleware/index.test.ts src/records/view.test.ts src/records/view-classification.test.ts src/records/routes`: **23 files, 304 tests passed**. `packages/shared` `vitest run src/rules src/api`: **21 files, 423 tests passed**.

**Round 2 verdict: APPROVED.** L-1, L-2, I-1 and I-5 are fixed. The new record-view reads and the `transact.ts` consolidation add no IAM need and no log leak. One new cosmetic info (I-8).

| Item | Fix | Evidence | Result |
|---|---|---|---|
| L-1 `source` | New `SourceSchema` = `sanitiseFeedbackText` then 3-200 **code points** (`too_small` / `too_big`), used by `LastVerifiedSchema.source` and `VerificationRequest.source` | `packages/shared/src/rules/version.ts` (`SourceSchema`), `packages/shared/src/api/rules.ts:361`; tests `version.test.ts:131` (NUL, U+202E, U+200B, U+2067 removed, code-point count) and `api/rules.test.ts:298` | **Fixed** |
| L-2 `countryZones` | `superRefine`: more than `countryZonesMax = 300` entries gives `too_big`; each key must pass `isCountryOrTerritory` (`unknown_country` at the key path) | `version.ts` `countryZones`, `rules/limits.ts` `countryZonesMax`; test `version.test.ts:118` | **Fixed** |
| I-1 public cache | `withStandardHeaders(..., { publicRoute })` keeps a handler `cache-control` only when `publicRoute === true` **and** it matches `^public, max-age=(\d{1,4})$` with N ≤ `PUBLIC_CACHE_MAX_SECONDS` 3600. `routeChain` sets `request.context.publicRoute = options.public === true` in its first middleware, and the correlation-id `after` / `onError` pass it on (same per-invocation context; the correlation-id middleware is in the same chain). A route that fails before the flag is set, or any non-public route, gets `no-store` | `platform/http.ts:74-101`, `platform/middleware/index.ts:173-188`, `correlation-id.ts:80-117`; tests `http.test.ts:89-115`, `middleware/index.test.ts:256` | **Fixed** |
| I-5 gunzip bound | `gunzipSync(..., { maxOutputLength: MAX_INFLATED_BYTES })` with 8 MB, in both the catalogue loader and `repository.ts`; an oversize or corrupt gzip is `unreadable_content` (fail safe, 503) | `rules/catalog.ts:33,270`, `rules/repository.ts:168`; test in `catalog.test.ts` | **Fixed** |

Compatibility: the stricter `source` rule cannot reject content stored before the fix (code points ≤ UTF-16 units, and the sanitiser only removes characters). The stricter `countryZones` keys would make a stored content with a non-country key unreadable (503, fail safe, no guess). The seed and the dev versions use country codes only, and nothing is published in prod.

### New record-view reads (`records/view.ts` → `rules/rabies-status.ts`)

`loadRecordView` now calls `loadRecordClassificationInputs(item.ownerId, petId, today)` for a rabies vaccination with no owner classification. That does `loadOwnedPet` (`GetItem PET#<id>/META`, SC), `loadRabiesFacts` (`GetItem` IDENT, `Query` on `index/LSI2`), `readCatalog` (`GetItem RULES#eu-internal/CATALOG`) and `loadContent` (`GetItem RULES#…/VER#…`). The sub is the stored `ownerId` of the record being viewed, so it reads only that owner's pet.

Functions that can reach `loadRecordView`:

| Function | Path | Main-table grant (synth / code) | Covers the new reads? |
|---|---|---|---|
| `api-records` | `records/handler.ts`, `create.ts`, `update.ts`, `courses.ts`, `appointments.ts` | `RECORDS_TABLE_ACTIONS` (Get, BatchGet, Query, …) on the table + `LSI1`, `LSI2`, `GSI1`, **no `LeadingKeys`** (`api-stack.ts:1076-1087`). T037 simulation: `GetItem RULES#eu-internal` Allowed, `Query LSI2` Allowed, `BatchGetItem PET#` Allowed | Yes |
| `api-imports` (confirm: `imports/confirm/records.ts` and `merge.ts` call `createRecord`, `createCourse`, `planAppointment`, `updateRecord`) | `POST /v1/imports/{importId}/confirm` | `API_IMPORTS_TABLE_ACTIONS` (Get, BatchGet, Query, …) on the table + `GSI1`, `LSI1`, `LSI2`, **no conditions** (`constructs/imports.ts:91-103,287-290`) | Yes. `RULES_PACK_ID` is not in its env; `readCatalog` defaults to the shared constant `eu-internal`, the same value |
| `api-documents` | `documents/view.ts` imports only `TITLED_ATTRIBUTES` and `recordTitleText` | Never calls `loadRecordView` | Not reached |

No IAM change is needed and no `iam/*.json` change. The boundary already covers the main table and its indexes for these roles (T037). Logs: the only new line is `RabiesEvaluationFailed { scope: 'record_classification', error: <errorName> }`, with no ids beyond the scope, and no content or owner data. A rules outage gives `rabiesClassification.value = 'unknown'`, so nothing is guessed (CL-11).

### `transact.ts` consolidation

`write.ts` and `verify.ts` now send through the single `trySendTransaction` / `sendTransaction`. The `TransactItems` are unchanged and still include `auditPut(audit)` with `attribute_not_exists(PK)` in the same transaction, so the audit stays same-transaction and append-only. The token is SHA-256 of the items, with binary values turned into base64 by walking the value first (`plain()`); it uses no secret and holds no data. Retryable cancellations are retried, then 503; `IdempotentParameterMismatchException` is 503; condition failures go back to the caller with their reasons. There are no log lines in `transact.ts`. The DynamoDB actions are the same Put, Update and Delete entries, so there is no IAM delta.

Other diff items checked: `assertCanonicalVersionId` (`2027.02` is 404, never a lookup of `2027.2`) in run and publish; the staleness job now logs `RulesStalenessChecked` after the writes, with counts only (`recipients`, `written`, `failed`); the default group is now named `'rules-editor'` instead of an array index (same value); `unknownSlot` adds `missing: ['rules_unavailable']`; `rabies-facts.ts` now counts only `isRabies === true`. No security impact.

| Id | Severity | File:line | Owner | Finding |
|---|---|---|---|---|
| I-8 | Info | `services/api/src/rules/catalog.ts:32-35` | backend-developer (cosmetic) | The JSDoc of `RulesContentInvalid` now sits above the new `MAX_INFLATED_BYTES` constant, so the two comments are stacked on the constant and the class has none. Move the class comment back down |

Open findings after round 2: none of L-1, L-2, I-1, I-5. I-2, I-3, I-4, I-6 and I-7 stay informational as above. The owner actions in section 13 are unchanged.
