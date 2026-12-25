# 005 orchestrator notes

Decisions and hand-offs between tasks, recorded by the orchestrator.

- **R-1 (T007 → T025, T027):** if `records/linked-series.ts` reuses `reminders/series.ts` (`cancelSeries`, `deleteSeries` → `findOwnedSeries` → `ownerPetIds`, a Query on `index/GSI1`), the `api-records` CDK grant must add `dynamodb:Query` on `index/GSI1`. Mocked unit tests will not catch an AccessDenied. Do not emit `dynamodb:TransactWriteItems` (not an IAM action). T027 checks the synthesized grant against these code paths.
- **R-2 (T010 → T003):** `packages/shared` needs the `./records/*` export in package.json and the index re-exports of the T010 modules.
- **R-3 (T009):** architecture §11.2 `appointment-followup` schedule marked superseded by 005 (not created, OQ-9).
- **R-2 done:** `"./records/*": "./src/records/*.ts"` added to packages/shared/package.json exports (deep imports, like `./pets/*`; no index re-export needed).
- **R-4 (T003 → T005, T011, T016, T017):** record `title`/`subtitle` stay **plain strings** as in the contract (no contract change). `recordTitle`/`recordSubtitle` return a `TextRef { key, params }`; the server renders it with the shared i18n catalogues in the **account language** (`profile.language`), like the 004 emails. User texts travel as params and are never translated. Valence codes are language-neutral.
- **R-5 (T003):** the 004 `SERIES_KINDS` (api/reminders.ts) stays the schema source; `keys.ts` has `SERIES_KIND_VALUES` to avoid the TS2308 clash. T005 extends the 004 enum with `dose` and `appointment`.
- **R-6 (T002):** data model v1.8 APPROVED WITH AMENDMENTS A1-A12 (data-model.md §10.9), no key change. Routing: A1, A2, A3 → wave-1 consolidation (shared); A4-A7 → T012; A8 → T013; A9, A10 → T016; A11 → T025 (same as R-1: `dynamodb:Query` on `index/GSI1` for `api-records`, CDK assertion); A12 → T014. Wave-2/3 prompts must cite their amendments.
- **R-7 (T002 cost note):** if "300 active courses" means concurrent courses, dose steps are ~27,000/month; prod month-12 005 total ≈ USD 0.25-0.65 (+ ~USD 1.5 if "30 records/user/month" means new records). Prod only, no dev impact, no owner decision now; plan.md cost table to be clarified (se-architect, non-blocking).
