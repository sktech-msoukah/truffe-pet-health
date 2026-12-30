# 009 rabies rules engine: full Playwright run (T041)

Command (from `tests/`): `npx playwright test --config e2e/playwright.config.ts --project=<p> --workers=2` (sharded `--shard=i/N`, each command under 600 s). Network is mocked; the web app is served by `vite preview` on 127.0.0.1:4173.

## New specs (US-051, US-055, US-068, US-069)

| Spec | Tests per project | Covers |
|---|---|---|
| `rabies-status.spec.ts` | 13 per language | panel (5 statuses, version, explanation, FR-155 prompt, stale warning, other-date request, keyboard, error and retry), dashboard card |
| `public-rules.spec.ts` | 4 per language | signed-out page (no authorization header, lang param), not published, error then retry, footer link, focus |
| `backoffice-rules.spec.ts` | 14 per language | overview, draft creation (409 draft_exists), read-only versions, verify dialog (Idempotency-Key), editor (If-Match), conflict dialog, run, filters, publish gates, `rules_stale` notification |

Shared data: `tests/e2e/fixtures/rules-setup.ts`. No `waitForTimeout`, no `test.only`.
Three-spec run on the current code (after the T022 follow-up: 409 `engine_incompatible`, unique RUN# key): chromium 54 passed (3.5 m), firefox 54 passed (5.9 m).

## Full suite, counts per project (539 tests)

| Project | Passed | Skipped | Failed | Notes |
|---|---|---|---|---|
| chromium | 534 | 5 | 0 | 6 shards, run before the T022 follow-up; the three new specs re-run after it: 54/54 |
| firefox | 526 | 13 | 0 | 10 shards, same note; three new specs re-run after it: 54/54 |
| webkit | 521 | 18 | 0 (1 flake) | 10 shards, one failure in shard 7, see below |
| mobile-320 | 533 | 6 | 0 | 6 shards |

Skips are the existing project-specific `test.skip` conditions, unchanged.

## Failure and flake classification

- webkit shard 7, `import-wizard.spec.ts:363` "New pet from a passport creates no pet before the confirmation": `page.goto('/sign-in')` failed with "Failure when receiving data from the peer" (browser to preview connection), not an assertion. Re-run alone with `--repeat-each=3`: 3 passed. Classified as an environment flake (overlapping runs on the same machine and port at that time). No product bug.
- A broader `--repeat-each=3` of the whole `import-wizard.spec.ts` on webkit showed errors, including "worker process exited unexpectedly (code=143)". It overlapped with other Playwright processes started from this session, so it is not a reliable signal. The single test re-run above, done alone, passed.

## Test fixes made while writing the specs

- Added the vaccination date to the RULE-RAB-2 check params (heading text).
- Replaced assertions that expected a new request after reset (the cached answer sends none) with a badge check and "no request with a date after reset".
- Firefox: the error state appears only after the react-query retry back-off, so the visibility assertion uses a 25 s timeout.
- Publish success assertion scoped to `.ui-alert--success` (strict-mode fix).

No product bug found. No existing file was modified; no commit.

## Orchestrator re-run after review round 1 (4094ed9, 2026-12-30)

Full suite, `--workers=2`, one project after the other:

| Project | Passed | Skipped | Failed |
|---|---|---|---|
| chromium | 542 | 10 | 0 |
| firefox | 531 | 19 | 2 |
| webkit | 527 | 24 | 1 |
| mobile-320 | 545 | 6 | 1 |

The 4 failures passed when their files were re-run alone: firefox `document-viewer.spec.ts` 21/21, webkit `rules-visual.a11y.spec.ts` 5/5 (6 skipped by design), mobile-320 `notifications.spec.ts` 9/9. They are timing flakes under machine load (two 008/005 specs and one 009 visual spec), not product defects. CI is the deciding run.
