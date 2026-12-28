# 008 full Playwright run (T031, SC-008-008)

Suite: 485 tests per project (tests/e2e, 4 projects), run in 4 shards per project with 4 workers, nothing left running.
The suite was run on the 008 worktree; main's code was not rebuilt for a comparison (no `npm install`), so "also fails on main" is reasoned from the code touched, not measured.

## Result

| Project | Passed | Failed | Skipped | Notes |
|---|---|---|---|---|
| chromium | 480 | 0 | 5 | 4 skips are the FR variants of the T029 visual spec (320 px only), 1 is the mobile-only file picker spec |
| firefox | 471 | 1 | 13 | first pass 468 passed / 4 failed; 3 fixed or cleared on rerun (below) |
| webkit | 467 | 0 | 18 | first pass 447 passed / 20 failed; all 20 pass on a rerun with 2 workers, one after `test.slow()` (below) |
| mobile-320 | 479 | 0 | 6 | first pass 477 passed / 2 failed (my spec, fixed) |

The new 008 behaviour specs (import-allowance 13, feedback 8, backoffice-ai 14, backoffice-feedback 22 = 57 tests) pass on all 4 projects after the fixes below. Skips are the same files on every project (FR variants of governance-visual at desktop width, mobile-only specs).

## Failures and what they were

| Spec | Project(s) | Cause | Status |
|---|---|---|---|
| feedback.spec.ts "keyboard only" (en, fr) | firefox | my spec: 12 Tab presses to prove the focus trap left Firefox's focus outside the document, so the next `Tab` never reached the radio | fixed (trap check moved to the end, 3 presses); passes on firefox and chromium |
| feedback.spec.ts "entry is in the footer and menu" (en, fr) | mobile-320 | my spec: below 48 rem the navigation (and its entry) is collapsed behind "Menu" | fixed (opens the menu first); passes on all projects |
| backoffice-ai.spec.ts "keyboard only" (en, fr) | webkit | my spec: after the last enabled radio WebKit does not wrap the arrows the way Chromium does | fixed (no assertion on the wrap, focus the approved radio and press Space); passes on all projects |
| governance-visual.a11y.spec.ts "allowance states on the wizard and the dashboard (en)" | webkit | T029 spec: 4 states at 3 widths exceeded the 60 s timeout on WebKit | fixed with `test.slow()`; passes |
| auth.spec.ts:128 "existing and new e-mail get the same neutral outcome" | firefox | reads the heading right after `toHaveURL(/verify-email/)`: it got "Create an account" (the old page) instead of "Check your email". Failed twice, once in the full run, once alone. Signed-out sign-up flow, none of the 008 files are on that route (008 only adds the feedback slot to the signed-in shell) | NOT fixed, not caused by 008 as far as the code shows; a race in the spec (URL changes before the heading does). Recommend: wait for the heading text before reading it |
| pwa.spec.ts:209 "new version asks for confirmation when a sensitive field holds input" | firefox | 27 s timeout under load (full run); passes alone | flaky under load, unrelated to 008 |
| backoffice.spec.ts (2), calendar-actions.spec.ts, import-reminders, import-review (3), import-wizard (3), pets (2), record-documents, pwa | webkit | 60 s timeouts while the machine ran 4 WebKit workers (another agent was also linting on the same tree); all pass on a rerun with 2 workers | load flakes, none caused by 008 |

## Breakages of older specs caused by 008's UI changes

None found. The new shell feedback entry (nav and footer) and the allowance calls did not break a selector or a mock in any older spec: the default allowance (20 of 20) and the 201 feedback answer in mock-cognito.ts keep every older page working, and no older spec looks for a "Send feedback" button.

## Fixture change

`tests/e2e/fixtures/account-api.ts`: the `PUT /v1/admin/ai-config` mock merged the whole request body (including `modelSettings`) into the strict `AiConfigView`, so the web client's schema rejected the answer. It now maps `modelSettings` into `models[].settings`, updates `active` and `effectiveModelId`, and puts a new first history row (with the staff user id and the reason), so the switch and history can be checked end to end.

## Orchestrator follow-up (2026-12-28)

- `auth.spec.ts:128` (firefox): race between the URL change and the verify page render. Fixed in the spec (wait for the sign-up heading to leave). Re-run alone on firefox with `--repeat-each=3`: 3/3 passed.
