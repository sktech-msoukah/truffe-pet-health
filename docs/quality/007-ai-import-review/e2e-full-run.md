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
