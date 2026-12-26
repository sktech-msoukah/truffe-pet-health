# 006 orchestrator notes

## Wave 1 (2026-12-26)

- **R-01 (T003, CL-18 refinement)**: `matchVetContact` also compares the input with the combined clinic + vet tokens of each contact, so "CLINIQUE DU PARC - Dr Martin" matches a contact with clinic "Clinique du Parc" and vet "Dr Martin" (the US-058 example). Exact token-set equality wins over subset matches. Kept; spec-compliance to confirm.
- **R-02 (T004)**: added issue codes `invalid_id`, `invalid_date`, `no_changes` (contract updated). `contact_not_found`, `date_in_future` and a patch clearing one of the two names are service checks.
- **R-03 (T005)**: `i18n/check.test.ts` namespace list extended with `documents`, `contacts` (orchestrator).
- **R-04 (T006)**: IAM NO CHANGE. Grants for T022 and the code constraints are in `iam-precheck.md`: every vault `PutObject` carries `Tagging: scan-status=clean` in the same call (no `lib-storage` multipart, `CopyObject` with `TaggingDirective: REPLACE`); presigned POST has no `tagging`, `acl` or SSE key-id field. T032: bucket is versioned, a `DeleteObject` without a version id keeps a noncurrent version for 30 days; decide.
- **R-05 (T009, R-1 open)**: pipeline done locally (20 pages in 5.9 s on x64, RSS +4 MB). `pdfjs-dist` v6 has no `isEvalSupported` (passed as a no-op). `pdfjs-dist` and `@napi-rs/canvas` must stay external. The arm64 canvas binary is **not bundled today**; T022 must:
  1. doc-processor `nodeModules: ['sharp', 'pdfjs-dist', '@napi-rs/canvas']`, 2,048 MB, 120 s;
  2. `infra/scripts/install-native-modules.mjs`: `REQUIRED` gains `@napi-rs/canvas` (`@napi-rs/canvas-linux-arm64-gnu/*.node`) and `pdfjs-dist` (legacy `build/pdf.mjs`, `pdf.worker.mjs`, `standard_fonts/`, `cmaps/`, `wasm/`); `FORBIDDEN` rejects other canvas platforms (win32, darwin, android, linux-x64, linux-arm-, riscv64, arm64-musl); `verify()` lists `@napi-rs` as well as `@img`; `verifyIntegrity` requires the canvas gnu package;
  3. CDK test of the three nodeModules; `check-bundles` asserts the canvas `.node` and `standard_fonts`.
  Proof on arm64 happens on the first dev deploy (T029/T035). Fallback if it fails: `maxEdge` 1,200 or fewer pages per invocation (orchestrator decides).
- **R-06 (T002, data model v1.1 / global v1.9)**: approved with amendments (data-model §10, F-01..F-21, marks "(T002)"). Wave 2 must apply them:
  - T003: `lsi1.petDocumentByDate` (`PDOC#<sortDate>#<docId>`), page/processing constants (orchestrator follow-up).
  - T010: `Document.createdLocalDate` and `rejectedAt`; `deleteStep` = `links | objects | item`, PDOC deletes in the step-1 transaction; 006-C is an LSI1 query; 006-L branch/failure order; every link-pair delete conditioned `attribute_exists(PK)`; 006-K adds `linkCount = :readLinkCount`; 006-N step 1 `#version = :v AND #status = :available`, ~20 s budget then 503 + retry-after; `isExpired` on every read; `COUNTERS.documents` ±1 (002 support metadata reads it) and `entityType = if_not_exists`.
  - T011: re-read `DOC#` before any vault clean-up (a duplicate event must never delete an available document's files); commit retried up to 6× on `TransactionConflict`; re-read `CONFIG#app` uncached before `quota_exceeded`; `gone` deletes `documentS3Keys.all(…, 20)`; `rejectedAt` + idempotent notification; dropped pets set `#petIds = :remaining`.
  - T012: primary-vet = transaction [ConditionCheck CONTACT#, Update META]; readers treat a dangling `primaryVetContactId` as none.
  - T013: 006-R = 4 items per link; final REC delete conditioned on `docLinkCount` 0/absent, step 0 re-run once.
  - T014: an id missing from `?ids=` stays pending.
  - Grants (T022/T024): api-records writes `DOC#` (006-R) and `BatchGetItem` (006-T); api-contacts `ConditionCheckItem`; api-documents LSI1 in pet partitions; bucket expires noncurrent versions and delete markers.
  - Risks: dev WCU worst case for a 20-link pet removal (~2,900 WCU > burst) — no such fixture on dev (T027); stuck `deleting` has no reconciler (global open point 7, slice 011); `document_rejected` keeps the title for 13 months (open point 8, privacy).
