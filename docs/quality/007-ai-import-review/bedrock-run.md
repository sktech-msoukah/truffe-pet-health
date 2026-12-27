# 007 T043: gated real-Bedrock run (dev)

Date: 2026-12-27, 22:35:45 to 22:36:30 UTC. Target: AWS dev (eu-west-1), main ee6661b. Model: `eu.amazon.nova-lite-v1:0` (`ai.defaultModelId` in `infra/config/dev.ts` line 51; every PAGE# item says the same). Window `bedrock-until:2026-12-27T23:19:39Z` was open before, during and after (opened and closed by the orchestrator, not by this run). Approval CD-2, one run.

Command (from `tests/`): `RUN_ACCEPTANCE=1 RUN_BEDROCK=1 ACCEPTANCE_EMAIL_BASE=qa@example.com ACCEPTANCE_CODE_SOURCE=admin-confirm SMOKE_API_URL=<ApiUrl> SMOKE_WEB_URL=<WebUrl> npx vitest run --config vitest.acceptance.config.ts acceptance/imports/bedrock.acceptance.test.ts`.
A first launch (22:35:28 UTC) stopped at environment validation (`ACCEPTANCE_EMAIL_BASE` missing) before any sign-up, import or Bedrock call: nothing consumed. The run above is the single real run. 1 sign-up (main user, deleted by teardown). 1 import, 10 files, 11 pages.

## Result: 9 passed, 1 failed (10 tests)

| Assertion | Result |
|---|---|
| NFR-003 batch terminal within 120 s, ready/partial only | PASS: `ready_for_review`, 18.6 s end to end (11 pages) |
| US-045 FR-127/128 passport identification (chip, Mimosa) and rabies (batch DEMO-RB-0001, date 2024-05-10) | PASS |
| US-045 FR-129 / NFR-032 owner page ignored, 0 owner strings in review and stored items | PASS: 0 leaks |
| US-045 FR-131 stamped batch is `not_readable` | FAIL (see below) |
| US-045 FR-131 no valid-until gives `not_found` | PASS |
| US-045 FR-132 two chips, two groups | PASS |
| US-045 FR-135 handwritten 03/04/25 low confidence, ack required | PASS |
| US-045 NFR-016 injection page: schema fields only, no 2040 | PASS (model returned 0 items, `other_or_unreadable`; "2040" absent) |
| NFR-031 usage from PAGE#, spend counter grew, within guard | PASS |
| NFR-027 redacted recordings written, 0 owner strings | PASS: 11 new files in `services/api/src/imports/ai/contract/recordings/eu.amazon.nova-lite-v1_0/` (`real-*.json`) |

Owner-data leaks: 0 (review, stored items, recordings).

## Failure: stamped-batch (FR-131 not_readable)
Received `batch = {status: found, value: "STAMP-7731", confidence: high, requiresAck: false}`, expected `not_readable`. Cause: model behaviour on this fixture, not a pipeline defect. Nova Lite read the stamped batch confidently and returned the same product, date, valid-until and vet as the committed fake fixture `services/api/src/imports/ai/fixtures/stamped-batch.json`, whose own `batch` is `found` / `STAMP-7731` / medium. So the fixture image/JSON does not encode an unreadable batch, and the test expectation (not_readable) does not match the fixture the fake path also uses. Product decision needed: either the stamped-batch PNG should really be illegible (fixture/test change), or the assertion should accept a model that reads the stamp. Not re-run (single approved run).
Side note: the model returned `docType: other_or_unreadable` / section `other_vaccinations` for this page while still extracting a vaccination item; the proposal still came through.

## Tokens and cost (PAGE#.usage, 11 pages)
Input 90 244, output 3 964 tokens, cache read 0. Cost 7 326 micro-USD (about 0.0073 USD). Per page about 8 198 input tokens (image) and 26 to 1 025 output; per-page cost 573 to 849 micro-USD.

## AISPEND#2026-12
Before: item absent (0 / 0 pages). After: `spentMicroUsd` 7 326, `pages` 11 (`pages:eu.amazon.nova-lite-v1:0` 11, `usd:` 7 326). Within the dev guard (assertion passed).

## Time (NFR-003 / SC-007-002)
Queued to ready_for_review: 18.6 s for 11 pages (budget 120 s). Whole test file 39 s.

## AWS/Bedrock Invocations
CloudWatch `AWS/Bedrock` Invocations, ModelId `eu.amazon.nova-lite-v1:0`, 22:30 to 22:45 UTC: Sum 11 (one per page, 0 retries). No other model.

## Contract tests
`npx vitest run src/imports/ai/contract` in services/api: 26 passed. No owner string in the new recordings (checked by the test per file).

## State after
Extractor-mode still `bedrock-until:2026-12-27T23:19:39Z` (orchestrator closes it). `imports-failed` queue: 0 messages. No import left `queued` or `processing` (scan of the dev table found none; the test user and its data are removed by teardown). New untracked files: the 11 recordings; nothing committed, no product/infra change.
