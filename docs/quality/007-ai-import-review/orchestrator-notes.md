# 007 – Orchestrator notes

## Owner decisions (2026-12-26)
- CD-1: default model = the cheapest that works for the case, `eu.amazon.nova-lite-v1:0` (ACTIVE in eu-west-1, checked with read-only `list-inference-profiles`). It is a deploy-config parameter (`ai.defaultModelId`), pinned per import; switching needs no code change.
- CD-2: gated real-Bedrock dev runs approved in principle; the owner opens the window per run.
- CD-3: dev engineering spend guard USD 0.25/month (`ai.spendGuardMicroUsd` 250,000).

## Wave 1 hand-offs
- **R-01 (T002 → wave 2)**: data-model v1.1 findings 1–16 and hand-offs R-1..R-10 (007 data-model §10.9) are binding for T003 follow-up (`gsi2.importExpiry` deprecated), T013, T017–T020, T027/T029 (`s3:ListBucket` on `uploads/*/imports/*` for api-imports), T031 depth cases, T046.
- **R-02**: spec wording to align with T002 (R-7): CL-04 `upload_missing` is decided at submit (ListObjectsV2); CL-23 contacts are created before records; CL-26 a retry from `partially_completed` does not re-reserve the quota.
- **R-03**: the global §17 open points 7–8 are 006 items (slice 011), not affected by 007; they stay open. T002's task line asked to close them by mistake.
- **R-04**: `IMPORT_LIMIT_NAMES` was defined twice (T003 `imports/limits.ts`, T004 `errors.ts`, different values). Kept T003's (5 names); removed T004's. `ACKNOWLEDGEMENT_REQUIRED` mapped to 409 / `errors.acknowledgementRequired` in `services/api/src/platform/errors.ts`.
- **R-05 (T006)**: prices verified with `aws pricing get-products` (eu-west-1, `eu.` profiles, USD per 1M tokens): Nova Lite 0.069 in / 0.276 out / 0.01725 cache read; Nova 2 Lite 0.374 / 3.157 / 0.0935; Haiku 4.5 1.10 / 5.50 / 0.11 / cache write 1.375. **Price unit decided**: `ai.allowedModels[].prices` hold integer micro-USD **per 1M tokens** (`input`, `output`, `cacheRead`, `cacheWrite`), so cache-read prices stay integers; Claude cache-write tokens are billed at their own price. Applies to T010, T017, T027.
- **R-06 (T006)**: operator policy only changed (`DevBedrockWindowSwitch` PutParameter on the dev extractor-mode parameter; failure-queue pattern `*-*s-failed`). `apply-iam.sh --with-maintainer-roles` is an owner action, only needed if an operator role (not the admin SSO profile) opens the window; it does not block build or deploy. Bedrock model invocation logging checked OFF in eu-west-1 (read-only, 2026-12-26), as NFR-017 requires. T027 must assert only `doc-processor` can `PutObject*` on `imports/*`, and must add `s3:ListBucket` (prefix `uploads/*/imports/*`) for `api-imports` (T002 R-6).
