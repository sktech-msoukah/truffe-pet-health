# 009 orchestrator notes

## Owner decisions
- CD-1 (daily staleness schedule, < USD 0.001/month per env): **ON**, confirmed by the owner on 2026-12-29.
- CD-2 (job-failure alarm): OFF by default.
- 2026-12-29: `apply-iam.sh --envs dev` applied by the orchestrator (owner allows dev only); prod stays with the owner.

## Wave 1
- T003 scaffold done; T004 linked the workspace (`npm install`, lockfile +15 lines), `@types/luxon` 3.7.6 added as a devDependency.
- T033 (FR-156) gap check: 3 tests added. Follow-ups:
  - FU9-01: the 005 save-time default (on by default, due on future valid-until) lives in apps/web/src/records/forms/form-model.ts; add a web test (route to the frontend-developer with T027).
  - FU9-02: non-rabies booster leads differ between 005 ([30,7], shared helper) and 007 (owner account default [7,0]). Outside FR-156; product decision for 011.
  - FU9-03: 007 uses the constant `RABIES_BOOSTER_LEADS` instead of `defaultBoosterLeadDays`; an invariant test now pins them equal.
- T007: rules:check.* params assumed (transitionDate, cutoffDate, birthMonth, computedValidFrom, vetValidFrom, previousValidUntil); engine T014 must use them. T027 removes dashboard pet.rabiesUnknown.

## Wave 1 results (T002, T008, T012, T034)
- T002 data model v1.12: F-05 (runs as a 3-item transaction) and F-06 (publish refuses a run made by another engine version) **accepted by the orchestrator** (stricter, no new error code). `versionId` vs numeric `version` (F-02); catalogue verify overlay write (F-03); never store `draft = NULL` (F-04); ClientRequestToken = digest of the built request (F-07); content loader checks contentSha256 with an SC retry (F-12); 404 when the stored versionId differs from the path (F-20). `ID_SCOPES.rulesStale` removed (F-17) by the orchestrator.
- Owner item (end of project): staff subs and names stay in global rules items after a staff account is deleted → record of processing line (data-model open point 12).
- T008 IAM: boundary + `cognito-idp:ListUsersInGroup` (dev and prod JSON). Dev applied by the orchestrator (owner allows dev only). **Prod: owner runs `apply-iam.sh --envs prod` before the first 009 prod deploy.**
- T035 must add `index/LSI2` to the api-reminders DynamoDB statement (dashboard rabies slots; otherwise always `unknown` on AWS).
- T012 seed: unpublishable draft, all sources "to verify"; the EU pet-travel and EUR-Lex URLs were written from memory (rules editor checks them); capital-city IANA zones. `package.json` export `./seed/*` points to `./src/seed/*.ts` but the seed is JSON in `seed/` → loader (T016) reads it by path or fixes the export.
- T026 web data layer done. For T027: add `rabiesKeys.all` invalidation in apps/web/src/api/records.ts write path (~line 142); add back the `useSaveRulesDraft` 409 conflict-cache hook test (dropped). Shared e2e fixtures changed → full Playwright on 4 projects before the PR.
- Dev IAM applied 2026-12-29: boundary at v7 (ListUsersInGroup).
- T013 reference cases: 68 (48 rabies, 20 travel), 4 more than the plan. Interpretations encoded by the test-writer (worst-item-wins travel overall, ECH-1 statuses, NB-1 six animals = action_needed, tattoo before cut-off = valid + toVerify, late booster = primary) → for code review and spec compliance to confirm against spec. `zod` declared in rules-engine (lock +16 lines).
- T015 travel kinds done (20/20 travel cases against a test-only rabies stand-in `travel/test-rabies.ts`). **T016 must:** wire `evaluateRabies` → `RabiesEvaluator` adapter (status, validFrom, validUntil, RULE-ID-1 verdict as `identification`), delete the stand-in, re-run the 20 travel cases, re-export `travel/index.ts` from `src/index.ts` and check `CheckParams`/`RabiesFacts` name clashes. For 010 to confirm: ECH-1 "no treatment recorded" stays `action_needed` even after the window (only recorded-but-missed treatments `fail`); TRV-2 checks passport presence only (model validity is PSP-1). 010 i18n needs the `rules:check.<code>.<reason>` keys the travel kinds emit.
- T014 rabies engine done: 48/48 rabies cases. Case `ver-2027-01-10-uses-2026.1` changed expired → valid (CL-06 inclusive valid-until; vaccination valid until 2027-02-28, date 2027-01-10). Reviewers confirm.
- T027 rabies panel/card done (FU9-01 web test added). The vaccination group heading needs a `vaccinationDate` check param from the engine — T038/reviewers check that the engine sends it.
- T019 dashboard done. T035: api-reminders needs `index/LSI2` AND `dynamodb:BatchGetItem` on the main table (IDENT batch read in computeRabiesSlots); check api-records too.
- T024 staleness job: handler services/api/src/rules/staleness-job.ts; env MAIN_TABLE_NAME, USER_POOL_ID, RULES_EDITOR_GROUP (default rules-editor), RULES_PACK_ID, ALLOW_CLOCK_OVERRIDE (**dev only; never set in prod** — T035 + security review must check). Job role: GetItem/Query RULES#*, TransactWriteItems (Put/Update) on USER#* for writeNotification, ListUsersInGroup.
- T018 rabies-status route on api-records (11 routes). T035: API route + RULES_PACK_ID env on api-records; confirm api-records' DynamoDB statement covers GetItem on RULES#/VER# and PET#/IDENT (T008 said no LeadingKeys there, so already covered — verify in synth/simulation).
- T020 api-rules read routes done. Platform change for review: services/api/src/platform/http.ts now keeps a route cache-control matching ^public, max-age=\d{1,6}$ (else no-store). Public not_published is cached 5 min, so a first publication can take up to 5 min to appear. check-bundles: '-api-rules': ['rules.routes-registered']. Admin view strips lastVerified.by.
- T023 mark verified done (24 tests). Follow-ups: FU9-04 catalogue overlay pruning above 64 KB not implemented (MVP far below); FU9-05 replay check looks only at the newest VERIFY# of the first rule code (accepted by the data model).
- T021/T022 done (rules folder 222/222). For code review: three ClientRequestToken/transaction helpers (write.ts, verify.ts, transact.ts) → consolidate onto `rules/transact.ts`; T022 maps a missing draft to 409 draft_not_found on run/publish (data-model §3), the contract keeps 404 for the guard and bad ids; api-rules esbuild bundle ~3.3 MB (68 bundled cases, zod, luxon) — check cold start and the check-bundles size limit; untested paths RulesInvariantBroken and RulesCatalogTooLarge.
- T038 depth tests: 42 (rules 23, rabies 19). BUG-T038-1 (status date cap vs 2099 dev scenario): cap kept (CL-10), spec dev note added under the FR-204 scenario; T042 must not read ?date=2099-12-31 on dev. BUG-T038-2: run on engineMajor 2 → 503 and RUN# same-millisecond collision → routed back to the T022 backend agent (409 engine_incompatible; unique RUN# key).
- T036: markers added (rules-engine.evaluate-rabies at module load in evaluate.ts; check-bundles for -api-records/-api-reminders); smoke tests/smoke/rules.smoke.test.ts. **Orchestrator: run check-bundles on a fresh synth after T037** (sideEffects:false could drop the marker).
- T042 acceptance suites written (not run). us-068 removes MT and IE (no case covers Malta); spec dev note updated. Pets A-C created and purged in us-051 → check purge cost (Step Functions) before T048.
