# 005 visual and accessibility pass (T028) [NFR-022] [NFR-024]

Captured with Playwright (Chromium, reduced motion) on the production build served by `vite preview`, with the e2e mock fixtures
(mock-cognito, pets-api incl. `GET /v1/pets`, reminders-api) plus synthetic 005 answers (dashboard, timeline, record, doses,
health status, calendar). Synthetic data only. Viewports: 320 px, 768 px, desktop (1280 px). File names: `<screen>-<320|768|desktop>.png`.
Dialog shots are full-page captures, so the fixed dialog appears mid-page.

Checked on every screen: horizontal overflow (none at 320 px), `[style]` attributes (none), axe WCAG 2.1 A/AA, targets under 44 px,
layout shift, focus return after closing a dialog (Stop the course, Complete appointment, Delete: focus returns to the opener).

| Screen | Files | Finding fixed |
|---|---|---|
| Dashboard `/app` | `dashboard-*` | none: no overflow with a 70-character medication name, status text plus icon, DISC-5 next to each dosage, 0 axe violations |
| Pet profile (conditions, vaccination status, courses, latest records) | `pet-profile-*` | text links (Back to my pets, See all, Add a record, Open the record, Open course) were 21 to 24 px high: now 44 px. Condition badge area keeps one row of height when no condition exists |
| Records timeline | `timeline-*` | intro line and "Add a record" button appeared after load and pushed the filters (CLS 0.158 at 320 px): space reserved, CLS back to the shell baseline. Back link 44 px |
| Record detail (course with doses, appointment, condition) | `record-detail-course-*`, `record-detail-appointment-*`, `record-detail-condition-*` | Back and Open in the calendar links 21 px high: now 44 px |
| Record create and edit forms | `record-form-create-*`, `record-form-edit-*` | content padded twice at 320 px (fields 205 px wide): single padding. Cancel link 24 px high: now 44 px |
| Dialogs: stop course, complete appointment, delete, conflict | `dialog-stop-course-*`, `dialog-complete-appointment-*`, `dialog-delete-*`, `dialog-conflict-*` | focus lands in the dialog and returns to the opener; Cancel link of the form now 44 px |
| Calendar (agenda and month): dose and appointment items | `calendar-agenda-*`, `calendar-month-*` | month count badge was 8 px wide (shrunk to its text): now fills the day cell (at least 44 px) |

## Open items (not fixed here)

- Calendar agenda: axe `label-content-name-mismatch` (WCAG 2.5.3) on dose and appointment items. The visible text order (title, pet,
  kind, dosage, category, state) differs from the `aria-label` order (title, pet, category, state, date, kind, dosage). Needs a decision
  on the label composition (calendar `item.label` string or the markup order), which is behaviour/i18n, out of T028 scope.
- Calendar month at desktop: `.calendar-item` buttons are 28 px high (dense grid, pointer devices; at 320 and 768 px the grid shows count badges of 44 px).
- Shell (`layout.css`, not 005): the header wraps once the session loads at 320 px and shifts the page by about 0.072 CLS on every screen.
  Profile at 320 px totals 0.099 (budget 0.1), so any extra shift there would exceed it.
