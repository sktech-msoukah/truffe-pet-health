# 011 UI design notes: summary page and metrics page

Task T008 | FR-178, FR-180, FR-206, NFR-022 | US-059, US-070 | CL-09, CL-16, CL-14, CL-18
Stack: React + Vite SPA, plain CSS tokens (`apps/web/src/styles/tokens.css`), primitives from `apps/web/src/components/ui`. No new token, no new primitive, no chart library, no animation beyond `--transition-fast`. Both pages are lazy routes; copy goes in the `reports` namespace (summary) and the admin labels (metrics), FR and EN.

## 1. Shared rules

- Layout: single column, `max-width: var(--content-max)`, page padding `--space-4` (320 px) and `--space-6` from 40 rem. One `h1` (`--font-size-h1`, `--font-display`), `h2` per section. Landmarks come from the existing app shell (`main`) and `AdminLayout`.
- Colour: page on `--color-bg`, cards on `--color-surface` with `--color-border` and `--shadow-card`. Status colours only as a tint behind a word (`*-soft` background + `--color-*` text), never alone.
- Targets >= `--target-min` (44 px). Focus ring `--color-focus`, `--focus-ring-width`. Body text >= 1rem.
- No horizontal scroll at 320 px (WCAG 1.4.10). Every table uses `DataTable` (stacked cards below 40 rem).
- Reduced motion: no motion is required; the only transition is `--transition-fast` on hover/focus and is disabled under `prefers-reduced-motion`.
- States on both pages: loading (`Skeleton`, `aria-busy` on the region), error (`Alert tone=error`, `role=alert`, with a retry `Button variant=secondary`), empty/not collected (words, not blank cells).

## 2. Summary page `/app/pets/:petId/summary` (CL-09)

Entry: a "Health summary (PDF)" `TapAction`/link on the pet profile, text plus icon, 44 px.

### 2.1 Structure (top to bottom)

1. `h1` "Health summary (PDF)" + pet name (`PetAvatar` small + `UserText` for the name, since it is user text).
2. Short intro (one sentence: what the PDF contains, confirmed data only).
3. Form `<form>` with `FormErrorSummary` on top when invalid.
   - Fieldset "Sections" (legend). Seven `Checkbox` rows in a `SectionPicker`: identification, conditions, courses, vaccinations, antiparasitics, visits, contacts; all ticked by default. Above them a text button "Select all / Clear all" (`Button variant=ghost`, label switches, `aria-pressed` not used; the label states the action). Error text under the fieldset when none is ticked: "Choose at least one section." (`aria-describedby`, `aria-invalid` on the group via the fieldset error id); "Generate" is `disabled` in that state AND the error message is visible, so the reason is not only a greyed button.
   - "Vet visits" row reveals, directly below it, a `Select` "Period": 3, 6, 12 (default), 24 months, All. Hidden (not just disabled) when visits is unticked; `aria-controls`/`aria-expanded` are not needed on a checkbox, so the reveal is announced by placing the select immediately after the checkbox in DOM order.
   - Fieldset "PDF language": `SegmentedControl` (or two radios) Francais / English, default = account language. Hint: "Independent of the app language." Options are labelled in their own language (`lang` attribute on each label).
   - `Checkbox` "Include my name and phone" (unticked). When ticked, two `TextField` appear below it: "Name" (max 80) and "Phone" (`inputmode=tel`, `autocomplete=tel`, max 30), with the persistent note (`Banner`-lite, info tone, icon + text): "Used only for this PDF, not saved."
   - Primary `Button` "Generate" (full width at 320 px, auto width from 40 rem). While running: `aria-busy`, label "Generating...", button stays focusable but ignores a second press (no double submit).
4. Result region (below the form, `role=status`, `aria-live=polite`, focus moved to its heading on success): see 2.2.
5. `Disc1Footer` at the bottom as on the other pet pages (DISC-1 in the app; DISC-6 is inside the PDF).

### 2.2 Result

