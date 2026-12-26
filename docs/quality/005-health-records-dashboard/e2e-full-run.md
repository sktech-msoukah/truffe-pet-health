# 005: full Playwright run (T031)

Date: 2026-12-26 · branch `005-health-records-dashboard` · fresh `npm run build -w apps/web` · config `tests/e2e/playwright.config.ts` · all projects (chromium, firefox, webkit, mobile-320), mocked network.

| Result | Count |
|---|---:|
| Passed | 1105 |
| Failed | 2 |
| Skipped | 25 |
| Duration | 44.1 min |

## New 005 specs (all projects)

| Spec | Tests per project | Total |
|---|---:|---:|
| dashboard.spec.ts | 12 | 48 (CLS test skipped on firefox/webkit: no layout-shift entries) |
| records.spec.ts | 15 | 60 |
| record-forms.spec.ts | 22 | 88 |
| courses.spec.ts | 17 | 68 |

All passed in the full run.

## Failures (pre-existing flake, not 005)

- `pwa.spec.ts:209` "[FR-041] a new version asks for confirmation when a sensitive field holds input" on **firefox** and **webkit**: the update banner appeared without the draft line.
- Isolated rerun (`--repeat-each=2`, firefox + webkit, both update-prompt tests): 6 passed, 2 failed, on the sibling test `pwa.spec.ts:203`, so it is intermittent and moves between the two tests.
- Scope: the sign-up page and the service worker; no 005 change touches them. Likely cause: each project rewrites the same built `sw.js` in parallel (`updateScenario` writes `SW_FILE`), so one project's update races another's. Already tracked as **FU4-01** ("webkit pwa ... intermittent"); firefox added to it.

## Fixes made during this run's preparation

- `apps/web/src/components/ui/Dialog.tsx`: a nested dialog's native `close`/`cancel` bubbled through React and closed the parent (calendar detail panel lost "Appointment cancelled."). The dialog now ignores bubbled events (`target !== currentTarget`). `courses.spec.ts` asserts the message again.
- `tests/e2e/pets.spec.ts:537`: waited for a "My pets" link on `/app` (hidden behind the menu at 320 px since the 005 dashboard); it now waits for the "My space" h1.
- Calendar managed items: accessible name in visible order (WCAG 2.5.3); shell header CLS at 320 px 0.072 → 0.007.
