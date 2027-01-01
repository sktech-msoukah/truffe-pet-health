# Accessibility audit LA-01 (011, T034) [NFR-022] [NFR-024]

Status: automated sweep done, no finding. Manual checks and the Firefox/WebKit runs are still open (see "Not covered" and "Manual checklist OA-14").

## Scope

- 74 distinct routes, each at 320 px and 1280 px, in FR and EN (254 route/width/language runs completed, none missing):
  - public: `/`, `/sign-in`, `/sign-up`, `/verify-email`, `/forgot-password`, `/reset-password`, `/consents`, `/rules`, five `/legal/*` pages, `/account-deleted`, `/email/unsubscribe`, a 404;
  - signed in (one pet, Rex): `/app`, pets (list, new, profile, edit, weight), records (timeline, new), summary, documents, contacts (list, new), calendar, reminders/new, notifications, trips (list, new, check), imports (list, new), settings (hub, profile, notifications, security, privacy), an in-app 404;
  - import status, review and reminders (one seeded import);
  - back office as administrator: `/admin`, users, audit, rules, ai, feedback, metrics, a 404.
- 42 rendered emails: 21 templates (identity catalogue, reminder, digest, trip change), FR and EN.
- Target: local `vite preview` build, network fully mocked (existing `tests/e2e/fixtures`), synthetic data. Not verified against AWS.
- Engine: Chromium only (projects `chromium` at 1280 px and `mobile-320`).

## Method and tools

- Playwright CLI with `tests/e2e/la01-audit.spec.ts` (skipped unless `A11Y_AUDIT=1`). It collects findings and never asserts on them. Raw output: `.tmp/a11y-findings.jsonl` (git-ignored).
- Per route: settle animations (reduced motion emulated), then
  - axe-core (`@axe-core/playwright`), tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa;
  - horizontal overflow (`scrollWidth - clientWidth`), WCAG 1.4.10;
  - interactive targets smaller than 24 x 24 px (WCAG 2.2 SC 2.5.8; inline links exempt);
  - animations still running under `prefers-reduced-motion: reduce`;
  - number of h1, and redirects;
  - keyboard walk: up to 45 Tab presses, focus indicator present (outline or box-shadow) on each stop, no trap.
- Emails: rendered by the API templates (`renderEmail`, `renderReminderEmail`) through `tsx`, loaded with `page.setContent`, axe with the 2.1 A/AA tags.

## Results

| Check | Result |
|---|---|
| axe violations (WCAG 2.0/2.1 A/AA, 2.2 AA) | 0 on all 254 runs |
| axe violations on the 42 emails | 0 |
| Horizontal overflow at 320 px | 0 routes |
| Targets under 24 px | 0 |
| Focus indicator missing during keyboard walk | 0 (about 20 stops per page on average) |
| Keyboard trap | none observed |
| Animations running under reduced motion | 0 |
| h1 count other than 1 | 0 |
| Redirects | `/consents` to `/sign-in` when signed out, `/admin` to `/admin/users`: both expected |

Findings to route in T035: none from this sweep. T035 keeps FU7-07 (shell CLS at 768 px, Notifications link over the language switcher) and FU8-06 (header height change when the session resolves), which this sweep did not re-measure.

## Transient crash (not reproduced)

During the first run, Chromium at 320 px (project `mobile-320`, EN, signed-in group) crashed on `/app/settings/security` (page.evaluate: "Target crashed"). Every later route of that test then failed with "Page crashed", because the page stayed dead. A later re-run of the same group at 320 px passed in full (no error). Cause unknown: likely machine load (two workers, long test), possibly memory at 320 px. Not reproduced, so not routed. Watch it in the T046 full run.

## Not covered

- Firefox and WebKit (the existing specs run axe there).
- Interactive keyboard walks of the flows: calendar rescheduling, import review decisions, trip wizard steps, summary generation, back office actions. Only the first 45 Tab stops of each page were walked.
- Record, document and contact detail and edit pages (the mock has no such data).
- Colour contrast beyond what axe computes; the 44 px target rule (the audit measured 24 px).
- The summary PDF structure check (covered by the T011 unit tests, not re-run here).
- Screen readers, real devices, PDF/UA validation (manual, below).

## Manual checklist OA-14 (owner)

- [ ] Screen readers: NVDA + Firefox or Chrome (Windows), VoiceOver + Safari (macOS and iOS), TalkBack + Chrome (Android). Walk: sign-in, dashboard, add a pet, record form, calendar rescheduling, import review, trip wizard and result, summary download, back office metrics. Check names, states, live messages, focus after dialogs.
- [ ] Devices: one small phone (320 to 360 px wide), one tablet, 200% browser zoom and text-only enlargement, a keyboard on desktop, Windows high contrast.
- [ ] Summary PDF: run PAC (PDF/UA) and veraPDF on a generated health summary (FR and EN); check tags, reading order, document language and title, table headers.
- [ ] The 44 px rule: measure the project's internal 44 x 44 px target rule on real phones for buttons, checkboxes and table actions.
- [ ] Publish or update the accessibility statement (T036) with the outcome.

## Screenshots (320 and 1280 px, FR and EN)

Folder: `docs/quality/011-launch-readiness/visual/`

- [summary-fr-320](visual/summary-fr-320.png), [summary-fr-1280](visual/summary-fr-1280.png), [summary-en-320](visual/summary-en-320.png), [summary-en-1280](visual/summary-en-1280.png) (default form state).
- [admin-metrics-fr-320](visual/admin-metrics-fr-320.png), [admin-metrics-fr-1280](visual/admin-metrics-fr-1280.png), [admin-metrics-en-320](visual/admin-metrics-en-320.png), [admin-metrics-en-1280](visual/admin-metrics-en-1280.png).

## Re-run

1. Render the emails to `.tmp/emails.json` (a `tsx` script calling `renderEmail` and `renderReminderEmail` for FR and EN; the email test reads that file).
2. From the repository root:

```
A11Y_AUDIT=1 E2E_SHOTS=1 timeout 900 bash -c 'cd tests && npx playwright test --config e2e/playwright.config.ts e2e/la01-audit.spec.ts --project=chromium --project=mobile-320 --workers=1 --reporter=line'
```

`A11Y_AUDIT=1` enables the audit; `E2E_SHOTS=1` also writes the 8 screenshots. Use one worker and bound the command (the signed-in group takes about 2 minutes per project and language). If port 4173 is busy, wait until it is free.
