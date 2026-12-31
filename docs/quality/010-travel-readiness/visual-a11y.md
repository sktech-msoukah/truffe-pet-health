# 010 visual and accessibility pass (T035) [NFR-022] [NFR-024]

Spec: `tests/e2e/travel-visual.a11y.spec.ts` (fixtures `travel-api.ts` extended with plan views, history and check result; `reminders-api.ts` with a calendar `trips` layer). Network mocked, synthetic data.
Screens: wizard (4 steps), quick check result, trips list, trip detail (checklist, reminders, dialogs), dashboard trips card, calendar trip item, `trip_result_changed` notification.
Checks per screen and width: no horizontal scroll, 0 axe violations, targets of at least 44 px, visible focus on the first tab stops, reduced motion (no motion above 10 ms), no nested parentheses in sentences, CLS of the trips card (answer delayed 1.5 s, budget 0.1).
Runs: `--project=chromium` (768, 1,024, 1,280 px, EN) 4 passed; `--project=mobile-320` (320 px, EN and FR) 7 passed.
Regenerate screenshots: `E2E_SHOTS=1 npx playwright test -c tests/e2e/playwright.config.ts travel-visual --project=chromium` (and `mobile-320`).

## Findings

| # | Screen | Finding | Result |
|---|---|---|---|
| 1 | Deadline sentences, entry time hint | Zone label "Dublin time (IST)" nested in the sentence brackets: "(Dublin time (IST))" | Fixed in strings: `wizard.zoneLabel` = "{city} time, {zone}" / "heure de {city}, {zone}"; hint reworded "Destination local time: {zone}" / "Heure locale de destination : {zone}" (FR with U+00A0) |
| 2 | Wizard review step | Summary showed the raw ICU text `{pets, plural, ...}` (the code passed `count`, the string expects `pets`) | Fixed in `TripWizard.tsx` |
| 3 | Trip detail, checklist, wizard result, list, card, calendar item | Stand-alone links 19 to 21 px high (back, edit, actions, official links, trip names) | Fixed: class `.travel-target` in new `styles/travel.css`, applied to every stand-alone link of the 010 components |
| 4 | Disc4 "Rules and sources" in the trip checklist | 21 px: `rules.css` not loaded on trip routes | Fixed: `TripChecklist` imports `rules.css` |
| 5 | Trip reminders section | Default leads read "30 days 7 days" (narrow list format) | Fixed: `leadsText` uses the short unit list ("30 days, 7 days") |
| 6 | Dashboard trips card | CLS with delayed dashboard and words | Pass (min-height slot, badge slot), budget 0.1 at 320, 768, 1,024, 1,280 |
| 7 | All screens | Focus, reduced motion, contrast (axe), FR 320 px | Pass |

Not fixed (out of scope): the trips card shows the destination as a country code ("IE") rather than a name.
Firefox and WebKit are not part of this pass.

## Committed screenshots

EN at 320 and 1,280 px only, palette PNG (24 files, about 1.7 MB), in `docs/quality/010-travel-readiness/visual/` with its README.