- Success card (`--color-success-soft`, check icon + text "Your summary is ready"): file name shown in a monospace-free plain line (`truffe-<pet>-<yyyy-mm-dd>.pdf`), size in KB, generation date with zone.
- Actions in a row that wraps: "Download" (`Button` primary, always) and "Share" (`Button` secondary, rendered only when `navigator.canShare({ files })` is true; no disabled placeholder). Share runs in the button's own click. A cancelled share (`AbortError`) shows nothing.
- Secondary text button "Change options" returns focus to the first form control and keeps the chosen values.
- Errors in words, `Alert tone=error`: 429 "You have generated many summaries. Try again at HH:MM." (time in the owner's zone, `ZoneLabel`); 503/network "The summary could not be generated. Try again." with a retry button; 404 "Pet not found." with a link back. The form stays filled in every error case.
- Privacy: no preview of the owner name/phone after generation; the blob URL is revoked on leave.

### 2.3 Tokens and states

| Element | Default | Hover | Focus | Disabled/invalid |
|---|---|---|---|---|
| Checkbox row | surface, border `--color-border` | `--color-accent-soft` row | 3 px `--color-focus` ring | error text `--color-danger` + icon, border `--color-danger` |
| Generate | `--color-accent` on `--color-accent-contrast` | darker accent via existing Button hover | ring | reduced opacity + the visible "Choose at least one section." message |
| Success card | `--color-success-soft`, text `--color-success` | n/a | n/a | n/a |
| Error card | `--color-danger-soft`, text `--color-danger` | n/a | n/a | n/a |

### 2.4 320 px

One column; checkboxes stacked full width; language control stacks its two options if they do not fit (`SegmentedControl` wraps); "Generate", "Download", "Share" full width and stacked in that order; fields never narrower than the viewport minus 2 x `--space-4`. Phone keyboard: `inputmode=tel` on the phone field.

### 2.5 Accessibility and copy

- Every control has a visible label; errors linked with `aria-describedby`; `FormErrorSummary` links to the first invalid control.
- Keyboard order = visual order: sections, visits period, language, owner box, Generate, result actions.
- The result status is also a heading, so screen-reader users can jump to it.
- Copy is the `reports` namespace; FR and EN keys are added together (no English fallback string shown in FR).

## 3. Metrics page `/admin/metrics` (CL-16)

Lives in `AdminLayout`; nav entry "Metrics" for `support`, `rules-editor`, `admin` (all read-only, no configuration on the page, so no action buttons).

### 3.1 Structure

1. `h1` "Metrics" and a header bar: month picker (`Select` "Month", options = current month back 13 months, label "Month YYYY-MM" localised; default current UTC month). Changing it refetches; focus stays on the select; the results region is `aria-busy` with `Skeleton` rows during the load.
2. Notes block (`DescriptionList`, small text, info tone, icon + text): "Months are in UTC." and "Collected since YYYY-MM-DD." (from `collectedFrom`). When the month precedes the collection: a `Banner` (info) "Not collected: collection started on YYYY-MM-DD." and every value reads "not collected".
3. `h2` "Activity" with a `DataTable` (caption "Activity, <month> and <previous month>"): columns Metric (row header), Current, Previous, Change. Rows: sign-ups, verified users (month new + total), monthly active users, pets per species (one row per species, stock and new), imports submitted/ready/failed/confirmed, success rate, failure rate, median and p95 processing time ("<= X s"), field edit rate, reminders sent (in-app, email), bounces, complaints (count and rate), export requests, deletion requests, travel checks. Group rows with `h3`-free sub-captions by splitting into three tables: "Users and pets", "Imports and quality", "Messages and requests" (shorter tables are easier to read at 320 px).
4. `h2` "AI spend": `UsageMeter` with the text "USD spent of USD cap (NN %)" always printed next to the bar; the bar is never the only carrier. Below it, the benchmark line from CL-17: model id, report reference, date, or "synthetic (dev)".
5. `h2` "Goals G1 to G8": `DataTable` columns Goal (row header, code + short name), Value, Target, Status. Status cell = `StatusBadge` with icon + word: "Met" (success tint, check icon), "Not met" (danger tint, cross icon), "Not enough data" (neutral/info tint, dash icon). G7 row also shows the structural statement (0 dosage or diagnosis texts generated). G3 row links to the latest benchmark report.
6. `Disc1Footer` not needed in the back office; the existing admin footer is kept.

### 3.2 Numbers and null handling

- Format with `Intl.NumberFormat` in the UI language; percentages with one decimal; durations "<= 30 s"; change shown as signed number plus word for a screen reader ("+12, up" / "-3, down" / "no change"), with an arrow icon `aria-hidden`; no red/green only.
- `null` value: "not collected" (muted text, `--color-text-muted`), never an empty cell or 0.
- `reason: email_disabled`: "no data (email disabled)" on reminders by email, bounces, complaints and G8.
- Denominator < 10 or incomplete window: status "Not enough data", value still shown when computable.
- The response has no personal data, so no cell renders user text; nothing needs `UserText`.

### 3.3 Tokens and states

| Element | Tokens |
|---|---|
| Table header | `--color-header-bg`, text `--color-text`, border `--color-border` |
| Row hover | none (non-interactive rows); zebra not used |
| Status Met | `--color-success` on `--color-success-soft` + check icon + "Met" |
| Status Not met | `--color-danger` on `--color-danger-soft` + cross icon + "Not met" |
| Status Not enough data | `--color-info` on `--color-info-soft` + dash icon + "Not enough data" |
| Loading | `Skeleton` blocks sized like a table row |
| Error | `Alert tone=error` "Metrics could not be loaded." + Retry; 403 shows the existing admin "no access" view, MFA missing shows the existing `MfaRequired` |

### 3.4 320 px and 1280 px

- 320 px: `DataTable` stacks each row as a card (metric name as the card title, Current / Previous / Change as labelled lines); month picker full width; no horizontal scroll. Goal cards show Status first under the title so the verdict is read before the numbers.
- 1280 px: tables in `--content-max`, Current / Previous / Change right-aligned, tabular figures (`font-variant-numeric: tabular-nums`), month picker and notes on one line.

### 3.5 Accessibility

- Tables are real tables with captions and `scope` headers (DataTable). Month change announces "Metrics for <month> loaded" in a polite live region.
- Status is a word plus icon; the icon is `aria-hidden`. Colour contrast from tokens (all >= 4.5:1 text, >= 3:1 non-text).
- Keyboard: picker, then tables (no interactive cells), the benchmark link. No focus traps, no dialogs.

## 4. Test hooks for T025, T026, T028, T029

- Stable `data-testid`-free selectors: roles and labels ("Generate", "Download", "Share", "Month", "Met/Not met/Not enough data").
- Axe must pass on both pages in FR and EN at 320 px and 1280 px (T028, T029); screenshots go in `docs/quality/011-launch-readiness/visual/`.
- Not covered here (owner manual check, plan OA-14): the real device share sheet.
