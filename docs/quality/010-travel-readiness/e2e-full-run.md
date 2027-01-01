# 010 Travel readiness: full Playwright run (T037)

Requirements: US-052, US-053, US-054, US-056, NFR-022, NFR-024.

Command (from `tests/`, one project at a time, 3 workers, list reporter, screenshots off):
`E2E_SHOTS=0 npx playwright test --config e2e/playwright.config.ts --project=<p> --workers=3`
Failures were re-run alone with `--workers=1` on the failing `file:line` specs.

## New specs (mocked network, FR and EN)

| Spec | Tests (per language) | Covers |
|---|---|---|
| `travel-wizard.spec.ts` | 7 | quick check, time field only when it applies, not covered, save, edit prefilled with If-Match, 409 |
| `travel-checklist.spec.ts` | 5 | statuses and sentences, actions, deadlines, legal basis, stale warning, rules unavailable, history |
| `trips.spec.ts` | 8 | list and tabs, show more, detail, read-only past trip, delete and 409, dashboard card, calendar item, `trip_result_changed` |
| `trip-reminders.spec.ts` | 5 | nothing created without confirmation, create selected, Create all, `proposal_outdated` |

Total 25 tests per language, 50 in all. Shared fixture: `fixtures/travel-setup.ts`.

## Results per project (609 tests each)

| Project | Passed | Failed | Skipped | Flaky (fail in full run, pass alone) |
|---|---|---|---|---|
| chromium | 565 | 31 | 13 | 31 |
| mobile-320 | 603 | 0 | 6 | 0 |
| firefox | 585 | 1 | 23 | 1 |
| webkit | 575 | 6 | 28 | 5, plus 1 test bug fixed |

After the re-runs there are no remaining failures. The skips are the project-conditional skips already present before 010.

## Flakes (full run under load, pass when re-run alone)

- chromium (re-run alone: 70 passed, 3 skipped): auth:280, auth:669, backoffice-rules:36, :88, :128, calendar:293, contacts:532, governance-visual.a11y:399, import-allowance:34, :213, import-reminders:274, import-review:301, :643, import-wizard:149, :475, :516, :647, pets-weight:57, pets:301, :566, privacy:73, public-rules:123, rabies-status:66, records:114, rules-visual.a11y:278, shell.a11y:103, travel-checklist:24, travel-visual.a11y:460, trip-reminders:25, trips:32.
  The first chromium run was done while another job loaded the machine (durations 25 to 50 s against a 60 s limit); the failures are timeouts. None points to the 010 changes: the dashboard, calendar, notifications and shell specs pass alone.
- firefox: pwa.spec:209 (update prompt with a sensitive field).
- webkit: governance-visual.a11y:228 and :399, rules-visual.a11y:184, :278, :305.

## Test fix

- `travel-wizard.spec.ts` "edit link opens the wizard prefilled": `getByLabel('Rex').toBeChecked()` failed on WebKit only (the label resolves to a non-checkbox element). Now `getByRole('checkbox', { name: 'Rex' })`. Passes on chromium and webkit, EN and FR.

## Older specs changed

None. The 010 shared changes (Trips card always visible, no "Nothing planned" with trips, Trips in the nav) did not break any older expectation.

## Product bugs

None found.

## Pre-PR run (2027-01-01, after review rounds 1-3, commit b8889b8)

| Project | Result |
|---|---|
| chromium, firefox, webkit | 611 tests each, run in one pass. 14 failures; 11 passed alone with `--workers=1` (load timeouts). The other 3 were one real bug on all three browsers: calendar PageDown on the 1st (004 FR-084 bug, visible only in the first days of a month), fixed in b8889b8. Calendar spec then passed on all 4 projects (51 passed, 5 skipped). |
| mobile-320 | 605 passed, 6 skipped (full project rerun; the combined run hit the 2 h timeout after 115 mobile tests, with 4 back-office failures there; all pass in the full rerun). |
