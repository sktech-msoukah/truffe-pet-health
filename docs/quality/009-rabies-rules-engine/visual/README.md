# 009 visual and accessibility pass (T039) [NFR-022] [NFR-024]

Produced by `tests/e2e/rules-visual.a11y.spec.ts` (same approach as the 008 pass, `governance-visual.a11y.spec.ts`),
on the mocked network (`fixtures/rules-api.ts`, `rules-setup.ts`), synthetic data only.

Regenerate: `E2E_SHOTS=1 npx playwright test -c tests/e2e/playwright.config.ts rules-visual --project=chromium` (768, 1,024, 1,280 px, EN)
and `--project=mobile-320` (320 px, EN and FR). Screenshots: `<screen>-<lang>-<width>.png` (full page for pages, viewport for dialogs).

Checks per screen and width: no horizontal scroll, 0 axe violations, interactive targets of at least 44 px,
reduced motion (no animation or transition above 10 ms), CLS of the card and the panel (budget 0.1, answers delayed 1.5 s).

## Findings

| # | Screen | Finding | Widths | Result |
|---|---|---|---|---|
| 1 | Rabies panel, 5 statuses + long explanation (6 vaccinations, one that does not count, stale warning, long legal basis) | No overflow, 0 axe, text wraps, status in words | 320, 768, 1,024, 1,280 | Pass |
| 2 | Panel "unknown": action links (e.g. "Enter the valid until date") | 21 px high (below 44 px) | 768+ | Fixed: `.rules-target` |
| 3 | DISC-4 box: "Rules and sources" link | 21 px high | 768+ | Fixed: `.rules-target` |
| 4 | Dashboard card (valid, expired, rules unavailable) | No overflow, 0 axe, targets OK | all | Pass |
| 5 | Public `/rules` (FR, EN; current + upcoming, stale rule, national note) | External links 21 px high; `rules.css` was not loaded on this lazy route | all | Fixed: class + import |
| 6 | Back office overview | "Open the draft" and "See reported rule errors" links 21 px high; `rules.css` not loaded in admin chunk | 768+ | Fixed |
| 7 | Version view, verify dialog (+ error state) | Verification source links; otherwise OK | all | Pass (link fixed) |
| 8 | Draft editor (+ field errors), run results, `engine_incompatible` message, publish dialog (+ justification error) | Version/draft links 21 px; otherwise 0 axe, no overflow | all | Pass (links fixed) |
| 9 | Reduced motion (panel, card, public page, overview, dialogs) | No motion above 10 ms | all | Pass |
| 10 | CLS of the card and the panel (Chromium) | Within budget 0.1 | 320, 768, 1,024, 1,280 | Pass |

## Fixes

New class `.rules-target` (inline-flex, `min-height: var(--target-min)`) in `apps/web/src/styles/rules.css`, applied to stand-alone
links in `Disc4.tsx`, `RabiesPanel.tsx` (action links), `PublicRulesPage.tsx` (external links), `RulesOverview.tsx`,
`RulesVersionView.tsx`, `RulesDraftEditor.tsx`. `rules.css` is now imported by `PublicRulesPage`, `RulesOverview`, `RulesVersionView`,
`RulesDraftEditor` (it was only loaded with the rabies panel). Existing design tokens only.

Firefox and WebKit are not part of this pass (screenshots from Chromium engines).

## Committed subset

Only the EN screenshots at 320 px and 1,280 px are kept in the repository (36 files, compressed to palette PNG, about 8 MB). The FR, 768 px and 1,024 px shots were checked by the same automated assertions (overflow, axe, 44 px targets, reduced motion) and can be regenerated with `E2E_SHOTS=1`.
