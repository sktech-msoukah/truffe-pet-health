# 007 e2e full run (T035)

Mocked network only (no backend, no Bedrock). Specs: `tests/e2e/import-wizard.spec.ts`, `import-review.spec.ts`, `import-reminders.spec.ts`. Fixtures: `fixtures/imports-api.ts` (builders, stateful review backend; `iid()` fixed, the letter I is not valid in an Id26), `fixtures/imports-setup.ts`.

## Run 1: full suite on the build with both web fixes (PB-007-E2E-01, dashboard link)
Each project run on its own (1500 s limit each). Totals include the 3 new specs.

| Project | passed | failed | skipped | total |
|---|---|---|---|---|
| chromium | 414 | 2 | 1 | 417 |
| firefox | 408 | 1 | 8 | 417 |
| webkit | 404 | 0 | 13 | 417 |
| mobile-320 | 410 | 1 | 6 | 417 |

Failures, all resolved:
- chromium + firefox, `import-wizard` dashboard link test: test bug (the dashboard mock had no pets, so the empty state showed). Fixed in the spec; passes on webkit in the same run and in the rerun.
- mobile-320, `import-review` side-by-side test: test bug (the page image is hidden on the stacked layout). Assertion limited to desktop.
- chromium, `calendar.spec` "a month of 200 items is rendered in 1 s or less": timing under load, not related to 007 (passes in the rerun).

New specs per project (run 1): import-wizard 22 tests, import-review 22, import-reminders 11 (firefox and webkit skip 1 reminders test: CLS is Chromium only; mobile-320 skips 1 review test: keyboard zoom needs the desktop layout).

## Run 2: rerun after the spec fixes (import-wizard, import-review, calendar.spec, all dashboard specs, 4 projects)
271 passed, 8 skipped, 1 failed. The failure (firefox, dashboard empty-state test, sign-in timeout under load) passed 2/2 when rerun alone.

## Product bugs
- PB-007-E2E-01 (busy primary button colour contrast): fixed in the web app, `test.fail` removed, the spec passes.
- No open product bug.

Older specs: no older spec was broken by the fixture changes.

## Pre-PR run (728022b)
Full suite on the rebuilt app at HEAD 728022b (after the review loop 2 fixes), each project run alone with a bounded timeout. The mock `imports-api.ts` does not send `actions` on the import view, so nothing needed aligning with R-32. No test change was needed.

Because the machine was slower than in the earlier run, the firefox and webkit runs exceeded the 1500 s limit as single runs, so they were rerun in 3 shards each (same total test count, 417 per project).

| Project | Passed | Failed | Skipped | Notes |
|---|---|---|---|---|
| chromium | 415 | 1 | 1 | calendar timing test, passed on rerun |
| firefox (3 shards) | 408 | 1 | 8 | pwa timing flake, passed on rerun |
| webkit (3 shards) | 403 | 1 | 13 | same pwa test, passed 3 of 3 on rerun |
| mobile-320 | 411 | 0 | 6 | |

Failures and cause (none caused by 007):
- chromium, `calendar.spec` "a month of 200 items is rendered in 1 s or less" (US-031, NFR-002): a render-time budget missed under machine load; passes alone (rerun).
- firefox and webkit, `pwa.spec` "a new version asks for confirmation when a sensitive field holds input" (FR-041): timing flake in the service-worker update prompt (a page `load` event timeout on firefox, the prompt text on webkit); the PWA code was not changed since the foundation slice; the test passes on rerun (webkit 3 of 3, firefox and chromium 1 of 1).

Product bugs: none found. The new `import-wizard`, `import-review` and `import-reminders` specs passed on all 4 projects in this run. The regenerated `docs/quality/004-*/visual/*.png` were reverted.
